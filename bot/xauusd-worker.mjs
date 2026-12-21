/**
 * @fileoverview 24/7 Headless XAUUSD 5M Forex Scalper Worker (Self-Hosted MT5 Docker API on OCI)
 * Talks directly to http://127.0.0.1:8000 (jsfrnc/mt5-docker-api) running on the same OCI server.
 * Zero monthly API fees ($0/mo forever), completely isolated from the Bybit Crypto 15M worker.
 */

import { INDICATORS } from '../js/market-feed.js';
import { SwarmEngine } from '../js/swarm-engine.js';

const CFG = {
  mt5Url: (process.env.MT5_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, ''),
  mt5ApiKey: (process.env.MT5_API_KEY || '').trim(),
  symbol: (process.env.XAU_SYMBOL || 'XAUUSD').trim(),
  dryRun: process.env.DRY_RUN === 'true',
  riskPct: Number(process.env.RISK_PCT || 1.0),          // 1% equity risk per trade
  fixedLots: process.env.FIXED_LOTS ? Number(process.env.FIXED_LOTS) : null,
  maxLots: Number(process.env.MAX_LOTS || 1.0),
  slAtrMult: Number(process.env.SL_ATR_MULT || 1.5),
  tpAtrMult: Number(process.env.TP_ATR_MULT || 2.5),
  confidenceThreshold: Number(process.env.CONFIDENCE_THRESHOLD || 68),
  maxConcurrentPositions: Number(process.env.MAX_CONCURRENT_POSITIONS || 2),
  min15mAdx: Number(process.env.MIN_15M_ADX || 20),
  maxSpreadUsd: Number(process.env.MAX_SPREAD_USD || 0.80), // Max 8 pips spread
  rsiShortMin: Number(process.env.RSI_SHORT_MIN || 28),
  rsiLongMax: Number(process.env.RSI_LONG_MAX || 72),
  maxEma21Atr: Number(process.env.MAX_EMA21_ATR || 2.2),
  magicNumber: Number(process.env.MT5_MAGIC || 50505)
};

