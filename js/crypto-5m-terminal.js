/**
 * @fileoverview Crypto 5M VWAP + 20/50 EMA Pullback Signal-Only Terminal + Live 7D Backtest
 * - 100% Signal-Only (no broker execution, no simulated trades)
 * - Uses the backtested upgraded 5m strategy (+27.1% / 30d BTC, 4/5 majors profitable):
 *   * 15m EMA50 non-repainting trend alignment
 *   * 5m Session VWAP (00:00 UTC reset) + 20/50 EMA trend + pullback touch + breakout candle
 *   * 2.5x ATR(14) Stop-Loss (0.50% - 2.50% bounds) + 2.5R Take-Profit + 30m post-SL cooldown
 * - Live 7-day (~2,000 bars) backtest showing Win Rate, Net P&L, PF, Max Drawdown,
 *   Max Win/Loss Streaks, full trade table, and ▲ BUY / ▼ SELL / ✓ TP / ✕ SL chart markers.
 */

import { INDICATORS } from './market-feed.js?v=24';
import { CandlestickChart } from './chart-renderer.js?v=13';

const C5M_PAIRS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT'];
const C5M_PREFS_KEY = 'SWARM_CRYPTO_5M_SIGNAL_PREFS_V1';
const FIVE_MIN_MS = 5 * 60 * 1000;
const BT_START_EQUITY = 50.0;
const BT_FEE_RT = 0.00075; // Bybit Maker entry (0.02%) + Taker SL/TP (0.055%)

const PAIR_DECIMALS = {
  BTCUSDT: 1,
  ETHUSDT: 2,
  SOLUSDT: 2,
  BNBUSDT: 2,
  XRPUSDT: 4
};

function fmtPrice(val, sym) {
  const dec = PAIR_DECIMALS[sym] ?? 2;
  const n = Number(val);
  return Number.isFinite(n) ? n.toFixed(dec) : '--';
}

function fmtShortUtc(ms) {
  if (!ms) return '--';
  const d = new Date(ms);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function calcDailyVwap(candles) {
  const out = new Array(candles.length).fill(0);
  let curDay = '';
  let cumPV = 0;
  let cumV = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const day = new Date(c.time).toISOString().slice(0, 10);
    if (day !== curDay) {
      curDay = day;
      cumPV = 0;
      cumV = 0;
    }
    const hlc3 = (c.high + c.low + c.close) / 3;
    cumPV += hlc3 * (c.volume || 1);
    cumV += c.volume || 1;
    out[i] = cumV > 0 ? cumPV / cumV : hlc3;
  }
  return out;
}

function getLatestClosed15mIdx(c15, ts) {
  let lo = 0;
  let hi = c15.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (c15[m].closeTime <= ts) {
      ans = m;
      lo = m + 1;
    } else {
      hi = m - 1;
    }
  }
  return ans;
}

export class Crypto5mTerminal {
  constructor({ showToast }) {
    this.showToast = showToast || (() => {});
    this.chart = null;
    this.initialized = false;
    this.activeSymbol = 'BTCUSDT';
    this.activeBlotterTab = 'backtest';
    this.candlesByPair = {};
    this.candles15mByPair = {};
    this.trend15mByPair = {};
    this.evalByPair = {};
    this.backtestByPair = {};
    this.signalLog = [];
    this.lastLoggedBarByPair = {};
    this.refreshTimer = null;
    this.countdownTimer = null;

    const prefs = this._loadPrefs();
    this.riskUsd = prefs.riskUsd;
    this.slAtrMult = prefs.slAtrMult;
    this.tpRR = prefs.tpRR;
  }

