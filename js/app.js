/**
 * @fileoverview Main Application Orchestrator for SWARM//SCALP 15M
 * Wires MarketFeed (15m Binance live REST/WS + GBM Simulator fallback),
 * SwarmEngine (5-agent quant pipeline + optional Gemini/OpenAI/Anthropic synthesis),
 * PaperExecutionEngine (100 USDT editable capital pool, TP/SL auto-closes, auto-scalping),
 * and CandlestickChart (High-DPI 15m chart with draggable TP/SL overlays).
 */

import { SUPPORTED_PAIRS, PAIR_METADATA, MarketFeed } from './market-feed.js?v=24';
import { SwarmEngine, PaperExecutionEngine } from './swarm-engine.js?v=29';
import { CandlestickChart } from './chart-renderer.js?v=14';
import { AlpacaPaperBroker } from './alpaca-broker.js?v=2';
import { BybitTestBroker } from './bybit-broker.js?v=3';
import { XauusdTerminal } from './xauusd-terminal.js?v=11';
import { Crypto5mTerminal } from './crypto-5m-terminal.js?v=7';

const BROKER_TYPE_KEY = 'SWARM_ACTIVE_BROKER_V1';

class SwarmScalperApp {
  constructor() {
    this.activeSymbol = 'BTCUSDT';
    this.activeSection = 'crypto'; // 'crypto' | 'crypto5m' | 'xauusd'
    this.geometryMode = 'ATR'; // 'ATR' | 'MANUAL'
    this.manualTpPrice = null;
    this.manualSlPrice = null;
    this.activeBlotterTab = 'positions';
    this.selectedLlmProvider = 'NONE';
    this.alpacaBroker = new AlpacaPaperBroker();
    this.bybitBroker = new BybitTestBroker();
    this.activeBrokerType = this._loadActiveBrokerType();
    this.modalBrokerType = this.activeBrokerType;
    this.xauusdTerminal = new XauusdTerminal({
      showToast: (msg, type) => this.showToast(msg, type)
    });
    this.crypto5mTerminal = new Crypto5mTerminal({
      showToast: (msg, type) => this.showToast(msg, type)
    });

    // Initialize SwarmEngine & PaperExecutionEngine
    this.swarmEngine = new SwarmEngine({
      capitalAllocation: 100.0,
      leverage: 5,
      slAtrMult: 1.4,
      tpAtrMult: 2.6,
      consensusThreshold: 68
    });

    this.executionEngine = new PaperExecutionEngine(this.swarmEngine, {
      onStateChange: (summary) => this.renderAccountAndBlotter(summary),
      onTradeEvent: (evt) => this.handleTradeEvent(evt)
    });

    this.executionEngine.setBrokerHooks({
      getActiveBroker: () => this.getActiveBroker(),
      onBrokerOpenRequest: (params) => this.executeBrokerOpen(params),
      onBrokerCloseRequest: (pos, exitPrice, reason) => this.executeBrokerClose(pos, exitPrice, reason)
    });

    // Initialize 15m Canvas Chart
    this.chart = new CandlestickChart('candlestick-canvas', {
      onTpSlDrag: (dragPayload) => this.handleChartTpSlDrag(dragPayload)
    });

    // Initialize 15m Market Feed (Bybit Demo/Testnet when Bybit is active, else Binance)
    const initialSource = this.activeBrokerType === 'BYBIT' && this.bybitBroker.isEnabled()
      ? (this.bybitBroker.config.env === 'TESTNET' ? 'BYBIT_TESTNET' : 'BYBIT_DEMO')
      : 'BINANCE';
    this.marketFeed = new MarketFeed({
      pairs: SUPPORTED_PAIRS,
      preferredSource: initialSource,
      onTick: (allAnalyses, mode) => this.handleMarketTick(allAnalyses, mode),
      onCandleClose: (symbol, candle, analysis) => this.handle15mCandleClose(symbol, candle, analysis),
      onModeChange: (mode, detail) => this.updateFeedBadge(mode, detail)
    });

    this.latestReports = {};
  }

  _bindSectionSwitcher() {
    const btnCrypto = document.getElementById('btn-section-crypto');
    const btnCrypto5m = document.getElementById('btn-section-crypto5m');
    const btnXau = document.getElementById('btn-section-xauusd');
    const cryptoWs = document.getElementById('crypto-workspace');
    const crypto5mWs = document.getElementById('crypto5m-workspace');
    const xauWs = document.getElementById('xauusd-workspace');
    const mobDock = document.getElementById('mobile-quick-trade-dock');
    const mobNav = document.getElementById('mobile-bottom-nav');

    const appEl = document.getElementById('app');
    const switchTo = (section) => {
      this.activeSection = section;
      const isCrypto15 = section === 'crypto';
      const isCrypto5m = section === 'crypto5m';
      const isXau = section === 'xauusd';
      if (appEl) appEl.classList.toggle('xau-mode', !isCrypto15);
      if (btnCrypto) {
        btnCrypto.classList.toggle('active', isCrypto15);
        btnCrypto.setAttribute('aria-selected', String(isCrypto15));
      }
      if (btnCrypto5m) {
        btnCrypto5m.classList.toggle('active', isCrypto5m);
        btnCrypto5m.setAttribute('aria-selected', String(isCrypto5m));
      }
      if (btnXau) {
        btnXau.classList.toggle('active', isXau);
        btnXau.setAttribute('aria-selected', String(isXau));
      }
      if (cryptoWs) cryptoWs.classList.toggle('hidden', !isCrypto15);
      if (crypto5mWs) crypto5mWs.classList.toggle('hidden', !isCrypto5m);
      if (xauWs) xauWs.classList.toggle('hidden', !isXau);
      if (mobDock) mobDock.classList.toggle('hidden', !isCrypto15);
      if (mobNav) mobNav.classList.toggle('hidden', !isCrypto15);

      if (isXau) {
        this.xauusdTerminal.onShow();
      } else if (isCrypto5m) {
        this.crypto5mTerminal.onShow();
      } else if (this.chart) {
        requestAnimationFrame(() => this.chart.resize());
      }
    };

    if (btnCrypto) btnCrypto.addEventListener('click', () => switchTo('crypto'));
    if (btnCrypto5m) btnCrypto5m.addEventListener('click', () => switchTo('crypto5m'));
    if (btnXau) btnXau.addEventListener('click', () => switchTo('xauusd'));
  }

  _loadActiveBrokerType() {
    try {
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(BROKER_TYPE_KEY) : null;
      if (saved === 'ALPACA' || saved === 'BYBIT' || saved === 'NONE') return saved;
    } catch {}
    if (this.alpacaBroker.isEnabled()) return 'ALPACA';
    if (this.bybitBroker.isEnabled()) return 'BYBIT';
    return 'NONE';
  }

