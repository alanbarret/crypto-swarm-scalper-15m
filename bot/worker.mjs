/**
 * @fileoverview Headless 24/7 Quantitative Crypto Scalper Worker (GitHub Actions / VPS)
 * Supports switching between:
 *  - BROKER=ALPACA (paper-api.alpaca.markets, Spot LONG-only)
 *  - BROKER=BYBIT  (api-testnet.bybit.com / api-demo.bybit.com, Linear Perps LONG & SHORT + Leverage)
 */

import { SUPPORTED_PAIRS, MarketFeed, INDICATORS } from '../js/market-feed.js';
import { SwarmEngine } from '../js/swarm-engine.js';
import { AlpacaPaperBroker } from '../js/alpaca-broker.js';
import { BybitTestBroker } from '../js/bybit-broker.js';

const CFG = {
  broker: (process.env.BROKER || 'ALPACA').toUpperCase(),
  alpacaKey: (process.env.ALPACA_API_KEY || '').trim(),
  alpacaSecret: (process.env.ALPACA_API_SECRET || '').trim(),
  bybitEnv: (process.env.BYBIT_ENV || 'TESTNET').toUpperCase(),
  bybitKey: (process.env.BYBIT_API_KEY || '').trim(),
  bybitSecret: (process.env.BYBIT_API_SECRET || '').trim(),
  dryRun: process.env.DRY_RUN === 'true',
  marginPct: Number(process.env.MARGIN_PCT || 0.15),
  marginUsdtFixed: process.env.MARGIN_USDT ? Number(process.env.MARGIN_USDT) : null,
  leverage: Number(process.env.LEVERAGE || 10),
  slAtrMult: Number(process.env.SL_ATR_MULT || 1.8),
  tpAtrMult: Number(process.env.TP_ATR_MULT || 3.0),
  beTriggerPct: Number(process.env.BE_TRIGGER_PCT || 0.85),
  confidenceThreshold: Number(process.env.CONFIDENCE_THRESHOLD || 68),
  maxConcurrentPositions: Number(process.env.MAX_CONCURRENT_POSITIONS || 2),
  maxSameDirection: Number(process.env.MAX_SAME_DIRECTION || 1),
  allowedPairs: (process.env.ALLOWED_PAIRS || 'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean),
  cooldownMinutes: Number(process.env.COOLDOWN_MINUTES || 90),
  use1hTrendFilter: process.env.USE_1H_TREND_FILTER !== 'false',
  strict1hAlignment: process.env.STRICT_1H_ALIGNMENT !== 'false',
  use1hEma200Filter: process.env.USE_1H_EMA200_FILTER !== 'false',
  maxEma21Atr: Number(process.env.MAX_EMA21_ATR || 2.2),
  rsiShortMin: Number(process.env.RSI_SHORT_MIN || 28),
  rsiLongMax: Number(process.env.RSI_LONG_MAX || 72),
  min1hAdx: Number(process.env.MIN_1H_ADX || 25),
  minAtrPct: Number(process.env.MIN_ATR_PCT || 0.30),
  useMakerOrders: process.env.USE_MAKER_ORDERS !== 'false',
  confirmedCloseOnly: process.env.CONFIRMED_CLOSE_ONLY !== 'false',
  forceEntryWindow: process.env.FORCE_ENTRY_WINDOW === 'true'
};

function calcEmaLast(values, period) {
  if (!values || values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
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
    sTr += tr[i];
    sPlus += plusDM[i];
    sMinus += minusDM[i];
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

async function fetch1hTrend(symbol, isBybit, bybitEnv) {
  let candles = [];
  if (isBybit) {
    const base = bybitEnv === 'TESTNET' ? 'https://api-testnet.bybit.com' : 'https://api-demo.bybit.com';
    try {
      const res = await fetch(`${base}/v5/market/kline?category=linear&symbol=${symbol}&interval=60&limit=220`);
      if (res.ok) {
        const json = await res.json();
        const list = json?.result?.list;
        if (json?.retCode === 0 && Array.isArray(list) && list.length >= 52) {
          // Reverse to chronological and drop the forming unclosed 1H candle for stable regime/ADX
          const ordered = [...list].reverse();
          candles = ordered.slice(0, -1).map((k) => ({
            high: Number(k[2]),
            low: Number(k[3]),
            close: Number(k[4])
          }));
        }
      }
    } catch {
      // Fallback to Binance Vision below
    }
  }
  if (candles.length < 52) {
    try {
      const res = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=1h&limit=220`);
      if (res.ok) {
        const raw = await res.json();
        if (Array.isArray(raw) && raw.length >= 52) {
          candles = raw.slice(0, -1).map((k) => ({
            high: Number(k[2]),
            low: Number(k[3]),
            close: Number(k[4])
          }));
        }
      }
    } catch {
      return { trend: 'NEUTRAL', adx: 0, price: 0, ema21: 0, ema50: 0, ema200: 0 };
    }
  }
  if (candles.length < 52) return { trend: 'NEUTRAL', adx: 0, price: 0, ema21: 0, ema50: 0, ema200: 0 };
  const closes = candles.map((c) => c.close);
  const price = closes[closes.length - 1];
  const ema21 = calcEmaLast(closes, 21);
  const ema50 = calcEmaLast(closes, 50);
  const ema200 = calcEmaLast(closes, 200) || ema50;
  const adx = calcAdxLast(candles, 14);
  const trend = price > ema50 && ema21 > ema50
    ? 'BULLISH'
    : price < ema50 && ema21 < ema50
      ? 'BEARISH'
      : 'NEUTRAL';
  return { trend, adx, price, ema21, ema50, ema200 };
}

async function main() {
  const startedAt = new Date().toISOString();
  console.log(`\n=== SWARM//SCALP 15M Headless Worker [${CFG.broker}] @ ${startedAt} ===`);

  const isBybit = CFG.broker === 'BYBIT';
  const hasKeys = isBybit
    ? Boolean(CFG.bybitKey && CFG.bybitSecret)
    : Boolean(CFG.alpacaKey && CFG.alpacaSecret);

  if (!hasKeys && !CFG.dryRun) {
    console.error(
      isBybit
        ? 'Missing BYBIT_API_KEY or BYBIT_API_SECRET environment variables.'
        : 'Missing ALPACA_API_KEY or ALPACA_API_SECRET environment variables.'
    );
    process.exit(1);
  }

  // 1. Fetch live 15m candles (Bybit Demo/Testnet when BROKER=BYBIT, else Binance Vision)
  const preferredSource = isBybit
    ? (CFG.bybitEnv === 'TESTNET' ? 'BYBIT_TESTNET' : 'BYBIT_DEMO')
    : 'BINANCE';
  const feed = new MarketFeed({ pairs: SUPPORTED_PAIRS, preferredSource });
  const liveOk = await feed._connectPreferredLive();
  feed._closeWebSocket();

  if (!liveOk || feed.connectionMode !== 'LIVE_BINANCE') {
    console.error(`Failed to fetch live Binance 15m klines (${feed.statusDetail}). Aborting run safely.`);
    process.exit(1);
  }
  console.log(`Market Feed: ${feed.connectionMode} (${feed.statusDetail})`);

  // 2. Build confirmed closed-candle 15m analyses for signal generation (no mid-candle wick fakeouts)
  const signalAnalysesByPair = {};
  for (const sym of SUPPORTED_PAIRS) {
    const allCandles = feed.candlesByPair[sym] || [];
    const closedCandles = CFG.confirmedCloseOnly && allCandles.length > 30 && !allCandles[allCandles.length - 1].isClosed
      ? allCandles.slice(0, -1)
      : allCandles;
    signalAnalysesByPair[sym] = INDICATORS.analyzePair(sym, closedCandles, feed.tickerStatsByPair[sym] || {});
  }

  // Initialize SwarmEngine & evaluate all 8 pairs on confirmed 15m candles
  const swarm = new SwarmEngine({
    leverage: CFG.leverage,
    slAtrMult: CFG.slAtrMult,
    tpAtrMult: CFG.tpAtrMult,
    consensusThreshold: CFG.confidenceThreshold
  });
  const reports = swarm.evaluateAllPairs(signalAnalysesByPair);

  console.log(`\n--- 15m Swarm Scan (${CFG.confirmedCloseOnly ? 'Confirmed Closed Bar' : 'Live Forming Bar'}) ---`);
  for (const sym of SUPPORTED_PAIRS) {
    const r = reports[sym];
    if (!r) continue;
    const veto = r.riskPlan?.veto ? ` [VETO: ${r.riskPlan.vetoReason}]` : '';
    const atrPct = signalAnalysesByPair[sym]?.atrPct ?? 0;
    console.log(
      `${sym.padEnd(9)} | $${String(r.price).padEnd(10)} | ${r.action.padEnd(5)} | Conf ${String(r.confidence).padStart(2)}% | Aligned:${String(r.agentsAligned).padEnd(5)} | ATR ${atrPct.toFixed(2)}%${veto}`
    );
  }

  if (CFG.dryRun) {
    console.log('\n[DRY_RUN=true] Skipping broker API calls. Done.');
    process.exit(0);
  }

  // 3. Connect to selected broker (ALPACA or BYBIT)
  const broker = isBybit ? new BybitTestBroker() : new AlpacaPaperBroker();
  if (isBybit) {
    broker.saveConfig({ enabled: true, env: CFG.bybitEnv, apiKey: CFG.bybitKey, apiSecret: CFG.bybitSecret });
  } else {
    broker.saveConfig({ enabled: true, apiKey: CFG.alpacaKey, apiSecret: CFG.alpacaSecret });
  }

  const acctTest = await broker.testConnection();
  const synced = await broker.syncAccountAndPositions();
  const equity = synced.account.equity;
  const buyingPower = synced.account.buyingPower;
  const openPositions = synced.positions || [];

  console.log(
    `\n${CFG.broker} Account (${acctTest.accountNumber || acctTest.env || 'ACTIVE'}) | Equity: $${equity.toFixed(2)} | Available: $${buyingPower.toFixed(2)} | Open Positions: ${openPositions.length}`
  );

  if (process.env.PRINT_REPORT === 'true' && isBybit) {
    const res = await broker._request('GET', '/v5/position/closed-pnl', { category: 'linear', limit: '100' });
    const list = (res?.list || []).slice().reverse();
    console.log(`\n=== BYBIT CLOSED PNL REPORT (${list.length} trades) ===`);
    let wins = 0, losses = 0, grossWin = 0, grossLoss = 0;
    const byPair = {};
    const bySide = { LONG: { n: 0, w: 0, pnl: 0 }, SHORT: { n: 0, w: 0, pnl: 0 } };
    for (const r of list) {
      const side = r.side === 'Buy' ? 'SHORT' : 'LONG';
      const pnl = Number(r.closedPnl || 0);
      const ts = new Date(Number(r.updatedTime || r.createdTime || 0)).toISOString().slice(5, 16);
      console.log(`TRADE | ${ts} | ${r.symbol.padEnd(8)} | ${side.padEnd(5)} | qty=${r.qty} | in=${r.avgEntryPrice} | out=${r.avgExitPrice} | lev=${r.leverage}x | pnl=${pnl.toFixed(4)}`);
      if (pnl > 0) { wins++; grossWin += pnl; } else { losses++; grossLoss += Math.abs(pnl); }
      byPair[r.symbol] = byPair[r.symbol] || { n: 0, w: 0, pnl: 0 };
      byPair[r.symbol].n++; if (pnl > 0) byPair[r.symbol].w++; byPair[r.symbol].pnl += pnl;
      bySide[side].n++; if (pnl > 0) bySide[side].w++; bySide[side].pnl += pnl;
    }
    const net = grossWin - grossLoss;
    const pf = grossLoss > 0 ? (grossWin / grossLoss).toFixed(2) : 'inf';
    console.log(`SUMMARY | Total=${list.length} | Wins=${wins} (${list.length ? ((wins / list.length) * 100).toFixed(1) : 0}%) | Losses=${losses} | Net=$${net.toFixed(2)} | GrossWin=$${grossWin.toFixed(2)} | GrossLoss=-$${grossLoss.toFixed(2)} | AvgWin=$${wins ? (grossWin / wins).toFixed(2) : 0} | AvgLoss=-$${losses ? (grossLoss / losses).toFixed(2) : 0} | PF=${pf}`);
    console.log(`BY_SIDE | LONG: ${bySide.LONG.n}T (${bySide.LONG.w}W) $${bySide.LONG.pnl.toFixed(2)} | SHORT: ${bySide.SHORT.n}T (${bySide.SHORT.w}W) $${bySide.SHORT.pnl.toFixed(2)}`);
    for (const [s, d] of Object.entries(byPair).sort((a, b) => b[1].pnl - a[1].pnl)) {
      console.log(`BY_PAIR | ${s.padEnd(8)} | ${d.n}T | ${d.w}W (${((d.w / d.n) * 100).toFixed(0)}%) | $${d.pnl.toFixed(2)}`);
    }
    process.exit(0);
  }

  // 4. Check TP / SL / Trailing Stop on open positions
  const openSymbols = new Set();
  for (const pos of openPositions) {
    const sym = isBybit ? pos.symbol : broker.fromAlpacaSymbol(pos.symbol);
    const side = isBybit ? pos.side : 'LONG';
    openSymbols.add(sym);

    const entryPrice = Number(pos.avg_entry_price || 0);
    const analysis = feed.analysesByPair[sym];
    const currentPrice = analysis?.price || Number(pos.current_price || entryPrice);
    const atr = analysis?.atr || entryPrice * 0.005;

    const tpDist = atr * CFG.tpAtrMult;
    const slDist = atr * CFG.slAtrMult;
    const tpPrice = pos.tpPrice || (side === 'LONG' ? entryPrice + tpDist : entryPrice - tpDist);
    let slPrice = pos.slPrice || (side === 'LONG' ? entryPrice - slDist : entryPrice + slDist);
    const priceDec = entryPrice >= 1000 ? 2 : entryPrice >= 10 ? 3 : entryPrice >= 1 ? 4 : 5;

    // Move real Stop-Loss on Bybit to fee-covered breakeven (+0.15%) once price hits 85% of TP
    const actualTpDist = Math.abs(tpPrice - entryPrice);
    if (side === 'LONG' && currentPrice >= entryPrice + actualTpDist * CFG.beTriggerPct) {
      const beSl = Number((entryPrice * 1.0015).toFixed(priceDec));
      if (beSl > slPrice) {
        slPrice = beSl;
        if (isBybit) {
          try {
            await broker.setTradingStop({ symbol: sym, stopLoss: beSl });
            console.log(`   [BE_TRAIL] Moved Bybit SL for LONG ${sym} to breakeven $${beSl}`);
          } catch (err) {
            console.log(`   [BE_TRAIL_ERR] ${sym}: ${err.message}`);
          }
        }
      }
    } else if (side === 'SHORT' && currentPrice <= entryPrice - actualTpDist * CFG.beTriggerPct) {
      const beSl = Number((entryPrice * 0.9985).toFixed(priceDec));
      if (beSl < slPrice) {
        slPrice = beSl;
        if (isBybit) {
          try {
            await broker.setTradingStop({ symbol: sym, stopLoss: beSl });
            console.log(`   [BE_TRAIL] Moved Bybit SL for SHORT ${sym} to breakeven $${beSl}`);
          } catch (err) {
            console.log(`   [BE_TRAIL_ERR] ${sym}: ${err.message}`);
          }
        }
      }
    }

    const pnl = Number(pos.unrealized_pl || 0);
    console.log(
      `Open ${side} ${sym}: Entry $${entryPrice} | Now $${currentPrice} | TP $${Number(tpPrice).toFixed(4)} | SL $${Number(slPrice).toFixed(4)} | uPnL $${pnl.toFixed(2)}`
    );

    let closeReason = null;
    if (side === 'LONG') {
      if (currentPrice >= tpPrice) closeReason = 'TP_HIT';
      else if (currentPrice <= slPrice) closeReason = 'SL_HIT';
    } else {
      if (currentPrice <= tpPrice) closeReason = 'TP_HIT';
      else if (currentPrice >= slPrice) closeReason = 'SL_HIT';
    }

    if (closeReason) {
      console.log(`-> Closing ${side} ${sym} on ${CFG.broker} (${closeReason})...`);
      const closed = await broker.closePosition({ symbol: sym, side, qty: pos.qty });
      console.log(`   Closed ${closed.symbol} (order ${closed.orderId || 'ok'})`);
      openSymbols.delete(sym);
    }
  }

  // 4b. Clean up stale unfilled Post-Only Maker limit orders (>12m old) on Bybit
  if (isBybit && typeof broker.cancelStaleOrders === 'function') {
    const { activePendingSymbols, canceledCount } = await broker.cancelStaleOrders(12 * 60 * 1000);
    if (canceledCount > 0) {
      console.log(`   [MAKER_CLEANUP] Canceled ${canceledCount} stale unfilled limit order(s).`);
    }
    for (const sym of activePendingSymbols) openSymbols.add(sym);
  }

  // 5. Open highest-conviction setup if slots, candle-close window & buying power allow
  const minsInto15mBar = new Date().getUTCMinutes() % 15;
  if (CFG.confirmedCloseOnly && !CFG.forceEntryWindow && minsInto15mBar >= 5) {
    console.log(`\n[CLOSE_WINDOW] Mid-candle run (+${minsInto15mBar}m into 15m bar). Open positions checked; waiting for next 15m close (:00/:15/:30/:45) for new entries.`);
    process.exit(0);
  }

  if (openSymbols.size >= CFG.maxConcurrentPositions) {
    console.log(`\nMax concurrent positions reached (${openSymbols.size}/${CFG.maxConcurrentPositions}). No new entries.`);
    process.exit(0);
  }

  // Build per-symbol loss cooldown map (from Bybit closed-pnl)
  const cooldownMs = CFG.cooldownMinutes * 60 * 1000;
  const nowMs = Date.now();
  const cooledDownSymbols = new Map();
  if (isBybit && Array.isArray(synced.closedPnlRecords)) {
    for (const rec of synced.closedPnlRecords) {
      const closedAt = Number(rec.updatedTime || rec.createdTime || 0);
      const pnl = Number(rec.closedPnl || 0);
      if (pnl < 0 && nowMs - closedAt < cooldownMs) {
        const prev = cooledDownSymbols.get(rec.symbol) || 0;
        if (closedAt > prev) cooledDownSymbols.set(rec.symbol, closedAt);
      }
    }
  }

  // Fetch 1H trend + ADX(14) for BTCUSDT + allowed pairs when enabled
  const allowedSet = new Set(CFG.allowedPairs);
  const trend1hByPair = {};
  if (CFG.use1hTrendFilter || CFG.min1hAdx > 0) {
    const symsToCheck = Array.from(new Set(['BTCUSDT', ...CFG.allowedPairs]));
    await Promise.all(
      symsToCheck.map(async (s) => {
        trend1hByPair[s] = await fetch1hTrend(s, isBybit, CFG.bybitEnv);
      })
    );
    const btc1h = trend1hByPair.BTCUSDT;
    console.log(
      `\n1H Regime Filter | BTCUSDT: ${btc1h?.trend || 'NEUTRAL'} | ADX(14): ${(btc1h?.adx || 0).toFixed(1)} (Price $${btc1h?.price?.toFixed(1) || 0} vs EMA50 $${btc1h?.ema50?.toFixed(1) || 0})`
    );
  }

  const openSideCounts = { LONG: 0, SHORT: 0 };
  for (const pos of openPositions) {
    const s = isBybit ? pos.side : 'LONG';
    if (s === 'LONG' || s === 'SHORT') openSideCounts[s]++;
  }

  const btc1hTrend = trend1hByPair.BTCUSDT?.trend || 'NEUTRAL';

  const candidates = Object.values(reports)
    .filter((r) => {
      if (!r || r.riskPlan?.veto) return false;
      if (!allowedSet.has(r.symbol)) return false;
      if (isBybit) {
        if (r.action !== 'LONG' && r.action !== 'SHORT') return false;
      } else {
        if (r.action !== 'LONG') return false;
        if (!broker.isPairTradable(r.symbol)) return false;
      }
      if (r.confidence < CFG.confidenceThreshold) return false;
      if (!r.agentsAligned) return false;
      if (openSymbols.has(r.symbol)) return false;
      if (CFG.maxSameDirection > 0 && (openSideCounts[r.action] || 0) >= CFG.maxSameDirection) {
        console.log(`   [CORR_CAP] Blocked ${r.symbol} ${r.action} (already have ${openSideCounts[r.action]}/${CFG.maxSameDirection} open ${r.action} position)`);
        return false;
      }

      // 15m ATR% volatility floor: skip dead low-volatility sessions where swings can't clear fees
      const atrPct15 = signalAnalysesByPair[r.symbol]?.atrPct ?? 0;
      if (CFG.minAtrPct > 0 && atrPct15 < CFG.minAtrPct) {
        console.log(`   [ATR_FLOOR] Skipped low-vol ${r.symbol} ${r.action} (15m ATR ${atrPct15.toFixed(2)}% < ${CFG.minAtrPct.toFixed(2)}%)`);
        return false;
      }

      // 15m RSI extreme guard: don't chase exhausted bottoms/tops
      const sigAnalysis = signalAnalysesByPair[r.symbol];
      const rsi15 = sigAnalysis?.rsi;
      if (r.action === 'SHORT' && typeof rsi15 === 'number' && rsi15 < CFG.rsiShortMin) {
        console.log(`   [RSI_GUARD] Blocked exhausted SHORT ${r.symbol} (15m RSI ${rsi15.toFixed(1)} < ${CFG.rsiShortMin})`);
        return false;
      }
      if (r.action === 'LONG' && typeof rsi15 === 'number' && rsi15 > CFG.rsiLongMax) {
        console.log(`   [RSI_GUARD] Blocked overbought LONG ${r.symbol} (15m RSI ${rsi15.toFixed(1)} > ${CFG.rsiLongMax})`);
        return false;
      }

      // 15m EMA21 extreme overextension cap: block chasing blow-off waterfalls/pumps (> 2.2x ATR from EMA21)
      if (CFG.maxEma21Atr > 0 && sigAnalysis?.atr > 0 && sigAnalysis?.ema21 > 0) {
        const stretchAtr = r.action === 'LONG'
          ? (sigAnalysis.price - sigAnalysis.ema21) / sigAnalysis.atr
          : (sigAnalysis.ema21 - sigAnalysis.price) / sigAnalysis.atr;
        if (stretchAtr > CFG.maxEma21Atr) {
          console.log(`   [EMA21_EXT] Blocked overextended ${r.action} ${r.symbol} (${stretchAtr.toFixed(2)}x ATR from 15m EMA21 > ${CFG.maxEma21Atr}x)`);
          return false;
        }
      }

      if (cooledDownSymbols.has(r.symbol)) {
        const minsAgo = Math.round((nowMs - cooledDownSymbols.get(r.symbol)) / 60000);
        console.log(`   [COOLDOWN] Skipping ${r.symbol} ${r.action} (stopped out ${minsAgo}m ago < ${CFG.cooldownMinutes}m)`);
        return false;
      }

      const pair1hInfo = trend1hByPair[r.symbol];
      if (CFG.min1hAdx > 0 && pair1hInfo && pair1hInfo.adx < CFG.min1hAdx) {
        console.log(`   [ADX_CHOP] Blocked choppy ${r.symbol} ${r.action} (1H ADX ${pair1hInfo.adx.toFixed(1)} < ${CFG.min1hAdx})`);
        return false;
      }

      if (CFG.use1hEma200Filter && pair1hInfo && pair1hInfo.ema200 > 0) {
        if (r.action === 'LONG' && pair1hInfo.price < pair1hInfo.ema200) {
          console.log(`   [EMA200_MACRO] Blocked counter-macro LONG ${r.symbol} (1H $${pair1hInfo.price.toFixed(2)} < EMA200 $${pair1hInfo.ema200.toFixed(2)})`);
          return false;
        }
        if (r.action === 'SHORT' && pair1hInfo.price > pair1hInfo.ema200) {
          console.log(`   [EMA200_MACRO] Blocked counter-macro SHORT ${r.symbol} (1H $${pair1hInfo.price.toFixed(2)} > EMA200 $${pair1hInfo.ema200.toFixed(2)})`);
          return false;
        }
      }

      if (CFG.use1hTrendFilter) {
        const pair1h = pair1hInfo?.trend || 'NEUTRAL';
        if (CFG.strict1hAlignment) {
          if (r.action === 'LONG' && (pair1h !== 'BULLISH' || btc1hTrend === 'BEARISH')) {
            console.log(`   [1H_FILTER] Blocked non-aligned LONG ${r.symbol} (Pair 1H: ${pair1h} [need BULLISH], BTC 1H: ${btc1hTrend})`);
            return false;
          }
          if (r.action === 'SHORT' && (pair1h !== 'BEARISH' || btc1hTrend === 'BULLISH')) {
            console.log(`   [1H_FILTER] Blocked non-aligned SHORT ${r.symbol} (Pair 1H: ${pair1h} [need BEARISH], BTC 1H: ${btc1hTrend})`);
            return false;
          }
        } else {
          if (r.action === 'LONG' && (pair1h === 'BEARISH' || btc1hTrend === 'BEARISH')) {
            console.log(`   [1H_FILTER] Blocked counter-trend LONG ${r.symbol} (Pair 1H: ${pair1h}, BTC 1H: ${btc1hTrend})`);
            return false;
          }
          if (r.action === 'SHORT' && (pair1h === 'BULLISH' || btc1hTrend === 'BULLISH')) {
            console.log(`   [1H_FILTER] Blocked counter-trend SHORT ${r.symbol} (Pair 1H: ${pair1h}, BTC 1H: ${btc1hTrend})`);
            return false;
          }
        }
      }
      return true;
    })
    .sort((a, b) => (b.confidence * 0.65 + b.opportunityScore * 0.35) - (a.confidence * 0.65 + a.opportunityScore * 0.35));

  if (candidates.length === 0) {
    console.log(`\nNo qualifying 15m ${isBybit ? 'LONG/SHORT' : 'LONG'} setups above threshold right now.`);
    process.exit(0);
  }

  const best = candidates[0];
  const baseMargin = CFG.marginUsdtFixed !== null ? CFG.marginUsdtFixed : equity * CFG.marginPct;
  const notionalUsd = Math.min(buyingPower * 0.95 * (isBybit ? CFG.leverage : 1), Math.max(10, baseMargin) * CFG.leverage);

  if (notionalUsd < 10) {
    console.log(`\nInsufficient available balance ($${buyingPower.toFixed(2)}) for new entry.`);
    process.exit(0);
  }

  console.log(
    `\n-> Opening ${best.action} ${best.symbol} on ${CFG.broker} (${isBybit && CFG.useMakerOrders ? 'PostOnly Maker' : 'Market'}) | Conf ${best.confidence}% | Notional $${notionalUsd.toFixed(2)} (${CFG.leverage}x)...`
  );
  const order = await broker.submitOrder({
    symbol: best.symbol,
    side: best.action,
    notionalUsd,
    currentPrice: best.price,
    leverage: CFG.leverage,
    tpPrice: best.riskPlan.tpPrice,
    slPrice: best.riskPlan.slPrice,
    useMaker: isBybit && CFG.useMakerOrders,
    clientOrderId: `gha_${best.symbol}_${Date.now()}`
  });
  console.log(
    `   Submitted ${order.symbol} [${order.orderType || 'Market'}] | Order ID: ${order.orderId} | Status: ${order.status} | Price: $${order.filledAvgPrice || best.price}`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('Worker fatal error:', err);
  process.exit(1);
});
