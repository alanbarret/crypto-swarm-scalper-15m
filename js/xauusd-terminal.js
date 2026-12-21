/**
 * @fileoverview XAUUSD 5M Real Spot Gold Signal & Trade Suggestion Terminal
 * - Live Real Spot Forex XAU/USD price via Gold-API (https://api.gold-api.com/price/XAU, CORS *, zero key)
 * - Optional Free Twelve Data API key for 100% native Forex XAU/USD 5m & 15m candlesticks
 * - Auto-calibrated 5m candles to real Spot XAU/USD when no Twelve Data key is set (zero $15 PAXG gap)
 * - 5-Agent SwarmEngine evaluation + 15m Trend Filter + Copy-ready Entry/SL/TP1/TP2 + Forex Lot Calculator
 */

import { INDICATORS } from './market-feed.js?v=24';
import { SwarmEngine } from './swarm-engine.js?v=29';
import { CandlestickChart } from './chart-renderer.js?v=12';

const XAU_PREFS_KEY = 'SWARM_XAUUSD_SIGNAL_PREFS_V3';
const CONTRACT_SIZE = 100; // 1.00 Standard Lot = 100 troy oz
const PIP_SIZE = 0.10;     // 1 pip on XAUUSD = $0.10 move
const FIVE_MIN_MS = 5 * 60 * 1000;

