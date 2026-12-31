/**
 * @fileoverview BTCUSD 5M Inverse Perp (25x, $50 Capital) Signal-Only Scalp Terminal + Live 7D Backtest
 * - 100% BTC-only, Signal-Only (no auto-trades, no broker orders)
 * - Upgraded 5m VWAP + 20/50 EMA Pullback Strategy:
 *   * 15m EMA50 non-repainting trend alignment
 *   * 5m Session VWAP (00:00 UTC reset) + 20/50 EMA trend + pullback touch + breakout candle
 *   * 2.5x ATR(14) Stop-Loss (0.50% - 2.50% bounds) + 2.5R Take-Profit + 30m post-SL cooldown
 * - Bybit Inverse Perpetual Position Sizer ($50 Capital, 25x Leverage, Qty in USD contracts,
 *   Margin in USD/BTC, Est. Isolated Liq Price, and live 7-day backtest with chart BUY/SELL/TP/SL markers).
 */

import { INDICATORS } from './market-feed.js?v=24';
import { CandlestickChart } from './chart-renderer.js?v=14';

const SYMBOL = 'BTCUSDT';
const DISPLAY_SYMBOL = 'BTCUSD';
const C5M_PREFS_KEY = 'SWARM_BTC_5M_INVERSE_PREFS_V2';
const FIVE_MIN_MS = 5 * 60 * 1000;
const BT_FEE_RT = 0.00075; // Bybit Inverse Maker entry (0.02%) + Taker SL/TP (0.055%)
const INVERSE_MMR = 0.005; // 0.5% maintenance margin rate for Bybit BTCUSD Inverse Perp
const MIN_15M_ADX = 25;    // 15m ADX(14) >= 25 trend-strength filter (blocks sideways chop)

function calcADX(candles, period = 14) {
  const out = new Array(candles.length).fill(0);
  if (candles.length < period * 2) return out;
  let smTR = 0;
  let smPlus = 0;
  let smMinus = 0;
  const dx = [];
  for (let i = 1; i < candles.length; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const dn = candles[i - 1].low - candles[i].low;
    const plusDM = (up > dn && up > 0) ? up : 0;
    const minusDM = (dn > up && dn > 0) ? dn : 0;
    const tr = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close)
    );
    if (i <= period) {
      smTR += tr;
      smPlus += plusDM;
      smMinus += minusDM;
    } else {
      smTR = smTR - smTR / period + tr;
      smPlus = smPlus - smPlus / period + plusDM;
      smMinus = smMinus - smMinus / period + minusDM;
    }
    if (i >= period) {
      const pDI = smTR > 0 ? (100 * smPlus) / smTR : 0;
      const mDI = smTR > 0 ? (100 * smMinus) / smTR : 0;
      const d = (pDI + mDI) > 0 ? (100 * Math.abs(pDI - mDI)) / (pDI + mDI) : 0;
      dx.push(d);
      if (dx.length === period) {
        out[i] = dx.reduce((a, b) => a + b, 0) / period;
      } else if (dx.length > period) {
        out[i] = (out[i - 1] * (period - 1) + d) / period;
      }
    }
  }
  return out;
}

