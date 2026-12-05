/**
 * @fileoverview Headless 24/7 Quantitative Crypto Scalper Worker (GitHub Actions / VPS)
 * Supports switching between:
 *  - BROKER=ALPACA (paper-api.alpaca.markets, Spot LONG-only)
 *  - BROKER=BYBIT  (api-testnet.bybit.com / api-demo.bybit.com, Linear Perps LONG & SHORT + Leverage)
 */

import { SUPPORTED_PAIRS, MarketFeed } from '../js/market-feed.js';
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
  marginPct: Number(process.env.MARGIN_PCT || 0.25),
  marginUsdtFixed: process.env.MARGIN_USDT ? Number(process.env.MARGIN_USDT) : null,
  leverage: Number(process.env.LEVERAGE || 5),
  slAtrMult: Number(process.env.SL_ATR_MULT || 1.4),
  tpAtrMult: Number(process.env.TP_ATR_MULT || 2.6),
  confidenceThreshold: Number(process.env.CONFIDENCE_THRESHOLD || 74),
  maxConcurrentPositions: Number(process.env.MAX_CONCURRENT_POSITIONS || 3),
  allowedPairs: (process.env.ALLOWED_PAIRS || 'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean),
  cooldownMinutes: Number(process.env.COOLDOWN_MINUTES || 45),
  use4hTrendFilter: process.env.USE_4H_TREND_FILTER !== 'false'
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

async function fetch4hTrend(symbol, isBybit, bybitEnv) {
  let closes = [];
  if (isBybit) {
    const base = bybitEnv === 'TESTNET' ? 'https://api-testnet.bybit.com' : 'https://api-demo.bybit.com';
    try {
      const res = await fetch(`${base}/v5/market/kline?category=linear&symbol=${symbol}&interval=240&limit=65`);
      if (res.ok) {
        const json = await res.json();
        const list = json?.result?.list;
        if (json?.retCode === 0 && Array.isArray(list) && list.length >= 52) {
          closes = [...list].reverse().map((k) => Number(k[4]));
        }
      }
    } catch {
      // Fallback to Binance Vision below
    }
  }
  if (closes.length < 52) {
    try {
      const res = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=4h&limit=65`);
      if (res.ok) {
        const raw = await res.json();
        if (Array.isArray(raw) && raw.length >= 52) {
          closes = raw.map((k) => Number(k[4]));
        }
      }
    } catch {
      return { trend: 'NEUTRAL', price: 0, ema21: 0, ema50: 0 };
    }
  }
  if (closes.length < 52) return { trend: 'NEUTRAL', price: 0, ema21: 0, ema50: 0 };
  const price = closes[closes.length - 1];
  const ema21 = calcEmaLast(closes, 21);
  const ema50 = calcEmaLast(closes, 50);
  const trend = price > ema50 && ema21 > ema50
    ? 'BULLISH'
    : price < ema50 && ema21 < ema50
      ? 'BEARISH'
      : 'NEUTRAL';
  return { trend, price, ema21, ema50 };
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

  // 2. Initialize SwarmEngine & evaluate all 8 pairs
  const swarm = new SwarmEngine({
    leverage: CFG.leverage,
    slAtrMult: CFG.slAtrMult,
    tpAtrMult: CFG.tpAtrMult,
    consensusThreshold: CFG.confidenceThreshold
  });
  const reports = swarm.evaluateAllPairs(feed.analysesByPair);

  console.log('\n--- 15m Swarm Scan (8 Pairs) ---');
  for (const sym of SUPPORTED_PAIRS) {
    const r = reports[sym];
    if (!r) continue;
    const veto = r.riskPlan?.veto ? ` [VETO: ${r.riskPlan.vetoReason}]` : '';
    const atrPct = feed.analysesByPair[sym]?.atrPct ?? 0;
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

    if (side === 'LONG' && currentPrice >= entryPrice + tpDist * 0.75) {
      slPrice = Math.max(slPrice, entryPrice * 1.001);
    } else if (side === 'SHORT' && currentPrice <= entryPrice - tpDist * 0.75) {
      slPrice = Math.min(slPrice, entryPrice * 0.999);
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

  // 5. Open highest-conviction setup if slots & buying power allow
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

  // Fetch 4H trend for BTCUSDT + allowed pairs when enabled
  const allowedSet = new Set(CFG.allowedPairs);
  const trend4hByPair = {};
  if (CFG.use4hTrendFilter) {
    const symsToCheck = Array.from(new Set(['BTCUSDT', ...CFG.allowedPairs]));
    await Promise.all(
      symsToCheck.map(async (s) => {
        trend4hByPair[s] = await fetch4hTrend(s, isBybit, CFG.bybitEnv);
      })
    );
    const btc4h = trend4hByPair.BTCUSDT;
    console.log(
      `\n4H Regime Filter | BTCUSDT: ${btc4h?.trend || 'NEUTRAL'} (Price $${btc4h?.price?.toFixed(1) || 0} vs EMA50 $${btc4h?.ema50?.toFixed(1) || 0})`
    );
  }

  const btc4hTrend = trend4hByPair.BTCUSDT?.trend || 'NEUTRAL';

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

      if (cooledDownSymbols.has(r.symbol)) {
        const minsAgo = Math.round((nowMs - cooledDownSymbols.get(r.symbol)) / 60000);
        console.log(`   [COOLDOWN] Skipping ${r.symbol} ${r.action} (stopped out ${minsAgo}m ago < ${CFG.cooldownMinutes}m)`);
        return false;
      }

      if (CFG.use4hTrendFilter) {
        const pair4h = trend4hByPair[r.symbol]?.trend || 'NEUTRAL';
        if (r.action === 'LONG' && (pair4h === 'BEARISH' || btc4hTrend === 'BEARISH')) {
          console.log(`   [4H_FILTER] Blocked counter-trend LONG ${r.symbol} (Pair 4H: ${pair4h}, BTC 4H: ${btc4hTrend})`);
          return false;
        }
        if (r.action === 'SHORT' && (pair4h === 'BULLISH' || btc4hTrend === 'BULLISH')) {
          console.log(`   [4H_FILTER] Blocked counter-trend SHORT ${r.symbol} (Pair 4H: ${pair4h}, BTC 4H: ${btc4hTrend})`);
          return false;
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
    `\n-> Opening ${best.action} ${best.symbol} on ${CFG.broker} | Conf ${best.confidence}% | Notional $${notionalUsd.toFixed(2)} (${CFG.leverage}x)...`
  );
  const order = await broker.submitOrder({
    symbol: best.symbol,
    side: best.action,
    notionalUsd,
    currentPrice: best.price,
    leverage: CFG.leverage,
    tpPrice: best.riskPlan.tpPrice,
    slPrice: best.riskPlan.slPrice,
    clientOrderId: `gha_${best.symbol}_${Date.now()}`
  });
  console.log(
    `   Submitted ${order.symbol} | Order ID: ${order.orderId} | Status: ${order.status} | Price: $${order.filledAvgPrice || best.price}`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('Worker fatal error:', err);
  process.exit(1);
});
