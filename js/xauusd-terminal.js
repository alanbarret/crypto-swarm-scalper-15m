/**
 * @fileoverview XAUUSD 5M Signal & Trade Suggestion Terminal (Read-Only, Zero Execution/Simulator)
 * - Live 5m & 15m Gold feed (Binance Vision PAXGUSDT 1:1 troy oz spot-gold proxy + WebSocket, with optional MT5 Broker Price Offset)
 * - 5-Agent SwarmEngine evaluation on confirmed/live 5m Gold candles + 15m Trend Filter
 * - Copy-ready Entry, Stop-Loss (SL), TP1 & TP2 levels with Forex Lot-Size Risk Calculator
 */

import { INDICATORS } from './market-feed.js?v=24';
import { SwarmEngine } from './swarm-engine.js?v=29';
import { CandlestickChart } from './chart-renderer.js?v=12';

const XAU_PREFS_KEY = 'SWARM_XAUUSD_SIGNAL_PREFS_V2';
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
    this.candles = [];
    this.trend15m = { trend: 'NEUTRAL', ema21: 0, ema50: 0 };
    this.analysis = null;
    this.report = null;
    this.feedLabel = 'CONNECTING 5M GOLD...';
    this.livePrice = 0;
    this.ws = null;
    this.pollTimer = null;
    this.countdownTimer = null;
    this.initialized = false;
    this.signalLog = [];
    this.lastLoggedBarTime = 0;

    // User calculator & offset preferences
    const prefs = this._loadPrefs();
    this.accountBalance = prefs.accountBalance;
    this.riskPct = prefs.riskPct;
    this.slAtrMult = prefs.slAtrMult;
    this.tpAtrMult = prefs.tpAtrMult;
    this.priceOffset = prefs.priceOffset; // Optional MT5 broker spread/basis offset ($)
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
          priceOffset: Number.isFinite(Number(p.priceOffset)) ? Number(p.priceOffset) : 0
        };
      }
    } catch {
      // Ignore storage errors
    }
    return { accountBalance: 1000, riskPct: 1.0, slAtrMult: 1.5, tpAtrMult: 2.5, priceOffset: 0 };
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
          priceOffset: this.priceOffset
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

    // Refresh 15m trend & REST backup every 30s when visible
    this.pollTimer = setInterval(() => {
      const section = document.getElementById('xauusd-workspace');
      if (section && !section.classList.contains('hidden')) {
        this._fetch15mTrend().then(() => this.renderAll());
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

    const btnScan = document.getElementById('xau-btn-scan');
    if (btnScan) {
      btnScan.addEventListener('click', async () => {
        await this.refreshData();
        const sig = this._getSuggestion();
        this.showToast(`XAUUSD 5M Scanned • ${sig.action} (${sig.confidence}%)`, 'info');
      });
    }

    // One-click copy for Entry / SL / TP1 / TP2 / Full Trade Setup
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
    await Promise.all([this._fetchLiveGold5m(), this._fetch15mTrend()]);
    this._connectGoldWs();
    this._evaluateSwarm();
    this.renderAll();
  }

  async _fetchLiveGold5m() {
    // Binance Vision PAXGUSDT 5m (1:1 physical gold troy oz proxy, CORS *, zero API key)
    try {
      const res = await fetch('https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=5m&limit=120');
      if (res.ok) {
        const raw = await res.json();
        if (Array.isArray(raw) && raw.length >= 30) {
          this.candles = raw.map((k, idx) => ({
            time: Number(k[0]),
            open: Number(k[1]),
            high: Number(k[2]),
            low: Number(k[3]),
            close: Number(k[4]),
            volume: Number(k[5]),
            isClosed: idx < raw.length - 1
          }));
          this.livePrice = this.candles[this.candles.length - 1].close;
          this.feedLabel = 'LIVE 5M GOLD SPOT (PAXG 1:1 oz)';
          return;
        }
      }
    } catch {
      // Try Bybit XAUTUSDT fallback (works in non-US regions like UAE)
    }

    try {
      const res = await fetch('https://api.bybit.com/v5/market/kline?category=linear&symbol=XAUTUSDT&interval=5&limit=120');
      if (res.ok) {
        const json = await res.json();
        const list = json?.result?.list;
        if (json?.retCode === 0 && Array.isArray(list) && list.length >= 30) {
          const ordered = [...list].reverse();
          this.candles = ordered.map((k, idx) => ({
            time: Number(k[0]),
            open: Number(k[1]),
            high: Number(k[2]),
            low: Number(k[3]),
            close: Number(k[4]),
            volume: Number(k[5]),
            isClosed: idx < ordered.length - 1
          }));
          this.livePrice = this.candles[this.candles.length - 1].close;
          this.feedLabel = 'LIVE 5M GOLD SPOT (XAUT 1:1 oz)';
          return;
        }
      }
    } catch {
      this.feedLabel = 'FEED UNAVAILABLE — RETRYING...';
    }
  }

  async _fetch15mTrend() {
    try {
      const res = await fetch('https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=15m&limit=65');
      if (!res.ok) return;
      const raw = await res.json();
      if (!Array.isArray(raw) || raw.length < 52) return;
      const closes = raw.map((k) => Number(k[4]));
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
    } catch {
      // Keep previous trend
    }
  }

  _connectGoldWs() {
    if (this.ws || typeof WebSocket === 'undefined') return;
    try {
      const ws = new WebSocket('wss://stream.binance.com:9443/ws/paxgusdt@kline_5m');
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          const k = msg?.k;
          if (!k || this.candles.length === 0) return;
          const bar = {
            time: Number(k.t),
            open: Number(k.o),
            high: Number(k.h),
            low: Number(k.l),
            close: Number(k.c),
            volume: Number(k.v),
            isClosed: Boolean(k.x)
          };
          const last = this.candles[this.candles.length - 1];
          if (bar.time === last.time) {
            this.candles[this.candles.length - 1] = bar;
          } else if (bar.time > last.time) {
            last.isClosed = true;
            this.candles.push(bar);
            if (this.candles.length > 120) this.candles.shift();
          }
          this.livePrice = bar.close;
          this._evaluateSwarm();
          const section = document.getElementById('xauusd-workspace');
          if (section && !section.classList.contains('hidden')) {
            this.renderAll();
          }
        } catch {
          // Ignore malformed frame
        }
      };
      ws.onclose = () => { this.ws = null; };
      ws.onerror = () => { this.ws = null; };
      this.ws = ws;
    } catch {
      this.ws = null;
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

    // Record confirmed BUY/SELL signal once per 5m bar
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
    const basePrice = (this.livePrice || this.analysis?.price || 0) + this.priceOffset;
    const atr = Math.max(this.analysis?.atr || 2.0, 0.6);
    const rawAction = this.report?.action === 'LONG' ? 'BUY' : this.report?.action === 'SHORT' ? 'SELL' : 'WAIT';
    const confidence = this.report?.confidence || 0;

    // Check 15m higher-timeframe trend alignment
    const t15 = this.trend15m.trend;
    const trendAligned =
      (rawAction === 'BUY' && t15 !== 'BEARISH') ||
      (rawAction === 'SELL' && t15 !== 'BULLISH');

    // Preview geometry in signal direction (or 15m trend direction when WAIT so user can still see levels)
    const dirSide = rawAction !== 'WAIT' ? rawAction : (t15 === 'BEARISH' ? 'SELL' : 'BUY');
    const slDist = r2(atr * this.slAtrMult);
    const tp1Dist = r2(atr * Math.max(1.2, this.tpAtrMult * 0.6));
    const tp2Dist = r2(atr * this.tpAtrMult);

    const entry = r2(basePrice);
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

    const agents = this.report.agents || [];
    listEl.innerHTML = agents
      .map((ag) => {
        const vote = ag.vote === 'LONG' ? 'BUY' : ag.vote === 'SHORT' ? 'SELL' : (ag.vote || 'WAIT');
        const cls = vote === 'BUY' ? 'bull' : vote === 'SELL' ? 'bear' : 'neut';
        return `
          <div class="agent-card">
            <div class="agent-card-top">
              <span class="agent-id">${ag.agentId || ag.id}</span>
              <span class="agent-name">${ag.name}</span>
              <span class="agent-vote ${cls}">${vote}</span>
            </div>
            <div class="agent-reason">${ag.reasoning || ''}</div>
          </div>
        `;
      })
      .join('');
  }

  renderChart() {
    if (!this.chart || !this.candles.length || !this.analysis) return;
    const off = this.priceOffset;
    const shiftedCandles = off === 0
      ? this.candles
      : this.candles.map((c) => ({ ...c, open: c.open + off, high: c.high + off, low: c.low + off, close: c.close + off }));
    const shiftArr = (arr) => (off === 0 ? arr : (arr || []).map((v) => v + off));

    this.chart.setData({
      symbol: 'XAUUSD 5M',
      candles: shiftedCandles,
      indicators: {
        ema9: shiftArr(this.analysis.series?.ema9 || []),
        ema21: shiftArr(this.analysis.series?.ema21 || []),
        ema50: shiftArr(this.analysis.series?.ema50 || []),
        vwap: shiftArr(this.analysis.series?.vwap || []),
        bb: (this.analysis.series?.bollinger || []).map((b) =>
          off === 0 ? b : { upper: b.upper + off, middle: b.middle + off, lower: b.lower + off }
        )
      },
      pricePrecision: 2
    });

    const s = this._getSuggestion();
    this.chart.setActivePosition(null);
    if (s.action === 'BUY' || s.action === 'SELL') {
      this.chart.setProposedSetup({
        side: s.action === 'SELL' ? 'SHORT' : 'LONG',
        entryPrice: s.entry,
        tpPrice: s.tp2,
        slPrice: s.sl,
        label: `SUGGESTED ${s.action} (${s.suggestedLots.toFixed(2)}L)`
      });
    } else {
      this.chart.setProposedSetup(null);
    }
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