function r2(val) {
  const n = Number(val);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

export class XauusdTerminal {
  constructor({ showToast }) {
    this.showToast = showToast || (() => {});
    this.swarmEngine = new SwarmEngine({
      leverage: 100,
      slAtrMult: 1.5,
      tpAtrMult: 2.5,
      consensusThreshold: 68
    });

    this.chart = null;
    this.rawCandles = [];
    this.candles = [];
    this.trend15m = { trend: 'NEUTRAL', ema21: 0, ema50: 0 };
    this.analysis = null;
    this.report = null;
    this.feedLabel = 'CONNECTING REAL XAU/USD...';
    this.spotXauPrice = 0; // Live real Spot Forex XAU/USD from Gold-API
    this.autoBasis = 0;    // Live delta between real XAU/USD spot and proxy candles
    this.usingNativeForexCandles = false;
    this.ws = null;
    this.spotTimer = null;
    this.candleTimer = null;
    this.countdownTimer = null;
    this.initialized = false;
    this.signalLog = [];
    this.lastLoggedBarTime = 0;

    const prefs = this._loadPrefs();
    this.accountBalance = prefs.accountBalance;
    this.riskPct = prefs.riskPct;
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
          accountBalance: Number(p.accountBalance) > 0 ? Number(p.accountBalance) : 1000,
          riskPct: Number(p.riskPct) > 0 ? Number(p.riskPct) : 1.0,
          slAtrMult: Number(p.slAtrMult) > 0 ? Number(p.slAtrMult) : 1.5,
          tpAtrMult: Number(p.tpAtrMult) > 0 ? Number(p.tpAtrMult) : 2.5,
          priceOffset: Number.isFinite(Number(p.priceOffset)) ? Number(p.priceOffset) : 0,
          twelveDataKey: String(p.twelveDataKey || '').trim()
        };
      }
    } catch {
      // Ignore storage errors
    }
    return { accountBalance: 1000, riskPct: 1.0, slAtrMult: 1.5, tpAtrMult: 2.5, priceOffset: 0, twelveDataKey: '' };
  }

  _savePrefs() {
    try {
      localStorage.setItem(
        XAU_PREFS_KEY,
        JSON.stringify({
          accountBalance: this.accountBalance,
          riskPct: this.riskPct,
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
    await this.refreshData();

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

    // Refresh 5m & 15m candles every 60 seconds when visible
    this.candleTimer = setInterval(() => {
      const section = document.getElementById('xauusd-workspace');
      if (section && !section.classList.contains('hidden')) {
        this.refreshData();
      }
    }, 60000);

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
    setVal('xau-calc-balance', this.accountBalance);
    setVal('xau-calc-risk', this.riskPct);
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

    bindNum('xau-calc-balance', 10, 10000000, (v) => { this.accountBalance = v; });
    bindNum('xau-calc-risk', 0.1, 20, (v) => { this.riskPct = v; });
    bindNum('xau-input-offset', -250, 250, (v) => { this.priceOffset = v; });

    bindNum('xau-input-sl-atr', 0.5, 6, (v) => {
      this.slAtrMult = v;
      this.swarmEngine.updateConfig({ slAtrMult: v });
      this._evaluateSwarm();
    });
    bindNum('xau-input-tp-atr', 0.8, 10, (v) => {
      this.tpAtrMult = v;
      this.swarmEngine.updateConfig({ tpAtrMult: v });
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
            ? 'Connected to Native Forex XAU/USD 5m Candles (Twelve Data)'
            : 'Switched to Real Spot XAU/USD (Gold-API Auto-Calibrated)',
          'success'
        );
      });
    }

    const btnScan = document.getElementById('xau-btn-scan');
    if (btnScan) {
      btnScan.addEventListener('click', async () => {
        await this.refreshData();
        const sig = this._getSuggestion();
        this.showToast(`XAUUSD 5M Scanned • ${sig.action} (${sig.confidence}%) @ $${sig.entry.toFixed(2)}`, 'info');
      });
    }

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
          `XAUUSD 5M | ${s.action} (${s.confidence}%)`,
          `Entry: ${s.entry.toFixed(2)}`,
          `SL: ${s.sl.toFixed(2)} (${s.slPips.toFixed(0)} pips)`,
          `TP1: ${s.tp1.toFixed(2)} (${s.tp1Pips.toFixed(0)} pips)`,
          `TP2: ${s.tp2.toFixed(2)} (${s.tp2Pips.toFixed(0)} pips)`,
          `Suggested Lot: ${s.suggestedLots.toFixed(2)} (${this.riskPct}% risk = $${s.riskBudget.toFixed(2)})`
        ].join('\n');
        navigator.clipboard?.writeText(summary).catch(() => {});
        this.showToast('Copied full XAUUSD 5M Entry / SL / TP setup to clipboard', 'success');
      });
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
      await Promise.all([this._fetchProxy5mCandles(), this._fetchProxy15mTrend()]);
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
      const [res5, res15] = await Promise.all([
        fetch(`https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=5min&outputsize=120&apikey=${key}`),
        fetch(`https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=15min&outputsize=65&apikey=${key}`)
      ]);
      const [j5, j15] = await Promise.all([res5.json(), res15.json()]);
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

      if (Array.isArray(j15?.values) && j15.values.length >= 52) {
        const closes15 = [...j15.values].reverse().map((k) => Number(k.close));
        this._compute15mTrendFromCloses(closes15);
      }

      this.usingNativeForexCandles = true;
      this.autoBasis = 0;
      this.feedLabel = 'NATIVE FOREX XAU/USD 5M (Twelve Data + Gold-API)';
      return true;
    } catch {
      return false;
    }
  }

  async _fetchProxy5mCandles() {
    try {
      const res = await fetch('https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=5m&limit=120');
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
            ? 'REAL SPOT XAU/USD (Live Gold-API Anchored)'
            : 'LIVE 5M GOLD FEED';
          return;
        }
      }
    } catch {
      this.feedLabel = 'FEED UNAVAILABLE — RETRYING...';
    }
  }

  async _fetchProxy15mTrend() {
    try {
      const res = await fetch('https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=15m&limit=65');
      if (!res.ok) return;
      const raw = await res.json();
      if (!Array.isArray(raw) || raw.length < 52) return;
      const closes = raw.map((k) => Number(k[4]));
      this._compute15mTrendFromCloses(closes);
    } catch {
      // Keep previous trend
    }
  }

  _compute15mTrendFromCloses(closes) {
    const ema21Arr = INDICATORS.calcEMA(closes, 21);
    const ema50Arr = INDICATORS.calcEMA(closes, 50);
    const last = closes[closes.length - 1];
    const e21 = ema21Arr[ema21Arr.length - 1];
    const e50 = ema50Arr[ema50Arr.length - 1];
    const trend = last > e50 && e21 > e50
      ? 'BULLISH'
      : last < e50 && e21 < e50
        ? 'BEARISH'
        : 'NEUTRAL';
    this.trend15m = { trend, ema21: e21, ema50: e50 };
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

  _evaluateSwarm() {
    if (this.candles.length < 25) return;
    const first = this.candles[0].open;
    const last = this.candles[this.candles.length - 1].close;
    const stats = {
      change24h: first > 0 ? ((last - first) / first) * 100 : 0,
      high24h: Math.max(...this.candles.map((c) => c.high)),
      low24h: Math.min(...this.candles.map((c) => c.low))
    };
    this.analysis = INDICATORS.analyzePair('XAUUSD', this.candles, stats);
    this.report = this.swarmEngine.evaluateAllPairs({ XAUUSD: this.analysis }).XAUUSD;

    const latestBar = this.candles[this.candles.length - 1];
    const s = this._getSuggestion();
    if (
      latestBar &&
      latestBar.time !== this.lastLoggedBarTime &&
      (s.action === 'BUY' || s.action === 'SELL') &&
      s.confidence >= 68
    ) {
      this.lastLoggedBarTime = latestBar.time;
      this.signalLog.unshift({
        time: Date.now(),
        action: s.action,
        confidence: s.confidence,
        entry: s.entry,
        sl: s.sl,
        tp1: s.tp1,
        tp2: s.tp2,
        lots: s.suggestedLots,
        trendAligned: s.trendAligned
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
    const atr = Math.max(this.analysis?.atr || 2.0, 0.6);
    const rawAction = this.report?.action === 'LONG' ? 'BUY' : this.report?.action === 'SHORT' ? 'SELL' : 'WAIT';
    const confidence = this.report?.confidence || 0;

    const t15 = this.trend15m.trend;
    const trendAligned =
      (rawAction === 'BUY' && t15 !== 'BEARISH') ||
      (rawAction === 'SELL' && t15 !== 'BULLISH');

    const dirSide = rawAction !== 'WAIT' ? rawAction : (t15 === 'BEARISH' ? 'SELL' : 'BUY');
    const slDist = r2(atr * this.slAtrMult);
    const tp1Dist = r2(atr * Math.max(1.2, this.tpAtrMult * 0.6));
    const tp2Dist = r2(atr * this.tpAtrMult);

    const sl = r2(dirSide === 'SELL' ? entry + slDist : entry - slDist);
    const tp1 = r2(dirSide === 'SELL' ? entry - tp1Dist : entry + tp1Dist);
    const tp2 = r2(dirSide === 'SELL' ? entry - tp2Dist : entry + tp2Dist);

    const slPips = slDist / PIP_SIZE;
    const tp1Pips = tp1Dist / PIP_SIZE;
    const tp2Pips = tp2Dist / PIP_SIZE;
    const rr = slDist > 0 ? tp2Dist / slDist : 0;

    const riskBudget = this.accountBalance * (this.riskPct / 100);
    const rawLots = slDist > 0 ? riskBudget / (slDist * CONTRACT_SIZE) : 0.01;
    const suggestedLots = Number(Math.max(0.01, Math.min(50, Math.floor(rawLots * 100) / 100)).toFixed(2));
    const pipValue = suggestedLots * CONTRACT_SIZE * PIP_SIZE;
    const rewardTp1Usd = tp1Dist * suggestedLots * CONTRACT_SIZE;
    const rewardTp2Usd = tp2Dist * suggestedLots * CONTRACT_SIZE;

    return {
      action: rawAction,
      dirSide,
      confidence,
      trendAligned,
      t15,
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
    this.renderSwarmPanel();
    this.renderChart();
    this.renderSuggestionCard();
    this.renderSignalLog();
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
      s.t15,
      s.t15 === 'BULLISH' ? 'text-green' : s.t15 === 'BEARISH' ? 'text-red' : 'text-gold'
    );
    set('xau-atr-readout', this.analysis ? `$${this.analysis.atr.toFixed(2)} (${(this.analysis.atr / PIP_SIZE).toFixed(0)}p)` : '--');
    set('xau-rsi-readout', this.analysis ? this.analysis.rsi.toFixed(1) : '--');
    set('xau-rvol-readout', this.analysis ? `${this.analysis.rvol.toFixed(2)}x` : '--');
  }

  renderSwarmPanel() {
    const badge = document.getElementById('xau-swarm-signal-badge');
    const confEl = document.getElementById('xau-swarm-confidence');
    const listEl = document.getElementById('xau-agents-list');
    if (!this.report) return;

    const action = this.report.action === 'LONG' ? 'BUY' : this.report.action === 'SHORT' ? 'SELL' : 'WAIT';
    if (badge) {
      badge.textContent = `${action} • ${this.report.confidence}%`;
      badge.className = `xau-signal-pill ${action.toLowerCase()}`;
    }
    if (confEl) {
      confEl.textContent = this.report.agentsAligned ? 'Aligned' : 'Mixed';
    }
    if (!listEl) return;

    const rawAgents = this.report.agents;
    const agents = Array.isArray(rawAgents)
      ? rawAgents
      : (rawAgents && typeof rawAgents === 'object' ? Object.values(rawAgents).filter(Boolean) : []);
    listEl.innerHTML = agents
      .map((ag) => {
        const vote = ag.vote === 'LONG' ? 'BUY' : ag.vote === 'SHORT' ? 'SELL' : (ag.vote || ag.action || 'WAIT');
        const cls = vote === 'BUY' ? 'bull' : vote === 'SELL' ? 'bear' : 'neut';
        return `
          <div class="agent-card">
            <div class="agent-card-top">
              <span class="agent-id">${ag.agentId || ag.id || 'AGENT'}</span>
              <span class="agent-name">${ag.name || ag.role || ''}</span>
              <span class="agent-vote ${cls}">${vote}</span>
            </div>
            <div class="agent-reason">${ag.reasoning || ag.summary || ''}</div>
          </div>
        `;
      })
      .join('');
  }

  renderChart() {
    if (!this.chart || !this.candles.length || !this.analysis) return;
    const s = this._getSuggestion();
    const proposedSetup = (s.action === 'BUY' || s.action === 'SELL')
      ? {
          side: s.action === 'SELL' ? 'SHORT' : 'LONG',
          entryPrice: s.entry,
          tpPrice: s.tp2,
          slPrice: s.sl,
          sizeUsdt: s.suggestedLots * CONTRACT_SIZE * s.entry,
          marginUsdt: (s.suggestedLots * CONTRACT_SIZE * s.entry) / 100,
          leverage: 100,
          label: `SUGGESTED ${s.action} (${s.suggestedLots.toFixed(2)}L)`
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
        activePosition: null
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
        ? `WAIT — No High-Conviction 5M Setup (${s.confidence}%)`
        : !s.trendAligned
          ? `${s.action} (${s.confidence}%) • Caution: Against 15m ${s.t15} Trend`
          : `SUGGESTED ${s.action} XAUUSD • ${s.confidence}% Conf (15m Aligned)`;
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
      body.innerHTML = `<tr><td colspan="7" class="empty-cell">Monitoring 5m Gold bars — confirmed BUY/SELL trade suggestions (&ge; 68% conf) appear here.</td></tr>`;
      return;
    }

    body.innerHTML = this.signalLog
      .map((item) => {
        const ts = new Date(item.time).toISOString().slice(11, 19);
        return `
          <tr>
            <td>${ts} UTC</td>
            <td><span class="side-pill ${item.action === 'BUY' ? 'long' : 'short'}">${item.action}</span></td>
            <td>${item.confidence}%</td>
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
