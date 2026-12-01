/**
 * @fileoverview Headless 24/7 Quantitative Crypto Scalper Worker (GitHub Actions / VPS)
 * Reuses MarketFeed (Binance Vision 15m REST), SwarmEngine (5-agent consensus),
 * and AlpacaPaperBroker (https://paper-api.alpaca.markets).
 */

import { SUPPORTED_PAIRS, MarketFeed } from '../js/market-feed.js';
import { SwarmEngine } from '../js/swarm-engine.js';
import { AlpacaPaperBroker } from '../js/alpaca-broker.js';

const CFG = {
  apiKey: (process.env.ALPACA_API_KEY || '').trim(),
  apiSecret: (process.env.ALPACA_API_SECRET || '').trim(),
  dryRun: process.env.DRY_RUN === 'true',
  marginPct: Number(process.env.MARGIN_PCT || 0.25),
  marginUsdtFixed: process.env.MARGIN_USDT ? Number(process.env.MARGIN_USDT) : null,
  leverage: Number(process.env.LEVERAGE || 5),
  slAtrMult: Number(process.env.SL_ATR_MULT || 1.4),
  tpAtrMult: Number(process.env.TP_ATR_MULT || 2.6),
  confidenceThreshold: Number(process.env.CONFIDENCE_THRESHOLD || 74),
  maxConcurrentPositions: Number(process.env.MAX_CONCURRENT_POSITIONS || 3)
};

async function main() {
  const startedAt = new Date().toISOString();
  console.log(`\n=== SWARM//SCALP 15M Headless Worker @ ${startedAt} ===`);

  const hasKeys = Boolean(CFG.apiKey && CFG.apiSecret);
  if (!hasKeys && !CFG.dryRun) {
    console.error('Missing ALPACA_API_KEY or ALPACA_API_SECRET environment variables.');
    console.error('Add them in GitHub Repo -> Settings -> Secrets and variables -> Actions.');
    process.exit(1);
  }

  // 1. Fetch live 15m candles from Binance Vision REST (no WebSocket daemon needed)
  const feed = new MarketFeed({ pairs: SUPPORTED_PAIRS });
  const liveOk = await feed.tryConnectLiveBinance();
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
    console.log('\n[DRY_RUN=true] Skipping Alpaca API calls. Done.');
    process.exit(0);
  }

  // 3. Connect to Alpaca Paper Trading API
  const broker = new AlpacaPaperBroker();
  broker.saveConfig({ enabled: true, apiKey: CFG.apiKey, apiSecret: CFG.apiSecret });

  const acctTest = await broker.testConnection();
  const synced = await broker.syncAccountAndPositions();
  const equity = synced.account.equity;
  const buyingPower = synced.account.buyingPower;
  const openPositions = synced.positions || [];

  console.log(
    `\nAlpaca Paper Account ${acctTest.accountNumber} (${acctTest.status}) | Equity: $${equity.toFixed(2)} | Buying Power: $${buyingPower.toFixed(2)} | Open Positions: ${openPositions.length}`
  );

  // 4. Check TP / SL / Trailing Stop on open Alpaca positions
  const openBinanceSymbols = new Set();
  for (const ap of openPositions) {
    const sym = broker.fromAlpacaSymbol(ap.symbol);
    openBinanceSymbols.add(sym);

    const entryPrice = Number(ap.avg_entry_price || 0);
    const analysis = feed.analysesByPair[sym];
    const currentPrice = analysis?.price || Number(ap.current_price || entryPrice);
    const atr = analysis?.atr || entryPrice * 0.005;

    const tpDist = atr * CFG.tpAtrMult;
    const slDist = atr * CFG.slAtrMult;
    const tpPrice = entryPrice + tpDist;
    let slPrice = entryPrice - slDist;

    // Breakeven+ trailing protection once price reaches 75% of TP distance
    if (currentPrice >= entryPrice + tpDist * 0.75) {
      slPrice = Math.max(slPrice, entryPrice * 1.001);
    }

    const pnl = Number(ap.unrealized_pl || 0);
    console.log(
      `Open ${sym}: Entry $${entryPrice} | Now $${currentPrice} | TP $${tpPrice.toFixed(4)} | SL $${slPrice.toFixed(4)} | uPnL $${pnl.toFixed(2)}`
    );

    let closeReason = null;
    if (currentPrice >= tpPrice) closeReason = 'TP_HIT';
    else if (currentPrice <= slPrice) closeReason = 'SL_HIT';

    if (closeReason) {
      console.log(`-> Closing ${sym} on Alpaca (${closeReason})...`);
      const closed = await broker.closePosition({ symbol: sym });
      console.log(`   Closed ${closed.symbol} (order ${closed.orderId || 'ok'})`);
      openBinanceSymbols.delete(sym);
    }
  }

  // 5. Open highest-conviction LONG signal if slots & buying power allow
  const activeCount = openBinanceSymbols.size;
  if (activeCount >= CFG.maxConcurrentPositions) {
    console.log(`\nMax concurrent positions reached (${activeCount}/${CFG.maxConcurrentPositions}). No new entries.`);
    process.exit(0);
  }

  const candidates = Object.values(reports)
    .filter((r) => {
      if (!r || r.riskPlan?.veto) return false;
      if (r.action !== 'LONG') return false; // Alpaca Crypto Spot is LONG-only
      if (r.confidence < CFG.confidenceThreshold) return false;
      if (!r.agentsAligned) return false;
      if (!broker.isPairTradable(r.symbol)) return false;
      return !openBinanceSymbols.has(r.symbol);
    })
    .sort((a, b) => (b.confidence * 0.65 + b.opportunityScore * 0.35) - (a.confidence * 0.65 + a.opportunityScore * 0.35));

  if (candidates.length === 0) {
    console.log('\nNo qualifying 15m LONG setups above threshold right now.');
    process.exit(0);
  }

  const best = candidates[0];
  const baseMargin = CFG.marginUsdtFixed !== null ? CFG.marginUsdtFixed : equity * CFG.marginPct;
  const notionalUsd = Math.min(buyingPower * 0.95, Math.max(10, baseMargin) * CFG.leverage);

  if (notionalUsd < 10) {
    console.log(`\nInsufficient buying power ($${buyingPower.toFixed(2)}) for new entry.`);
    process.exit(0);
  }

  console.log(
    `\n-> Opening LONG ${best.symbol} on Alpaca Paper | Conf ${best.confidence}% | Notional $${notionalUsd.toFixed(2)} (${CFG.leverage}x)...`
  );
  const order = await broker.submitOrder({
    symbol: best.symbol,
    side: 'LONG',
    notionalUsd,
    clientOrderId: `gha_${best.symbol}_${Date.now()}`
  });
  console.log(
    `   Filled/Submitted ${order.symbol} | Order ID: ${order.orderId} | Status: ${order.status} | Avg Price: $${order.filledAvgPrice || best.price}`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('Worker fatal error:', err);
  process.exit(1);
});
