/**
 * @fileoverview XAUUSD 5M Autonomous Swarm & MT5 Demo Forex Terminal Controller
 * - Live 5m Gold candles (MT5 MetaApi broker feed when connected, or Binance PAXGUSDT / Bybit XAUTUSDT fallback)
 * - 5-Agent SwarmEngine evaluation on 5m timeframe
 * - Authentic Forex Lot Sizing (1.00 lot = 100 oz, 1 pip = $0.10, Auto-Lot by Risk %)
 * - MetaApi Cloud MT5 Demo execution + Local Forex Demo Simulator
 */

import { INDICATORS } from './market-feed.js?v=24';
import { SwarmEngine } from './swarm-engine.js?v=29';
import { CandlestickChart } from './chart-renderer.js?v=12';
import { Mt5MetaApiBroker } from './mt5-metaapi-broker.js?v=1';

const XAU_SIM_STORAGE_KEY = 'SWARM_XAUUSD_SIM_V1';
const CONTRACT_SIZE = 100; // 1.00 Standard Lot of XAUUSD = 100 troy oz
const PIP_SIZE = 0.10;     // 1 pip on XAUUSD = $0.10 price move
const FIVE_MIN_MS = 5 * 60 * 1000;

function r2(val) {
  const n = Number(val);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

export class XauusdTerminal {
  constructor({ showToast }) {
    this.showToast = showToast || (() => {});
    this.mt5Broker = new Mt5MetaApiBroker();
    this.swarmEngine = new SwarmEngine({
      leverage: 100,
      slAtrMult: 1.5,
      tpAtrMult: 2.5,
      consensusThreshold: 68
    });

    this.chart = null;
    this.candles = [];
    this.analysis = null;
    this.report = null;
    this.feedLabel = 'CONNECTING 5M GOLD...';
    this.quote = { bid: 0, ask: 0, mid: 0, spreadPips: 2.5 };
    this.ws = null;
    this.pollTimer = null;
    this.countdownTimer = null;
    this.initialized = false;
    this.activeBlotterTab = 'positions';

    // Order Ticket State
    this.lotSize = 0.10;
    this.riskPct = 1.0;
    this.leverage = 100;
    this.slAtrMult = 1.5;
    this.tpAtrMult = 2.5;
    this.selectedSide = 'AUTO'; // 'AUTO' | 'BUY' | 'SELL'

    // Local Forex Sim Account State (used when MT5 Demo is not connected)
    this.simState = this._loadSimState();
    // Live MT5 Account Mirror (used when MT5 Demo IS connected)
    this.mt5State = {
      balance: 10000,
      equity: 10000,
      freeMargin: 10000,
      leverage: 100,
      broker: 'MT5 Demo',
      positions: [],
      history: []
    };
  }

  _loadSimState() {
    try {
      const raw = localStorage.getItem(XAU_SIM_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.balance === 'number') {
          return {
            balance: parsed.balance,
            leverage: parsed.leverage || 100,
            positions: Array.isArray(parsed.positions) ? parsed.positions : [],
            history: Array.isArray(parsed.history) ? parsed.history : []
          };
        }
      }
    } catch {
      // Ignore storage errors
    }
    return {
      balance: 10000,
      leverage: 100,
      positions: [],
      history: []
    };
  }

  _saveSimState() {
    try {
      localStorage.setItem(XAU_SIM_STORAGE_KEY, JSON.stringify(this.simState));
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
      this.chart = new CandlestickChart(canvas, {
        defaultVisibleBars: 72
      });
    }

    this._bindEvents();
    this._updateMt5Badge();
    await this.refreshData(true);

    // Poll MT5 / REST candles every 8s when active
    this.pollTimer = setInterval(() => {
      const section = document.getElementById('xauusd-workspace');
      if (section && !section.classList.contains('hidden')) {
        this.refreshData(false);
      }
    }, 8000);

    // 1-second 5m close countdown ticker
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

  _bindEvents() {
    // Lot Size input & presets
    const lotInput = document.getElementById('xau-input-lots');
    if (lotInput) {
      lotInput.addEventListener('input', () => {
        const v = Number(lotInput.value);
        if (Number.isFinite(v) && v >= 0.01) {
          this.lotSize = Number(v.toFixed(2));
          this._highlightLotPreset();
          this.renderOrderTicket();
        }
      });
    }

    document.querySelectorAll('.xau-lot-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.lotSize = Number(btn.dataset.lots || 0.10);
        if (lotInput) lotInput.value = this.lotSize.toFixed(2);
        this._highlightLotPreset();
        this.renderOrderTicket();
      });
    });

    // Auto-Lot by Risk %
    const riskInput = document.getElementById('xau-input-risk-pct');
    const btnAutoLot = document.getElementById('xau-btn-auto-lot');
    if (riskInput) {
      riskInput.addEventListener('input', () => {
        const v = Number(riskInput.value);
        if (Number.isFinite(v) && v > 0 && v <= 20) this.riskPct = v;
      });
    }
    if (btnAutoLot) {
      btnAutoLot.addEventListener('click', () => this.applyAutoLotByRisk());
    }

    // SL / TP ATR Mult & Leverage
    const slInput = document.getElementById('xau-input-sl-atr');
    const tpInput = document.getElementById('xau-input-tp-atr');
    const levSelect = document.getElementById('xau-select-leverage');
    if (slInput) {
      slInput.addEventListener('change', () => {
        const v = Math.max(0.5, Math.min(6, Number(slInput.value) || 1.5));
        this.slAtrMult = v;
        this.swarmEngine.updateConfig({ slAtrMult: v });
        this._evaluateSwarm();
        this.renderAll();
      });
    }
    if (tpInput) {
      tpInput.addEventListener('change', () => {
        const v = Math.max(0.8, Math.min(10, Number(tpInput.value) || 2.5));
        this.tpAtrMult = v;
        this.swarmEngine.updateConfig({ tpAtrMult: v });
        this._evaluateSwarm();
        this.renderAll();
      });
    }
    if (levSelect) {
      levSelect.addEventListener('change', () => {
        this.leverage = Number(levSelect.value) || 100;
        this.simState.leverage = this.leverage;
        this._saveSimState();
        this.renderAll();
      });
    }

    // Trade Execution Buttons
    const btnBuy = document.getElementById('xau-btn-buy');
    const btnSell = document.getElementById('xau-btn-sell');
    const btnScan = document.getElementById('xau-btn-scan');
    const btnCloseAll = document.getElementById('xau-btn-close-all');
    const btnResetSim = document.getElementById('xau-btn-reset-sim');

    if (btnBuy) btnBuy.addEventListener('click', () => this.executeOrder('BUY'));
    if (btnSell) btnSell.addEventListener('click', () => this.executeOrder('SELL'));
    if (btnScan) {
      btnScan.addEventListener('click', async () => {
        await this.refreshData(true);
        this.showToast(`XAUUSD 5M Swarm Scanned • ${this.report?.action || 'WAIT'} (${this.report?.confidence || 0}%)`, 'info');
      });
    }
    if (btnCloseAll) btnCloseAll.addEventListener('click', () => this.closeAllPositions());
    if (btnResetSim) {
      btnResetSim.addEventListener('click', () => {
        if (this.mt5Broker.isEnabled()) {
          this.showToast('Reset Sim only applies in Local Forex Sim mode.', 'info');
          return;
        }
        this.simState = { balance: 10000, leverage: this.leverage, positions: [], history: [] };
        this._saveSimState();
        this.renderAll();
        this.showToast('XAUUSD Local Forex Demo reset to $10,000.00', 'success');
      });
    }

    // Blotter tabs
    document.querySelectorAll('.xau-blotter-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        this.activeBlotterTab = tab.dataset.tab || 'positions';
        document.querySelectorAll('.xau-blotter-tab').forEach((t) =>
          t.classList.toggle('active', t === tab)
        );
        const posWrap = document.getElementById('xau-positions-wrap');
        const histWrap = document.getElementById('xau-history-wrap');
        if (posWrap) posWrap.classList.toggle('hidden', this.activeBlotterTab !== 'positions');
        if (histWrap) histWrap.classList.toggle('hidden', this.activeBlotterTab !== 'history');
      });
    });

    // Positions table close delegation
    const posBody = document.getElementById('xau-positions-body');
    if (posBody) {
      posBody.addEventListener('click', (e) => {
        const btn = e.target.closest('.xau-close-pos-btn');
        if (btn && btn.dataset.posId) {
          this.closePosition(btn.dataset.posId);
        }
      });
    }

    // MT5 MetaApi Modal Controls
    const btnOpenMt5 = document.getElementById('xau-btn-mt5-config');
    const modal = document.getElementById('mt5-modal');
    const btnCloseModal = document.getElementById('btn-close-mt5-modal');
    const btnTestMt5 = document.getElementById('btn-test-mt5');
    const btnSaveMt5 = document.getElementById('btn-save-mt5');
    const btnDisableMt5 = document.getElementById('btn-disable-mt5');

    if (btnOpenMt5 && modal) {
      btnOpenMt5.addEventListener('click', () => {
        const cfg = this.mt5Broker.config;
        const elToken = document.getElementById('input-mt5-token');
        const elAcc = document.getElementById('input-mt5-account-id');
        const elReg = document.getElementById('select-mt5-region');
        const elSym = document.getElementById('input-mt5-symbol');
        if (elToken) elToken.value = cfg.token || '';
        if (elAcc) elAcc.value = cfg.accountId || '';
        if (elReg) elReg.value = cfg.region || 'new-york';
        if (elSym) elSym.value = cfg.symbol || 'XAUUSD';
        const statusEl = document.getElementById('mt5-modal-status');
        if (statusEl) statusEl.textContent = this.mt5Broker.isEnabled()
          ? `Connected to ${this.mt5State.broker} (${cfg.symbol} • ${cfg.region})`
          : 'Currently using Local XAUUSD Forex Simulator ($10,000 Demo).';
        modal.classList.remove('hidden');
      });
    }

    if (btnCloseModal && modal) {
      btnCloseModal.addEventListener('click', () => modal.classList.add('hidden'));
    }
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
      });
    }

    const readModalInputs = () => ({
      token: document.getElementById('input-mt5-token')?.value.trim() || '',
      accountId: document.getElementById('input-mt5-account-id')?.value.trim() || '',
      region: document.getElementById('select-mt5-region')?.value || 'new-york',
      symbol: document.getElementById('input-mt5-symbol')?.value.trim() || 'XAUUSD'
    });

    if (btnTestMt5) {
      btnTestMt5.addEventListener('click', async () => {
        const statusEl = document.getElementById('mt5-modal-status');
        const creds = readModalInputs();
        if (statusEl) statusEl.textContent = 'Testing MetaApi Cloud MT5 connection...';
        try {
          const acct = await this.mt5Broker.testConnection(creds);
          if (statusEl) {
            statusEl.textContent = `Connected! ${acct.broker} #${acct.login} | Equity: $${acct.equity.toFixed(2)} | Lev 1:${acct.leverage}`;
          }
          this.showToast(`MT5 Demo verified (${acct.broker})`, 'success');
        } catch (err) {
          if (statusEl) statusEl.textContent = `Connection failed: ${err.message}`;
          this.showToast(`MT5 Error: ${err.message}`, 'error');
        }
      });
    }

    if (btnSaveMt5) {
      btnSaveMt5.addEventListener('click', async () => {
        const statusEl = document.getElementById('mt5-modal-status');
        const creds = readModalInputs();
        if (!creds.token || !creds.accountId) {
          if (statusEl) statusEl.textContent = 'Please enter both MetaApi Token and MT5 Account ID.';
          return;
        }
        if (statusEl) statusEl.textContent = 'Connecting MT5 Demo account...';
        try {
          const acct = await this.mt5Broker.testConnection(creds);
          this.mt5Broker.saveConfig({ ...creds, enabled: true });
          this.leverage = acct.leverage || 100;
          this._updateMt5Badge();
          await this.refreshData(true);
          if (modal) modal.classList.add('hidden');
          this.showToast(`MT5 Demo Connected (${acct.broker} • ${creds.symbol})`, 'success');
        } catch (err) {
          if (statusEl) statusEl.textContent = `Failed: ${err.message}`;
          this.showToast(`MT5 Connection Failed: ${err.message}`, 'error');
        }
      });
    }

    if (btnDisableMt5) {
      btnDisableMt5.addEventListener('click', async () => {
        this.mt5Broker.saveConfig({ ...this.mt5Broker.config, enabled: false });
        this._updateMt5Badge();
        await this.refreshData(true);
        if (modal) modal.classList.add('hidden');
        this.showToast('Switched XAUUSD 5M to Local Forex Demo Simulator', 'info');
      });
    }
  }

  _updateMt5Badge() {
    const label = document.getElementById('xau-mt5-status-label');
    const btn = document.getElementById('xau-btn-mt5-config');
    if (!label || !btn) return;
    if (this.mt5Broker.isEnabled()) {
      label.textContent = `MT5 Demo: ${this.mt5Broker.config.symbol}`;
      btn.classList.add('connected');
    } else {
      label.textContent = 'Connect MT5 Demo';
      btn.classList.remove('connected');
    }
  }

  async refreshData(forceCandles = false) {
    try {
      if (this.mt5Broker.isEnabled()) {
        this._closeWs();
        const [synced, quote, candles] = await Promise.all([
          this.mt5Broker.syncAccountAndPositions(),
          this.mt5Broker.fetchLiveQuote().catch(() => null),
          forceCandles || this.candles.length < 30
            ? this.mt5Broker.fetch5mCandles(120).catch(() => null)
            : Promise.resolve(null)
        ]);

        if (synced) {
          this.mt5State = {
            balance: synced.account.balance,
            equity: synced.account.equity,
            freeMargin: synced.account.freeMargin,
            leverage: synced.account.leverage || 100,
            broker: synced.account.broker,
            positions: synced.positions,
            history: synced.closedDeals
          };
          this.leverage = this.mt5State.leverage;
        }
        if (Array.isArray(candles) && candles.length >= 20) {
          this.candles = candles;
          this.feedLabel = `MT5 LIVE 5M (${this.mt5Broker.config.symbol})`;
        } else if (this.candles.length < 20) {
          await this._fetchFallbackGold5m();
        }
        if (quote && quote.mid > 0) {
          this.quote = quote;
          this._applyLivePriceToLastCandle(quote.mid);
        }
      } else {
        if (forceCandles || this.candles.length < 30) {
          await this._fetchFallbackGold5m();
          this._connectGoldWs();
        }
      }

      this._evaluateSwarm();
      if (!this.mt5Broker.isEnabled()) {
        this._updateSimPositionsOnTick();
      }
      this.renderAll();
    } catch (err) {
      console.warn('[XAUUSD 5M] Refresh warning:', err.message);
      if (this.candles.length < 20) {
        await this._fetchFallbackGold5m();
        this._evaluateSwarm();
        this.renderAll();
      }
    }
  }

  async _fetchFallbackGold5m() {
    // 1. Binance Vision PAXGUSDT 5m (tracks spot XAUUSD 24/7 with zero API keys)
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
          const last = this.candles[this.candles.length - 1].close;
          this.quote = { bid: r2(last - 0.12), ask: r2(last + 0.13), mid: r2(last), spreadPips: 2.5 };
          this.feedLabel = 'LIVE 5M GOLD FEED (PAXG Proxy • Connect MT5 for Broker Feed)';
          return;
        }
      }
    } catch {
      // Try Bybit XAUTUSDT fallback
    }

    // 2. Bybit XAUTUSDT 5m fallback
    try {
      const res = await fetch('https://api-demo.bybit.com/v5/market/kline?category=linear&symbol=XAUTUSDT&interval=5&limit=120');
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
          const last = this.candles[this.candles.length - 1].close;
          this.quote = { bid: r2(last - 0.12), ask: r2(last + 0.13), mid: r2(last), spreadPips: 2.5 };
          this.feedLabel = 'LIVE 5M GOLD FEED (XAUT Proxy)';
          return;
        }
      }
    } catch {
      // Fallback to synthetic 5m Gold candles if offline
    }

    // 3. Offline synthetic XAUUSD 5m fallback
    if (this.candles.length < 30) {
      const now = Math.floor(Date.now() / FIVE_MIN_MS) * FIVE_MIN_MS;
      let p = 2640.0;
      const out = [];
      for (let i = 119; i >= 0; i--) {
        const open = p;
        const delta = (Math.sin(i * 0.25) * 0.9 + (Math.random() - 0.49) * 2.2);
        const close = r2(open + delta);
        const high = r2(Math.max(open, close) + Math.random() * 1.4);
        const low = r2(Math.min(open, close) - Math.random() * 1.4);
        out.push({ time: now - i * FIVE_MIN_MS, open, high, low, close, volume: Math.round(180 + Math.random() * 240), isClosed: i > 0 });
        p = close;
      }
      this.candles = out;
      this.quote = { bid: r2(p - 0.12), ask: r2(p + 0.13), mid: r2(p), spreadPips: 2.5 };
      this.feedLabel = 'SIMULATED 5M XAUUSD FEED';
    }
  }

  _connectGoldWs() {
    if (this.ws || typeof WebSocket === 'undefined') return;
    try {
      const ws = new WebSocket('wss://stream.binance.com:9443/ws/paxgusdt@kline_5m');
      ws.onmessage = (ev) => {
        if (this.mt5Broker.isEnabled()) return;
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
          this.quote = { bid: r2(bar.close - 0.12), ask: r2(bar.close + 0.13), mid: r2(bar.close), spreadPips: 2.5 };
          this._evaluateSwarm();
          this._updateSimPositionsOnTick();
          const section = document.getElementById('xauusd-workspace');
          if (section && !section.classList.contains('hidden')) {
            this.renderAll();
          }
        } catch {
          // Ignore malformed WS message
        }
      };
      ws.onclose = () => { this.ws = null; };
      ws.onerror = () => { this.ws = null; };
      this.ws = ws;
    } catch {
      this.ws = null;
    }
  }

  _closeWs() {
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }

  _applyLivePriceToLastCandle(price) {
    if (!this.candles.length || !price) return;
    const last = this.candles[this.candles.length - 1];
    last.close = price;
    if (price > last.high) last.high = price;
    if (price < last.low) last.low = price;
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
  }

  _getAccountMetrics() {
    if (this.mt5Broker.isEnabled()) {
      const openPnl = this.mt5State.positions.reduce((s, p) => s + Number(p.profit || 0), 0);
      return {
        balance: this.mt5State.balance,
        equity: this.mt5State.equity,
        freeMargin: this.mt5State.freeMargin,
        unrealizedPnl: openPnl,
        leverage: this.mt5State.leverage || 100,
        positions: this.mt5State.positions,
        history: this.mt5State.history
      };
    }

    const unrealized = this.simState.positions.reduce((s, p) => s + Number(p.profit || 0), 0);
    const usedMargin = this.simState.positions.reduce((s, p) => s + Number(p.marginUsed || 0), 0);
    const equity = this.simState.balance + unrealized;
    return {
      balance: this.simState.balance,
      equity,
      freeMargin: Math.max(0, equity - usedMargin),
      unrealizedPnl: unrealized,
      leverage: this.leverage,
      positions: this.simState.positions,
      history: this.simState.history
    };
  }

  _computeForexOrderGeometry(side) {
    const price = this.quote.mid || this.analysis?.price || 2640;
    const entryPrice = side === 'SELL' ? (this.quote.bid || price) : (this.quote.ask || price);
    const atr = Math.max(this.analysis?.atr || 2.5, 0.8);
    const slDist = r2(atr * this.slAtrMult);
    const tpDist = r2(atr * this.tpAtrMult);
    const slPrice = r2(side === 'SELL' ? entryPrice + slDist : entryPrice - slDist);
    const tpPrice = r2(side === 'SELL' ? entryPrice - tpDist : entryPrice + tpDist);

    const lots = Math.max(0.01, Number(this.lotSize.toFixed(2)));
    const ounces = lots * CONTRACT_SIZE;
    const notionalUsd = ounces * entryPrice;
    const lev = this.mt5Broker.isEnabled() ? (this.mt5State.leverage || 100) : this.leverage;
    const requiredMargin = notionalUsd / Math.max(1, lev);
    const pipValue = lots * CONTRACT_SIZE * PIP_SIZE; // e.g., 0.10 lot = $1.00 / pip
    const slPips = slDist / PIP_SIZE;
    const tpPips = tpDist / PIP_SIZE;
    const riskUsd = slDist * ounces;
    const rewardUsd = tpDist * ounces;
    const rr = slDist > 0 ? tpDist / slDist : 0;

    return {
      side,
      entryPrice,
      slPrice,
      tpPrice,
      slDist,
      tpDist,
      slPips,
      tpPips,
      lots,
      ounces,
      notionalUsd,
      requiredMargin,
      pipValue,
      riskUsd,
      rewardUsd,
      rr,
      leverage: lev
    };
  }

  applyAutoLotByRisk() {
    const acct = this._getAccountMetrics();
    const atr = Math.max(this.analysis?.atr || 2.5, 0.8);
    const slDist = atr * this.slAtrMult;
    const riskBudgetUsd = acct.equity * (this.riskPct / 100);
    const rawLots = riskBudgetUsd / (slDist * CONTRACT_SIZE);
    const clamped = Math.max(0.01, Math.min(50, Math.floor(rawLots * 100) / 100));
    this.lotSize = Number(clamped.toFixed(2));
    const lotInput = document.getElementById('xau-input-lots');
    if (lotInput) lotInput.value = this.lotSize.toFixed(2);
    this._highlightLotPreset();
    this.renderOrderTicket();
    this.showToast(`Auto-Lot set to ${this.lotSize.toFixed(2)} lots (${this.riskPct}% risk = $${riskBudgetUsd.toFixed(2)})`, 'info');
  }

  _highlightLotPreset() {
    document.querySelectorAll('.xau-lot-preset').forEach((btn) => {
      btn.classList.toggle('active', Math.abs(Number(btn.dataset.lots) - this.lotSize) < 0.001);
    });
  }

  async executeOrder(side) {
    const geom = this._computeForexOrderGeometry(side);
    const acct = this._getAccountMetrics();

    if (geom.requiredMargin > acct.freeMargin) {
      this.showToast(`Insufficient free margin ($${acct.freeMargin.toFixed(2)} < $${geom.requiredMargin.toFixed(2)} required)`, 'error');
      return;
    }

    if (this.mt5Broker.isEnabled()) {
      try {
        this.showToast(`Sending MT5 ${side} ${geom.lots.toFixed(2)} lots ${this.mt5Broker.config.symbol}...`, 'info');
        const res = await this.mt5Broker.submitMarketOrder({
          side,
          lots: geom.lots,
          slPrice: geom.slPrice,
          tpPrice: geom.tpPrice,
          comment: 'SWARM_5M'
        });
        this.showToast(`MT5 Executed: ${side} ${res.lots.toFixed(2)} lots ${res.symbol} (ID: ${res.orderId})`, 'success');
        await this.refreshData(false);
      } catch (err) {
        this.showToast(`MT5 Order Failed: ${err.message}`, 'error');
      }
      return;
    }

    // Local Forex Sim Execution
    const pos = {
      id: `xau_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      symbol: 'XAUUSD',
      side,
      lots: geom.lots,
      entryPrice: geom.entryPrice,
      currentPrice: geom.entryPrice,
      slPrice: geom.slPrice,
      tpPrice: geom.tpPrice,
      marginUsed: r2(geom.requiredMargin),
      profit: 0,
      openTime: Date.now(),
      source: 'LOCAL_SIM'
    };
    this.simState.positions.unshift(pos);
    this._saveSimState();
    this.renderAll();
    this.showToast(`Opened XAUUSD ${side} ${geom.lots.toFixed(2)} lots @ $${geom.entryPrice.toFixed(2)}`, 'success');
  }

  _updateSimPositionsOnTick() {
    if (!this.simState.positions.length || !this.quote.mid) return;
    const toClose = [];
    for (const pos of this.simState.positions) {
      const mark = pos.side === 'BUY' ? (this.quote.bid || this.quote.mid) : (this.quote.ask || this.quote.mid);
      pos.currentPrice = r2(mark);
      const diff = pos.side === 'BUY' ? (mark - pos.entryPrice) : (pos.entryPrice - mark);
      pos.profit = r2(diff * pos.lots * CONTRACT_SIZE);

      if (pos.side === 'BUY') {
        if (pos.tpPrice && mark >= pos.tpPrice) toClose.push({ id: pos.id, price: pos.tpPrice, reason: 'TP_HIT' });
        else if (pos.slPrice && mark <= pos.slPrice) toClose.push({ id: pos.id, price: pos.slPrice, reason: 'SL_HIT' });
      } else {
        if (pos.tpPrice && mark <= pos.tpPrice) toClose.push({ id: pos.id, price: pos.tpPrice, reason: 'TP_HIT' });
        else if (pos.slPrice && mark >= pos.slPrice) toClose.push({ id: pos.id, price: pos.slPrice, reason: 'SL_HIT' });
      }
    }
    for (const item of toClose) {
      this._closeSimPosition(item.id, item.price, item.reason);
    }
  }

  _closeSimPosition(posId, exitPriceOverride = null, reason = 'MANUAL') {
    const idx = this.simState.positions.findIndex((p) => p.id === posId);
    if (idx === -1) return;
    const pos = this.simState.positions[idx];
    const exitPrice = r2(exitPriceOverride ?? pos.currentPrice ?? pos.entryPrice);
    const diff = pos.side === 'BUY' ? (exitPrice - pos.entryPrice) : (pos.entryPrice - exitPrice);
    const pnl = r2(diff * pos.lots * CONTRACT_SIZE);

    this.simState.balance = r2(this.simState.balance + pnl);
    this.simState.history.unshift({
      id: pos.id,
      symbol: pos.symbol,
      side: pos.side,
      lots: pos.lots,
      entryPrice: pos.entryPrice,
      exitPrice,
      pnl,
      closedAt: Date.now(),
      reason
    });
    if (this.simState.history.length > 100) this.simState.history.pop();
    this.simState.positions.splice(idx, 1);
    this._saveSimState();
  }

  async closePosition(posId) {
    if (this.mt5Broker.isEnabled()) {
      try {
        await this.mt5Broker.closePosition(posId);
        this.showToast(`Closed MT5 position #${posId}`, 'success');
        await this.refreshData(false);
      } catch (err) {
        this.showToast(`MT5 Close Failed: ${err.message}`, 'error');
      }
      return;
    }
    this._closeSimPosition(posId, null, 'MANUAL');
    this.renderAll();
    this.showToast('Closed XAUUSD position', 'info');
  }

  async closeAllPositions() {
    const acct = this._getAccountMetrics();
    if (!acct.positions.length) return;
    if (this.mt5Broker.isEnabled()) {
      for (const pos of acct.positions) {
        try {
          await this.mt5Broker.closePosition(pos.id);
        } catch (err) {
          this.showToast(`MT5 Close #${pos.id} failed: ${err.message}`, 'error');
        }
      }
      await this.refreshData(false);
      this.showToast('Closed all MT5 XAUUSD positions', 'success');
      return;
    }
    [...this.simState.positions].forEach((p) => this._closeSimPosition(p.id, null, 'CLOSE_ALL'));
    this.renderAll();
    this.showToast('Closed all XAUUSD positions', 'info');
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
    this.renderOrderTicket();
    this.renderBlotter();
  }

  renderHeaderMetrics() {
    const acct = this._getAccountMetrics();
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
    set('xau-balance', `$${acct.balance.toFixed(2)}`);
    set('xau-equity', `$${acct.equity.toFixed(2)}`);
    set('xau-free-margin', `$${acct.freeMargin.toFixed(2)}`);
    set(
      'xau-unrealized-pnl',
      `${acct.unrealizedPnl >= 0 ? '+' : ''}$${acct.unrealizedPnl.toFixed(2)}`,
      acct.unrealizedPnl > 0 ? 'text-green' : acct.unrealizedPnl < 0 ? 'text-red' : ''
    );
    set('xau-bid-ask', `${this.quote.bid.toFixed(2)} / ${this.quote.ask.toFixed(2)}`);
    set('xau-spread-pips', `${this.quote.spreadPips.toFixed(1)} pips`);
    set('xau-price-live', `$${(this.quote.mid || 0).toFixed(2)}`);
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
      confEl.textContent = this.report.agentsAligned ? 'Agents Aligned' : 'Mixed Signals';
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
    const sym = this.mt5Broker.isEnabled() ? this.mt5Broker.config.symbol : 'XAUUSD';
    this.chart.setData({
      symbol: `${sym} 5M`,
      candles: this.candles,
      indicators: {
        ema9: this.analysis.series?.ema9 || [],
        ema21: this.analysis.series?.ema21 || [],
        ema50: this.analysis.series?.ema50 || [],
        vwap: this.analysis.series?.vwap || [],
        bb: this.analysis.series?.bollinger || []
      },
      pricePrecision: 2
    });

    const acct = this._getAccountMetrics();
    const activePos = acct.positions[0] || null;
    if (activePos) {
      this.chart.setActivePosition({
        side: activePos.side === 'SELL' ? 'SHORT' : 'LONG',
        entryPrice: activePos.entryPrice,
        tpPrice: activePos.tpPrice || activePos.entryPrice,
        slPrice: activePos.slPrice || activePos.entryPrice,
        pnlUsdt: activePos.profit,
        sizeUsdt: activePos.lots * CONTRACT_SIZE * activePos.entryPrice
      });
      this.chart.setProposedSetup(null);
    } else if (this.report && (this.report.action === 'LONG' || this.report.action === 'SHORT')) {
      const side = this.report.action === 'SHORT' ? 'SELL' : 'BUY';
      const geom = this._computeForexOrderGeometry(side);
      this.chart.setActivePosition(null);
      this.chart.setProposedSetup({
        side: this.report.action,
        entryPrice: geom.entryPrice,
        tpPrice: geom.tpPrice,
        slPrice: geom.slPrice,
        label: `5M SWARM ${side} (${geom.lots.toFixed(2)} lots)`
      });
    } else {
      this.chart.setActivePosition(null);
      this.chart.setProposedSetup(null);
    }
  }

  renderOrderTicket() {
    const previewSide = this.report?.action === 'SHORT' ? 'SELL' : 'BUY';
    const g = this._computeForexOrderGeometry(previewSide);
    const set = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    set('xau-ticket-ounces', `${g.ounces.toFixed(0)} oz (${g.lots.toFixed(2)} lots)`);
    set('xau-ticket-margin', `$${g.requiredMargin.toFixed(2)} (1:${g.leverage})`);
    set('xau-ticket-pip-val', `$${g.pipValue.toFixed(2)} / pip`);
    set('xau-ticket-sl-preview', `${g.slPips.toFixed(0)} pips (-$${g.riskUsd.toFixed(2)})`);
    set('xau-ticket-tp-preview', `${g.tpPips.toFixed(0)} pips (+$${g.rewardUsd.toFixed(2)})`);
    set('xau-ticket-rr', `1 : ${g.rr.toFixed(2)}`);

    const buyBtn = document.getElementById('xau-btn-buy');
    const sellBtn = document.getElementById('xau-btn-sell');
    if (buyBtn) buyBtn.innerHTML = `BUY XAUUSD <span>${this.quote.ask.toFixed(2)} • ${g.lots.toFixed(2)}L</span>`;
    if (sellBtn) sellBtn.innerHTML = `SELL XAUUSD <span>${this.quote.bid.toFixed(2)} • ${g.lots.toFixed(2)}L</span>`;
  }

  renderBlotter() {
    const acct = this._getAccountMetrics();
    const posCount = document.getElementById('xau-pos-count');
    const histCount = document.getElementById('xau-hist-count');
    if (posCount) posCount.textContent = String(acct.positions.length);
    if (histCount) histCount.textContent = String(acct.history.length);

    const posBody = document.getElementById('xau-positions-body');
    if (posBody) {
      if (!acct.positions.length) {
        posBody.innerHTML = `<tr><td colspan="8" class="empty-cell">No open XAUUSD 5M positions.</td></tr>`;
      } else {
        posBody.innerHTML = acct.positions
          .map((p) => {
            const pips = ((p.side === 'BUY' ? (p.currentPrice - p.entryPrice) : (p.entryPrice - p.currentPrice)) / PIP_SIZE);
            const pnlCls = p.profit >= 0 ? 'text-green' : 'text-red';
            return `
              <tr>
                <td><strong>${p.symbol}</strong></td>
                <td><span class="side-pill ${p.side === 'BUY' ? 'long' : 'short'}">${p.side}</span></td>
                <td>${Number(p.lots).toFixed(2)} L</td>
                <td>$${Number(p.entryPrice).toFixed(2)}</td>
                <td>$${Number(p.currentPrice).toFixed(2)}</td>
                <td>${p.slPrice ? '$' + Number(p.slPrice).toFixed(2) : '--'} / ${p.tpPrice ? '$' + Number(p.tpPrice).toFixed(2) : '--'}</td>
                <td class="${pnlCls}">${p.profit >= 0 ? '+' : ''}$${Number(p.profit).toFixed(2)} (${pips >= 0 ? '+' : ''}${pips.toFixed(1)}p)</td>
                <td><button class="xau-close-pos-btn btn-mini-close" data-pos-id="${p.id}">Close</button></td>
              </tr>
            `;
          })
          .join('');
      }
    }

    const histBody = document.getElementById('xau-history-body');
    if (histBody) {
      if (!acct.history.length) {
        histBody.innerHTML = `<tr><td colspan="6" class="empty-cell">No closed XAUUSD deals yet.</td></tr>`;
      } else {
        histBody.innerHTML = acct.history
          .slice(0, 40)
          .map((h) => {
            const pnlCls = h.pnl >= 0 ? 'text-green' : 'text-red';
            const dt = new Date(h.closedAt).toISOString().slice(5, 16).replace('T', ' ');
            return `
              <tr>
                <td>${dt}</td>
                <td>${h.symbol}</td>
                <td><span class="side-pill ${h.side === 'BUY' ? 'long' : 'short'}">${h.side}</span></td>
                <td>${Number(h.lots).toFixed(2)} L</td>
                <td>$${Number(h.exitPrice || 0).toFixed(2)}</td>
                <td class="${pnlCls}">${h.pnl >= 0 ? '+' : ''}$${Number(h.pnl).toFixed(2)}</td>
              </tr>
            `;
          })
          .join('');
      }
    }
  }
}