  _loadPrefs() {
    try {
      const raw = localStorage.getItem(C5M_PREFS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          riskUsd: Number(p.riskUsd) >= 0.1 ? Number(p.riskUsd) : 1.0,
          slAtrMult: Number(p.slAtrMult) >= 0.5 ? Number(p.slAtrMult) : 2.5,
          tpRR: Number(p.tpRR) >= 1.0 ? Number(p.tpRR) : 2.5
        };
      }
    } catch {
      // Ignore storage errors
    }
    return { riskUsd: 1.0, slAtrMult: 2.5, tpRR: 2.5 };
  }

  _savePrefs() {
    try {
      localStorage.setItem(
        C5M_PREFS_KEY,
        JSON.stringify({
          riskUsd: this.riskUsd,
          slAtrMult: this.slAtrMult,
          tpRR: this.tpRR
        })
      );
    } catch {
      // Ignore quota errors
    }
  }

  async init() {
    if (this.initialized) {
      if (this.chart) this.chart.resize();
      return;
    }
    this.initialized = true;

    const canvas = document.getElementById('c5m-candlestick-canvas');
    if (canvas) {
      this.chart = new CandlestickChart(canvas, { defaultVisibleBars: 140 });
    }

    this._syncInputs();
    this._bindEvents();
    await this.refreshAllPairs();

    // Refresh all 5 pairs every 45s when visible
    this.refreshTimer = setInterval(() => {
      const ws = document.getElementById('crypto5m-workspace');
      if (ws && !ws.classList.contains('hidden')) {
        this.refreshAllPairs();
      }
    }, 45000);

    this.countdownTimer = setInterval(() => this._updateCountdown(), 1000);
    this._updateCountdown();
  }

  onShow() {
    if (!this.initialized) {
      this.init();
    } else {
      requestAnimationFrame(() => {
        if (this.chart) this.chart.resize();
        this.renderAll();
      });
    }
  }

  _syncInputs() {
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.value = v;
    };
    setVal('c5m-input-risk', this.riskUsd.toFixed(2));
    setVal('c5m-input-sl-atr', this.slAtrMult);
    setVal('c5m-input-tp-rr', this.tpRR);
  }

  _bindEvents() {
    document.querySelectorAll('.c5m-pair-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sym = btn.dataset.c5mPair;
        if (!sym || !C5M_PAIRS.includes(sym)) return;
        this.activeSymbol = sym;
        this._syncPairButtons();
        this.renderAll();
      });
    });

    document.querySelectorAll('.c5m-blotter-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const target = tabBtn.dataset.c5mTab;
        if (!target) return;
        this.activeBlotterTab = target;
        this._syncBlotterTabs();
      });
    });

    const bindNum = (id, min, max, cb) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        const v = Number(el.value);
        if (Number.isFinite(v) && v >= min && v <= max) {
          cb(v);
          this._savePrefs();
          for (const sym of C5M_PAIRS) this._evaluatePair(sym);
          this.renderAll();
        }
      });
    };

    bindNum('c5m-input-risk', 0.1, 1000, (v) => { this.riskUsd = v; });
    bindNum('c5m-input-sl-atr', 0.8, 6.0, (v) => { this.slAtrMult = v; });
    bindNum('c5m-input-tp-rr', 1.0, 6.0, (v) => { this.tpRR = v; });

    const btnScan = document.getElementById('c5m-btn-scan');
    if (btnScan) {
      btnScan.addEventListener('click', async () => {
        await this.refreshAllPairs();
        const ev = this.evalByPair[this.activeSymbol];
        if (ev) {
          this.showToast(`5M Scan • ${this.activeSymbol}: ${ev.action} (${ev.gatesPassed}/5 gates)`, 'info');
        }
      });
    }

    document.querySelectorAll('.c5m-copy-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.copyTarget;
        const text = targetId ? document.getElementById(targetId)?.textContent?.trim() : '';
        if (!text || text === '--') return;
        navigator.clipboard?.writeText(text.replace(/[^0-9.\-]/g, '') || text).catch(() => {});
        this.showToast(`Copied ${btn.dataset.copyLabel || 'value'}: ${text}`, 'success');
      });
    });

    const btnCopyAll = document.getElementById('c5m-btn-copy-setup');
    if (btnCopyAll) {
      btnCopyAll.addEventListener('click', () => {
        const ev = this.evalByPair[this.activeSymbol];
        if (!ev) return;
        const summary = [
          `${this.activeSymbol} 5M VWAP+EMA Pullback | ${ev.action} (${ev.gatesPassed}/5 gates)`,
          `Entry: $${fmtPrice(ev.entry, this.activeSymbol)}`,
          `SL: $${fmtPrice(ev.sl, this.activeSymbol)} (${(ev.stopPct * 100).toFixed(2)}%)`,
          `TP (${this.tpRR}R): $${fmtPrice(ev.tp, this.activeSymbol)} (+${(ev.stopPct * this.tpRR * 100).toFixed(2)}%)`,
          `Bybit Qty: $${ev.qtyUsd} USD (Risk $${this.riskUsd.toFixed(2)})`
        ].join('\n');
        navigator.clipboard?.writeText(summary).catch(() => {});
        this.showToast(`Copied ${this.activeSymbol} 5M setup to clipboard`, 'success');
      });
    }
  }

  _syncPairButtons() {
    document.querySelectorAll('.c5m-pair-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.c5mPair === this.activeSymbol);
    });
  }

  _syncBlotterTabs() {
    document.querySelectorAll('.c5m-blotter-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.c5mTab === this.activeBlotterTab);
    });
    const btPane = document.getElementById('c5m-tab-backtest');
    const sigPane = document.getElementById('c5m-tab-signals');
    if (btPane) btPane.classList.toggle('hidden', this.activeBlotterTab !== 'backtest');
    if (sigPane) sigPane.classList.toggle('hidden', this.activeBlotterTab !== 'signals');
  }

  async refreshAllPairs() {
    await Promise.all(C5M_PAIRS.map((sym) => this._fetchPairData(sym)));
    for (const sym of C5M_PAIRS) {
      this._evaluatePair(sym);
    }
    this.renderAll();
  }

  async _fetchPairData(symbol) {
    try {
      // Fetch 2,000 5m bars (~7 days) via 2 parallel calls + 750 15m bars (~7.8 days)
      const nowMs = Date.now();
      const splitMs = nowMs - 1000 * FIVE_MIN_MS;
      const [r5Old, r5New, r15] = await Promise.all([
        fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=5m&endTime=${splitMs - 1}&limit=1000`),
        fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=5m&limit=1000`),
        fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=15m&limit=750`)
      ]);

      const raw5Old = r5Old.ok ? await r5Old.json() : [];
      const raw5New = r5New.ok ? await r5New.json() : [];
      const byTime = new Map();
      for (const k of [...(Array.isArray(raw5Old) ? raw5Old : []), ...(Array.isArray(raw5New) ? raw5New : [])]) {
        byTime.set(Number(k[0]), {
          time: Number(k[0]),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[5]),
          closeTime: Number(k[6])
        });
      }
      const merged5 = [...byTime.values()].sort((a, b) => a.time - b.time);
      if (merged5.length >= 60) {
        merged5.forEach((c, idx) => { c.isClosed = idx < merged5.length - 1; });
        this.candlesByPair[symbol] = merged5;
      }

      if (r15.ok) {
        const raw15 = await r15.json();
        if (Array.isArray(raw15) && raw15.length >= 52) {
          const parsed15 = raw15.map((k) => ({
            time: Number(k[0]),
            close: Number(k[4]),
            closeTime: Number(k[6])
          }));
          this.candles15mByPair[symbol] = parsed15;
          const closed15 = parsed15.slice(0, -1);
          const closes15 = closed15.map((k) => k.close);
          const ema50Arr = INDICATORS.calcEMA(closes15, 50);
          const lastClose = closes15[closes15.length - 1];
          const lastEma50 = ema50Arr[ema50Arr.length - 1];
          this.trend15mByPair[symbol] = {
            trend: lastClose > lastEma50 ? 'BULLISH' : lastClose < lastEma50 ? 'BEARISH' : 'NEUTRAL',
            close: lastClose,
            ema50: lastEma50
          };
        }
      }
    } catch {
      // Keep last known candles on transient network failure
    }
  }

  _runBacktest(symbol, candles, ema20Arr, ema50Arr, vwapArr, atrArr) {
    const c15 = this.candles15mByPair[symbol] || [];
    const e50_15 = c15.length >= 52 ? INDICATORS.calcEMA(c15.map((x) => x.close), 50) : [];

    let eq = BT_START_EQUITY;
    let peak = BT_START_EQUITY;
    let maxDdPct = 0;
    let pos = null;
    let cdUntil = 0;

    let maxWinStreak = 0;
    let maxLossStreak = 0;
    let curWinStreak = 0;
    let curLossStreak = 0;

    const trades = [];
    const markers = [];

    for (let i = 60; i < candles.length - 1; i++) {
      const b = candles[i];

      // 1. Manage open position on bar i
      if (pos) {
        let exitPrice = null;
        let outcome = null;
        if (pos.side === 'LONG') {
          if (b.low <= pos.sl) { exitPrice = pos.sl; outcome = 'SL'; }
          else if (b.high >= pos.tp) { exitPrice = pos.tp; outcome = 'TP'; }
        } else {
          if (b.high >= pos.sl) { exitPrice = pos.sl; outcome = 'SL'; }
          else if (b.low <= pos.tp) { exitPrice = pos.tp; outcome = 'TP'; }
        }

        if (exitPrice !== null) {
          const ret = pos.side === 'LONG'
            ? (exitPrice - pos.entryPrice) / pos.entryPrice
            : (pos.entryPrice - exitPrice) / pos.entryPrice;
          const pnlUsd = pos.qtyUsd * (ret - BT_FEE_RT);
          eq += pnlUsd;
          if (eq > peak) peak = eq;
          const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
          if (dd > maxDdPct) maxDdPct = dd;

          if (pnlUsd > 0) {
            curWinStreak++;
            curLossStreak = 0;
            if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
          } else {
            curLossStreak++;
            curWinStreak = 0;
            if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
            cdUntil = b.time + 30 * 60 * 1000; // 30-min post-SL cooldown
          }

          const tr = {
            entryIdx: pos.entryIdx,
            entryTime: pos.entryTime,
            entryPrice: pos.entryPrice,
            exitIdx: i,
            exitTime: b.time,
            exitPrice,
            side: pos.side,
            outcome,
            qtyUsd: pos.qtyUsd,
            pnlUsd,
            balanceAfter: eq
          };
          trades.push(tr);
          markers.push(tr);
          pos = null;
        }
        continue;
      }

      if (b.time < cdUntil) continue;

      const i15 = getLatestClosed15mIdx(c15, b.closeTime || (b.time + FIVE_MIN_MS));
      if (i15 < 52) continue;
      const htfBull = c15[i15].close > e50_15[i15];
      const htfBear = c15[i15].close < e50_15[i15];

      const ema20 = ema20Arr[i];
      const ema20Prev = ema20Arr[i - 1];
      const ema50 = ema50Arr[i];
      const vwap = vwapArr[i];
      const atr = atrArr[i];
      const prev = candles[i - 1];

      const bullTrend = b.close > vwap && ema20 > ema50 && ema20 > ema20Prev && htfBull;
      const bearTrend = b.close < vwap && ema20 < ema50 && ema20 < ema20Prev && htfBear;
      const bullPb = (b.low <= ema20 || b.low <= vwap) && b.close > ema50;
      const bearPb = (b.high >= ema20 || b.high >= vwap) && b.close < ema50;
      const bullTrig = b.close > b.open && b.close > ema20 && b.close > prev.high;
      const bearTrig = b.close < b.open && b.close < ema20 && b.close < prev.low;

      const isLong = bullTrend && bullPb && bullTrig;
      const isShort = bearTrend && bearPb && bearTrig;
      if (!isLong && !isShort) continue;

      const riskDist = atr * this.slAtrMult;
      const stopPct = b.close > 0 ? riskDist / b.close : 0;
      if (stopPct < 0.005 || stopPct > 0.025) continue;

      const nextBar = candles[i + 1];
      const entryPrice = nextBar.open;
      const qtyUsd = Math.round(this.riskUsd / stopPct);
      pos = {
        side: isLong ? 'LONG' : 'SHORT',
        entryIdx: i + 1,
        entryTime: nextBar.time,
        entryPrice,
        sl: isLong ? entryPrice - riskDist : entryPrice + riskDist,
        tp: isLong ? entryPrice + riskDist * this.tpRR : entryPrice - riskDist * this.tpRR,
        qtyUsd
      };
    }

    // If a position is still open at the end of history, show its entry marker on the chart too
    if (pos) {
      markers.push({
        entryIdx: pos.entryIdx,
        entryTime: pos.entryTime,
        entryPrice: pos.entryPrice,
        exitIdx: null,
        exitPrice: null,
        side: pos.side,
        outcome: 'OPEN',
        qtyUsd: pos.qtyUsd,
        pnlUsd: 0
      });
    }

    const wins = trades.filter((t) => t.pnlUsd > 0);
    const losses = trades.filter((t) => t.pnlUsd <= 0);
    const grossProfit = wins.reduce((s, t) => s + t.pnlUsd, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnlUsd, 0));
    const pf = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 99 : 0);
    const netUsd = eq - BT_START_EQUITY;
    const winRate = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
    const daysCovered = candles.length > 1
      ? (candles[candles.length - 1].time - candles[60].time) / 86400_000
      : 0;

    return {
      totalTrades: trades.length,
      wins: wins.length,
      losses: losses.length,
      winRate,
      pf,
      netUsd,
      roiPct: (netUsd / BT_START_EQUITY) * 100,
      maxDdPct,
      maxWinStreak,
      maxLossStreak,
      curStreakLabel: curWinStreak > 0 ? `${curWinStreak}W` : curLossStreak > 0 ? `${curLossStreak}L` : '--',
      daysCovered,
      barsCount: candles.length,
      trades: [...trades].reverse(), // Newest first for table
      markers
    };
  }

  _evaluatePair(symbol) {
    const candles = this.candlesByPair[symbol];
    if (!candles || candles.length < 60) return;

    const closes = candles.map((c) => c.close);
    const ema20Arr = INDICATORS.calcEMA(closes, 20);
    const ema50Arr = INDICATORS.calcEMA(closes, 50);
    const vwapArr = calcDailyVwap(candles);
    const atrArr = INDICATORS.calcATR(candles, 14);
    const rsiArr = INDICATORS.calcRSI(closes, 14);

    // Run full 7-day backtest & generate chart entry/exit markers
    this.backtestByPair[symbol] = this._runBacktest(symbol, candles, ema20Arr, ema50Arr, vwapArr, atrArr);

    // Evaluate latest confirmed closed 5m bar (index = length - 2)
    const i = candles.length - 2;
    const b = candles[i];
    const prev = candles[i - 1];
    const livePrice = candles[candles.length - 1].close;

    const ema20 = ema20Arr[i];
    const ema20Prev = ema20Arr[i - 1];
    const ema50 = ema50Arr[i];
    const vwap = vwapArr[i];
    const atr = atrArr[i] || livePrice * 0.0025;
    const rsi = rsiArr[i] || 50;

    const t15 = this.trend15mByPair[symbol] || { trend: 'NEUTRAL', close: livePrice, ema50: livePrice };
    const htfBull = t15.trend === 'BULLISH';
    const htfBear = t15.trend === 'BEARISH';

    const bullTrend = b.close > vwap && ema20 > ema50 && ema20 > ema20Prev && htfBull;
    const bearTrend = b.close < vwap && ema20 < ema50 && ema20 < ema20Prev && htfBear;
    const bullPullback = (b.low <= ema20 || b.low <= vwap) && b.close > ema50;
    const bearPullback = (b.high >= ema20 || b.high >= vwap) && b.close < ema50;
    const bullTrigger = b.close > b.open && b.close > ema20 && b.close > prev.high;
    const bearTrigger = b.close < b.open && b.close < ema20 && b.close < prev.low;

    const riskDist = atr * this.slAtrMult;
    const stopPct = b.close > 0 ? riskDist / b.close : 0;
    const stopBoundsOk = stopPct >= 0.005 && stopPct <= 0.025;

    const isLong = bullTrend && bullPullback && bullTrigger && stopBoundsOk;
    const isShort = bearTrend && bearPullback && bearTrigger && stopBoundsOk;
    const action = isLong ? 'LONG' : isShort ? 'SHORT' : 'WAIT';

    const dirSide = action !== 'WAIT' ? action : (htfBear ? 'SHORT' : 'LONG');
    const entry = livePrice;
    const sl = dirSide === 'SHORT' ? entry + riskDist : entry - riskDist;
    const tp = dirSide === 'SHORT' ? entry - riskDist * this.tpRR : entry + riskDist * this.tpRR;
    const qtyUsd = stopPct > 0 ? Math.round(this.riskUsd / stopPct) : 0;
    const rewardUsd = this.riskUsd * this.tpRR;

    const g1Pass = dirSide === 'LONG' ? htfBull : htfBear;
    const g2Pass = dirSide === 'LONG'
      ? (b.close > vwap && ema20 > ema50 && ema20 > ema20Prev)
      : (b.close < vwap && ema20 < ema50 && ema20 < ema20Prev);
    const g3Pass = dirSide === 'LONG' ? bullPullback : bearPullback;
    const g4Pass = dirSide === 'LONG' ? bullTrigger : bearTrigger;
    const g5Pass = stopBoundsOk;

    const gates = [
      {
        id: 'GATE 1',
        name: '15m 50 EMA Trend',
        vote: htfBull ? 'LONG' : htfBear ? 'SHORT' : 'WAIT',
        pass: g1Pass,
        reason: `15m ${t15.trend} • Close $${fmtPrice(t15.close, symbol)} vs EMA50 $${fmtPrice(t15.ema50, symbol)}`
      },
      {
        id: 'GATE 2',
        name: '5m VWAP + 20/50 EMA Trend',
        vote: g2Pass ? dirSide : 'WAIT',
        pass: g2Pass,
        reason: `Close $${fmtPrice(b.close, symbol)} vs VWAP $${fmtPrice(vwap, symbol)} • EMA20 ${ema20 > ema50 ? '>' : '<'} EMA50`
      },
      {
        id: 'GATE 3',
        name: '5m Pullback Touch (EMA20/VWAP)',
        vote: g3Pass ? dirSide : 'WAIT',
        pass: g3Pass,
        reason: dirSide === 'LONG'
          ? `Low $${fmtPrice(b.low, symbol)} touched EMA20/VWAP & held above EMA50`
          : `High $${fmtPrice(b.high, symbol)} touched EMA20/VWAP & held below EMA50`
      },
      {
        id: 'GATE 4',
        name: '5m Breakout Trigger Candle',
        vote: g4Pass ? dirSide : 'WAIT',
        pass: g4Pass,
        reason: dirSide === 'LONG'
          ? `Close $${fmtPrice(b.close, symbol)} (${b.close > b.open ? 'Green' : 'Red'}) vs Prev High $${fmtPrice(prev.high, symbol)}`
          : `Close $${fmtPrice(b.close, symbol)} (${b.close < b.open ? 'Red' : 'Green'}) vs Prev Low $${fmtPrice(prev.low, symbol)}`
      },
      {
        id: 'GATE 5',
        name: 'ATR Stop Bounds (0.50%–2.50%)',
        vote: g5Pass ? dirSide : 'WAIT',
        pass: g5Pass,
        reason: `${this.slAtrMult}x ATR Stop = ${(stopPct * 100).toFixed(2)}% (ATR $${fmtPrice(atr, symbol)})`
      }
    ];

    const gatesPassed = gates.filter((g) => g.pass).length;
    const firstBlocker = gates.find((g) => !g.pass)?.name || null;

    this.evalByPair[symbol] = {
      symbol,
      action,
      dirSide,
      gatesPassed,
      gates,
      firstBlocker,
      entry,
      sl,
      tp,
      riskDist,
      stopPct,
      qtyUsd,
      rewardUsd,
      atr,
      atrPct: b.close > 0 ? (atr / b.close) * 100 : 0,
      rsi,
      t15: t15.trend,
      series: { ema20: ema20Arr, ema50: ema50Arr, vwap: vwapArr, rsi: rsiArr }
    };

    if ((action === 'LONG' || action === 'SHORT') && this.lastLoggedBarByPair[symbol] !== b.time) {
      this.lastLoggedBarByPair[symbol] = b.time;
      this.signalLog.unshift({
        time: Date.now(),
        symbol,
        action,
        entry,
        sl,
        tp,
        stopPct,
        qtyUsd
      });
      if (this.signalLog.length > 30) this.signalLog.pop();
    }
  }

  _updateCountdown() {
    const el = document.getElementById('c5m-countdown');
    if (!el) return;
    const remMs = FIVE_MIN_MS - (Date.now() % FIVE_MIN_MS);
    const secs = Math.floor(remMs / 1000);
    const m = String(Math.floor(secs / 60)).padStart(2, '0');
    const s = String(secs % 60).padStart(2, '0');
    el.textContent = `${m}:${s}`;
  }

  renderAll() {
    this.renderHeaderAndScanner();
    this.renderBacktestSummary();
    this.renderChecklist();
    this.renderChart();
    this.renderSetupCard();
    this.renderBacktestTable();
    this.renderSignalLog();
  }

  renderBacktestSummary() {
    const bt = this.backtestByPair[this.activeSymbol];
    if (!bt) return;
    const set = (id, text, cls = null) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      if (cls !== null) {
        el.classList.remove('text-green', 'text-red', 'text-gold');
        if (cls) el.classList.add(cls);
      }
    };

    set('c5m-bt-winrate', `${bt.winRate.toFixed(1)}%`, bt.winRate >= 35 ? 'text-green' : 'text-gold');
    set('c5m-bt-wl', `${bt.wins}W / ${bt.losses}L (${bt.totalTrades} Trades)`);

    const pnlSign = bt.netUsd >= 0 ? '+' : '-';
    set(
      'c5m-bt-pnl',
      `${pnlSign}$${Math.abs(bt.netUsd).toFixed(2)} (${pnlSign}${Math.abs(bt.roiPct).toFixed(1)}%)`,
      bt.netUsd >= 0 ? 'text-green' : 'text-red'
    );
    set('c5m-bt-pf', `PF ${bt.pf.toFixed(2)} • $${BT_START_EQUITY} Base`);
    set('c5m-bt-dd', `-${bt.maxDdPct.toFixed(1)}%`, 'text-red');
    set('c5m-bt-streak', `${bt.maxWinStreak}W / ${bt.maxLossStreak}L`);
    set('c5m-bt-cur-streak', `Current streak: ${bt.curStreakLabel}`);
    set(
      'c5m-bt-window',
      `${this.activeSymbol} • ${bt.daysCovered.toFixed(1)}D (${bt.barsCount} bars)`,
      'text-gold'
    );
  }

  renderBacktestTable() {
    const bt = this.backtestByPair[this.activeSymbol];
    const body = document.getElementById('c5m-bt-trades-body');
    const countEl = document.getElementById('c5m-bt-count');
    const trades = bt?.trades || [];
    if (countEl) countEl.textContent = String(trades.length);
    if (!body) return;

    if (!trades.length) {
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">No closed backtest trades in this 7-day window for ${this.activeSymbol}.</td></tr>`;
      return;
    }

    body.innerHTML = trades
      .map((t) => {
        const pnlCls = t.pnlUsd >= 0 ? 'text-green' : 'text-red';
        const pnlStr = `${t.pnlUsd >= 0 ? '+' : '-'}$${Math.abs(t.pnlUsd).toFixed(2)}`;
        const outCls = t.outcome === 'TP' ? 'text-green' : 'text-red';
        return `
          <tr>
            <td>${fmtShortUtc(t.entryTime)}</td>
            <td><span class="side-pill ${t.side === 'LONG' ? 'long' : 'short'}">${t.side === 'LONG' ? 'BUY' : 'SELL'}</span></td>
            <td>$${fmtPrice(t.entryPrice, this.activeSymbol)} &rarr; $${fmtPrice(t.exitPrice, this.activeSymbol)}</td>
            <td class="${outCls}"><strong>${t.outcome === 'TP' ? '✓ TP' : '✕ SL'}</strong></td>
            <td>$${t.qtyUsd}</td>
            <td class="${pnlCls}"><strong>${pnlStr}</strong></td>
            <td>$${t.balanceAfter.toFixed(2)}</td>
          </tr>
        `;
      })
      .join('');
  }

  renderHeaderAndScanner() {
    const ev = this.evalByPair[this.activeSymbol];
    const set = (id, text, cls = null) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      if (cls !== null) {
        el.classList.remove('text-green', 'text-red', 'text-gold');
        if (cls) el.classList.add(cls);
      }
    };

    if (ev) {
      set('c5m-active-pair-label', this.activeSymbol);
      set('c5m-price-live', `$${fmtPrice(ev.entry, this.activeSymbol)}`);
      set(
        'c5m-15m-trend',
        ev.t15,
        ev.t15 === 'BULLISH' ? 'text-green' : ev.t15 === 'BEARISH' ? 'text-red' : 'text-gold'
      );
      set('c5m-atr-readout', `${ev.atrPct.toFixed(2)}% ($${fmtPrice(ev.atr, this.activeSymbol)})`);
      set('c5m-rsi-readout', ev.rsi.toFixed(1));
      set(
        'c5m-stop-readout',
        `${(ev.stopPct * 100).toFixed(2)}%`,
        ev.stopPct >= 0.005 && ev.stopPct <= 0.025 ? 'text-green' : 'text-gold'
      );
    }

    for (const sym of C5M_PAIRS) {
      const pEv = this.evalByPair[sym];
      const badge = document.getElementById(`c5m-pill-${sym}`);
      if (!badge || !pEv) continue;
      badge.textContent = pEv.action === 'WAIT' ? `${pEv.gatesPassed}/5` : pEv.action;
      badge.className = `c5m-mini-badge ${pEv.action.toLowerCase()}`;
    }
  }

  renderChecklist() {
    const ev = this.evalByPair[this.activeSymbol];
    const badge = document.getElementById('c5m-signal-badge');
    const alignEl = document.getElementById('c5m-gates-summary');
    const listEl = document.getElementById('c5m-gates-list');
    if (!ev) return;

    if (badge) {
      badge.textContent = `${ev.action} • ${ev.gatesPassed}/5 GATES`;
      badge.className = `xau-signal-pill ${ev.action === 'LONG' ? 'buy' : ev.action === 'SHORT' ? 'sell' : 'wait'}`;
    }
    if (alignEl) {
      alignEl.textContent = `${ev.gatesPassed}/5 Passed`;
      alignEl.classList.remove('text-green', 'text-red', 'text-gold');
      alignEl.classList.add(ev.gatesPassed === 5 ? 'text-green' : 'text-gold');
    }
    if (!listEl) return;

    listEl.innerHTML = ev.gates
      .map((g) => {
        const cls = g.pass ? (g.vote === 'SHORT' ? 'bear' : 'bull') : 'neut';
        const pill = g.pass ? g.vote : 'WAIT';
        return `
          <div class="agent-card">
            <div class="agent-card-top">
              <span class="agent-id">${g.id}</span>
              <span class="agent-name">${g.name}</span>
              <span class="agent-vote ${cls}">${pill}</span>
            </div>
            <div class="agent-reason">${g.reason}</div>
          </div>
        `;
      })
      .join('');
  }

  renderChart() {
    const candles = this.candlesByPair[this.activeSymbol];
    const ev = this.evalByPair[this.activeSymbol];
    const bt = this.backtestByPair[this.activeSymbol];
    if (!this.chart || !candles || !candles.length || !ev) return;

    const proposedSetup = (ev.action === 'LONG' || ev.action === 'SHORT')
      ? {
          side: ev.action,
          entryPrice: ev.entry,
          tpPrice: ev.tp,
          slPrice: ev.sl,
          sizeUsdt: ev.qtyUsd,
          marginUsdt: ev.qtyUsd / 10,
          leverage: 10,
          label: `5M SIGNAL ${ev.action} ($${ev.qtyUsd})`
        }
      : null;

    this.chart.resize();
    this.chart.setData(
      candles,
      {
        ema9: [],
        ema21: ev.series.ema20,
        ema50: ev.series.ema50,
        vwap: ev.series.vwap,
        bbUpper: [],
        bbLower: [],
        rsi: ev.series.rsi
      },
      {
        symbol: `${this.activeSymbol} 5M`,
        pricePrecision: PAIR_DECIMALS[this.activeSymbol] ?? 2,
        proposedSetup,
        activePosition: null,
        tradeMarkers: bt?.markers || []
      }
    );
  }

  renderSetupCard() {
    const ev = this.evalByPair[this.activeSymbol];
    if (!ev) return;
    const set = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    const banner = document.getElementById('c5m-verdict-banner');
    if (banner) {
      const cls = ev.action === 'LONG' ? 'buy' : ev.action === 'SHORT' ? 'sell' : 'wait';
      banner.className = `xau-verdict-banner ${cls}`;
      banner.textContent = ev.action === 'WAIT'
        ? `WAIT (${ev.gatesPassed}/5 Gates) • Blocked: ${ev.firstBlocker || 'Scanning'}`
        : `5M ${ev.action} SIGNAL ${this.activeSymbol} • 5/5 Gates Passed`;
    }

    set('c5m-sug-entry', `$${fmtPrice(ev.entry, this.activeSymbol)}`);
    set('c5m-sug-sl', `$${fmtPrice(ev.sl, this.activeSymbol)}`);
    set('c5m-sug-sl-pct', `-${(ev.stopPct * 100).toFixed(2)}% (-$${this.riskUsd.toFixed(2)} risk)`);
    set('c5m-sug-tp', `$${fmtPrice(ev.tp, this.activeSymbol)}`);
    set('c5m-sug-tp-pct', `+${(ev.stopPct * this.tpRR * 100).toFixed(2)}% (+$${ev.rewardUsd.toFixed(2)})`);
    set('c5m-sug-qty', `$${ev.qtyUsd.toLocaleString('en-US')} USD`);
    set('c5m-sug-rr', `1 : ${this.tpRR.toFixed(1)}`);
  }

  renderSignalLog() {
    const body = document.getElementById('c5m-signal-log-body');
    const countEl = document.getElementById('c5m-signal-count');
    if (countEl) countEl.textContent = String(this.signalLog.length);
    if (!body) return;

    if (!this.signalLog.length) {
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">Scanning BTC, ETH, SOL, BNB, XRP every 45s — confirmed 5/5 VWAP+EMA pullback signals appear here (Signal-Only, zero auto-trades).</td></tr>`;
      return;
    }

    body.innerHTML = this.signalLog
      .map((item) => {
        const ts = new Date(item.time).toISOString().slice(11, 19);
        return `
          <tr>
            <td>${ts} UTC</td>
            <td><strong>${item.symbol}</strong></td>
            <td><span class="side-pill ${item.action === 'LONG' ? 'long' : 'short'}">${item.action}</span></td>
            <td>$${fmtPrice(item.entry, item.symbol)}</td>
            <td class="text-red">$${fmtPrice(item.sl, item.symbol)}</td>
            <td class="text-green">$${fmtPrice(item.tp, item.symbol)}</td>
            <td>$${item.qtyUsd}</td>
          </tr>
        `;
      })
      .join('');
  }
}