async function mt5Req(method, path, body = null) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (CFG.mt5ApiKey) headers['X-API-Key'] = CFG.mt5ApiKey;
  const res = await fetch(`${CFG.mt5Url}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { detail: text }; }
  if (!res.ok) {
    throw new Error(`MT5 API ${method} ${path} failed (${res.status}): ${data?.detail || text}`);
  }
  return data;
}

function calcAdxLast(candles, period = 14) {
  const n = candles?.length || 0;
  if (n < period * 2 + 2) return 0;
  const tr = new Array(n).fill(0);
  const plusDM = new Array(n).fill(0);
  const minusDM = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const dn = candles[i - 1].low - candles[i].low;
    plusDM[i] = up > dn && up > 0 ? up : 0;
    minusDM[i] = dn > up && dn > 0 ? dn : 0;
    tr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close)
    );
  }
  let sTr = 0, sPlus = 0, sMinus = 0;
  for (let i = 1; i <= period; i++) {
    sTr += tr[i]; sPlus += plusDM[i]; sMinus += minusDM[i];
  }
  const dx = new Array(n).fill(0);
  for (let i = period; i < n; i++) {
    if (i > period) {
      sTr = sTr - sTr / period + tr[i];
      sPlus = sPlus - sPlus / period + plusDM[i];
      sMinus = sMinus - sMinus / period + minusDM[i];
    }
    const pdi = sTr > 0 ? (100 * sPlus) / sTr : 0;
    const mdi = sTr > 0 ? (100 * sMinus) / sTr : 0;
    dx[i] = pdi + mdi > 0 ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
  }
  let adxVal = 0;
  for (let i = period; i < period * 2; i++) adxVal += dx[i];
  adxVal /= period;
  for (let i = period * 2; i < n; i++) {
    adxVal = (adxVal * (period - 1) + dx[i]) / period;
  }
  return adxVal;
}

async function fetchMt5Candles(timeframe, lookbackHours, count) {
  const end = new Date();
  const start = new Date(end.getTime() - lookbackHours * 3600 * 1000);
  const raw = await mt5Req('POST', '/history/candles', {
    symbol: CFG.symbol,
    timeframe,
    start: start.toISOString(),
    end: end.toISOString(),
    count
  });
  if (!Array.isArray(raw) || raw.length < 30) {
    throw new Error(`Insufficient ${timeframe} candles returned for ${CFG.symbol} (${raw?.length || 0})`);
  }
  return raw.map((c, idx) => ({
    time: new Date(c.time).getTime(),
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
    volume: Number(c.volume || 100),
    isClosed: idx < raw.length - 1
  }));
}

async function main() {
  console.log(`\n=== SWARM//SCALP XAUUSD 5M Worker [MT5 Self-Hosted] @ ${new Date().toISOString()} ===`);

  // 1. Check MT5 Docker API health & account
  const [account, symInfo, allPositions] = await Promise.all([
    mt5Req('GET', '/account'),
    mt5Req('GET', `/symbol/${encodeURIComponent(CFG.symbol)}`),
    mt5Req('GET', '/positions')
  ]);

  const spreadUsd = Math.abs(Number(symInfo.ask) - Number(symInfo.bid));
  const openXau = (Array.isArray(allPositions) ? allPositions : []).filter(
    (p) => String(p.symbol || '').toUpperCase() === CFG.symbol.toUpperCase()
  );

  console.log(
    `MT5 Account #${account.login} (${account.server}) | Balance: $${account.balance.toFixed(2)} | Equity: $${account.equity.toFixed(2)} | Free Margin: $${account.free_margin.toFixed(2)} | Lev 1:${account.leverage}`
  );
  console.log(
    `${CFG.symbol} Live Quote | Bid $${Number(symInfo.bid).toFixed(2)} | Ask $${Number(symInfo.ask).toFixed(2)} | Spread $${spreadUsd.toFixed(2)} (${(spreadUsd / 0.1).toFixed(1)} pips) | Open ${CFG.symbol}: ${openXau.length}`
  );

  for (const pos of openXau) {
    console.log(
      `   Open #${pos.ticket} ${pos.type} ${pos.volume}L @ $${pos.price} | Now $${pos.current_price} | SL $${pos.sl || 0} | TP $${pos.tp || 0} | PnL $${Number(pos.profit || 0).toFixed(2)}`
    );
  }

  // 2. Fetch exact MT5 M5 & M15 candles
  const [candles5m, candles15m] = await Promise.all([
    fetchMt5Candles('M5', 48, 120),
    fetchMt5Candles('M15', 72, 80)
  ]);

  // Evaluate 5m Swarm on confirmed closed bar (drop live forming candle)
  const closed5m = candles5m.slice(0, -1);
  const closed15m = candles15m.slice(0, -1);

  const analysis5m = INDICATORS.analyzePair('XAUUSD', closed5m, {});
  const swarm = new SwarmEngine({
    leverage: account.leverage || 100,
    slAtrMult: CFG.slAtrMult,
    tpAtrMult: CFG.tpAtrMult,
    consensusThreshold: CFG.confidenceThreshold
  });
  const report = swarm.evaluateAllPairs({ XAUUSD: analysis5m }).XAUUSD;

  // Compute 15m Trend & ADX(14)
  const closes15 = closed15m.map((c) => c.close);
  const ema21_15 = INDICATORS.calcEMA(closes15, 21).at(-1);
  const ema50_15 = INDICATORS.calcEMA(closes15, 50).at(-1);
  const price15 = closes15.at(-1);
  const adx15 = calcAdxLast(closed15m, 14);
  const trend15m =
    price15 > ema50_15 && ema21_15 > ema50_15
      ? 'BULLISH'
      : price15 < ema50_15 && ema21_15 < ema50_15
        ? 'BEARISH'
        : 'NEUTRAL';

  const side = report.action === 'LONG' ? 'BUY' : report.action === 'SHORT' ? 'SELL' : 'WAIT';
  console.log(
    `\n5m Closed Bar Signal | ${CFG.symbol} $${analysis5m.price.toFixed(2)} | ${side} | Conf ${report.confidence}% | Aligned: ${report.agentsAligned} | 5m ATR $${analysis5m.atr.toFixed(2)} | RSI ${analysis5m.rsi.toFixed(1)}`
  );
  console.log(
    `15m Regime Filter    | Trend: ${trend15m} | ADX(14): ${adx15.toFixed(1)} (Price $${price15.toFixed(2)} vs EMA50 $${ema50_15.toFixed(2)})`
  );

  // 3. Entry Gates
  if (openXau.length >= CFG.maxConcurrentPositions) {
    console.log(`\nMax concurrent ${CFG.symbol} positions reached (${openXau.length}/${CFG.maxConcurrentPositions}). Skipping.`);
    process.exit(0);
  }
  if (side === 'WAIT' || report.confidence < CFG.confidenceThreshold || !report.agentsAligned || report.riskPlan?.veto) {
    console.log(`\nNo qualifying 5m ${CFG.symbol} setup above ${CFG.confidenceThreshold}% threshold.`);
    process.exit(0);
  }
  if (spreadUsd > CFG.maxSpreadUsd) {
    console.log(`\n[SPREAD_GUARD] Blocked ${side} (Spread $${spreadUsd.toFixed(2)} > $${CFG.maxSpreadUsd.toFixed(2)}).`);
    process.exit(0);
  }
  if (adx15 < CFG.min15mAdx) {
    console.log(`\n[ADX_CHOP] Blocked choppy ${side} (15m ADX ${adx15.toFixed(1)} < ${CFG.min15mAdx}).`);
    process.exit(0);
  }
  if ((side === 'BUY' && trend15m !== 'BULLISH') || (side === 'SELL' && trend15m !== 'BEARISH')) {
    console.log(`\n[15M_FILTER] Blocked non-aligned ${side} (15m Trend is ${trend15m}).`);
    process.exit(0);
  }
  if (side === 'SELL' && analysis5m.rsi < CFG.rsiShortMin) {
    console.log(`\n[RSI_GUARD] Blocked exhausted SELL (5m RSI ${analysis5m.rsi.toFixed(1)} < ${CFG.rsiShortMin}).`);
    process.exit(0);
  }
  if (side === 'BUY' && analysis5m.rsi > CFG.rsiLongMax) {
    console.log(`\n[RSI_GUARD] Blocked overbought BUY (5m RSI ${analysis5m.rsi.toFixed(1)} > ${CFG.rsiLongMax}).`);
    process.exit(0);
  }
  const stretchAtr = side === 'BUY'
    ? (analysis5m.price - analysis5m.ema21) / analysis5m.atr
    : (analysis5m.ema21 - analysis5m.price) / analysis5m.atr;
  if (stretchAtr > CFG.maxEma21Atr) {
    console.log(`\n[EMA21_EXT] Blocked overextended ${side} (${stretchAtr.toFixed(2)}x ATR > ${CFG.maxEma21Atr}x).`);
    process.exit(0);
  }

  // 4. Compute Forex Lot Size & Broker-Anchored SL / TP
  const entry = side === 'BUY' ? Number(symInfo.ask) : Number(symInfo.bid);
  const digits = Number(symInfo.digits || 2);
  const contractSize = Number(symInfo.trade_contract_size || 100);
  const volMin = Number(symInfo.volume_min || 0.01);
  const volStep = Number(symInfo.volume_step || 0.01);

  const slDist = Math.max(analysis5m.atr * CFG.slAtrMult, 0.80);
  const tpDist = Math.max(analysis5m.atr * CFG.tpAtrMult, 1.30);
  const sl = Number((side === 'BUY' ? entry - slDist : entry + slDist).toFixed(digits));
  const tp = Number((side === 'BUY' ? entry + tpDist : entry - tpDist).toFixed(digits));

  let lots = CFG.fixedLots;
  if (!lots) {
    const riskUsd = Number(account.equity) * (CFG.riskPct / 100);
    const rawLots = riskUsd / (slDist * contractSize);
    lots = Math.floor(rawLots / volStep) * volStep;
  }
  lots = Number(Math.max(volMin, Math.min(CFG.maxLots, lots)).toFixed(2));

  console.log(
    `\n-> Qualifying Setup: ${side} ${lots.toFixed(2)} lots ${CFG.symbol} @ $${entry.toFixed(digits)} | SL $${sl} (-${(slDist / 0.1).toFixed(0)}p) | TP $${tp} (+${(tpDist / 0.1).toFixed(0)}p)`
  );

  if (CFG.dryRun) {
    console.log('[DRY_RUN=true] Skipping MT5 order submission.');
    process.exit(0);
  }

  const order = await mt5Req('POST', '/order', {
    symbol: CFG.symbol,
    volume: lots,
    order_type: side,
    sl,
    tp,
    deviation: 30,
    magic: CFG.magicNumber,
    comment: 'SWARM_XAU_5M'
  });

  console.log(
    `   MT5 Executed! Ticket #${order.ticket} | ${order.order_type} ${order.volume}L ${order.symbol} @ $${order.price} | Status: ${order.status}`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('XAUUSD Worker error:', err.message || err);
  process.exit(1);
});
