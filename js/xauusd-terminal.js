/**
 * @fileoverview XAUUSD 5M Real Spot Gold Signal & Trade Suggestion Terminal
 * - 1:1 Strategy Parity with MT5 EA (mql5/SwarmScalp_XAUUSD_5M.mq5)
 * - Live Real Spot Forex XAU/USD price via Gold-API (https://api.gold-api.com/price/XAU, CORS *, zero key)
 * - Optional Free Twelve Data API key for 100% native Forex XAU/USD 5m & 1h candlesticks
 * - 1H EMA21/50 + 1H ADX(14) >= 22 + 5m Confirmed-Close EMA9/21/50 + MACD + RSI(28-72) + London/NY 07-20 UTC
 */

import { INDICATORS } from './market-feed.js?v=24';
import { CandlestickChart } from './chart-renderer.js?v=14';

const XAU_PREFS_KEY = 'SWARM_XAUUSD_SIGNAL_PREFS_V3';
const CONTRACT_SIZE = 100; // 1.00 Standard Lot = 100 troy oz
const PIP_SIZE = 0.10;     // 1 pip on XAUUSD = $0.10 move
const FIVE_MIN_MS = 5 * 60 * 1000;

// Exact 1:1 thresholds from mql5/SwarmScalp_XAUUSD_5M.mq5
const EA_MIN_1H_ADX = 25.0;
const EA_MIN_5M_ATR = 1.50;
const EA_RSI_SHORT_MIN = 28.0;
const EA_RSI_LONG_MAX = 72.0;
const EA_MAX_EMA21_ATR = 2.2;
const EA_SESSION_START_UTC = 7;
const EA_SESSION_END_UTC = 20;

const MT5_STATE_API_URL = 'https://api.github.com/repos/alanbarret/crypto-swarm-scalper-15m/contents/mt5-state.json?ref=mt5-state';
const MT5_STATE_RAW_URL = 'https://raw.githubusercontent.com/alanbarret/crypto-swarm-scalper-15m/mt5-state/mt5-state.json';

function r2(val) {
  const n = Number(val);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

function fmtUsd(val, showSign = false) {
  const n = Number(val) || 0;
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n < 0) return `-$${abs}`;
  return showSign && n > 0 ? `+$${abs}` : `$${abs}`;
}

function fmtShortUtc(isoStr) {
  if (!isoStr) return '--';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr).slice(0, 16);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

/**
 * Wilder's ADX(14) on OHLC candles — matches MT5 iADX(period=14).
 */
function calcAdx14(candles) {
  const p = 14;
  if (!Array.isArray(candles) || candles.length < p * 2 + 2) return 0;
  const tr = [];
  const plusDm = [];
  const minusDm = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    const up = h - candles[i - 1].high;
    const dn = candles[i - 1].low - l;
    tr.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    plusDm.push(up > dn && up > 0 ? up : 0);
    minusDm.push(dn > up && dn > 0 ? dn : 0);
  }
  let sTr = tr.slice(0, p).reduce((a, b) => a + b, 0);
  let sPlus = plusDm.slice(0, p).reduce((a, b) => a + b, 0);
  let sMinus = minusDm.slice(0, p).reduce((a, b) => a + b, 0);
  const dxList = [];
  for (let i = p; i < tr.length; i++) {
    sTr = sTr - sTr / p + tr[i];
    sPlus = sPlus - sPlus / p + plusDm[i];
    sMinus = sMinus - sMinus / p + minusDm[i];
    const pdi = sTr > 0 ? (100 * sPlus) / sTr : 0;
    const mdi = sTr > 0 ? (100 * sMinus) / sTr : 0;
    const sum = pdi + mdi;
    dxList.push(sum > 0 ? (100 * Math.abs(pdi - mdi)) / sum : 0);
  }
  if (dxList.length < p) return 0;
  let adx = dxList.slice(0, p).reduce((a, b) => a + b, 0) / p;
  for (let i = p; i < dxList.length; i++) {
    adx = (adx * (p - 1) + dxList[i]) / p;
  }
  return Number.isFinite(adx) ? adx : 0;
}

export class XauusdTerminal {
  constructor({ showToast }) {
    this.showToast = showToast || (() => {});

    this.chart = null;
    this.rawCandles = [];
    this.candles = [];
    this.trend1h = { trend: 'NEUTRAL', ema21: 0, ema50: 0, adx: 0, close: 0 };
    this.analysis = null;
    this.eaEval = null;
    this.mt5State = null;
    this.activeBlotterTab = 'positions';
    this.feedLabel = 'CONNECTING REAL XAU/USD...';
    this.spotXauPrice = 0; // Live real Spot Forex XAU/USD from Gold-API
    this.autoBasis = 0;    // Live delta between real XAU/USD spot and proxy candles
    this.usingNativeForexCandles = false;
    this.ws = null;
    this.spotTimer = null;
    this.candleTimer = null;
    this.mt5Timer = null;
    this.countdownTimer = null;
    this.initialized = false;
    this.signalLog = [];
    this.lastLoggedBarTime = 0;

    const prefs = this._loadPrefs();
    this.lotSize = prefs.lotSize;
    this.slAtrMult = prefs.slAtrMult;
    this.tpAtrMult = prefs.tpAtrMult;
    this.priceOffset = prefs.priceOffset;
    this.twelveDataKey = prefs.twelveDataKey;
  }