function fmtPrice(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n.toFixed(1) : '--';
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

/**
 * Approximate isolated liquidation price for Bybit BTCUSD Inverse Perpetual.
 */
function calcInverseLiqPrice(entry, leverage, side) {
  if (!(entry > 0) || !(leverage >= 1)) return 0;
  if (side === 'SHORT') {
    const denom = leverage - 1 + INVERSE_MMR * leverage;
    return denom > 0 ? (entry * leverage) / denom : entry * 2;
  }
  const denom = leverage + 1 - INVERSE_MMR * leverage;
  return denom > 0 ? (entry * leverage) / denom : 0;
}

export class Crypto5mTerminal {
  constructor({ showToast }) {
    this.showToast = showToast || (() => {});
    this.chart = null;
    this.initialized = false;
    this.activeBlotterTab = 'backtest';
    this.candles = [];
    this.candles15m = [];
    this.trend15m = { trend: 'NEUTRAL', close: 0, ema50: 0 };
    this.evalState = null;
    this.backtest = null;
    this.signalLog = [];
    this.lastLoggedBarTime = 0;
    this.refreshTimer = null;
    this.countdownTimer = null;

    const prefs = this._loadPrefs();
    this.capitalUsd = prefs.capitalUsd;
    this.leverage = prefs.leverage;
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
          capitalUsd: Number(p.capitalUsd) >= 5 ? Number(p.capitalUsd) : 50.0,
          leverage: Number(p.leverage) >= 1 ? Number(p.leverage) : 25,
          riskUsd: Number(p.riskUsd) >= 0.1 ? Number(p.riskUsd) : 1.0,
          slAtrMult: Number(p.slAtrMult) >= 0.5 ? Number(p.slAtrMult) : 2.5,
          tpRR: Number(p.tpRR) >= 1.0 ? Number(p.tpRR) : 2.5
        };
      }
    } catch {
      // Ignore storage errors
    }
    return { capitalUsd: 50.0, leverage: 25, riskUsd: 1.0, slAtrMult: 2.5, tpRR: 2.5 };
  }

  _savePrefs() {
    try {
      localStorage.setItem(
        C5M_PREFS_KEY,
        JSON.stringify({
          capitalUsd: this.capitalUsd,
          leverage: this.leverage,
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
    await this.refreshData();

    // Refresh BTC 5m & 15m data every 30s when visible
    this.refreshTimer = setInterval(() => {
      const ws = document.getElementById('crypto5m-workspace');
      if (ws && !ws.classList.contains('hidden')) {
        this.refreshData();
      }
    }, 30000);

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
    setVal('c5m-input-capital', this.capitalUsd.toFixed(2));
    setVal('c5m-input-leverage', this.leverage);
    setVal('c5m-input-risk', this.riskUsd.toFixed(2));
    setVal('c5m-input-sl-atr', this.slAtrMult);
    setVal('c5m-input-tp-rr', this.tpRR);
  }

  _bindEvents() {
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
          this._evaluate();
          this.renderAll();
        }
      });
    };

    bindNum('c5m-input-capital', 5, 1000000, (v) => { this.capitalUsd = v; });
    bindNum('c5m-input-leverage', 1, 100, (v) => { this.leverage = Math.round(v); });
    bindNum('c5m-input-risk', 0.1, 10000, (v) => { this.riskUsd = v; });
    bindNum('c5m-input-sl-atr', 0.8, 6.0, (v) => { this.slAtrMult = v; });
    bindNum('c5m-input-tp-rr', 1.0, 6.0, (v) => { this.tpRR = v; });

    const btnScan = document.getElementById('c5m-btn-scan');
    if (btnScan) {
      btnScan.addEventListener('click', async () => {
        await this.refreshData();
        const ev = this.evalState;
        if (ev) {
          this.showToast(`BTCUSD 5M Inverse Scan • ${ev.action} (${ev.gatesPassed}/6 gates) @ $${fmtPrice(ev.entry)}`, 'info');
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
        const ev = this.evalState;
        if (!ev) return;
        const summary = [
          `${DISPLAY_SYMBOL} Inverse Perp (${this.leverage}x | $${this.capitalUsd.toFixed(0)} Cap) | ${ev.action} (${ev.gatesPassed}/6)`,
          `Entry (Maker): $${fmtPrice(ev.entry)}`,
          `SL: $${fmtPrice(ev.sl)} (-${(ev.stopPct * 100).toFixed(2)}%)`,
          `TP (${this.tpRR}R): $${fmtPrice(ev.tp)} (+${(ev.stopPct * this.tpRR * 100).toFixed(2)}%)`,
          `Inverse Qty: ${ev.qtyUsd} USD | Margin: $${ev.marginUsd.toFixed(2)} (${ev.marginBtc.toFixed(6)} BTC) | Liq: ~$${fmtPrice(ev.liqPrice)}`
        ].join('\n');
        navigator.clipboard?.writeText(summary).catch(() => {});
        this.showToast('Copied BTCUSD 5M Inverse setup to clipboard', 'success');
      });
    }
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

  async _fetchKlinesBatch(interval, stepMs, batches) {
    const nowMs = Date.now();
    const urls = [];
    for (let b = 0; b < batches; b++) {
      const endTime = nowMs - b * 1000 * stepMs;
      const qs = b === 0
        ? `symbol=${SYMBOL}&interval=${interval}&limit=1000`
        : `symbol=${SYMBOL}&interval=${interval}&endTime=${endTime - 1}&limit=1000`;
      urls.push(`https://data-api.binance.vision/api/v3/klines?${qs}`);
    }
    const responses = await Promise.all(urls.map((u) => fetch(u).then((r) => (r.ok ? r.json() : [])).catch(() => [])));
    return responses.flat();
  }

  async refreshData() {
    try {
      const FIFTEEN_MIN_MS = 15 * 60 * 1000;
      const needFullHistory = this.candles.length < 8500 || this.candles15m.length < 3000;

      let raw5 = [];
      let raw15 = [];
      if (needFullHistory) {
        // Fetch 9,000 BTC 5m bars (~31.2 days) + 4,000 15m bars (~41.6 days for 15m EMA50 warmup)
        [raw5, raw15] = await Promise.all([
          this._fetchKlinesBatch('5m', FIVE_MIN_MS, 9),
          this._fetchKlinesBatch('15m', FIFTEEN_MIN_MS, 4)
        ]);
      } else {
        // Incremental 30s update: only fetch the latest 200 5m + 100 15m bars and merge
        const [r5, r15] = await Promise.all([
          fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${SYMBOL}&interval=5m&limit=200`),
          fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${SYMBOL}&interval=15m&limit=100`)
        ]);
        raw5 = r5.ok ? await r5.json() : [];
        raw15 = r15.ok ? await r15.json() : [];
      }

      if (Array.isArray(raw5) && raw5.length) {
        const byTime5 = new Map();
        if (!needFullHistory) {
          for (const c of this.candles) byTime5.set(c.time, c);
        }
        for (const k of raw5) {
          if (!Array.isArray(k) || k.length < 7) continue;
          byTime5.set(Number(k[0]), {
            time: Number(k[0]),
            open: Number(k[1]),
            high: Number(k[2]),
            low: Number(k[3]),
            close: Number(k[4]),
            volume: Number(k[5]),
            closeTime: Number(k[6])
          });
        }
        let merged5 = [...byTime5.values()].sort((a, b) => a.time - b.time);
        if (merged5.length > 9000) merged5 = merged5.slice(-9000);
        if (merged5.length >= 60) {
          merged5.forEach((c, idx) => { c.isClosed = idx < merged5.length - 1; });
          this.candles = merged5;
        }
      }

      if (Array.isArray(raw15) && raw15.length) {
        const byTime15 = new Map();
        if (!needFullHistory) {
          for (const c of this.candles15m) byTime15.set(c.time, c);
        }
        for (const k of raw15) {
          if (!Array.isArray(k) || k.length < 7) continue;
          byTime15.set(Number(k[0]), {
            time: Number(k[0]),
            high: Number(k[2]),
            low: Number(k[3]),
            close: Number(k[4]),
            closeTime: Number(k[6])
          });
        }
        let merged15 = [...byTime15.values()].sort((a, b) => a.time - b.time);
        if (merged15.length > 4000) merged15 = merged15.slice(-4000);
        if (merged15.length >= 52) {
          this.candles15m = merged15;
          const closed15 = this.candles15m.slice(0, -1);
          const closes15 = closed15.map((k) => k.close);
          const ema50Arr = INDICATORS.calcEMA(closes15, 50);
          const adx15Arr = calcADX(closed15, 14);
          const lastClose = closes15[closes15.length - 1];
          const lastEma50 = ema50Arr[ema50Arr.length - 1];
          const lastAdx15 = adx15Arr[adx15Arr.length - 1] || 0;
          this.trend15m = {
            trend: lastClose > lastEma50 ? 'BULLISH' : lastClose < lastEma50 ? 'BEARISH' : 'NEUTRAL',
            close: lastClose,
            ema50: lastEma50,
            adx: lastAdx15
          };
        }
      }
    } catch {
      // Keep last known candles on transient network failure
    }

    this._evaluate();
    this.renderAll();
  }

  _runBacktest(candles, ema20Arr, ema50Arr, vwapArr, atrArr) {
    const c15 = this.candles15m || [];
    const e50_15 = c15.length >= 52 ? INDICATORS.calcEMA(c15.map((x) => x.close), 50) : [];
    const adx15 = c15.length >= 52 ? calcADX(c15, 14) : [];

    const startEq = this.capitalUsd;
    let eq = startEq;
    let peak = startEq;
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
          // Bybit Inverse Perp PnL in USD: qtyUsd * ((exit - entry) / entry) for LONG
          const ret = pos.side === 'LONG'
            ? (exitPrice - pos.entryPrice) / pos.entryPrice
            : (pos.entryPrice - exitPrice) / pos.entryPrice;
          const pnlUsd = pos.qtyUsd * (ret - BT_FEE_RT);
          eq = Math.max(0, eq + pnlUsd);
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
            cdUntil = b.time + 30 * 60 * 1000;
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

      if (b.time < cdUntil || eq <= 1) continue;

      const i15 = getLatestClosed15mIdx(c15, b.closeTime || (b.time + FIVE_MIN_MS));
      if (i15 < 52) continue;
      if ((adx15[i15] || 0) < MIN_15M_ADX) continue;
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
      const maxNotional = Math.floor(eq * this.leverage * 0.95);
      const qtyUsd = Math.max(1, Math.min(maxNotional, Math.round(this.riskUsd / stopPct)));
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

    let openTrade = null;
    if (pos) {
      const liveClose = candles[candles.length - 1]?.close || pos.entryPrice;
      const ret = pos.side === 'LONG'
        ? (liveClose - pos.entryPrice) / pos.entryPrice
        : (pos.entryPrice - liveClose) / pos.entryPrice;
      const marginUsdt = pos.qtyUsd / this.leverage;
      const pnlUsdt = pos.qtyUsd * ret;
      const roePct = marginUsdt > 0 ? (pnlUsdt / marginUsdt) * 100 : 0;
      openTrade = {
        side: pos.side,
        entryPrice: pos.entryPrice,
        tpPrice: pos.tp,
        slPrice: pos.sl,
        sizeUsdt: pos.qtyUsd,
        marginUsdt,
        leverage: this.leverage,
        pnlUsdt,
        roePct
      };
      markers.push({
        entryIdx: pos.entryIdx,
        entryTime: pos.entryTime,
        entryPrice: pos.entryPrice,
        exitIdx: null,
        exitPrice: null,
        side: pos.side,
        outcome: 'OPEN',
        qtyUsd: pos.qtyUsd,
        pnlUsd: pnlUsdt
      });
    }

    const wins = trades.filter((t) => t.pnlUsd > 0);
    const losses = trades.filter((t) => t.pnlUsd <= 0);
    const grossProfit = wins.reduce((s, t) => s + t.pnlUsd, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnlUsd, 0));
    const pf = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 99 : 0);
    const netUsd = eq - startEq;
    const winRate = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
    const daysCovered = candles.length > 61
      ? (candles[candles.length - 1].time - candles[60].time) / 86400_000
      : 0;

    return {
      totalTrades: trades.length,
      wins: wins.length,
      losses: losses.length,
      winRate,
      pf,
      netUsd,
      roiPct: startEq > 0 ? (netUsd / startEq) * 100 : 0,
      maxDdPct,
      maxWinStreak,
      maxLossStreak,
      curStreakLabel: curWinStreak > 0 ? `${curWinStreak}W` : curLossStreak > 0 ? `${curLossStreak}L` : '--',
      daysCovered,
      barsCount: candles.length,
      trades: [...trades].reverse(),
      markers,
      openTrade
    };
  }

  _evaluate() {
    const candles = this.candles;
    if (!candles || candles.length < 60) return;

    const closes = candles.map((c) => c.close);
    const ema20Arr = INDICATORS.calcEMA(closes, 20);
    const ema50Arr = INDICATORS.calcEMA(closes, 50);
    const vwapArr = calcDailyVwap(candles);
    const atrArr = INDICATORS.calcATR(candles, 14);
    const rsiArr = INDICATORS.calcRSI(closes, 14);

    this.backtest = this._runBacktest(candles, ema20Arr, ema50Arr, vwapArr, atrArr);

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

    const t15 = this.trend15m || { trend: 'NEUTRAL', close: livePrice, ema50: livePrice, adx: 0 };
    const adx15Val = Number(t15.adx) || 0;
    const adxOk = adx15Val >= MIN_15M_ADX;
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

    const isLong = adxOk && bullTrend && bullPullback && bullTrigger && stopBoundsOk;
    const isShort = adxOk && bearTrend && bearPullback && bearTrigger && stopBoundsOk;
    const action = isLong ? 'LONG' : isShort ? 'SHORT' : 'WAIT';

    const dirSide = action !== 'WAIT' ? action : (htfBear ? 'SHORT' : 'LONG');
    const entry = livePrice;
    const sl = dirSide === 'SHORT' ? entry + riskDist : entry - riskDist;
    const tp = dirSide === 'SHORT' ? entry - riskDist * this.tpRR : entry + riskDist * this.tpRR;

    // Bybit Inverse Perp 25x sizing ($50 capital cap)
    const maxBuyingPower = Math.floor(this.capitalUsd * this.leverage * 0.95);
    const rawQtyUsd = stopPct > 0 ? Math.round(this.riskUsd / stopPct) : 0;
    const qtyUsd = Math.max(1, Math.min(maxBuyingPower, rawQtyUsd));
    const actualRiskUsd = qtyUsd * stopPct;
    const rewardUsd = actualRiskUsd * this.tpRR;
    const marginUsd = qtyUsd / this.leverage;
    const marginBtc = entry > 0 ? marginUsd / entry : 0;
    const capitalBtc = entry > 0 ? this.capitalUsd / entry : 0;
    const liqPrice = calcInverseLiqPrice(entry, this.leverage, dirSide);
    const liqSafe = dirSide === 'LONG' ? sl > liqPrice : sl < liqPrice;

    const g1Pass = dirSide === 'LONG' ? htfBull : htfBear;
    const g2Pass = adxOk;
    const g3Pass = dirSide === 'LONG'
      ? (b.close > vwap && ema20 > ema50 && ema20 > ema20Prev)
      : (b.close < vwap && ema20 < ema50 && ema20 < ema20Prev);
    const g4Pass = dirSide === 'LONG' ? bullPullback : bearPullback;
    const g5Pass = dirSide === 'LONG' ? bullTrigger : bearTrigger;
    const g6Pass = stopBoundsOk;

    const gates = [
      {
        id: 'GATE 1',
        name: '15m 50 EMA Trend',
        vote: htfBull ? 'LONG' : htfBear ? 'SHORT' : 'WAIT',
        pass: g1Pass,
        reason: `15m ${t15.trend} • Close $${fmtPrice(t15.close)} vs EMA50 $${fmtPrice(t15.ema50)}`
      },
      {
        id: 'GATE 2',
        name: `15m ADX(14) >= ${MIN_15M_ADX}`,
        vote: g2Pass ? dirSide : 'WAIT',
        pass: g2Pass,
        reason: g2Pass
          ? `Trending regime: 15m ADX = ${adx15Val.toFixed(1)} (>= ${MIN_15M_ADX})`
          : `Chop filter active: 15m ADX = ${adx15Val.toFixed(1)} (< ${MIN_15M_ADX})`
      },
      {
        id: 'GATE 3',
        name: '5m VWAP + 20/50 EMA Trend',
        vote: g3Pass ? dirSide : 'WAIT',
        pass: g3Pass,
        reason: `Close $${fmtPrice(b.close)} vs VWAP $${fmtPrice(vwap)} • EMA20 ${ema20 > ema50 ? '>' : '<'} EMA50`
      },
      {
        id: 'GATE 4',
        name: '5m Pullback Touch (EMA20/VWAP)',
        vote: g4Pass ? dirSide : 'WAIT',
        pass: g4Pass,
        reason: dirSide === 'LONG'
          ? `Low $${fmtPrice(b.low)} touched EMA20/VWAP & held above EMA50`
          : `High $${fmtPrice(b.high)} touched EMA20/VWAP & held below EMA50`
      },
      {
        id: 'GATE 5',
        name: '5m Breakout Trigger Candle',
        vote: g5Pass ? dirSide : 'WAIT',
        pass: g5Pass,
        reason: dirSide === 'LONG'
          ? `Close $${fmtPrice(b.close)} (${b.close > b.open ? 'Green' : 'Red'}) vs Prev High $${fmtPrice(prev.high)}`
          : `Close $${fmtPrice(b.close)} (${b.close < b.open ? 'Red' : 'Green'}) vs Prev Low $${fmtPrice(prev.low)}`
      },
      {
        id: 'GATE 6',
        name: 'ATR Stop Bounds (0.50%–2.50%)',
        vote: g6Pass ? dirSide : 'WAIT',
        pass: g6Pass,
        reason: `${this.slAtrMult}x ATR Stop = ${(stopPct * 100).toFixed(2)}% (ATR $${fmtPrice(atr)}) • Liq ${liqSafe ? 'SAFE' : 'WARN'}`
      }
    ];

    const gatesPassed = gates.filter((g) => g.pass).length;
    const firstBlocker = gates.find((g) => !g.pass)?.name || null;

    this.evalState = {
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
      maxBuyingPower,
      actualRiskUsd,
      rewardUsd,
      marginUsd,
      marginBtc,
      capitalBtc,
      liqPrice,
      liqSafe,
      atr,
      atrPct: b.close > 0 ? (atr / b.close) * 100 : 0,
      rsi,
      adx15: adx15Val,
      t15: t15.trend,
      series: { ema20: ema20Arr, ema50: ema50Arr, vwap: vwapArr, rsi: rsiArr }
    };

    if ((action === 'LONG' || action === 'SHORT') && this.lastLoggedBarTime !== b.time) {
      this.lastLoggedBarTime = b.time;
      this.signalLog.unshift({
        time: Date.now(),
        action,
        entry,
        sl,
        tp,
        qtyUsd,
        marginUsd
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
    this.renderHeader();
    this.renderBacktestSummary();
    this.renderChecklist();
    this.renderChart();
    this.renderSetupCard();
    this.renderBacktestTable();
    this.renderSignalLog();
  }

  renderHeader() {
    const ev = this.evalState;
    if (!ev) return;
    const set = (id, text, cls = null) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      if (cls !== null) {
        el.classList.remove('text-green', 'text-red', 'text-gold');
        if (cls) el.classList.add(cls);
      }
    };

    set('c5m-price-live', `$${fmtPrice(ev.entry)}`);
    set(
      'c5m-15m-trend',
      ev.t15,
      ev.t15 === 'BULLISH' ? 'text-green' : ev.t15 === 'BEARISH' ? 'text-red' : 'text-gold'
    );
    set('c5m-cap-chip', `$${this.capitalUsd.toFixed(0)} (${ev.capitalBtc.toFixed(5)} BTC) • ${this.leverage}x Inverse`);
    set('c5m-atr-readout', `${ev.atrPct.toFixed(2)}% ($${fmtPrice(ev.atr)})`);
    set(
      'c5m-rsi-readout',
      ev.adx15.toFixed(1),
      ev.adx15 >= MIN_15M_ADX ? 'text-green' : 'text-gold'
    );
    set(
      'c5m-stop-readout',
      `${(ev.stopPct * 100).toFixed(2)}%`,
      ev.stopPct >= 0.005 && ev.stopPct <= 0.025 ? 'text-green' : 'text-gold'
    );
  }

  renderBacktestSummary() {
    const bt = this.backtest;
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
    set('c5m-bt-pf', `PF ${bt.pf.toFixed(2)} • $${this.capitalUsd.toFixed(0)} @ ${this.leverage}x`);
    set('c5m-bt-dd', `-${bt.maxDdPct.toFixed(1)}%`, 'text-red');
    set('c5m-bt-streak', `${bt.maxWinStreak}W / ${bt.maxLossStreak}L`);
    set('c5m-bt-cur-streak', `Current streak: ${bt.curStreakLabel}`);
    set(
      'c5m-bt-window',
      `${DISPLAY_SYMBOL} • ${bt.daysCovered.toFixed(1)}D (${bt.barsCount} bars)`,
      'text-gold'
    );
  }

  renderBacktestTable() {
    const body = document.getElementById('c5m-bt-trades-body');
    const countEl = document.getElementById('c5m-bt-count');
    const trades = this.backtest?.trades || [];
    if (countEl) countEl.textContent = String(trades.length);
    if (!body) return;

    if (!trades.length) {
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">No closed BTCUSD backtest trades in this 30-day window.</td></tr>`;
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
            <td>$${fmtPrice(t.entryPrice)} &rarr; $${fmtPrice(t.exitPrice)}</td>
            <td class="${outCls}"><strong>${t.outcome === 'TP' ? '✓ TP' : '✕ SL'}</strong></td>
            <td>$${t.qtyUsd}</td>
            <td class="${pnlCls}"><strong>${pnlStr}</strong></td>
            <td>$${t.balanceAfter.toFixed(2)}</td>
          </tr>
        `;
      })
      .join('');
  }

  renderChecklist() {
    const ev = this.evalState;
    const badge = document.getElementById('c5m-signal-badge');
    const alignEl = document.getElementById('c5m-gates-summary');
    const listEl = document.getElementById('c5m-gates-list');
    if (!ev) return;

    if (badge) {
      badge.textContent = `${ev.action} • ${ev.gatesPassed}/6 GATES`;
      badge.className = `xau-signal-pill ${ev.action === 'LONG' ? 'buy' : ev.action === 'SHORT' ? 'sell' : 'wait'}`;
    }
    if (alignEl) {
      alignEl.textContent = `${ev.gatesPassed}/6 Passed`;
      alignEl.classList.remove('text-green', 'text-red', 'text-gold');
      alignEl.classList.add(ev.gatesPassed === 6 ? 'text-green' : 'text-gold');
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
    const ev = this.evalState;
    if (!this.chart || !this.candles.length || !ev) return;

    const activePosition = this.backtest?.openTrade || null;
    const isConfirmed = ev.action === 'LONG' || ev.action === 'SHORT';
    const proposedSetup = !activePosition && ev.entry > 0
      ? {
          side: ev.dirSide,
          entryPrice: ev.entry,
          tpPrice: ev.tp,
          slPrice: ev.sl,
          sizeUsdt: ev.qtyUsd,
          marginUsdt: ev.marginUsd,
          leverage: this.leverage,
          label: isConfirmed
            ? `BTC 5M ${ev.action} ($${ev.qtyUsd} @ ${this.leverage}x)`
            : `PREDICTION ${ev.dirSide} ($${ev.qtyUsd} @ ${this.leverage}x)`
        }
      : null;

    this.chart.resize();
    this.chart.setData(
      this.candles,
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
        symbol: `${DISPLAY_SYMBOL} INVERSE 5M`,
        pricePrecision: 1,
        proposedSetup,
        activePosition,
        tradeMarkers: this.backtest?.markers || []
      }
    );
  }

  renderSetupCard() {
    const ev = this.evalState;
    if (!ev) return;
    const set = (id, text, cls = null) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      if (cls !== null) {
        el.classList.remove('text-green', 'text-red', 'text-gold');
        if (cls) el.classList.add(cls);
      }
    };

    const banner = document.getElementById('c5m-verdict-banner');
    if (banner) {
      const cls = ev.action === 'LONG' ? 'buy' : ev.action === 'SHORT' ? 'sell' : 'wait';
      banner.className = `xau-verdict-banner ${cls}`;
      banner.textContent = ev.action === 'WAIT'
        ? `WAIT (${ev.gatesPassed}/6 Gates) • Blocked: ${ev.firstBlocker || 'Scanning'}`
        : `BTCUSD 5M ${ev.action} • 6/6 Gates Passed (${this.leverage}x Inverse)`;
    }

    set('c5m-sug-entry', `$${fmtPrice(ev.entry)}`);
    set('c5m-sug-sl', `$${fmtPrice(ev.sl)}`);
    set('c5m-sug-sl-pct', `-${(ev.stopPct * 100).toFixed(2)}% (-$${ev.actualRiskUsd.toFixed(2)} risk)`);
    set('c5m-sug-tp', `$${fmtPrice(ev.tp)}`);
    set('c5m-sug-tp-pct', `+${(ev.stopPct * this.tpRR * 100).toFixed(2)}% (+$${ev.rewardUsd.toFixed(2)})`);
    set('c5m-sug-qty', `${ev.qtyUsd.toLocaleString('en-US')} USD (Max $${ev.maxBuyingPower})`);
    set('c5m-sug-margin', `$${ev.marginUsd.toFixed(2)} (${ev.marginBtc.toFixed(6)} BTC)`);
    set(
      'c5m-sug-liq',
      `~$${fmtPrice(ev.liqPrice)} (${ev.liqSafe ? 'SAFE' : 'TOO CLOSE'})`,
      ev.liqSafe ? 'text-green' : 'text-red'
    );
    set('c5m-sug-rr', `1 : ${this.tpRR.toFixed(1)}`);
  }

  renderSignalLog() {
    const body = document.getElementById('c5m-signal-log-body');
    const countEl = document.getElementById('c5m-signal-count');
    if (countEl) countEl.textContent = String(this.signalLog.length);
    if (!body) return;

    if (!this.signalLog.length) {
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">Monitoring BTCUSD 5m bars every 30s — confirmed 6/6 VWAP+EMA+ADX signals appear here (Signal-Only, zero auto-trades).</td></tr>`;
      return;
    }

    body.innerHTML = this.signalLog
      .map((item) => {
        const ts = new Date(item.time).toISOString().slice(11, 19);
        return `
          <tr>
            <td>${ts} UTC</td>
            <td><strong>${DISPLAY_SYMBOL}</strong></td>
            <td><span class="side-pill ${item.action === 'LONG' ? 'long' : 'short'}">${item.action}</span></td>
            <td>$${fmtPrice(item.entry)}</td>
            <td class="text-red">$${fmtPrice(item.sl)}</td>
            <td class="text-green">$${fmtPrice(item.tp)}</td>
            <td>${item.qtyUsd} USD</td>
          </tr>
        `;
      })
      .join('');
  }
}
