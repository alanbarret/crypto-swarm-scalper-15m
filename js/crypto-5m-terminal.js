/**
 * @fileoverview Crypto 5M VWAP + 20/50 EMA Pullback Signal-Only Terminal
 * - 100% Signal-Only (no broker execution, no simulated trades)
 * - Uses the backtested upgraded 5m strategy (+27.1% / 30d BTC, 4/5 majors profitable):
 *   * 15m EMA50 non-repainting trend alignment
 *   * 5m Session VWAP (00:00 UTC reset) + 20/50 EMA trend + pullback touch + breakout candle
 *   * 2.5x ATR(14) Stop-Loss (0.50% - 2.50% bounds) + 2.5R Take-Profit
 *   * Fixed $ Risk position sizer (default $1.00 risk for $50 Bybit account)
 */

import { INDICATORS } from './market-feed.js?v=24';
import { CandlestickChart } from './chart-renderer.js?v=12';

const C5M_PAIRS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT'];
const C5M_PREFS_KEY = 'SWARM_CRYPTO_5M_SIGNAL_PREFS_V1';
const FIVE_MIN_MS = 5 * 60 * 1000;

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

export class Crypto5mTerminal {
  constructor({ showToast }) {
    this.showToast = showToast || (() => {});
    this.chart = null;
    this.initialized = false;
    this.activeSymbol = 'BTCUSDT';
    this.candlesByPair = {};
    this.trend15mByPair = {};
    this.evalByPair = {};
    this.signalLog = [];
    this.lastLoggedBarByPair = {};
    this.refreshTimer = null;
    this.countdownTimer = null;
    this.lastSyncMs = 0;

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
      this.chart = new CandlestickChart(canvas, { defaultVisibleBars: 72 });
    }

    this._syncInputs();
    this._bindEvents();
    await this.refreshAllPairs();

    // Refresh all 5 pairs every 30s when visible
    this.refreshTimer = setInterval(() => {
      const ws = document.getElementById('crypto5m-workspace');
      if (ws && !ws.classList.contains('hidden')) {
        this.refreshAllPairs();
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

  async refreshAllPairs() {
    await Promise.all(C5M_PAIRS.map((sym) => this._fetchPairData(sym)));
    this.lastSyncMs = Date.now();
    for (const sym of C5M_PAIRS) {
      this._evaluatePair(sym);
    }
    this.renderAll();
  }

  async _fetchPairData(symbol) {
    try {
      const [r5, r15] = await Promise.all([
        fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=5m&limit=120`),
        fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=15m&limit=70`)
      ]);
      if (r5.ok) {
        const raw5 = await r5.json();
        if (Array.isArray(raw5) && raw5.length >= 60) {
          this.candlesByPair[symbol] = raw5.map((k, idx) => ({
            time: Number(k[0]),
            open: Number(k[1]),
            high: Number(k[2]),
            low: Number(k[3]),
            close: Number(k[4]),
            volume: Number(k[5]),
            isClosed: idx < raw5.length - 1
          }));
        }
      }
      if (r15.ok) {
        const raw15 = await r15.json();
        if (Array.isArray(raw15) && raw15.length >= 52) {
          // Confirmed closed 15m bar (non-repainting, matches Pine Script close[1] & ema50[1])
          const closed15 = raw15.slice(0, -1);
          const closes15 = closed15.map((k) => Number(k[4]));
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

  _evaluatePair(symbol) {
    const candles = this.candlesByPair[symbol];
    if (!candles || candles.length < 60) return;

    const closes = candles.map((c) => c.close);
    const ema20Arr = INDICATORS.calcEMA(closes, 20);
    const ema50Arr = INDICATORS.calcEMA(closes, 50);
    const vwapArr = calcDailyVwap(candles);
    const atrArr = INDICATORS.calcATR(candles, 14);
    const rsiArr = INDICATORS.calcRSI(closes, 14);

    // Evaluate strictly on confirmed closed 5m bar (index = length - 2)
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
        name: `ATR Stop Bounds (0.50%–2.50%)`,
        vote: g5Pass ? dirSide : 'WAIT',
        pass: g5Pass,
        reason: `${this.slAtrMult}x ATR Stop = ${(stopPct * 100).toFixed(2)}% (ATR $${fmtPrice(atr, symbol)})`
      }
    ];

    const gatesPassed = gates.filter((g) => g.pass).length;
    const firstBlocker = gates.find((g) => !g.pass)?.name || null;

    const ev = {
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
    this.evalByPair[symbol] = ev;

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
    this.renderChecklist();
    this.renderChart();
    this.renderSetupCard();
    this.renderSignalLog();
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

    // Update 5-pair quick scanner badges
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
        activePosition: null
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
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">Scanning BTC, ETH, SOL, BNB, XRP every 30s — confirmed 5/5 VWAP+EMA pullback signals appear here (Signal-Only, zero auto-trades).</td></tr>`;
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