  _saveActiveBrokerType(type) {
    this.activeBrokerType = type;
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(BROKER_TYPE_KEY, type);
    } catch {}
  }

  getActiveBroker() {
    if (this.activeBrokerType === 'ALPACA' && this.alpacaBroker.isEnabled()) {
      return { type: 'ALPACA', instance: this.alpacaBroker };
    }
    if (this.activeBrokerType === 'BYBIT' && this.bybitBroker.isEnabled()) {
      return { type: 'BYBIT', instance: this.bybitBroker };
    }
    return null;
  }

  async init() {
    this.bindUIEvents();
    this._bindSectionSwitcher();
    this.syncControlsFromEngineState();

    // Start market feed (probes Binance 15m live REST/WS, falls back to GBM simulator seamlessly)
    await this.marketFeed.init();

    // If Alpaca or Bybit is enabled, sync live balance & positions as primary source of truth
    if (this.getActiveBroker()) {
      await this.syncFromActiveBroker(false);
    }
    setInterval(() => {
      if (this.getActiveBroker()) {
        this.syncFromActiveBroker(true);
      }
    }, 15000);

    // Perform initial full swarm evaluation
    this.evaluateAndRenderAll();
    this.showToast('SWARM//SCALP 15M Online • 5 Agents Monitoring 8 Pairs', 'info');
  }

  /**
   * Synchronizes input boxes & sliders from persisted PaperExecutionEngine state
   */
  syncControlsFromEngineState() {
    const summary = this.executionEngine.getAccountSummary();

    const marginInput = document.getElementById('input-order-margin');
    if (marginInput) marginInput.value = summary.allocatedMarginPerTrade;

    const topCapInput = document.getElementById('input-top-capital');
    if (topCapInput) topCapInput.value = summary.walletBalance;

    const levSlider = document.getElementById('slider-leverage');
    const levInput = document.getElementById('input-leverage');
    if (levSlider) levSlider.value = summary.leverage;
    if (levInput) levInput.value = summary.leverage;
    this.highlightLeveragePreset(summary.leverage);

    const tpAtrInput = document.getElementById('input-tp-atr');
    const slAtrInput = document.getElementById('input-sl-atr');
    if (tpAtrInput) tpAtrInput.value = summary.tpAtrMult;
    if (slAtrInput) slAtrInput.value = summary.slAtrMult;

    const autoChk = document.getElementById('chk-auto-scalp');
    const autoPill = document.getElementById('auto-scalp-pill');
    const autoSwitch = document.getElementById('auto-scalp-switch');
    if (autoChk) autoChk.checked = summary.autoScalpEnabled;
    if (autoPill) autoPill.classList.toggle('active', summary.autoScalpEnabled);
    if (autoSwitch) autoSwitch.classList.toggle('active', summary.autoScalpEnabled);

    const threshSlider = document.getElementById('slider-auto-threshold');
    const threshReadout = document.getElementById('threshold-readout');
    if (threshSlider) threshSlider.value = summary.autoScalpThreshold;
    if (threshReadout) threshReadout.textContent = `>= ${summary.autoScalpThreshold}% Conf`;

    const trailChk = document.getElementById('chk-trailing-sl');
    if (trailChk) trailChk.checked = summary.trailingStopEnabled;

    const revChk = document.getElementById('chk-reversal-exit');
    if (revChk) revChk.checked = summary.reversalExitEnabled;

    // LLM state
    this.selectedLlmProvider = summary.llmConfig?.provider || 'NONE';
    const llmKeyInput = document.getElementById('input-llm-key');
    if (llmKeyInput) llmKeyInput.value = summary.llmConfig?.apiKey || '';
    this.updateLlmBadge();
    this.updateBrokerBadge();
  }

  /**
   * Binds all DOM listeners
   */
  bindUIEvents() {
    // 1. Feed Mode Toggle (Live Binance <-> Simulator)
    const btnFeedMode = document.getElementById('btn-feed-mode');
    if (btnFeedMode) {
      btnFeedMode.addEventListener('click', async () => {
        const newMode = await this.marketFeed.toggleFeedMode();
        this.showToast(
          newMode === 'LIVE_BINANCE'
            ? 'Switched to Live Binance 15m WebSocket/REST Feed'
            : 'Switched to Interactive 15m GBM/Fractal Market Simulator',
          'info'
        );
      });
    }

    // 2. Topbar Editable Capital Pool (Default 100.00 USDT)
    const btnEditCapital = document.getElementById('btn-edit-capital');
    const capDisplayGroup = document.getElementById('capital-display-group');
    const capInputGroup = document.getElementById('capital-input-group');
    const inputTopCapital = document.getElementById('input-top-capital');
    const btnApplyCapital = document.getElementById('btn-apply-capital');
    const btnResetCapital = document.getElementById('btn-reset-capital');

    if (btnEditCapital && capDisplayGroup && capInputGroup) {
      btnEditCapital.addEventListener('click', () => {
        const summary = this.executionEngine.getAccountSummary();
        inputTopCapital.value = summary.walletBalance.toFixed(2);
        capDisplayGroup.classList.add('hidden');
        capInputGroup.classList.remove('hidden');
        inputTopCapital.focus();
        inputTopCapital.select();
      });
    }

    const applyCapitalChange = (isFullReset = false) => {
      const val = Math.max(10, Number(inputTopCapital.value) || 100);
      if (isFullReset) {
        this.executionEngine.resetAccount(val);
        this.showToast(`Account Reset to $${val.toFixed(2)} USDT Capital Pool (25% / $${(val * 0.25).toFixed(2)} per scalp)`, 'warn');
      } else {
        this.executionEngine.setInitialOrAllocatedCapital(val, 'BOTH');
        this.showToast(`Capital Pool set to $${val.toFixed(2)} USDT • Default Margin/Scalp set to 25% ($${(val * 0.25).toFixed(2)} USDT)`, 'long');
      }
      const orderMarginInput = document.getElementById('input-order-margin');
      if (orderMarginInput) orderMarginInput.value = this.executionEngine.state.allocatedMarginPerTrade;

      capInputGroup.classList.add('hidden');
      capDisplayGroup.classList.remove('hidden');
      this.evaluateAndRenderAll();
    };

    if (btnApplyCapital) {
      btnApplyCapital.addEventListener('click', () => applyCapitalChange(false));
    }
    if (btnResetCapital) {
      btnResetCapital.addEventListener('click', () => applyCapitalChange(true));
    }
    if (inputTopCapital) {
      inputTopCapital.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') applyCapitalChange(false);
        if (e.key === 'Escape') {
          capInputGroup.classList.add('hidden');
          capDisplayGroup.classList.remove('hidden');
        }
      });
    }

    // 3. Auto-Scalp Swarm Toggle Switch
    const chkAutoScalp = document.getElementById('chk-auto-scalp');
    if (chkAutoScalp) {
      chkAutoScalp.addEventListener('change', (e) => {
        const enabled = e.target.checked;
        document.getElementById('auto-scalp-pill')?.classList.toggle('active', enabled);
        document.getElementById('auto-scalp-switch')?.classList.toggle('active', enabled);
        this.executionEngine.updateSettings({ autoScalpEnabled: enabled });
        this.showToast(
          enabled
            ? `Auto-Scalp Swarm ARMED (>= ${this.executionEngine.state.autoScalpThreshold}% consensus)`
            : 'Auto-Scalp Swarm PAUSED (Manual confirmation mode)',
          enabled ? 'long' : 'warn'
        );
        if (enabled) {
          this.executionEngine.onPriceTick(
            this.marketFeed.getAllPrices(),
            this.marketFeed.getAllAnalyses(),
            this.latestReports
          );
        }
      });
    }

    // 4. Step +15m Candle Fast-Forward Button
    const btnStepCandle = document.getElementById('btn-step-candle');
    if (btnStepCandle) {
      btnStepCandle.addEventListener('click', () => {
        if (this.marketFeed.connectionMode === 'LIVE_BINANCE') {
          this.marketFeed.toggleFeedMode('SIMULATED_FEED');
        }
        this.marketFeed.stepNext15mCandle('AUTO', this.activeSymbol);
        this.evaluateAndRenderAll();
        this.showToast(`Simulator: Fast-forwarded +15m candle close across all 8 pairs`, 'info');
      });
    }

    // 5. Scan Swarm Button (+ Optional Live LLM Synthesis)
    const btnRunSwarm = document.getElementById('btn-run-swarm');
    if (btnRunSwarm) {
      btnRunSwarm.addEventListener('click', async () => {
        this.evaluateAndRenderAll();
        const llmCfg = this.executionEngine.state.llmConfig;
        if (llmCfg && llmCfg.provider !== 'NONE' && llmCfg.apiKey) {
          await this.triggerLiveLlmSynthesis(this.activeSymbol);
        } else {
          const rep = this.latestReports[this.activeSymbol];
          if (rep) {
            this.executionEngine.addAgentLog(
              'EXEC-05',
              this.activeSymbol,
              'SWARM_SCAN',
              rep.agents.exec.reasoning
            );
            this.renderAccountAndBlotter(this.executionEngine.getAccountSummary());
            this.showToast(
              `Swarm Scan ${this.activeSymbol}: ${rep.signal} (${rep.confidence}% Conf)`,
              rep.action === 'LONG' ? 'long' : rep.action === 'SHORT' ? 'short' : 'info'
            );
          }
        }
      });
    }

    // 6. Chart Indicator Overlay Toggles & Impulse Shock Buttons
    document.querySelectorAll('.ind-btn[data-overlay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-overlay');
        const active = this.chart.toggleOverlay(key);
        btn.classList.toggle('active', active);
      });
    });

    document.getElementById('btn-shock-pump')?.addEventListener('click', () => {
      if (this.marketFeed.connectionMode === 'LIVE_BINANCE') {
        this.marketFeed.toggleFeedMode('SIMULATED_FEED');
      }
      this.marketFeed.injectMarketShock(this.activeSymbol, 'PUMP', 1.5);
      this.evaluateAndRenderAll();
      this.showToast(`Simulator: Injected 15m Bullish Breakout Impulse on ${this.activeSymbol}`, 'long');
    });

    document.getElementById('btn-shock-dump')?.addEventListener('click', () => {
      if (this.marketFeed.connectionMode === 'LIVE_BINANCE') {
        this.marketFeed.toggleFeedMode('SIMULATED_FEED');
      }
      this.marketFeed.injectMarketShock(this.activeSymbol, 'DUMP', 1.5);
      this.evaluateAndRenderAll();
      this.showToast(`Simulator: Injected 15m Bearish Flush Impulse on ${this.activeSymbol}`, 'short');
    });

    document.getElementById('btn-reset-zoom')?.addEventListener('click', () => {
      this.chart.resetView();
    });

    // 7. Blotter Tabs (Active Positions / Closed Scalp History / Live Swarm Reasoning Feed)
    document.querySelectorAll('.blotter-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const targetTab = tabBtn.getAttribute('data-tab');
        this.switchBlotterTab(targetTab);
      });
    });

    // Trailing SL & Swarm Reversal Exit checkboxes
    document.getElementById('chk-trailing-sl')?.addEventListener('change', (e) => {
      this.executionEngine.updateSettings({ trailingStopEnabled: e.target.checked });
    });

    document.getElementById('chk-reversal-exit')?.addEventListener('change', (e) => {
      this.executionEngine.updateSettings({ reversalExitEnabled: e.target.checked });
    });

    document.getElementById('btn-close-all')?.addEventListener('click', () => {
      const closed = this.executionEngine.closeAllPositions(this.marketFeed.getAllPrices());
      if (closed.length > 0) {
        this.showToast(`Closed all ${closed.length} open scalp positions`, 'warn');
        this.evaluateAndRenderAll();
      }
    });

    // 8. Right Console: Editable Margin Allocation (Default 100 USDT) & Quick % Presets
    const inputOrderMargin = document.getElementById('input-order-margin');
    if (inputOrderMargin) {
      inputOrderMargin.addEventListener('input', () => {
        const val = Math.max(5, Number(inputOrderMargin.value) || 100);
        this.executionEngine.updateSettings({ allocatedMarginPerTrade: val });
        this.updateOrderConsoleReadout();
      });
    }

    document.querySelectorAll('.pct-btn[data-margin-pct]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.pct-btn[data-margin-pct]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const pct = Number(btn.getAttribute('data-margin-pct')) || 1;
        const avail = Math.max(10, this.executionEngine.getAvailableMargin() || this.executionEngine.state.walletBalance);
        const computed = Number((avail * pct).toFixed(2));
        if (inputOrderMargin) inputOrderMargin.value = computed;
        this.executionEngine.updateSettings({ allocatedMarginPerTrade: computed });
        this.updateOrderConsoleReadout();
      });
    });

    // 9. Right Console: Leverage Slider, Number Input & Quick Presets (1x-25x, Default 5x)
    const sliderLev = document.getElementById('slider-leverage');
    const inputLev = document.getElementById('input-leverage');

    const updateLeverage = (val) => {
      const cleanLev = Math.max(1, Math.min(25, Math.round(Number(val) || 5)));
      if (sliderLev) sliderLev.value = cleanLev;
      if (inputLev) inputLev.value = cleanLev;
      this.highlightLeveragePreset(cleanLev);
      this.executionEngine.updateSettings({ leverage: cleanLev });
      this.updateOrderConsoleReadout();
    };

    sliderLev?.addEventListener('input', (e) => updateLeverage(e.target.value));
    inputLev?.addEventListener('input', (e) => updateLeverage(e.target.value));

    document.querySelectorAll('.pct-btn[data-lev]').forEach((btn) => {
      btn.addEventListener('click', () => {
        updateLeverage(btn.getAttribute('data-lev'));
      });
    });

    // 10. Right Console: TP / SL Geometry Mode (RISK-04 ATR Auto vs Manual / Drag Price)
    const btnGeoAtr = document.getElementById('btn-geo-atr');
    const btnGeoManual = document.getElementById('btn-geo-manual');
    const btnSyncAtr = document.getElementById('btn-sync-atr');

    const setGeometryMode = (mode) => {
      this.geometryMode = mode;
      btnGeoAtr?.classList.toggle('active', mode === 'ATR');
      btnGeoManual?.classList.toggle('active', mode === 'MANUAL');
      if (mode === 'ATR') {
        this.manualTpPrice = null;
        this.manualSlPrice = null;
      }
      this.updateOrderConsoleReadout();
    };

    btnGeoAtr?.addEventListener('click', () => setGeometryMode('ATR'));
    btnGeoManual?.addEventListener('click', () => setGeometryMode('MANUAL'));
    btnSyncAtr?.addEventListener('click', () => {
      setGeometryMode('ATR');
      this.showToast(`Synced TP & SL to RISK-04 15m ATR geometry`, 'info');
    });

    const inputTpAtr = document.getElementById('input-tp-atr');
    const inputSlAtr = document.getElementById('input-sl-atr');
    inputTpAtr?.addEventListener('input', () => {
      const val = Math.max(0.4, Number(inputTpAtr.value) || 2.2);
      this.executionEngine.updateSettings({ tpAtrMult: val });
      setGeometryMode('ATR');
    });
    inputSlAtr?.addEventListener('input', () => {
      const val = Math.max(0.3, Number(inputSlAtr.value) || 1.2);
      this.executionEngine.updateSettings({ slAtrMult: val });
      setGeometryMode('ATR');
    });

    const inputTpPrice = document.getElementById('input-tp-price');
    const inputSlPrice = document.getElementById('input-sl-price');
    inputTpPrice?.addEventListener('input', () => {
      const val = Number(inputTpPrice.value);
      if (val > 0) {
        this.geometryMode = 'MANUAL';
        btnGeoAtr?.classList.remove('active');
        btnGeoManual?.classList.add('active');
        this.manualTpPrice = val;
        this.updateOrderConsoleReadout(false);
      }
    });
    inputSlPrice?.addEventListener('input', () => {
      const val = Number(inputSlPrice.value);
      if (val > 0) {
        this.geometryMode = 'MANUAL';
        btnGeoAtr?.classList.remove('active');
        btnGeoManual?.classList.add('active');
        this.manualSlPrice = val;
        this.updateOrderConsoleReadout(false);
      }
    });

    // 11. Primary EXECUTE SWARM LONG & EXECUTE SWARM SHORT Buttons
    document.getElementById('btn-exec-long')?.addEventListener('click', () => {
      this.executeManualOrSwarmOrder('LONG');
    });
    document.getElementById('btn-exec-short')?.addEventListener('click', () => {
      this.executeManualOrSwarmOrder('SHORT');
    });

    // 12. Auto-Scalp Consensus Threshold Slider
    const sliderAutoThresh = document.getElementById('slider-auto-threshold');
    sliderAutoThresh?.addEventListener('input', (e) => {
      const val = Number(e.target.value) || 68;
      const readout = document.getElementById('threshold-readout');
      if (readout) readout.textContent = `>= ${val}% Conf`;
      this.executionEngine.updateSettings({ autoScalpThreshold: val });
    });

    // 13. Hybrid LLM API Configuration Modal (Frontier Reasoning Model Router)
    const llmModal = document.getElementById('llm-modal');
    document.getElementById('btn-llm-config')?.addEventListener('click', () => {
      this.syncLlmModalUI();
      llmModal?.classList.remove('hidden');
    });
    document.getElementById('btn-close-llm-modal')?.addEventListener('click', () => {
      llmModal?.classList.add('hidden');
    });
    llmModal?.addEventListener('click', (e) => {
      if (e.target === llmModal) llmModal.classList.add('hidden');
    });

    document.querySelectorAll('#llm-provider-grid .provider-option').forEach((card) => {
      card.addEventListener('click', () => {
        this.selectedLlmProvider = card.getAttribute('data-provider') || 'NONE';
        const models = this.swarmEngine.providerModels[this.selectedLlmProvider] || [];
        this.selectedLlmModel = models[0]?.id || '';
        this.syncLlmModalUI();
      });
    });

    document.getElementById('select-llm-model')?.addEventListener('change', (e) => {
      this.selectedLlmModel = e.target.value;
    });

    document.getElementById('btn-save-llm')?.addEventListener('click', () => {
      const apiKey = document.getElementById('input-llm-key')?.value.trim() || '';
      const model = document.getElementById('select-llm-model')?.value || this.selectedLlmModel || '';
      this.executionEngine.updateSettings({
        llmConfig: {
          provider: this.selectedLlmProvider,
          model,
          apiKey
        }
      });
      this.updateLlmBadge();
      this.renderAgentPipeline();
      llmModal?.classList.add('hidden');
      this.showToast(
        this.selectedLlmProvider === 'NONE'
          ? 'Swarm Router set to Quant Multi-Agent Ensemble v2 (0ms)'
          : `Frontier AI Router active: ${this.selectedLlmProvider} (${model})`,
        'info'
      );
    });

    document.getElementById('btn-test-llm')?.addEventListener('click', async () => {
      const apiKey = document.getElementById('input-llm-key')?.value.trim() || '';
      const model = document.getElementById('select-llm-model')?.value || this.selectedLlmModel || '';
      this.executionEngine.updateSettings({
        llmConfig: {
          provider: this.selectedLlmProvider,
          model,
          apiKey
        }
      });
      this.updateLlmBadge();
      this.renderAgentPipeline();
      await this.triggerLiveLlmSynthesis(this.activeSymbol);
    });

    // 13B. Unified Execution Broker Switcher Modal (Local / Alpaca / Bybit Testnet)
    const brokerModal = document.getElementById('broker-modal');
    document.getElementById('btn-broker-config')?.addEventListener('click', () => {
      this.modalBrokerType = this.activeBrokerType;
      this.syncBrokerModalUI();
      brokerModal?.classList.remove('hidden');
    });
    document.getElementById('btn-close-broker-modal')?.addEventListener('click', () => {
      brokerModal?.classList.add('hidden');
    });
    brokerModal?.addEventListener('click', (e) => {
      if (e.target === brokerModal) brokerModal.classList.add('hidden');
    });

    document.querySelectorAll('#broker-provider-grid .provider-option').forEach((card) => {
      card.addEventListener('click', () => {
        this.modalBrokerType = card.getAttribute('data-broker') || 'NONE';
        this.syncBrokerModalUI();
      });
    });

    document.getElementById('btn-test-broker')?.addEventListener('click', async () => {
      await this.handleTestBrokerConnection();
    });

    document.getElementById('btn-reset-broker-pnl')?.addEventListener('click', () => {
      this.executionEngine.resetBrokerPnL();
      this.showToast('Net PnL, Win%, and Trade History reset to $0.00', 'info');
    });

    document.getElementById('btn-save-broker')?.addEventListener('click', async () => {
      const prevBroker = this.activeBrokerType;
      const target = this.modalBrokerType || 'NONE';
      if (target === 'ALPACA') {
        const apiKey = document.getElementById('input-alpaca-key')?.value.trim() || '';
        const apiSecret = document.getElementById('input-alpaca-secret')?.value.trim() || '';
        this.alpacaBroker.saveConfig({ enabled: true, apiKey, apiSecret });
        this.bybitBroker.saveConfig({ ...this.bybitBroker.config, enabled: false });
        this._saveActiveBrokerType('ALPACA');
        const ok = await this.handleTestBrokerConnection();
        if (!ok) return;
        if (prevBroker !== 'ALPACA') this.executionEngine.resetBrokerPnL();
        await this.marketFeed.setPreferredSource('BINANCE');
        await this.syncFromActiveBroker(false);
      } else if (target === 'BYBIT') {
        const env = document.getElementById('select-bybit-env')?.value || 'TESTNET';
        const apiKey = document.getElementById('input-bybit-key')?.value.trim() || '';
        const apiSecret = document.getElementById('input-bybit-secret')?.value.trim() || '';
        this.bybitBroker.saveConfig({ enabled: true, env, apiKey, apiSecret });
        this.alpacaBroker.saveConfig({ ...this.alpacaBroker.config, enabled: false });
        this._saveActiveBrokerType('BYBIT');
        const ok = await this.handleTestBrokerConnection();
        if (!ok) return;
        if (prevBroker !== 'BYBIT') this.executionEngine.resetBrokerPnL();
        await this.marketFeed.setPreferredSource(env === 'TESTNET' ? 'BYBIT_TESTNET' : 'BYBIT_DEMO');
        await this.syncFromActiveBroker(false);
      } else {
        this.alpacaBroker.saveConfig({ ...this.alpacaBroker.config, enabled: false });
        this.bybitBroker.saveConfig({ ...this.bybitBroker.config, enabled: false });
        this._saveActiveBrokerType('NONE');
        if (prevBroker !== 'NONE') this.executionEngine.resetBrokerPnL();
        await this.marketFeed.setPreferredSource('BINANCE');
      }

      this.updateBrokerBadge();
      brokerModal?.classList.add('hidden');
      this.showToast(
        target === 'BYBIT'
          ? 'Switched to Bybit Testnet (LONG & SHORT + Leverage)'
          : target === 'ALPACA'
            ? 'Switched to Alpaca Paper (Spot LONG)'
            : 'Switched to Local Paper Simulation',
        'info'
      );
    });

    // 14. Mobile Bottom Navigation Tabs & Mobile Quick Trade Dock (Long/Short)
    document.querySelectorAll('.mob-nav-btn[data-mob-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = btn.getAttribute('data-mob-view') || 'chart';
        this.switchMobileView(view);
      });
    });

    document.getElementById('btn-mob-quick-long')?.addEventListener('click', () => {
      this.executeManualOrSwarmOrder('LONG');
    });
    document.getElementById('btn-mob-quick-short')?.addEventListener('click', () => {
      this.executeManualOrSwarmOrder('SHORT');
    });
  }

  /**
   * Switches active mobile view ('chart' | 'trade' | 'swarm' | 'positions')
   */
  switchMobileView(view = 'chart') {
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.setAttribute('data-mobile-view', view);
    }
    document.querySelectorAll('.mob-nav-btn[data-mob-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-mob-view') === view);
    });
    if (view === 'chart') {
      requestAnimationFrame(() => {
        this.chart.resize();
        this.updateChartView();
      });
    }
  }

  highlightLeveragePreset(lev) {
    document.querySelectorAll('.pct-btn[data-lev]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.getAttribute('data-lev')) === Number(lev));
    });
  }

  syncLlmModalUI() {
    document.querySelectorAll('#llm-provider-grid .provider-option').forEach((card) => {
      const prov = card.getAttribute('data-provider');
      card.classList.toggle('active', prov === this.selectedLlmProvider);
    });

    const selectEl = document.getElementById('select-llm-model');
    if (selectEl) {
      const models = this.swarmEngine.providerModels[this.selectedLlmProvider] || [];
      const savedModel = this.executionEngine.state.llmConfig?.model;
      const activeModel = this.selectedLlmModel || savedModel || models[0]?.id || '';
      selectEl.innerHTML = models
        .map((m) => `<option value="${m.id}" ${m.id === activeModel ? 'selected' : ''}>${m.label}</option>`)
        .join('');
      this.selectedLlmModel = selectEl.value;
    }
  }

  updateLlmBadge() {
    const label = document.getElementById('llm-status-label');
    if (!label) return;
    const cfg = this.executionEngine.state.llmConfig;
    if (!cfg || cfg.provider === 'NONE' || !cfg.apiKey) {
      label.textContent = '🧠 AI Router: Quant v2';
    } else {
      const shortModel = (cfg.model || cfg.provider).replace('-latest', '');
      label.textContent = `🧠 ${shortModel}`;
    }
  }

  async triggerLiveLlmSynthesis(symbol) {
    const cfg = this.executionEngine.state.llmConfig;
    const analysis = this.marketFeed.getAnalysis(symbol);
    const report = this.latestReports[symbol];
    if (!analysis || !report) return;

    this.showToast(`EXEC-05 querying ${cfg.provider === 'NONE' ? 'Quant Synth' : cfg.provider} on ${symbol} 15m...`, 'info');
    const res = await this.swarmEngine.queryLLMReasoning(
      cfg,
      analysis,
      report.agents,
      report.riskPlan
    );

    if (res) {
      if (res.customTpPrice && res.customSlPrice) {
        this.geometryMode = 'MANUAL';
        this.manualTpPrice = res.customTpPrice;
        this.manualSlPrice = res.customSlPrice;
        document.getElementById('btn-geo-atr')?.classList.remove('active');
        document.getElementById('btn-geo-manual')?.classList.add('active');
      }
      this.executionEngine.addAgentLog(
        'EXEC-05',
        symbol,
        res.isLiveLLM ? `LLM_${res.provider}` : 'QUANT_SYNTH',
        res.thesis
      );
      this.evaluateAndRenderAll();
      this.showToast(`EXEC-05 Synthesis Complete: ${res.action} (${res.confidence}%)`, res.action === 'LONG' ? 'long' : res.action === 'SHORT' ? 'short' : 'info');
    }
  }

  /**
   * Called on every price tick (either live Binance WS or sub-second GBM simulator)
   */
  handleMarketTick(allAnalyses, mode) {
    this.latestReports = this.swarmEngine.evaluateAllPairs(allAnalyses);
    const allPrices = this.marketFeed.getAllPrices();

    // Update open positions PnL, TP/SL triggers, and Auto-Scalp entries
    this.executionEngine.onPriceTick(allPrices, allAnalyses, this.latestReports);

    // Render Watchlist, Active Pair Header, Pipeline, Console, and Chart
    this.renderWatchlist(allAnalyses, this.latestReports);
    this.renderActivePairHeader();
    this.renderAgentPipeline();
    this.updateOrderConsoleReadout(this.geometryMode === 'ATR');
    this.updateChartView();
  }

  /**
   * Called when a 15m candle closes
   */
  handle15mCandleClose(symbol, candle, analysis) {
    const rep = this.swarmEngine.evaluatePairSwarm(symbol, this.marketFeed.getAllAnalyses());
    if (rep && (rep.action === 'LONG' || rep.action === 'SHORT') && rep.confidence >= 68) {
      this.executionEngine.addAgentLog(
        'SCANNER-01',
        symbol,
        '15M_CLOSE_SIGNAL',
        `15m bar closed @ ${analysis.price} • ${rep.signal} (${rep.confidence}% conf, RVOL ${analysis.rvol.toFixed(2)}x) -> TP ${rep.riskPlan.tpPrice} / SL ${rep.riskPlan.slPrice}`
      );
    }
  }

  /**
   * Evaluates all pairs and refreshes every UI component
   */
  evaluateAndRenderAll() {
    const allAnalyses = this.marketFeed.getAllAnalyses();
    this.latestReports = this.swarmEngine.evaluateAllPairs(allAnalyses);
    this.executionEngine.onPriceTick(this.marketFeed.getAllPrices(), allAnalyses, this.latestReports);

    this.renderWatchlist(allAnalyses, this.latestReports);
    this.renderActivePairHeader();
    this.renderAgentPipeline();
    this.updateOrderConsoleReadout(this.geometryMode === 'ATR');
    this.updateChartView();
    this.renderAccountAndBlotter(this.executionEngine.getAccountSummary());
  }

  /**
   * Switches the active crypto pair in the terminal
   */
  selectPair(symbol) {
    if (!SUPPORTED_PAIRS.includes(symbol)) return;
    this.activeSymbol = symbol;
    this.marketFeed.activeSymbol = symbol;
    // Reset manual price overrides when switching to a different asset price scale
    this.geometryMode = 'ATR';
    this.manualTpPrice = null;
    this.manualSlPrice = null;
    document.getElementById('btn-geo-atr')?.classList.add('active');
    document.getElementById('btn-geo-manual')?.classList.remove('active');

    this.evaluateAndRenderAll();
  }

  /**
   * Updates the Feed Status Badge in the Top Command Bar,
   * hides simulator-only controls (+15m Bar, +Impulse, -Flush) when on Live Binance data,
   * and purges any simulated positions/history when switching to LIVE_BINANCE
   */
  updateFeedBadge(mode, detail) {
    const cleanup = this.executionEngine.setFeedMode(mode);

    const badge = document.getElementById('btn-feed-mode');
    const text = document.getElementById('feed-mode-text');
    const isLive = mode === 'LIVE_BINANCE';

    // Hide synthetic simulation buttons whenever connected to real Live Binance data
    ['btn-step-candle', 'btn-shock-pump', 'btn-shock-dump'].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) btn.classList.toggle('hidden', isLive);
    });

    if (!badge || !text) return;

    if (isLive) {
      badge.className = 'feed-status-badge live';
      text.textContent = detail && detail.includes('Bybit Testnet')
        ? 'LIVE BYBIT TEST 15M'
        : detail && detail.includes('Bybit')
          ? 'LIVE BYBIT DEMO 15M'
          : 'LIVE BINANCE 15M';
      if (cleanup && cleanup.cleanedCount > 0) {
        this.showToast(
          `Cleaned up ${cleanup.removedOpen} simulated position(s) & ${cleanup.removedHist} simulated history record(s) for Live 15m mode`,
          'info'
        );
      }
    } else {
      badge.className = 'feed-status-badge simulator';
      text.textContent = '15M SIMULATOR (LIVE TICK)';
    }
    badge.title = `${detail} (Click to toggle mode)`;
  }

  /**
   * Renders the Left Column 15m Scanner Watchlist (8 Pairs)
   */
  renderWatchlist(allAnalyses, reports) {
    const container = document.getElementById('watchlist-container');
    if (!container) return;

    // Find top ranked opportunity for header badge
    let topPair = 'BTC';
    let bestScore = -1;
    SUPPORTED_PAIRS.forEach((sym) => {
      const r = reports[sym];
      if (r && r.opportunityScore > bestScore) {
        bestScore = r.opportunityScore;
        topPair = PAIR_METADATA[sym].base;
      }
    });
    const topPickBadge = document.getElementById('scanner-top-pick');
    if (topPickBadge) topPickBadge.textContent = `TOP: ${topPair} (${bestScore})`;

    const rowsHtml = SUPPORTED_PAIRS.map((symbol) => {
      const a = allAnalyses[symbol];
      const rep = reports[symbol];
      if (!a || !rep) return '';

      const meta = PAIR_METADATA[symbol];
      const isActive = symbol === this.activeSymbol;
      const hasOpenPos = this.executionEngine.state.activePositions.some(p => p.symbol === symbol);
      const chgSign = a.change24h >= 0 ? '+' : '';
      const chgClass = a.change24h >= 0 ? 'text-long' : 'text-short';
      const signalClass = rep.action === 'LONG' ? 'long' : rep.action === 'SHORT' ? 'short' : 'wait';
      const signalLabel = rep.action === 'LONG'
        ? `LONG ${rep.confidence}%`
        : rep.action === 'SHORT'
        ? `SHORT ${rep.confidence}%`
        : 'WAIT';

      return `
        <div class="watchlist-item ${isActive ? 'active' : ''}" data-symbol="${symbol}" role="option" aria-selected="${isActive}" style="grid-template-columns: 1.15fr 1fr 0.85fr 0.85fr;">
          <div class="watchlist-symbol-col">
            <span class="watchlist-symbol">
              ${meta.base}<small>/USDT</small>
              ${hasOpenPos ? '<span class="status-dot" style="color:var(--accent-cyan);" title="Active Position Open"></span>' : ''}
            </span>
            <span class="watchlist-meta">
              <span>#${rep.scannerRank}</span>
              <span>RVOL ${a.rvol.toFixed(2)}x</span>
            </span>
          </div>

          <div class="watchlist-price-col">
            <span class="watchlist-price">$${this.formatPrice(symbol, a.price)}</span>
            <span class="watchlist-meta">ATR ${a.atrPct.toFixed(2)}%</span>
          </div>

          <div class="watchlist-price-col">
            <span class="watchlist-change ${chgClass}">${chgSign}${a.change24h.toFixed(2)}%</span>
            <span class="watchlist-meta">RSI ${a.rsi.toFixed(0)}</span>
          </div>

          <div class="watchlist-signal-col">
            <span class="signal-badge ${signalClass}">${signalLabel}</span>
          </div>
        </div>
      `;
    }).join('');

    container.innerHTML = rowsHtml;

    container.querySelectorAll('.watchlist-item').forEach((row) => {
      row.addEventListener('click', () => {
        const sym = row.getAttribute('data-symbol');
        if (sym) this.selectPair(sym);
      });
    });

    // Also render horizontal mobile pair quick-switcher strip
    const mobStrip = document.getElementById('mobile-pair-strip');
    if (mobStrip) {
      mobStrip.innerHTML = SUPPORTED_PAIRS.map((symbol) => {
        const a = allAnalyses[symbol];
        const rep = reports[symbol];
        if (!a || !rep) return '';
        const meta = PAIR_METADATA[symbol];
        const isActive = symbol === this.activeSymbol;
        const dotClass = rep.action === 'LONG' ? 'long' : rep.action === 'SHORT' ? 'short' : 'wait';
        return `
          <button type="button" class="mob-pair-pill ${isActive ? 'active' : ''}" data-mob-sym="${symbol}">
            <span class="mob-pill-dot ${dotClass}"></span>
            <span>${meta.base}</span>
            <span style="opacity:0.8;">$${this.formatPrice(symbol, a.price)}</span>
          </button>
        `;
      }).join('');

      mobStrip.querySelectorAll('.mob-pair-pill').forEach((pill) => {
        pill.addEventListener('click', () => {
          const sym = pill.getAttribute('data-mob-sym');
          if (sym) this.selectPair(sym);
        });
      });
    }
  }

  /**
   * Renders the 5-Agent Swarm Pipeline in the Left Column
   */
  renderAgentPipeline() {
    const container = document.getElementById('agent-pipeline-container');
    const badge = document.getElementById('pipeline-pair-badge');
    if (!container) return;

    if (badge) badge.textContent = `${this.activeSymbol} • 15M`;

    const rep = this.latestReports[this.activeSymbol];
    if (!rep) return;

    const cfg = this.executionEngine.state.llmConfig;
    const hasLiveKey = Boolean(cfg && cfg.provider && cfg.provider !== 'NONE' && cfg.apiKey && cfg.apiKey.trim());
    let activeProvider = hasLiveKey ? cfg.provider.toUpperCase() : 'NONE';
    const rawKey = (cfg?.apiKey || '').trim();
    if (hasLiveKey) {
      if (rawKey.startsWith('AIza')) activeProvider = 'GEMINI';
      else if (rawKey.startsWith('sk-ant-')) activeProvider = 'ANTHROPIC';
      else if (rawKey.startsWith('sk-proj-') || rawKey.startsWith('sk-svcacct-')) activeProvider = 'OPENAI';
    }

    const selectedPrimary = (cfg?.model && cfg.model !== 'QUANT_ENSEMBLE_V2') ? cfg.model.replace('-latest', '') : null;

    // Route each agent to the optimal model within the user's connected provider family
    const providerAgentModels = {
      OPENAI: {
        scanner: 'gpt-6-luna (Fast Screen)',
        tech: selectedPrimary || 'gpt-6.2-sol',
        flow: selectedPrimary || 'gpt-6.2-sol',
        risk: 'gpt-6.2-astra',
        exec: selectedPrimary || 'gpt-6.2-sol'
      },
      GEMINI: {
        scanner: 'gemini-3.5-flash-lite',
        tech: selectedPrimary || 'gemini-3.8-flash',
        flow: 'gemini-4-hydrogen',
        risk: selectedPrimary || 'gemini-4-neon',
        exec: selectedPrimary || 'gemini-3.8-flash'
      },
      ANTHROPIC: {
        scanner: 'claude-haiku-5-5',
        tech: selectedPrimary || 'claude-sonnet-5-5',
        flow: selectedPrimary || 'claude-sonnet-5-5',
        risk: 'claude-opus-5-5',
        exec: selectedPrimary || 'claude-sonnet-5-5'
      },
      DEEPSEEK: {
        scanner: 'deepseek-v3',
        tech: 'deepseek-v3',
        flow: 'deepseek-r1',
        risk: 'deepseek-r1',
        exec: selectedPrimary || 'deepseek-v3'
      },
      NONE: {
        scanner: 'Quant-v2 RVOL/ATR',
        tech: 'Quant-v2 EMA/VWAP',
        flow: 'Quant-v2 RSI/MACD',
        risk: 'Quant-v2 ATR-Math',
        exec: 'Quant-v2 Consensus'
      }
    };

    const routedModels = providerAgentModels[activeProvider] || providerAgentModels.NONE;

    const { scanner, tech, flow, risk, exec } = rep.agents;
    const agentList = [
      {
        id: scanner.agentId,
        name: scanner.name,
        modelTag: routedModels.scanner,
        vote: `#${scanner.rank} (${scanner.score})`,
        voteClass: scanner.score >= 65 ? 'long' : 'wait',
        confidence: scanner.confidence,
        reasoning: scanner.reasoning
      },
      {
        id: tech.agentId,
        name: tech.name,
        modelTag: routedModels.tech,
        vote: tech.vote,
        voteClass: tech.vote === 'LONG' ? 'long' : tech.vote === 'SHORT' ? 'short' : 'wait',
        confidence: tech.confidence,
        reasoning: tech.reasoning
      },
      {
        id: flow.agentId,
        name: flow.name,
        modelTag: routedModels.flow,
        vote: flow.vote,
        voteClass: flow.vote === 'LONG' ? 'long' : flow.vote === 'SHORT' ? 'short' : 'wait',
        confidence: flow.confidence,
        reasoning: flow.reasoning
      },
      {
        id: risk.agentId,
        name: risk.name,
        modelTag: routedModels.risk,
        vote: risk.veto ? 'VETO' : `1:${risk.rrRatio} R:R`,
        voteClass: risk.veto ? 'short' : 'long',
        confidence: risk.confidence,
        reasoning: risk.reasoning
      },
      {
        id: exec.agentId,
        name: exec.name,
        modelTag: routedModels.exec,
        vote: exec.signal,
        voteClass: exec.vote === 'LONG' ? 'long' : exec.vote === 'SHORT' ? 'short' : 'wait',
        confidence: exec.confidence,
        reasoning: exec.reasoning
      }
    ];

    container.innerHTML = agentList.map((ag) => `
      <div class="agent-card ${ag.voteClass}">
        <div class="agent-card-header">
          <div class="agent-id-group" style="flex-wrap:wrap; gap:4px;">
            <span class="agent-code">${ag.id}</span>
            <span class="agent-role">${ag.name}</span>
            <span class="panel-badge" style="color:var(--accent-cyan); font-size:9px;">${ag.modelTag}</span>
          </div>
          <span class="vote-pill ${ag.voteClass}">${ag.vote}</span>
        </div>
        <div class="agent-confidence-row">
          <div class="confidence-bar-track">
            <div class="confidence-bar-fill ${ag.voteClass}" style="width: ${Math.min(100, Math.max(8, ag.confidence))}%;"></div>
          </div>
          <span class="agent-confidence-val">${ag.confidence}%</span>
        </div>
        <div class="agent-rationale">${ag.reasoning}</div>
      </div>
    `).join('');
  }

  /**
   * Renders the Center Upper Pair Ticker Header & 15m Countdown Timer
   */
  renderActivePairHeader() {
    const a = this.marketFeed.getAnalysis(this.activeSymbol);
    if (!a) return;

    const symEl = document.getElementById('chart-pair-symbol');
    const priceEl = document.getElementById('chart-pair-price');
    const chgEl = document.getElementById('chart-stat-chg');
    const atrEl = document.getElementById('chart-stat-atr');
    const rsiEl = document.getElementById('chart-stat-rsi');
    const rvolEl = document.getElementById('chart-stat-rvol');
    const vwapEl = document.getElementById('chart-stat-vwap');
    const countdownEl = document.getElementById('candle-countdown');

    if (symEl) symEl.textContent = this.activeSymbol;
    if (priceEl) {
      priceEl.textContent = `$${this.formatPrice(this.activeSymbol, a.price)}`;
      priceEl.className = `active-pair-price ${a.change24h >= 0 ? 'text-long' : 'text-short'}`;
    }
    if (chgEl) {
      const sign = a.change24h >= 0 ? '+' : '';
      chgEl.textContent = `${sign}${a.change24h.toFixed(2)}%`;
      chgEl.className = `pair-stat-val ${a.change24h >= 0 ? 'text-long' : 'text-short'}`;
    }
    if (atrEl) {
      atrEl.textContent = `$${this.formatPrice(this.activeSymbol, a.atr)} (${a.atrPct.toFixed(2)}%)`;
    }
    if (rsiEl) {
      rsiEl.textContent = a.rsi.toFixed(1);
      rsiEl.className = `pair-stat-val ${a.rsi > 68 ? 'text-short' : a.rsi < 32 ? 'text-long' : ''}`;
    }
    if (rvolEl) {
      const buyPct = Math.round(a.buyPressure * 100);
      rvolEl.textContent = `${a.rvol.toFixed(2)}x (${buyPct}% Buy)`;
      rvolEl.className = `pair-stat-val ${a.rvol >= 1.25 ? 'text-cyan' : ''}`;
    }
    if (vwapEl) {
      const vwapVal = a.vwap?.current ?? a.vwap?.value ?? a.price;
      vwapEl.textContent = `$${this.formatPrice(this.activeSymbol, vwapVal)}`;
    }
    if (countdownEl) {
      countdownEl.textContent = a.countdown || '14:59';
    }
  }

  /**
   * Updates the Right Column 15m Order & TP/SL Execution Console
   */
  updateOrderConsoleReadout(syncPriceInputs = true) {
    const a = this.marketFeed.getAnalysis(this.activeSymbol);
    const rep = this.latestReports[this.activeSymbol];
    if (!a || !rep) return;

    const decimals = PAIR_METADATA[this.activeSymbol]?.decimals ?? 2;
    const summary = this.executionEngine.getAccountSummary();

    const execPairTag = document.getElementById('exec-pair-tag');
    if (execPairTag) execPairTag.textContent = `${this.activeSymbol} • 15M`;

    // 1. Consensus Gauge
    const signalTitle = document.getElementById('exec-signal-title');
    const scoreReadout = document.getElementById('exec-score-readout');
    const needle = document.getElementById('consensus-needle');
    const banner = document.getElementById('exec-recommendation-banner');
    const recSide = document.getElementById('exec-rec-side');
    const recRr = document.getElementById('exec-rec-rr');

    const actionClass = rep.action === 'LONG' ? 'long' : rep.action === 'SHORT' ? 'short' : 'wait';
    if (signalTitle) {
      signalTitle.textContent = rep.signal;
      signalTitle.className = `consensus-score-value text-${actionClass === 'wait' ? 'amber' : actionClass}`;
    }
    if (scoreReadout) {
      const sign = rep.consensusScore > 0 ? '+' : '';
      scoreReadout.textContent = `${sign}${rep.consensusScore} • ${rep.confidence}%`;
    }
    if (needle) {
      const pct = Math.max(4, Math.min(96, ((rep.consensusScore + 100) / 200) * 100));
      needle.style.left = `${pct}%`;
    }

    // 2. Margin & Leverage
    const availLabel = document.getElementById('avail-margin-label');
    if (availLabel) availLabel.textContent = `Avail: $${summary.availableMargin.toFixed(2)}`;

    const marginInput = document.getElementById('input-order-margin');
    const marginUsdt = Math.max(5, Number(marginInput?.value) || summary.allocatedMarginPerTrade || 25);
    const leverage = summary.leverage || 5;
    const notionalUsdt = marginUsdt * leverage;

    const notionalReadout = document.getElementById('notional-readout');
    if (notionalReadout) notionalReadout.textContent = `Notional: $${notionalUsdt.toFixed(2)}`;

    // Update 25% recommended and 100% preset buttons with dollar values
    const baseCap = summary.walletBalance || 100;
    const qtrBtn = document.querySelector('.pct-btn[data-margin-pct="0.25"]');
    if (qtrBtn) {
      qtrBtn.textContent = `25% ($${Math.round(baseCap * 0.25)})`;
    }
    const fullBtn = document.querySelector('.pct-btn[data-margin-pct="1.00"]');
    if (fullBtn) {
      fullBtn.textContent = `100% ($${Math.round(summary.availableMargin || baseCap)})`;
    }

    // 3. Compute Risk Plan using current user parameters
    const proposedSide = rep.proposedSide || 'LONG';
    const riskPlan = this.swarmEngine.runRiskArchitectAgent(a, proposedSide, {
      capitalAllocation: marginUsdt,
      leverage,
      slAtrMult: summary.slAtrMult,
      tpAtrMult: summary.tpAtrMult,
      customTpPrice: this.geometryMode === 'MANUAL' ? this.manualTpPrice : null,
      customSlPrice: this.geometryMode === 'MANUAL' ? this.manualSlPrice : null
    });

    this.currentProposedPlan = riskPlan;

    if (banner) {
      banner.className = `recommended-action-banner ${actionClass}`;
    }
    if (recSide) {
      recSide.textContent = riskPlan.veto
        ? `VETO: ${riskPlan.vetoReason.slice(0, 26)}...`
        : `SWARM FOCUS: ${proposedSide} ${PAIR_METADATA[this.activeSymbol].base}`;
    }
    if (recRr) {
      recRr.textContent = `R:R 1:${riskPlan.rrRatio}`;
    }

    // Update TP/SL price inputs if in ATR mode or if forced
    const inputTpPrice = document.getElementById('input-tp-price');
    const inputSlPrice = document.getElementById('input-sl-price');
    if (syncPriceInputs || this.geometryMode === 'ATR') {
      if (inputTpPrice && document.activeElement !== inputTpPrice) {
        inputTpPrice.value = riskPlan.tpPrice.toFixed(decimals);
      }
      if (inputSlPrice && document.activeElement !== inputSlPrice) {
        inputSlPrice.value = riskPlan.slPrice.toFixed(decimals);
      }
    }

    // Labels & Summary Table
    const tpSign = proposedSide === 'LONG' ? '+' : '-';
    const slSign = proposedSide === 'LONG' ? '-' : '+';

    const tpPctLabel = document.getElementById('tp-pct-label');
    const slPctLabel = document.getElementById('sl-pct-label');
    if (tpPctLabel) tpPctLabel.textContent = `${tpSign}${riskPlan.tpPct.toFixed(2)}%`;
    if (slPctLabel) slPctLabel.textContent = `${slSign}${riskPlan.slPct.toFixed(2)}%`;

    const tpRewardLabel = document.getElementById('tp-reward-label');
    const slRiskLabel = document.getElementById('sl-risk-label');
    if (tpRewardLabel) tpRewardLabel.textContent = `+$${riskPlan.rewardUsdt.toFixed(2)}`;
    if (slRiskLabel) slRiskLabel.textContent = `-$${riskPlan.riskUsdt.toFixed(2)}`;

    const sumEntryQty = document.getElementById('summary-entry-qty');
    const sumTpProfit = document.getElementById('summary-tp-profit');
    const sumSlLoss = document.getElementById('summary-sl-loss');
    const sumRrLiq = document.getElementById('summary-rr-liq');

    if (sumEntryQty) {
      sumEntryQty.textContent = `$${this.formatPrice(this.activeSymbol, riskPlan.entryPrice)} • ${riskPlan.quantity} ${PAIR_METADATA[this.activeSymbol].base}`;
    }
    if (sumTpProfit) {
      sumTpProfit.textContent = `+$${riskPlan.rewardUsdt.toFixed(2)} USDT (+${riskPlan.rewardRoePct.toFixed(1)}%)`;
    }
    if (sumSlLoss) {
      sumSlLoss.textContent = `-$${riskPlan.riskUsdt.toFixed(2)} USDT (-${riskPlan.riskRoePct.toFixed(1)}%)`;
    }
    if (sumRrLiq) {
      sumRrLiq.textContent = `1 : ${riskPlan.rrRatio} • Liq $${this.formatPrice(this.activeSymbol, riskPlan.liquidationPrice)}`;
    }

    const btnLongSub = document.getElementById('btn-long-sub');
    const btnShortSub = document.getElementById('btn-short-sub');
    if (btnLongSub) {
      btnLongSub.textContent = `$${marginUsdt.toFixed(0)} × ${leverage}x • TP/SL Armed`;
    }
    if (btnShortSub) {
      btnShortSub.textContent = `$${marginUsdt.toFixed(0)} × ${leverage}x • TP/SL Armed`;
    }

    // Sync Mobile Quick Trade Dock
    const mobDockSym = document.getElementById('mob-dock-symbol');
    const mobDockSig = document.getElementById('mob-dock-signal');
    const mobDockTpsl = document.getElementById('mob-dock-tpsl');
    if (mobDockSym) mobDockSym.textContent = this.activeSymbol;
    if (mobDockSig) {
      mobDockSig.className = `signal-badge ${actionClass}`;
      mobDockSig.textContent = `${rep.action} ${rep.confidence}%`;
    }
    if (mobDockTpsl) {
      mobDockTpsl.textContent = `$${marginUsdt.toFixed(0)}×${leverage}x • TP +$${riskPlan.rewardUsdt.toFixed(2)} / SL -$${riskPlan.riskUsdt.toFixed(2)}`;
    }
  }

  /**
   * Updates the 15m Candlestick Chart data, technical series, and interactive TP/SL overlays
   */
  updateChartView() {
    const candles = this.marketFeed.getCandles(this.activeSymbol);
    const analysis = this.marketFeed.getAnalysis(this.activeSymbol);
    if (!candles || !analysis) return;

    const decimals = PAIR_METADATA[this.activeSymbol]?.decimals ?? 2;

    // Check if there is an active open position for this pair
    const activePos = this.executionEngine.state.activePositions.find(
      p => p.symbol === this.activeSymbol
    ) || null;

    // Show the prediction trade when flat; otherwise show only the active open position
    const plan = this.currentProposedPlan;
    const proposedSetup = !activePos && plan
      ? {
          side: plan.side,
          entryPrice: plan.entryPrice,
          tpPrice: plan.tpPrice,
          slPrice: plan.slPrice,
          sizeUsdt: plan.notionalUsdt,
          marginUsdt: plan.marginUsdt,
          leverage: plan.leverage
        }
      : null;

    this.chart.setData(
      candles,
      {
        ema9: analysis.series.ema9,
        ema21: analysis.series.ema21,
        ema50: analysis.series.ema50,
        vwap: analysis.series.vwap,
        bbUpper: analysis.series.bbUpper,
        bbLower: analysis.series.bbLower,
        rsi: analysis.series.rsi
      },
      {
        symbol: this.activeSymbol,
        pricePrecision: decimals,
        proposedSetup,
        activePosition: activePos
          ? {
              side: activePos.side,
              entryPrice: activePos.entryPrice,
              tpPrice: activePos.tpPrice,
              slPrice: activePos.slPrice,
              sizeUsdt: activePos.notionalUsdt,
              marginUsdt: activePos.marginUsdt,
              leverage: activePos.leverage,
              pnlUsdt: activePos.unrealizedPnl,
              roePct: activePos.roePct
            }
          : null
      }
    );
  }

  /**
   * Handles real-time dragging of TP or SL lines directly on the 15m chart canvas
   */
  handleChartTpSlDrag(payload) {
    if (!payload) return;
    const decimals = PAIR_METADATA[this.activeSymbol]?.decimals ?? 2;

    if (payload.mode === 'active') {
      const activePos = this.executionEngine.state.activePositions.find(
        p => p.symbol === this.activeSymbol
      );
      if (activePos) {
        this.executionEngine.updatePositionTpSl(activePos.id, {
          tpPrice: payload.tpPrice,
          slPrice: payload.slPrice
        });
      }
    } else {
      // Proposed setup dragged on chart -> switch console to Manual / Drag Price mode
      this.geometryMode = 'MANUAL';
      document.getElementById('btn-geo-atr')?.classList.remove('active');
      document.getElementById('btn-geo-manual')?.classList.add('active');

      if (payload.tpPrice) {
        this.manualTpPrice = Number(payload.tpPrice.toFixed(decimals));
        const inputTp = document.getElementById('input-tp-price');
        if (inputTp) inputTp.value = this.manualTpPrice.toFixed(decimals);
      }
      if (payload.slPrice) {
        this.manualSlPrice = Number(payload.slPrice.toFixed(decimals));
        const inputSl = document.getElementById('input-sl-price');
        if (inputSl) inputSl.value = this.manualSlPrice.toFixed(decimals);
      }
      this.updateOrderConsoleReadout(false);
    }
  }

  /**
   * Executes a 15m LONG or SHORT order when the user clicks LONG / BUY or SHORT / SELL
   */
  executeManualOrSwarmOrder(side) {
    const a = this.marketFeed.getAnalysis(this.activeSymbol);
    const rep = this.latestReports[this.activeSymbol];
    if (!a || !rep) return;

    const decimals = PAIR_METADATA[this.activeSymbol]?.decimals ?? 2;
    const summary = this.executionEngine.getAccountSummary();
    const marginInput = document.getElementById('input-order-margin');
    const marginUsdt = Math.max(5, Number(marginInput?.value) || summary.allocatedMarginPerTrade || 100);
    const leverage = summary.leverage || 5;

    let tpPrice = Number(document.getElementById('input-tp-price')?.value) || 0;
    let slPrice = Number(document.getElementById('input-sl-price')?.value) || 0;

    // If user clicked the opposite side from the current proposed preview, compute proper TP/SL geometry for that side
    const sideMatchesPreview =
      (side === 'LONG' && tpPrice > a.price && slPrice < a.price) ||
      (side === 'SHORT' && tpPrice < a.price && slPrice > a.price);

    if (!sideMatchesPreview || this.geometryMode === 'ATR') {
      const sidePlan = this.swarmEngine.runRiskArchitectAgent(a, side, {
        capitalAllocation: marginUsdt,
        leverage,
        slAtrMult: summary.slAtrMult,
        tpAtrMult: summary.tpAtrMult
      });
      tpPrice = sidePlan.tpPrice;
      slPrice = sidePlan.slPrice;
    }

    const orderParams = {
      symbol: this.activeSymbol,
      side,
      entryPrice: a.price,
      marginUsdt,
      leverage,
      tpPrice: Number(tpPrice.toFixed(decimals)),
      slPrice: Number(slPrice.toFixed(decimals)),
      source: rep.action === side ? 'SWARM_SIGNAL' : 'MANUAL_SCALP',
      consensusScore: rep.consensusScore,
      confidence: rep.confidence,
      thesis: rep.agents.exec.reasoning
    };

    if (this.getActiveBroker()) {
      this.executeBrokerOpen(orderParams).then((ok) => {
        if (ok) {
          this.switchBlotterTab('positions');
          this.evaluateAndRenderAll();
        }
      });
      return;
    }

    const res = this.executionEngine.openPosition(orderParams);

    if (!res.ok) {
      this.showToast(`Order Rejected: ${res.error}`, 'warn');
      return;
    }

    this.switchBlotterTab('positions');
    this.evaluateAndRenderAll();
  }

  /**
   * Renders Top Command Bar KPIs and Bottom Blotter (Active Positions, Trade History, Live Swarm Logs)
   */
  renderAccountAndBlotter(summary) {
    if (!summary) return;

    // 1. Topbar Metrics
    const topWallet = document.getElementById('top-wallet-balance');
    const topEquity = document.getElementById('top-total-equity');
    const topFree = document.getElementById('top-free-margin');
    const topUpnl = document.getElementById('top-unrealized-pnl');
    const topStats = document.getElementById('top-realized-stats');

    if (topWallet) topWallet.textContent = `$${summary.walletBalance.toFixed(2)}`;
    if (topEquity) {
      const eqSign = summary.totalReturnPct >= 0 ? '+' : '';
      topEquity.textContent = `$${summary.totalEquity.toFixed(2)} (${eqSign}${summary.totalReturnPct.toFixed(1)}%)`;
      topEquity.className = `metric-pill-value ${summary.totalEquity >= summary.initialCapital ? 'text-long' : 'text-short'}`;
    }
    if (topFree) topFree.textContent = `$${summary.availableMargin.toFixed(2)}`;

    if (topUpnl) {
      const uSign = summary.unrealizedPnl >= 0 ? '+' : '';
      topUpnl.textContent = `${uSign}$${summary.unrealizedPnl.toFixed(2)}`;
      topUpnl.className = `metric-pill-value ${summary.unrealizedPnl > 0 ? 'text-long' : summary.unrealizedPnl < 0 ? 'text-short' : ''}`;
    }

    if (topStats) {
      const rSign = summary.realizedNetPnl >= 0 ? '+' : '';
      topStats.textContent = `${rSign}$${summary.realizedNetPnl.toFixed(2)} (${summary.winRatePct.toFixed(0)}% W / ${summary.totalTrades}T)`;
      topStats.className = `metric-pill-value ${summary.realizedNetPnl > 0 ? 'text-long' : summary.realizedNetPnl < 0 ? 'text-short' : ''}`;
    }

    // Tab counts & Close All visibility
    const badgeOpen = document.getElementById('badge-open-count');
    const badgeHist = document.getElementById('badge-history-count');
    const badgeLogs = document.getElementById('badge-logs-count');
    const mobPosBadge = document.getElementById('mob-nav-pos-badge');
    const btnCloseAll = document.getElementById('btn-close-all');

    if (badgeOpen) badgeOpen.textContent = summary.activePositions.length;
    if (mobPosBadge) mobPosBadge.textContent = summary.activePositions.length;
    if (badgeHist) badgeHist.textContent = summary.tradeHistory.length;
    if (badgeLogs) badgeLogs.textContent = summary.agentLogs.length;
    if (btnCloseAll) {
      btnCloseAll.classList.toggle('hidden', summary.activePositions.length === 0);
    }

    // 2. Render Active Positions Table
    this.renderActivePositionsTable(summary.activePositions);

    // 3. Render Closed Scalp History Table
    this.renderTradeHistoryTable(summary.tradeHistory);

    // 4. Render Live Swarm Reasoning Feed
    this.renderSwarmLogsFeed(summary.agentLogs);
  }

  renderActivePositionsTable(positions) {
    const tbody = document.getElementById('positions-tbody');
    const emptyState = document.getElementById('positions-empty');
    if (!tbody || !emptyState) return;

    if (!positions || positions.length === 0) {
      tbody.innerHTML = '';
      emptyState.classList.remove('hidden');
      return;
    }

    emptyState.classList.add('hidden');

    // Avoid clobbering focused inline TP/SL input while user is typing
    const activeInputId = document.activeElement?.getAttribute('data-pos-input-id');
    const activeInputValue = document.activeElement?.value;

    tbody.innerHTML = positions.map((pos) => {
      const decimals = PAIR_METADATA[pos.symbol]?.decimals ?? 2;
      const sideClass = pos.side === 'LONG' ? 'long' : 'short';
      const pnlClass = pos.unrealizedPnl >= 0 ? 'text-long' : 'text-short';
      const pnlSign = pos.unrealizedPnl >= 0 ? '+' : '';

      // Normalize progress bar between SL (0%) -> Entry (50%) -> TP (100%)
      const barWidth = Math.max(4, Math.min(98, 50 + (pos.tpProgressPct || 0) * 0.5));

      return `
        <tr data-pos-symbol="${pos.symbol}">
          <td data-label="Pair / Side">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; cursor:pointer;" class="pos-symbol-link" data-sym="${pos.symbol}">
              <div style="display:flex; align-items:center; gap:6px;">
                <span class="side-badge ${sideClass}">${pos.side} ${pos.leverage}x</span>
                <strong>${pos.symbol}</strong>
              </div>
              <span class="panel-badge">${pos.source.replace('_SCALP', '').replace('SWARM_', '')}</span>
            </div>
          </td>
          <td data-label="Size / Margin">
            <div>$${Number(pos.notionalUsdt || 0).toFixed(2)} <span class="text-secondary">(${pos.quantity ?? pos.qty ?? 0})</span></div>
            <div class="text-secondary" style="font-size:9.5px;">Margin: $${Number(pos.marginUsdt || 0).toFixed(2)} USDT</div>
          </td>
          <td data-label="Entry / Mark">
            <div>Entry: $${this.formatPrice(pos.symbol, pos.entryPrice)}</div>
            <div class="text-cyan">Mark: $${this.formatPrice(pos.symbol, pos.currentPrice)}</div>
          </td>
          <td data-label="Unrealized PnL (ROE%)">
            <div class="${pnlClass}" style="font-weight:700;">${pnlSign}$${Number(pos.unrealizedPnl || 0).toFixed(2)} USDT</div>
            <div class="${pnlClass}" style="font-size:10px;">${pnlSign}${Number(pos.roePct ?? pos.unrealizedRoePct ?? 0).toFixed(2)}% ROE</div>
          </td>
          <td data-label="Take-Profit (Editable)">
            <div style="display:flex; align-items:center; gap:4px;">
              <input
                type="number"
                step="any"
                class="inline-tpsl-input tp-input"
                data-pos-id="${pos.id}"
                data-field="tpPrice"
                data-pos-input-id="${pos.id}-tp"
                value="${Number(pos.tpPrice || 0).toFixed(decimals)}"
                title="Edit Take-Profit Price (Press Enter or blur to apply)"
              />
              <span class="text-long" style="font-size:9.5px;">+$${Number(pos.expectedRewardUsdt || 0).toFixed(2)}</span>
            </div>
          </td>
          <td data-label="Stop-Loss (Editable)">
            <div style="display:flex; align-items:center; gap:4px;">
              <input
                type="number"
                step="any"
                class="inline-tpsl-input sl-input"
                data-pos-id="${pos.id}"
                data-field="slPrice"
                data-pos-input-id="${pos.id}-sl"
                value="${Number(pos.slPrice || 0).toFixed(decimals)}"
                title="Edit Stop-Loss Price (Press Enter or blur to apply)"
              />
              <span class="text-short" style="font-size:9.5px;">${pos.trailingActive ? '🔒TRAIL' : `-$${Number(pos.expectedRiskUsdt || 0).toFixed(2)}`}</span>
            </div>
          </td>
          <td data-label="SL ↔ TP Progress">
            <div class="position-progress-wrap">
              <div class="position-progress-labels">
                <span class="text-short">SL ${Number(pos.distToSlPct || 0).toFixed(2)}%</span>
                <span>R:R 1:${pos.rrRatio ?? '1.85'}</span>
                <span class="text-long">TP ${Number(pos.distToTpPct || 0).toFixed(2)}%</span>
              </div>
              <div class="sl-tp-progress-track">
                <div class="sl-tp-progress-fill" style="width:${barWidth}%; background-color:${pos.unrealizedPnl >= 0 ? 'var(--long)' : 'var(--short)'};"></div>
              </div>
            </div>
          </td>
          <td data-label="Quick Actions">
            <div class="pos-action-group">
              <button type="button" class="pos-btn" data-action="breakeven" data-pos-id="${pos.id}" title="Move Stop-Loss to Entry Breakeven">
                BE
              </button>
              <button type="button" class="pos-btn reverse-btn" data-action="reverse" data-pos-id="${pos.id}" title="Close &amp; Reverse Position Direction">
                ⇄ Rev
              </button>
              <button type="button" class="pos-btn close-btn" data-action="close" data-pos-id="${pos.id}" title="Market Close Position Immediately">
                ✕ Close
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    // Restore focus if user was editing an inline TP/SL input
    if (activeInputId) {
      const restored = tbody.querySelector(`[data-pos-input-id="${activeInputId}"]`);
      if (restored) {
        restored.value = activeInputValue;
        restored.focus();
      }
    }

    // Bind position row interactions
    tbody.querySelectorAll('.pos-symbol-link').forEach((el) => {
      el.addEventListener('click', () => {
        const sym = el.getAttribute('data-sym');
        if (sym) this.selectPair(sym);
      });
    });

    tbody.querySelectorAll('.inline-tpsl-input').forEach((input) => {
      const commitChange = () => {
        const posId = input.getAttribute('data-pos-id');
        const field = input.getAttribute('data-field');
        const val = Number(input.value);
        if (posId && field && val > 0) {
          this.executionEngine.updatePositionTpSl(posId, { [field]: val });
          this.showToast(`Updated ${field === 'tpPrice' ? 'Take-Profit' : 'Stop-Loss'} to $${val}`, 'info');
          this.updateChartView();
        }
      };
      input.addEventListener('change', commitChange);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          input.blur();
          commitChange();
        }
      });
    });

    tbody.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-action');
        const posId = btn.getAttribute('data-pos-id');
        const pos = this.executionEngine.state.activePositions.find(p => p.id === posId);
        if (!pos) return;

        if (action === 'breakeven') {
          this.executionEngine.updatePositionTpSl(posId, { moveToBreakeven: true });
          this.showToast(`Moved ${pos.symbol} Stop-Loss to Breakeven ($${pos.entryPrice})`, 'info');
          this.updateChartView();
        } else if (action === 'close') {
          if (this.getActiveBroker()) {
            this.executeBrokerClose(pos, pos.currentPrice, 'MANUAL_CLOSE').then(() => this.updateChartView());
          } else {
            this.executionEngine.closePosition(posId, pos.currentPrice, 'MANUAL_CLOSE');
            this.updateChartView();
          }
        } else if (action === 'reverse') {
          if (this.getActiveBroker()?.type === 'ALPACA') {
            this.showToast('Reverse to SHORT is disabled when Alpaca Spot (LONG-only) is active', 'warn');
            return;
          }
          const newSide = pos.side === 'LONG' ? 'SHORT' : 'LONG';
          const sym = pos.symbol;
          const margin = pos.marginUsdt;
          const lev = pos.leverage;
          this.executionEngine.closePosition(posId, pos.currentPrice, 'MANUAL_CLOSE');
          this.selectPair(sym);
          const a = this.marketFeed.getAnalysis(sym);
          const revPlan = this.swarmEngine.runRiskArchitectAgent(a, newSide, {
            capitalAllocation: margin,
            leverage: lev
          });
          this.executionEngine.openPosition({
            symbol: sym,
            side: newSide,
            entryPrice: a.price,
            marginUsdt: margin,
            leverage: lev,
            tpPrice: revPlan.tpPrice,
            slPrice: revPlan.slPrice,
            source: 'REVERSE_SCALP'
          });
          this.evaluateAndRenderAll();
        }
      });
    });
  }

  formatHoldDuration(sec) {
    const s = Math.max(1, Math.round(Number(sec) || 1));
    if (s < 60) return `${s}s`;
    const mins = Math.floor(s / 60);
    const remSec = s % 60;
    if (mins < 60) return `${mins}m ${remSec}s`;
    const hrs = Math.floor(mins / 60);
    const remMin = mins % 60;
    return `${hrs}h ${remMin}m`;
  }

  renderTradeHistoryTable(history) {
    const tbody = document.getElementById('history-tbody');
    const emptyState = document.getElementById('history-empty');
    if (!tbody || !emptyState) return;

    if (!history || history.length === 0) {
      tbody.innerHTML = '';
      emptyState.classList.remove('hidden');
      return;
    }

    emptyState.classList.add('hidden');

    tbody.innerHTML = history.slice(0, 40).map((t) => {
      const sideClass = t.side === 'LONG' ? 'long' : 'short';
      const pnlClass = t.realizedPnl >= 0 ? 'text-long' : 'text-short';
      const pnlSign = t.realizedPnl >= 0 ? '+' : '';
      const entryTimeStr = new Date(t.openTime || (t.closeTime - (t.durationSec || 1) * 1000)).toLocaleTimeString([], { hour12: false });
      const exitTimeStr = new Date(t.closeTime).toLocaleTimeString([], { hour12: false });
      const holdStr = this.formatHoldDuration(t.durationSec);

      let reasonBadgeClass = 'wait';
      if (t.reason === 'TP_HIT' || t.reason === 'TRAILING_SL') reasonBadgeClass = 'long';
      else if (t.reason === 'SL_HIT') reasonBadgeClass = 'short';

      return `
        <tr>
          <td data-label="Entry → Exit Time (Hold)">
            <div><span class="text-secondary">In:</span> ${entryTimeStr} <span class="text-secondary">→ Out:</span> <strong class="text-cyan">${exitTimeStr}</strong></div>
            <div class="text-secondary" style="font-size:9.5px;">Hold Duration: ${holdStr}</div>
          </td>
          <td data-label="Pair / Side">
            <div><span class="side-badge ${sideClass}">${t.side}</span> <strong style="margin-left:5px;">${t.symbol}</strong></div>
          </td>
          <td data-label="Source"><span class="panel-badge">${t.source}</span></td>
          <td data-label="Margin × Lev">$${t.marginUsdt.toFixed(2)} × ${t.leverage}x</td>
          <td data-label="Entry → Exit Price">$${this.formatPrice(t.symbol, t.entryPrice)} → $${this.formatPrice(t.symbol, t.exitPrice)}</td>
          <td data-label="Exit Trigger"><span class="signal-badge ${reasonBadgeClass}">${t.reason}</span></td>
          <td data-label="Realized PnL (ROE%)" class="${pnlClass}" style="font-weight:700;">
            ${pnlSign}$${t.realizedPnl.toFixed(2)} USDT (${pnlSign}${t.realizedRoePct.toFixed(2)}%)
          </td>
          <td data-label="Balance After">$${Number(t.balanceAfter ?? 0).toFixed(2)}</td>
        </tr>
      `;
    }).join('');
  }

  renderSwarmLogsFeed(logs) {
    const container = document.getElementById('swarm-logs-container');
    if (!container || !logs) return;

    container.innerHTML = logs.slice(0, 45).map((log) => {
      const timeStr = new Date(log.timestamp).toLocaleTimeString([], { hour12: false });
      let entryClass = '';
      if (log.type.includes('LONG') || log.type === 'TP_HIT') entryClass = 'long';
      else if (log.type.includes('SHORT') || log.type === 'SL_HIT') entryClass = 'short';
      else if (log.type.includes('VETO') || log.type.includes('REVERSAL')) entryClass = 'warn';

      return `
        <div class="feed-entry ${entryClass}">
          <div class="feed-entry-meta">
            <span><strong class="feed-agent-tag">[${log.agentId}]</strong> • <strong>${log.symbol}</strong> • ${log.type}</span>
            <span>${timeStr}</span>
          </div>
          <div class="feed-entry-msg">${log.message}</div>
        </div>
      `;
    }).join('');
  }

  switchBlotterTab(tabName) {
    this.activeBlotterTab = tabName;
    document.querySelectorAll('.blotter-tab').forEach((btn) => {
      const isMatch = btn.getAttribute('data-tab') === tabName;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });
    document.querySelectorAll('.blotter-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id === `tab-pane-${tabName}`);
    });
  }

  updateBrokerBadge() {
    const btn = document.getElementById('btn-broker-config');
    const lbl = document.getElementById('broker-status-label');
    if (!btn || !lbl) return;
    const active = this.getActiveBroker();
    if (active?.type === 'ALPACA') {
      btn.classList.add('connected');
      const eq = this.alpacaBroker.account?.equity;
      lbl.textContent = eq ? `🦙 Alpaca $${Number(eq).toLocaleString('en-US', { maximumFractionDigits: 0 })}` : '🦙 Alpaca ON';
    } else if (active?.type === 'BYBIT') {
      btn.classList.add('connected');
      const eq = this.bybitBroker.account?.equity;
      lbl.textContent = eq ? `⚡ Bybit $${Number(eq).toLocaleString('en-US', { maximumFractionDigits: 0 })}` : '⚡ Bybit ON';
    } else {
      btn.classList.remove('connected');
      lbl.textContent = '🔌 Broker: Local';
    }
  }

  syncBrokerModalUI() {
    const target = this.modalBrokerType || 'NONE';
    document.querySelectorAll('#broker-provider-grid .provider-option').forEach((card) => {
      card.classList.toggle('active', card.getAttribute('data-broker') === target);
    });
    ['NONE', 'ALPACA', 'BYBIT'].forEach((t) => {
      document.getElementById(`broker-panel-${t}`)?.classList.toggle('hidden', t !== target);
    });

    const alpKey = document.getElementById('input-alpaca-key');
    const alpSec = document.getElementById('input-alpaca-secret');
    if (alpKey) alpKey.value = this.alpacaBroker.config.apiKey;
    if (alpSec) alpSec.value = this.alpacaBroker.config.apiSecret;

    const bybEnv = document.getElementById('select-bybit-env');
    const bybKey = document.getElementById('input-bybit-key');
    const bybSec = document.getElementById('input-bybit-secret');
    if (bybEnv) bybEnv.value = this.bybitBroker.config.env || 'TESTNET';
    if (bybKey) bybKey.value = this.bybitBroker.config.apiKey;
    if (bybSec) bybSec.value = this.bybitBroker.config.apiSecret;

    const testBtn = document.getElementById('btn-test-broker');
    if (testBtn) testBtn.classList.toggle('hidden', target === 'NONE');
  }

  async handleTestBrokerConnection() {
    const target = this.modalBrokerType || 'NONE';
    const box = document.getElementById('broker-status-box');
    const details = document.getElementById('broker-status-details');
    const btn = document.getElementById('btn-test-broker');
    if (target === 'NONE') return true;

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Testing...';
    }
    try {
      if (target === 'ALPACA') {
        const apiKey = document.getElementById('input-alpaca-key')?.value.trim() || '';
        const apiSecret = document.getElementById('input-alpaca-secret')?.value.trim() || '';
        const info = await this.alpacaBroker.testConnection({ apiKey, apiSecret });
        if (box && details) {
          box.classList.remove('hidden', 'error');
          box.classList.add('ok');
          details.innerHTML = `
            <div><strong>Alpaca Connected:</strong> ${info.accountNumber} (${info.status}) • Crypto: <strong>${info.cryptoStatus}</strong></div>
            <div><strong>Paper Equity:</strong> $${info.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} • <strong>Buying Power:</strong> $${info.buyingPower.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          `;
        }
        this.showToast(`Alpaca Paper connected: $${info.equity.toFixed(2)} Equity`, 'long');
      } else if (target === 'BYBIT') {
        const env = document.getElementById('select-bybit-env')?.value || 'TESTNET';
        const apiKey = document.getElementById('input-bybit-key')?.value.trim() || '';
        const apiSecret = document.getElementById('input-bybit-secret')?.value.trim() || '';
        const info = await this.bybitBroker.testConnection({ env, apiKey, apiSecret });
        if (box && details) {
          box.classList.remove('hidden', 'error');
          box.classList.add('ok');
          details.innerHTML = `
            <div><strong>Bybit ${info.env} Connected:</strong> ${info.accountType} (LONG &amp; SHORT Perps)</div>
            <div><strong>USDT Equity:</strong> $${info.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} • <strong>Available:</strong> $${info.buyingPower.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          `;
        }
        this.showToast(`Bybit ${info.env} connected: $${info.equity.toFixed(2)} USDT`, 'long');
      }
      this.updateBrokerBadge();
      return true;
    } catch (err) {
      if (box && details) {
        box.classList.remove('hidden', 'ok');
        box.classList.add('error');
        details.textContent = `Connection failed: ${err.message}`;
      }
      this.showToast(`Broker Error: ${err.message}`, 'warn');
      return false;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Test Connection';
      }
    }
  }

  async syncFromActiveBroker(silent = true) {
    const active = this.getActiveBroker();
    if (!active) return false;
    try {
      const data = await active.instance.syncAccountAndPositions();
      if (!data) return false;
      if (active.type === 'ALPACA') {
        this.executionEngine.syncWithAlpacaAccount(
          data.account,
          data.positions,
          this.marketFeed?.analysesByPair || {},
          data.closedOrders || []
        );
      } else if (active.type === 'BYBIT') {
        this.executionEngine.syncWithBybitAccount(
          data.account,
          data.positions,
          this.marketFeed?.analysesByPair || {},
          data.closedPnlRecords || []
        );
      }
      this.syncControlsFromEngineState();
      this.updateBrokerBadge();
      if (!silent) {
        this.showToast(
          `Synced ${active.type}: $${data.account.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Equity (${data.positions.length} open)`,
          'info'
        );
      }
      return true;
    } catch (err) {
      if (!silent) {
        this.showToast(`${active.type} Sync Error: ${err.message}`, 'warn');
      }
      return false;
    }
  }

  async executeBrokerOpen(orderParams) {
    const active = this.getActiveBroker();
    if (!active) return false;
    try {
      const notionalUsd = Math.max(1, Number(orderParams.marginUsdt || 10) * Number(orderParams.leverage || 1));
      const res = await active.instance.submitOrder({
        symbol: orderParams.symbol,
        side: orderParams.side,
        notionalUsd,
        currentPrice: orderParams.entryPrice,
        leverage: orderParams.leverage,
        tpPrice: orderParams.tpPrice,
        slPrice: orderParams.slPrice,
        clientOrderId: `swarm_${Date.now()}`
      });

      const fillPrice = res.filledAvgPrice > 0 ? res.filledAvgPrice : orderParams.entryPrice;
      const opened = this.executionEngine.openPosition({
        ...orderParams,
        entryPrice: fillPrice,
        leverage: orderParams.leverage,
        marginUsdt: orderParams.marginUsdt,
        alpacaMirrored: true,
        alpacaOrderId: res.orderId
      });

      if (opened?.ok && opened.position) {
        opened.position.alpacaMirrored = true;
        opened.position.alpacaOrderId = res.orderId;
      }

      this.executionEngine.addAgentLog(
        'EXEC-05',
        orderParams.symbol,
        `${active.type}_FILLED`,
        `${active.type} ${orderParams.side} ${res.symbol} ($${res.notional.toFixed(2)}) @ $${this.formatPrice(orderParams.symbol, fillPrice)} • Order ${res.orderId}`
      );
      await this.syncFromActiveBroker(true);
      return true;
    } catch (err) {
      this.executionEngine.addAgentLog('EXEC-05', orderParams.symbol, `${active.type}_REJECTED`, `${active.type} rejected order: ${err.message}`);
      this.showToast(`${active.type} Order Rejected: ${err.message}`, 'warn');
      return false;
    }
  }

  async executeBrokerClose(pos, exitPrice, reason) {
    const active = this.getActiveBroker();
    if (!active) return false;
    try {
      const res = await active.instance.closePosition({
        symbol: pos.symbol,
        side: pos.side,
        qty: pos.qty
      });
      this.executionEngine.closePosition(pos.id, exitPrice, reason);
      this.executionEngine.addAgentLog(
        'EXEC-05',
        pos.symbol,
        `${active.type}_CLOSED`,
        `${active.type} closed ${res.symbol} (${reason})`
      );
      await this.syncFromActiveBroker(true);
      return true;
    } catch (err) {
      this.executionEngine.addAgentLog('EXEC-05', pos.symbol, `${active.type}_CLOSE_ERR`, `${active.type} close failed: ${err.message}`);
      this.showToast(`${active.type} Close Failed: ${err.message}`, 'warn');
      return false;
    }
  }

  handleTradeEvent(evt) {
    if (!evt) return;
    if (evt.type === 'OPEN') {
      const p = evt.position;
      this.showToast(
        `Opened ${p.side} ${p.symbol} @ $${this.formatPrice(p.symbol, p.entryPrice)} ($${p.marginUsdt} × ${p.leverage}x) • TP $${this.formatPrice(p.symbol, p.tpPrice)} | SL $${this.formatPrice(p.symbol, p.slPrice)}`,
        p.side === 'LONG' ? 'long' : 'short'
      );
    } else if (evt.type === 'CLOSE') {
      const t = evt.trade;
      const sign = t.realizedPnl >= 0 ? '+' : '';
      this.showToast(
        `${t.reason}: Closed ${t.side} ${t.symbol} @ $${this.formatPrice(t.symbol, t.exitPrice)} • PnL: ${sign}$${t.realizedPnl.toFixed(2)} USDT (${sign}${t.realizedRoePct.toFixed(1)}%)`,
        t.realizedPnl >= 0 ? 'long' : 'short'
      );
    }
  }

  formatPrice(symbol, price) {
    const decimals = PAIR_METADATA[symbol]?.decimals ?? 2;
    const num = Number(price);
    if (!Number.isFinite(num)) return '0.00';
    return num.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  }

  showToast(message, variant = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const item = document.createElement('div');
    item.className = `toast-item ${variant}`;
    item.textContent = message;
    container.appendChild(item);

    setTimeout(() => {
      item.style.opacity = '0';
      item.style.transition = 'opacity 0.25s ease';
      setTimeout(() => item.remove(), 260);
    }, 3600);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new SwarmScalperApp();
  window.swarmScalperApp = app;
  app.init();
});