  _loadPrefs() {
    try {
      const raw = localStorage.getItem(XAU_PREFS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          lotSize: Number(p.lotSize) >= 0.01 ? Number(p.lotSize) : 0.01,
          slAtrMult: Number(p.slAtrMult) > 0 ? Number(p.slAtrMult) : 1.8,
          tpAtrMult: Number(p.tpAtrMult) > 0 ? Number(p.tpAtrMult) : 3.0,
          priceOffset: Number.isFinite(Number(p.priceOffset)) ? Number(p.priceOffset) : 0,
          twelveDataKey: String(p.twelveDataKey || '').trim()
        };
      }
    } catch {
      // Ignore storage errors
    }
    return { lotSize: 0.01, slAtrMult: 1.8, tpAtrMult: 3.0, priceOffset: 0, twelveDataKey: '' };
  }

  _savePrefs() {
    try {
      localStorage.setItem(
        XAU_PREFS_KEY,
        JSON.stringify({
          lotSize: this.lotSize,
          slAtrMult: this.slAtrMult,
          tpAtrMult: this.tpAtrMult,
          priceOffset: this.priceOffset,
          twelveDataKey: this.twelveDataKey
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

    const canvas = document.getElementById('xau-candlestick-canvas');
    if (canvas) {
      this.chart = new CandlestickChart(canvas, { defaultVisibleBars: 72 });
    }

    this._syncInputsFromPrefs();
    this._bindEvents();
    await Promise.all([this.refreshData(), this.fetchMt5State()]);

    // Poll real Spot Forex XAU/USD price every 6 seconds when tab is visible
    this.spotTimer = setInterval(async () => {
      const section = document.getElementById('xauusd-workspace');
      if (section && !section.classList.contains('hidden')) {
        await this._fetchRealSpotXau();
        this._rebuildCalibratedCandles();
        this._evaluateSwarm();
        this.renderAll();
      }
    }, 6000);

    // Refresh 5m & 1H candles every 60 seconds when visible
    this.candleTimer = setInterval(() => {
      const section = document.getElementById('xauusd-workspace');
      if (section && !section.classList.contains('hidden')) {
        this.refreshData();
      }
    }, 60000);

    // Poll live MT5 balance, open positions & closed trade history every 45 seconds
    this.mt5Timer = setInterval(() => {
      const section = document.getElementById('xauusd-workspace');
      if (section && !section.classList.contains('hidden')) {
        this.fetchMt5State();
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

  _syncInputsFromPrefs() {
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.value = v;
    };
    setVal('xau-input-lots', this.lotSize.toFixed(2));
    setVal('xau-input-sl-atr', this.slAtrMult);
    setVal('xau-input-tp-atr', this.tpAtrMult);
    setVal('xau-input-offset', this.priceOffset);
    setVal('xau-input-td-key', this.twelveDataKey);
  }

  _bindEvents() {
    const bindNum = (id, min, max, cb) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        const v = Number(el.value);
        if (Number.isFinite(v) && v >= min && v <= max) {
          cb(v);
          this._savePrefs();
          this.renderAll();
        }
      });
    };

    bindNum('xau-input-lots', 0.01, 50, (v) => { this.lotSize = Number(v.toFixed(2)); });
    bindNum('xau-input-offset', -250, 250, (v) => { this.priceOffset = v; });

    bindNum('xau-input-sl-atr', 0.5, 6, (v) => {
      this.slAtrMult = v;
      this._evaluateSwarm();
    });
    bindNum('xau-input-tp-atr', 0.8, 10, (v) => {
      this.tpAtrMult = v;
      this._evaluateSwarm();
    });

    const btnSaveTd = document.getElementById('xau-btn-save-td');
    const tdInput = document.getElementById('xau-input-td-key');
    if (btnSaveTd && tdInput) {
      btnSaveTd.addEventListener('click', async () => {
        this.twelveDataKey = tdInput.value.trim();
        this._savePrefs();
        await this.refreshData();
        this.showToast(
          this.usingNativeForexCandles
            ? 'Connected to Native Forex XAU/USD 5m + 1H Candles (Twelve Data)'
            : 'Switched to Real Spot XAU/USD (Gold-API Auto-Calibrated)',
          'success'
        );
      });
    }

    const btnScan = document.getElementById('xau-btn-scan');
    if (btnScan) {
      btnScan.addEventListener('click', async () => {
        await Promise.all([this.refreshData(), this.fetchMt5State()]);
        const sig = this._getSuggestion();
        this.showToast(`XAUUSD 5M Synced • ${sig.action} (${sig.gatesPassed}/5 gates) @ $${sig.entry.toFixed(2)}`, 'info');
      });
    }

    document.querySelectorAll('.xau-blotter-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const target = tabBtn.dataset.xauTab;
        if (!target) return;
        this.activeBlotterTab = target;
        this._syncBlotterTabs();
      });
    });

    document.querySelectorAll('.xau-copy-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.copyTarget;
        const text = targetId ? document.getElementById(targetId)?.textContent?.trim() : '';
        if (!text || text === '--') return;
        navigator.clipboard?.writeText(text.replace(/[^0-9.\-]/g, '') || text).catch(() => {});
        this.showToast(`Copied ${btn.dataset.copyLabel || 'value'}: ${text}`, 'success');
      });
    });

    const btnCopyAll = document.getElementById('xau-btn-copy-setup');
    if (btnCopyAll) {
      btnCopyAll.addEventListener('click', () => {
        const s = this._getSuggestion();
        const summary = [
          `XAUUSD 5M (MT5 EA 1:1) | ${s.action} (${s.gatesPassed}/5 gates)`,
          `Entry: ${s.entry.toFixed(2)}`,
          `SL: ${s.sl.toFixed(2)} (${s.slPips.toFixed(0)} pips)`,
          `TP1: ${s.tp1.toFixed(2)} (${s.tp1Pips.toFixed(0)} pips)`,
          `TP2: ${s.tp2.toFixed(2)} (${s.tp2Pips.toFixed(0)} pips)`,
          `Lot Size: ${s.suggestedLots.toFixed(2)} (SL Risk = $${s.riskBudget.toFixed(2)})`
        ].join('\n');
        navigator.clipboard?.writeText(summary).catch(() => {});
        this.showToast('Copied full XAUUSD 5M Entry / SL / TP setup to clipboard', 'success');
      });
    }
  }

  _syncBlotterTabs() {
    document.querySelectorAll('.xau-blotter-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.xauTab === this.activeBlotterTab);
    });
    const panes = {
      positions: document.getElementById('xau-tab-positions'),
      history: document.getElementById('xau-tab-history'),
      signals: document.getElementById('xau-tab-signals')
    };
    Object.entries(panes).forEach(([key, el]) => {
      if (el) el.classList.toggle('hidden', key !== this.activeBlotterTab);
    });
    const badge = document.getElementById('xau-blotter-badge');
    if (badge) {
      badge.textContent = this.activeBlotterTab === 'signals' ? '5/5 GATES' : 'MT5 LIVE';
    }
  }

  async fetchMt5State() {
    const parseJson = async (res) => {
      if (!res || !res.ok) return null;
      const data = await res.json();
      return data && data.account ? data : null;
    };
    try {
      // GitHub Contents API with raw accept header has zero CDN caching delay
      let data = null;
      try {
        const res = await fetch(`${MT5_STATE_API_URL}&_t=${Date.now()}`, {
          headers: { Accept: 'application/vnd.github.raw+json' }
        });
        data = await parseJson(res);
      } catch {
        // Fallback below
      }
      if (!data) {
        const resRaw = await fetch(`${MT5_STATE_RAW_URL}?_t=${Date.now()}`);
        data = await parseJson(resRaw);
      }
      if (data) {
        this.mt5State = data;
        this.renderMt5Account();
        this.renderMt5Positions();
        this.renderMt5History();
        this.renderChart();
      }
    } catch {
      // Keep last known MT5 state
    }
  }

  async refreshData() {
    await this._fetchRealSpotXau();

    let gotNative = false;
    if (this.twelveDataKey) {
      gotNative = await this._fetchTwelveDataCandles();
    }

    if (!gotNative) {
      this.usingNativeForexCandles = false;
      await Promise.all([this._fetchProxy5mCandles(), this._fetchProxy1hTrend()]);
    }

    this._rebuildCalibratedCandles();
    this._evaluateSwarm();
    this.renderAll();
  }

  async _fetchRealSpotXau() {
    try {
      const res = await fetch('https://api.gold-api.com/price/XAU');
      if (!res.ok) return;
      const json = await res.json();
      const price = Number(json?.price || 0);
      if (price > 500) {
        this.spotXauPrice = r2(price);
      }
    } catch {
      // Keep last known spot price
    }
  }

  async _fetchTwelveDataCandles() {
    try {
      const key = encodeURIComponent(this.twelveDataKey);
      const [res5, res1h] = await Promise.all([
        fetch(`https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=5min&outputsize=120&apikey=${key}`),
        fetch(`https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=1h&outputsize=80&apikey=${key}`)
      ]);
      const [j5, j1h] = await Promise.all([res5.json(), res1h.json()]);
      if (!Array.isArray(j5?.values) || j5.values.length < 30) {
        return false;
      }

      const ordered5 = [...j5.values].reverse();
      this.rawCandles = ordered5.map((k, idx) => ({
        time: new Date(k.datetime.replace(' ', 'T') + 'Z').getTime(),
        open: Number(k.open),
        high: Number(k.high),
        low: Number(k.low),
        close: Number(k.close),
        volume: Number(k.volume || 150),
        isClosed: idx < ordered5.length - 1
      }));

      if (Array.isArray(j1h?.values) && j1h.values.length >= 55) {
        const candles1h = [...j1h.values].reverse().map((k) => ({
          open: Number(k.open),
          high: Number(k.high),
          low: Number(k.low),
          close: Number(k.close)
        }));
        this._compute1hTrendFromCandles(candles1h);
      }

      this.usingNativeForexCandles = true;
      this.autoBasis = 0;
      this.feedLabel = 'NATIVE FOREX XAU/USD 5M + 1H (Twelve Data)';
      return true;
    } catch {
      return false;
    }
  }

  async _fetchProxy5mCandles() {
    try {
      const res = await fetch('https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=5m&limit=500');
      if (res.ok) {
        const raw = await res.json();
        if (Array.isArray(raw) && raw.length >= 30) {
          this.rawCandles = raw.map((k, idx) => ({
            time: Number(k[0]),
            open: Number(k[1]),
            high: Number(k[2]),
            low: Number(k[3]),
            close: Number(k[4]),
            volume: Number(k[5]),
            isClosed: idx < raw.length - 1
          }));
          this.feedLabel = this.spotXauPrice > 0
            ? 'REAL SPOT XAU/USD • MT5 EA 1:1 SYNC'
            : 'LIVE 5M GOLD FEED • MT5 EA 1:1';
          return;
        }
      }
    } catch {
      this.feedLabel = 'FEED UNAVAILABLE — RETRYING...';
    }
  }

  async _fetchProxy1hTrend() {
    try {
      const res = await fetch('https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=1h&limit=80');
      if (!res.ok) return;
      const raw = await res.json();
      if (!Array.isArray(raw) || raw.length < 55) return;
      const candles1h = raw.map((k) => ({
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4])
      }));
      this._compute1hTrendFromCandles(candles1h);
    } catch {
      // Keep previous 1H trend
    }
  }

  _compute1hTrendFromCandles(candles1h) {
    // Use confirmed closed 1H bar (shift = 1 in MQL5)
    const closed1h = candles1h.slice(0, -1);
    if (closed1h.length < 52) return;
    const closes = closed1h.map((c) => c.close);
    const ema21Arr = INDICATORS.calcEMA(closes, 21);
    const ema50Arr = INDICATORS.calcEMA(closes, 50);
    const last = closes[closes.length - 1];
    const e21 = ema21Arr[ema21Arr.length - 1];
    const e50 = ema50Arr[ema50Arr.length - 1];
    const adx = calcAdx14(closed1h);
    const trend = last > e50 && e21 > e50
      ? 'BULLISH'
      : last < e50 && e21 < e50
        ? 'BEARISH'
        : 'NEUTRAL';
    this.trend1h = { trend, ema21: e21, ema50: e50, adx, close: last };
  }

  _rebuildCalibratedCandles() {
    if (!this.rawCandles.length) return;
    const lastRaw = this.rawCandles[this.rawCandles.length - 1].close;

    // Anchor proxy candles to exact live Real Spot Forex XAU/USD price from Gold-API
    if (!this.usingNativeForexCandles && this.spotXauPrice > 500 && lastRaw > 500) {
      this.autoBasis = r2(this.spotXauPrice - lastRaw);
    } else {
      this.autoBasis = 0;
    }

    const totalShift = this.autoBasis + this.priceOffset;
    this.candles = this.rawCandles.map((c) => ({
      ...c,
      open: r2(c.open + totalShift),
      high: r2(c.high + totalShift),
      low: r2(c.low + totalShift),
      close: r2(c.close + totalShift)
    }));

    // Update latest forming candle close/high/low with real Spot XAU/USD tick
    if (this.spotXauPrice > 500 && this.candles.length) {
      const target = r2(this.spotXauPrice + this.priceOffset);
      const last = this.candles[this.candles.length - 1];
      last.close = target;
      if (target > last.high) last.high = target;
      if (target < last.low) last.low = target;
    }
  }

  /**
   * 1:1 port of SwarmScalp_XAUUSD_5M.mq5 OnTick() confirmed-close signal logic.
   */
  _evaluateSwarm() {
    if (this.candles.length < 55) return;
    const first = this.candles[0].open;
    const last = this.candles[this.candles.length - 1].close;
    const stats = {
      change24h: first > 0 ? ((last - first) / first) * 100 : 0,
      high24h: Math.max(...this.candles.map((c) => c.high)),
      low24h: Math.min(...this.candles.map((c) => c.low))
    };
    this.analysis = INDICATORS.analyzePair('XAUUSD', this.candles, stats);

    // Evaluate strictly on the last confirmed closed 5m candle (shift = 1 in MT5)
    const closedIdx = this.candles.length - 2;
    const prevIdx = closedIdx - 1;
    const bar = this.candles[closedIdx];
    const closes = this.candles.map((c) => c.close);

    const ema9Arr = INDICATORS.calcEMA(closes, 9);
    const ema21Arr = INDICATORS.calcEMA(closes, 21);
    const ema50Arr = INDICATORS.calcEMA(closes, 50);
    const rsiArr = INDICATORS.calcRSI(closes, 14);
    const macdObj = INDICATORS.calcMACD(closes, 12, 26, 9);
    const atrArr = INDICATORS.calcATR(this.candles, 14);

    const c1 = bar.close;
    const o1 = bar.open;
    const ema9 = ema9Arr[closedIdx] || c1;
    const ema21 = ema21Arr[closedIdx] || c1;
    const ema50 = ema50Arr[closedIdx] || c1;
    const rsi = rsiArr[closedIdx] || 50;
    const hist = macdObj.histogram[closedIdx] || 0;
    const prevHist = macdObj.histogram[prevIdx] || 0;
    const atr = atrArr[closedIdx] || 0;

    const hourUtc = new Date().getUTCHours();
    const sessionOpen = hourUtc >= EA_SESSION_START_UTC && hourUtc < EA_SESSION_END_UTC;
    const atrOk = atr >= EA_MIN_5M_ATR;
    const adxOk = this.trend1h.adx >= EA_MIN_1H_ADX;
    const h1Bull = this.trend1h.trend === 'BULLISH';
    const h1Bear = this.trend1h.trend === 'BEARISH';

    const distAtrBull = atr > 0 ? (c1 - ema21) / atr : 99;
    const distAtrBear = atr > 0 ? (ema21 - c1) / atr : 99;

    const emaStackBull = ema9 > ema21 && ema21 > ema50 && c1 > ema9 && c1 > o1 && distAtrBull <= EA_MAX_EMA21_ATR;
    const emaStackBear = ema9 < ema21 && ema21 < ema50 && c1 < ema9 && c1 < o1 && distAtrBear <= EA_MAX_EMA21_ATR;

    const momBull = hist > 0 && hist >= prevHist && rsi >= 50 && rsi <= EA_RSI_LONG_MAX;
    const momBear = hist < 0 && hist <= prevHist && rsi <= 50 && rsi >= EA_RSI_SHORT_MIN;

    const buySignal = sessionOpen && atrOk && adxOk && h1Bull && emaStackBull && momBull;
    const sellSignal = sessionOpen && atrOk && adxOk && h1Bear && emaStackBear && momBear;

    const action = buySignal ? 'BUY' : sellSignal ? 'SELL' : 'WAIT';
    const targetDir = h1Bull ? 'BUY' : h1Bear ? 'SELL' : (ema9 >= ema21 ? 'BUY' : 'SELL');

    const gate1Pass = h1Bull || h1Bear;
    const gate2Pass = adxOk;
    const gate3Pass = targetDir === 'BUY' ? emaStackBull : emaStackBear;
    const gate4Pass = targetDir === 'BUY' ? momBull : momBear;
    const gate5Pass = sessionOpen && atrOk;

    const gates = [
      {
        id: 'GATE 1',
        name: '1H Trend (EMA21 / EMA50)',
        vote: h1Bull ? 'BUY' : h1Bear ? 'SELL' : 'WAIT',
        pass: gate1Pass,
        reason: `1H ${this.trend1h.trend} • EMA21 ${this.trend1h.ema21.toFixed(2)} vs EMA50 ${this.trend1h.ema50.toFixed(2)}`
      },
      {
        id: 'GATE 2',
        name: `1H ADX(14) >= ${EA_MIN_1H_ADX}`,
        vote: adxOk ? (targetDir === 'BUY' ? 'BUY' : 'SELL') : 'WAIT',
        pass: gate2Pass,
        reason: adxOk
          ? `Trending regime confirmed: 1H ADX = ${this.trend1h.adx.toFixed(1)} (>= ${EA_MIN_1H_ADX})`
          : `Chop filter blocking trades: 1H ADX = ${this.trend1h.adx.toFixed(1)} (< ${EA_MIN_1H_ADX})`
      },
      {
        id: 'GATE 3',
        name: '5m EMA9/21/50 + Candle',
        vote: emaStackBull ? 'BUY' : emaStackBear ? 'SELL' : 'WAIT',
        pass: gate3Pass,
        reason: `Close $${c1.toFixed(2)} (${c1 > o1 ? 'Green' : 'Red'}) • EMA21 dist ${(targetDir === 'BUY' ? distAtrBull : distAtrBear).toFixed(2)}x ATR (max ${EA_MAX_EMA21_ATR}x)`
      },
      {
        id: 'GATE 4',
        name: '5m MACD + RSI(28–72)',
        vote: momBull ? 'BUY' : momBear ? 'SELL' : 'WAIT',
        pass: gate4Pass,
        reason: `RSI ${rsi.toFixed(1)} • MACD Hist ${hist >= 0 ? '+' : ''}${hist.toFixed(2)} (${hist >= prevHist ? 'rising' : 'falling'})`
      },
      {
        id: 'GATE 5',
        name: 'London/NY & ATR >= $1.50',
        vote: gate5Pass ? (targetDir === 'BUY' ? 'BUY' : 'SELL') : 'WAIT',
        pass: gate5Pass,
        reason: `UTC ${String(hourUtc).padStart(2, '0')}:xx (${sessionOpen ? 'OPEN 07–20' : 'CLOSED'}) • 5m ATR $${atr.toFixed(2)}`
      }
    ];

    const gatesPassed = gates.filter((g) => g.pass).length;
    const firstBlocker = gates.find((g) => !g.pass)?.name || null;

    this.eaEval = {
      action,
      targetDir,
      confidence: Math.round((gatesPassed / 5) * 100),
      gatesPassed,
      gates,
      firstBlocker,
      sessionOpen,
      atr5m: atr,
      rsi5m: rsi,
      adx1h: this.trend1h.adx,
      closedBarTime: bar.time
    };

    const s = this._getSuggestion();
    if (
      bar &&
      bar.time !== this.lastLoggedBarTime &&
      (s.action === 'BUY' || s.action === 'SELL')
    ) {
      this.lastLoggedBarTime = bar.time;
      this.signalLog.unshift({
        time: Date.now(),
        action: s.action,
        confidence: s.confidence,
        entry: s.entry,
        sl: s.sl,
        tp1: s.tp1,
        tp2: s.tp2,
        lots: s.suggestedLots,
        trendAligned: true
      });
      if (this.signalLog.length > 20) this.signalLog.pop();
    }
  }

  _getSuggestion() {
    const entry = r2(
      this.spotXauPrice > 500
        ? this.spotXauPrice + this.priceOffset
        : (this.analysis?.price || 0)
    );
    const ev = this.eaEval;
    const atr = Math.max(ev?.atr5m || this.analysis?.atr || 2.0, 0.5);
    const rawAction = ev?.action || 'WAIT';
    const confidence = ev?.confidence || 0;
    const gatesPassed = ev?.gatesPassed || 0;
    const t1h = this.trend1h.trend;
    const dirSide = rawAction !== 'WAIT' ? rawAction : (ev?.targetDir || (t1h === 'BEARISH' ? 'SELL' : 'BUY'));

    // Exact 1:1 SL/TP floor math from SwarmScalp_XAUUSD_5M.mq5
    const slDist = r2(Math.max(atr * this.slAtrMult, 0.80));
    const tp1Dist = r2(Math.max(atr * Math.max(1.2, this.tpAtrMult * 0.6), 1.00));
    const tp2Dist = r2(Math.max(atr * this.tpAtrMult, 1.30));

    const sl = r2(dirSide === 'SELL' ? entry + slDist : entry - slDist);
    const tp1 = r2(dirSide === 'SELL' ? entry - tp1Dist : entry + tp1Dist);
    const tp2 = r2(dirSide === 'SELL' ? entry - tp2Dist : entry + tp2Dist);

    const slPips = slDist / PIP_SIZE;
    const tp1Pips = tp1Dist / PIP_SIZE;
    const tp2Pips = tp2Dist / PIP_SIZE;
    const rr = slDist > 0 ? tp2Dist / slDist : 0;

    const suggestedLots = Number(Math.max(0.01, Math.min(50, this.lotSize || 0.01)).toFixed(2));
    const riskBudget = slDist * suggestedLots * CONTRACT_SIZE;
    const pipValue = suggestedLots * CONTRACT_SIZE * PIP_SIZE;
    const rewardTp1Usd = tp1Dist * suggestedLots * CONTRACT_SIZE;
    const rewardTp2Usd = tp2Dist * suggestedLots * CONTRACT_SIZE;

    return {
      action: rawAction,
      dirSide,
      confidence,
      gatesPassed,
      firstBlocker: ev?.firstBlocker || null,
      sessionOpen: ev?.sessionOpen ?? false,
      trendAligned: t1h !== 'NEUTRAL',
      t1h,
      adx1h: this.trend1h.adx,
      entry,
      sl,
      tp1,
      tp2,
      slPips,
      tp1Pips,
      tp2Pips,
      rr,
      riskBudget,
      suggestedLots,
      pipValue,
      rewardTp1Usd,
      rewardTp2Usd
    };
  }

  _updateCountdown() {
    const el = document.getElementById('xau-countdown');
    if (!el) return;
    const remMs = FIVE_MIN_MS - (Date.now() % FIVE_MIN_MS);
    const secs = Math.floor(remMs / 1000);
    const m = String(Math.floor(secs / 60)).padStart(2, '0');
    const s = String(secs % 60).padStart(2, '0');
    el.textContent = `${m}:${s}`;
  }

  renderAll() {
    this.renderHeaderMetrics();
    this.renderMt5Account();
    this.renderSwarmPanel();
    this.renderChart();
    this.renderSuggestionCard();
    this.renderMt5Positions();
    this.renderMt5History();
    this.renderSignalLog();
  }

  renderMt5Account() {
    const st = this.mt5State;
    const set = (id, text, cls = null) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      if (cls !== null) {
        el.classList.remove('text-green', 'text-red', 'text-gold');
        if (cls) el.classList.add(cls);
      }
    };
    if (!st || !st.account) return;

    const a = st.account;
    const stats = st.stats || {};
    const floating = Number(a.floatingPnl) || 0;
    const closedPnl = Number(stats.netClosedPnl) || 0;

    set('xau-mt5-balance', fmtUsd(a.balance));
    set('xau-mt5-equity', fmtUsd(a.equity));
    set(
      'xau-mt5-floating',
      fmtUsd(floating, true),
      floating > 0 ? 'text-green' : floating < 0 ? 'text-red' : ''
    );
    set(
      'xau-mt5-closed-pnl',
      fmtUsd(closedPnl, true),
      closedPnl > 0 ? 'text-green' : closedPnl < 0 ? 'text-red' : ''
    );
    set(
      'xau-mt5-winrate',
      `${stats.wins || 0}W / ${stats.losses || 0}L (${Number(stats.winRate || 0).toFixed(1)}%)`
    );

    if (st.updatedAt) {
      const ageMin = Math.max(0, Math.round((Date.now() - new Date(st.updatedAt).getTime()) / 60000));
      const fresh = ageMin <= 10 && a.connected;
      const ageStr = ageMin < 1 ? 'just now' : `${ageMin}m ago`;
      set('xau-mt5-sync', fresh ? `LIVE • ${ageStr}` : `SYNCED • ${ageStr}`, fresh ? 'text-green' : 'text-gold');
    } else {
      set('xau-mt5-sync', 'Awaiting OCI sync', 'text-gold');
    }
    set(
      'xau-mt5-acct-meta',
      `${a.loginMasked || 'Demo'} • 1:${a.leverage || 500}${a.algoEnabled ? ' • EA ON' : ''}`
    );
  }

  renderMt5Positions() {
    const body = document.getElementById('xau-open-positions-body');
    const countEl = document.getElementById('xau-open-count');
    const positions = Array.isArray(this.mt5State?.openPositions) ? this.mt5State.openPositions : [];
    if (countEl) countEl.textContent = String(positions.length);
    if (!body) return;

    if (!positions.length) {
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">No open MT5 positions right now.</td></tr>`;
      return;
    }

    body.innerHTML = positions
      .map((p) => {
        const pnl = Number(p.profit || 0) + Number(p.swap || 0);
        const pnlCls = pnl > 0 ? 'text-green' : pnl < 0 ? 'text-red' : '';
        const sideCls = p.side === 'BUY' ? 'long' : 'short';
        const slStr = p.sl > 0 ? `$${Number(p.sl).toFixed(2)}` : '--';
        const tpStr = p.tp > 0 ? `$${Number(p.tp).toFixed(2)}` : '--';
        return `
          <tr>
            <td>${fmtShortUtc(p.openTime)}</td>
            <td><strong>${p.symbol}</strong></td>
            <td><span class="side-pill ${sideCls}">${p.side}</span></td>
            <td>${Number(p.volume).toFixed(2)} L</td>
            <td>$${Number(p.openPrice).toFixed(2)} / $${Number(p.currentPrice).toFixed(2)}</td>
            <td><span class="text-red">${slStr}</span> / <span class="text-green">${tpStr}</span></td>
            <td class="${pnlCls}"><strong>${fmtUsd(pnl, true)}</strong></td>
          </tr>
        `;
      })
      .join('');
  }

  renderMt5History() {
    const body = document.getElementById('xau-trade-history-body');
    const countEl = document.getElementById('xau-history-count');
    const trades = Array.isArray(this.mt5State?.closedTrades) ? this.mt5State.closedTrades : [];
    if (countEl) countEl.textContent = String(trades.length);
    if (!body) return;

    if (!trades.length) {
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">No closed MT5 trades recorded yet.</td></tr>`;
      return;
    }

    body.innerHTML = trades
      .map((t) => {
        const pnl = Number(t.netPnl ?? t.profit ?? 0);
        const pnlCls = pnl > 0 ? 'text-green' : pnl < 0 ? 'text-red' : '';
        const sideCls = t.side === 'BUY' ? 'long' : 'short';
        const entryStr = t.entryPrice > 0 ? `$${Number(t.entryPrice).toFixed(2)}` : '--';
        const closeStr = t.closePrice > 0 ? `$${Number(t.closePrice).toFixed(2)}` : '--';
        const tag = (t.comment || (t.magic === 50505 ? 'EA' : 'MT5')).slice(0, 14);
        return `
          <tr>
            <td>${fmtShortUtc(t.closeTime)}</td>
            <td><strong>${t.symbol}</strong></td>
            <td><span class="side-pill ${sideCls}">${t.side}</span></td>
            <td>${Number(t.volume).toFixed(2)} L</td>
            <td>${entryStr} &rarr; ${closeStr}</td>
            <td class="${pnlCls}"><strong>${fmtUsd(pnl, true)}</strong></td>
            <td>${tag}</td>
          </tr>
        `;
      })
      .join('');
  }

  renderHeaderMetrics() {
    const s = this._getSuggestion();
    const set = (id, text, cls = null) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      if (cls !== null) {
        el.classList.remove('text-green', 'text-red', 'text-gold');
        if (cls) el.classList.add(cls);
      }
    };

    set('xau-feed-label', this.feedLabel);
    set('xau-price-live', `$${s.entry.toFixed(2)}`);
    set(
      'xau-15m-trend',
      `${s.t1h} (ADX ${s.adx1h.toFixed(1)})`,
      s.t1h === 'BULLISH' ? 'text-green' : s.t1h === 'BEARISH' ? 'text-red' : 'text-gold'
    );
    const atrVal = this.eaEval?.atr5m ?? this.analysis?.atr ?? 0;
    const rsiVal = this.eaEval?.rsi5m ?? this.analysis?.rsi ?? 0;
    set('xau-atr-readout', atrVal > 0 ? `$${atrVal.toFixed(2)} (${(atrVal / PIP_SIZE).toFixed(0)}p)` : '--');
    set('xau-rsi-readout', rsiVal > 0 ? rsiVal.toFixed(1) : '--');
    set(
      'xau-rvol-readout',
      `${s.adx1h.toFixed(1)}`,
      s.adx1h >= EA_MIN_1H_ADX ? 'text-green' : 'text-gold'
    );
  }

  renderSwarmPanel() {
    const badge = document.getElementById('xau-swarm-signal-badge');
    const confEl = document.getElementById('xau-swarm-confidence');
    const listEl = document.getElementById('xau-agents-list');
    if (!this.eaEval) return;

    const { action, gatesPassed, gates, sessionOpen } = this.eaEval;
    if (badge) {
      badge.textContent = `${action} • ${gatesPassed}/5 GATES`;
      badge.className = `xau-signal-pill ${action.toLowerCase()}`;
    }
    if (confEl) {
      confEl.textContent = sessionOpen ? 'OPEN (07–20 UTC)' : 'CLOSED';
      confEl.classList.remove('text-green', 'text-red', 'text-gold');
      confEl.classList.add(sessionOpen ? 'text-green' : 'text-red');
    }
    if (!listEl) return;

    listEl.innerHTML = gates
      .map((g) => {
        const cls = g.pass ? (g.vote === 'SELL' ? 'bear' : 'bull') : 'neut';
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
    if (!this.chart || !this.candles.length || !this.analysis) return;
    const s = this._getSuggestion();
    const openXau = (this.mt5State?.openPositions || []).find((p) => String(p.symbol).toUpperCase().includes('XAU'));
    const activePosition = openXau
      ? {
          side: openXau.side === 'SELL' ? 'SHORT' : 'LONG',
          entryPrice: Number(openXau.openPrice),
          tpPrice: Number(openXau.tp) > 0 ? Number(openXau.tp) : null,
          slPrice: Number(openXau.sl) > 0 ? Number(openXau.sl) : null,
          unrealizedPnl: Number(openXau.profit || 0)
        }
      : null;

    const proposedSetup = !activePosition && s && s.entry > 0
      ? {
          side: s.dirSide === 'SELL' ? 'SHORT' : 'LONG',
          entryPrice: s.entry,
          tpPrice: s.tp2,
          slPrice: s.sl,
          sizeUsdt: s.suggestedLots * CONTRACT_SIZE * s.entry,
          marginUsdt: (s.suggestedLots * CONTRACT_SIZE * s.entry) / 100,
          leverage: 100,
          label: (s.action === 'BUY' || s.action === 'SELL')
            ? `EA SIGNAL ${s.action} (${s.suggestedLots.toFixed(2)}L)`
            : `PREDICTION ${s.dirSide} (${s.suggestedLots.toFixed(2)}L)`
        }
      : null;

    this.chart.resize();
    this.chart.setData(
      this.candles,
      {
        ema9: this.analysis.series?.ema9 || [],
        ema21: this.analysis.series?.ema21 || [],
        ema50: this.analysis.series?.ema50 || [],
        vwap: this.analysis.series?.vwap || [],
        bbUpper: this.analysis.series?.bbUpper || [],
        bbLower: this.analysis.series?.bbLower || [],
        rsi: this.analysis.series?.rsi || []
      },
      {
        symbol: 'XAU/USD 5M',
        pricePrecision: 2,
        proposedSetup,
        activePosition
      }
    );
  }

  renderSuggestionCard() {
    const s = this._getSuggestion();
    const set = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    const banner = document.getElementById('xau-verdict-banner');
    if (banner) {
      banner.className = `xau-verdict-banner ${s.action.toLowerCase()}`;
      const statusText = s.action === 'WAIT'
        ? `WAIT (${s.gatesPassed}/5 EA Gates) • Blocked: ${s.firstBlocker || 'Scanning'}`
        : `MT5 EA ${s.action} XAUUSD • 5/5 Gates Passed (1H ADX ${s.adx1h.toFixed(1)})`;
      banner.textContent = statusText;
    }

    set('xau-sug-entry', `$${s.entry.toFixed(2)}`);
    set('xau-sug-sl', `$${s.sl.toFixed(2)}`);
    set('xau-sug-sl-pips', `-${s.slPips.toFixed(0)} pips (-$${s.riskBudget.toFixed(2)})`);
    set('xau-sug-tp1', `$${s.tp1.toFixed(2)}`);
    set('xau-sug-tp1-pips', `+${s.tp1Pips.toFixed(0)} pips (+$${s.rewardTp1Usd.toFixed(2)})`);
    set('xau-sug-tp2', `$${s.tp2.toFixed(2)}`);
    set('xau-sug-tp2-pips', `+${s.tp2Pips.toFixed(0)} pips (+$${s.rewardTp2Usd.toFixed(2)})`);
    set('xau-sug-lots', `${s.suggestedLots.toFixed(2)} Lots (${(s.suggestedLots * CONTRACT_SIZE).toFixed(0)} oz)`);
    set('xau-sug-pip-val', `$${s.pipValue.toFixed(2)} / pip`);
    set('xau-sug-rr', `1 : ${s.rr.toFixed(2)}`);
  }

  renderSignalLog() {
    const body = document.getElementById('xau-signal-log-body');
    const countEl = document.getElementById('xau-signal-count');
    if (countEl) countEl.textContent = String(this.signalLog.length);
    if (!body) return;

    if (!this.signalLog.length) {
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">Monitoring 5m Gold bars (MT5 EA 1:1) — confirmed 5/5 gate BUY/SELL signals appear here.</td></tr>`;
      return;
    }

    body.innerHTML = this.signalLog
      .map((item) => {
        const ts = new Date(item.time).toISOString().slice(11, 19);
        return `
          <tr>
            <td>${ts} UTC</td>
            <td><span class="side-pill ${item.action === 'BUY' ? 'long' : 'short'}">${item.action}</span></td>
            <td>5/5</td>
            <td>$${item.entry.toFixed(2)}</td>
            <td class="text-red">$${item.sl.toFixed(2)}</td>
            <td class="text-green">$${item.tp1.toFixed(2)} / $${item.tp2.toFixed(2)}</td>
            <td>${item.lots.toFixed(2)} L</td>
          </tr>
        `;
      })
      .join('');
  }
}
