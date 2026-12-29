/**
 * SWARM//SCALP 15M — Institutional High-DPI HTML5 Canvas Candlestick Chart Renderer
 * Supports:
 * - High-DPI (devicePixelRatio) responsive rendering
 * - 15m Candlesticks with Bullish (#10B981) and Bearish (#F43F5E) wicks & bodies
 * - Bottom Volume Histogram with RVOL spike highlights
 * - Toggleable Technical Indicator Overlays:
 *   - EMA 9 (#F59E0B), EMA 21 (#06B6D4), EMA 50 (#3B82F6)
 *   - Intraday VWAP (dashed #E2E8F0)
 *   - Bollinger Bands (20, 2) (translucent channel fill + upper/lower lines)
 * - Interactive TP / Entry / SL Visual Execution Overlays:
 *   - Proposed Swarm Setup (dashed lines + right-axis badges + canvas labels)
 *   - Active Open Position (solid lines + shaded Profit Zone & Risk Zone + labels)
 *   - Interactive Dragging on Canvas for TP and SL lines with onTpSlDrag({ tpPrice, slPrice, target, mode }) callback
 * - Crosshair & OHLCV HUD Tooltip + top-left status readout
 * - Mouse wheel zoom (30 to 115 bars) and drag panning
 */

export class CandlestickChart {
  /**
   * @param {HTMLCanvasElement|string} canvasOrId - Canvas element or DOM ID
   * @param {Object} options - Configuration options and callbacks
   */
  constructor(canvasOrId, options = {}) {
    this.canvas = typeof canvasOrId === 'string'
      ? document.getElementById(canvasOrId)
      : canvasOrId;

    if (!this.canvas) {
      throw new Error('CandlestickChart: Valid HTMLCanvasElement is required.');
    }

    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.canvas.style.touchAction = 'none';
    this.canvas.style.cursor = 'grab';
    this.options = {
      onTpSlDrag: options.onTpSlDrag || null,
      onCrosshairMove: options.onCrosshairMove || null,
      minVisibleBars: options.minVisibleBars || 20,
      maxVisibleBars: options.maxVisibleBars || 300,
      defaultVisibleBars: options.defaultVisibleBars || 68,
      rightAxisWidth: 88,
      bottomAxisHeight: 26,
      topPadding: 34,
      bottomPadding: 10,
      ...options
    };

    // Data state
    this.symbol = 'BTCUSDT';
    this.pricePrecision = 2;
    this.candles = [];
    this.indicators = {
      ema9: [],
      ema21: [],
      ema50: [],
      vwap: [],
      bb: [], // { upper, middle, lower } or separate arrays
      rsi: [],
      atr: [],
      rvol: []
    };

    // Toggleable overlays
    this.overlays = {
      ema9: true,
      ema21: true,
      ema50: true,
      vwap: true,
      bb: true,
      volume: true,
      proposedSetup: true,
      activePosition: true
    };
    if (options.overlays) {
      Object.assign(this.overlays, options.overlays);
    }

    // Execution Overlays: Proposed Swarm Setup & Active Open Position
    this.proposedSetup = null; // { side, entryPrice, tpPrice, slPrice, sizeUsdt, leverage, label }
    this.activePosition = null; // { side, entryPrice, tpPrice, slPrice, sizeUsdt, leverage, marginUsdt, pnlUsdt, roePct }
    this.tradeMarkers = []; // [{ entryIdx, entryPrice, exitIdx, exitPrice, side, outcome, pnlUsd }]

    // Viewport state (Zoom & Pan)
    this.visibleBars = this.options.defaultVisibleBars;
    this.panOffset = 0; // 0 = pinned to latest candle, >0 = bars scrolled back in history

    // Interaction state
    this.mouse = {
      x: -1,
      y: -1,
      inside: false,
      isPanning: false,
      panStartX: 0,
      panStartOffset: 0,
      draggingLine: null, // 'active-tp' | 'active-sl' | 'proposed-tp' | 'proposed-sl'
      hoverLine: null
    };

    // Cached layout metrics for hit-testing and coordinate transforms
    this.layout = {
      width: 0,
      height: 0,
      chartWidth: 0,
      chartHeight: 0,
      minPrice: 0,
      maxPrice: 100,
      startIndex: 0,
      endIndex: 0,
      barStep: 10
    };

    // Theme palette (Strict institutional dark palette, zero purple)
    this.theme = {
      bgCanvas: '#090C10',
      bgSurface: '#0F141C',
      bgElevated: '#161D27',
      gridLine: 'rgba(30, 39, 51, 0.55)',
      axisBorder: '#1E2733',
      textPrimary: '#F0F6FC',
      textSecondary: '#8B949E',
      textMuted: '#586069',
      bull: '#10B981',
      bullVol: 'rgba(16, 185, 129, 0.28)',
      bullVolSpike: 'rgba(16, 185, 129, 0.58)',
      bear: '#F43F5E',
      bearVol: 'rgba(244, 63, 94, 0.28)',
      bearVolSpike: 'rgba(244, 63, 94, 0.58)',
      ema9: '#F59E0B',
      ema21: '#06B6D4',
      ema50: '#3B82F6',
      vwap: '#E2E8F0',
      bbStroke: 'rgba(59, 130, 246, 0.38)',
      bbFill: 'rgba(59, 130, 246, 0.055)',
      profitZone: 'rgba(16, 185, 129, 0.11)',
      riskZone: 'rgba(244, 63, 94, 0.11)',
      entryColor: '#06B6D4',
      tpColor: '#10B981',
      slColor: '#F43F5E'
    };

    this._rafId = null;
    this._bindEvents();
    this.resize();
  }

  /**
   * Bind mouse, wheel, touch, and resize listeners
   */
  _bindEvents() {
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);

    if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(this.canvas.parentElement);
    }

    this._onMouseMove = (e) => this._handleMouseMove(e);
    this._onMouseDown = (e) => this._handleMouseDown(e);
    this._onMouseUp = (e) => this._handleMouseUp(e);
    this._onMouseLeave = (e) => this._handleMouseLeave(e);
    this._onWheel = (e) => this._handleWheel(e);

    this._onTouchStart = (e) => this._handleTouchStart(e);
    this._onTouchMove = (e) => this._handleTouchMove(e);
    this._onTouchEnd = (e) => this._handleTouchEnd(e);

    this.canvas.addEventListener('mousemove', this._onMouseMove);
    this.canvas.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mouseup', this._onMouseUp);
    this.canvas.addEventListener('mouseleave', this._onMouseLeave);
    this.canvas.addEventListener('wheel', this._onWheel, { passive: false });

    this.canvas.addEventListener('touchstart', this._onTouchStart, { passive: false });
    this.canvas.addEventListener('touchmove', this._onTouchMove, { passive: false });
    window.addEventListener('touchend', this._onTouchEnd);
  }

  /**
   * Clean up event listeners
   */
  destroy() {
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('mouseup', this._onMouseUp);
    window.removeEventListener('touchend', this._onTouchEnd);
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
    }
    this.canvas.removeEventListener('mousemove', this._onMouseMove);
    this.canvas.removeEventListener('mousedown', this._onMouseDown);
    this.canvas.removeEventListener('mouseleave', this._onMouseLeave);
    this.canvas.removeEventListener('wheel', this._onWheel);
    this.canvas.removeEventListener('touchstart', this._onTouchStart);
    this.canvas.removeEventListener('touchmove', this._onTouchMove);
    if (this._rafId) cancelAnimationFrame(this._rafId);
  }

  /**
   * High-DPI responsive canvas sizing
   */
  resize() {
    const parent = this.canvas.parentElement;
    const rect = parent ? parent.getBoundingClientRect() : this.canvas.getBoundingClientRect();
    const width = Math.max(300, Math.floor(rect.width));
    const height = Math.max(220, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;

    if (this.canvas.width !== Math.floor(width * dpr) || this.canvas.height !== Math.floor(height * dpr)) {
      this.canvas.width = Math.floor(width * dpr);
      this.canvas.height = Math.floor(height * dpr);
      this.canvas.style.width = `${width}px`;
      this.canvas.style.height = `${height}px`;
    }

    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.layout.width = width;
    this.layout.height = height;
    this.layout.chartWidth = Math.max(100, width - this.options.rightAxisWidth);
    this.layout.chartHeight = Math.max(100, height - this.options.bottomAxisHeight);

    this.requestRender();
  }

  /**
   * Set or update chart data and indicators
   * @param {Array} candles - Array of { time, open, high, low, close, volume }
   * @param {Object} indicators - Optional precalculated indicators; auto-calculated if omitted
   * @param {Object} meta - Optional metadata { symbol, pricePrecision, proposedSetup, activePosition }
   */
  setData(candles = [], indicators = null, meta = {}) {
    if (Array.isArray(candles)) {
      this.candles = candles;
    } else if (candles && Array.isArray(candles.candles)) {
      // Support passing single config object
      meta = candles;
      indicators = candles.indicators || null;
      this.candles = candles.candles;
    }

    if (meta.symbol) {
      this.symbol = meta.symbol;
    }
    if (typeof meta.pricePrecision === 'number') {
      this.pricePrecision = meta.pricePrecision;
    } else if (this.candles.length > 0) {
      this.pricePrecision = this._inferPrecision(this.candles[this.candles.length - 1].close);
    }

    if (meta.proposedSetup !== undefined) {
      this.proposedSetup = meta.proposedSetup;
    }
    if (meta.activePosition !== undefined) {
      this.activePosition = meta.activePosition;
    }
    if (meta.tradeMarkers !== undefined) {
      this.tradeMarkers = Array.isArray(meta.tradeMarkers) ? meta.tradeMarkers : [];
    }

    this._computeOrMergeIndicators(indicators);
    this.requestRender();
  }

  /**
   * Alias for setData to support flexible caller patterns
   */
  updateData(candles, indicators = null, meta = {}) {
    this.setData(candles, indicators, meta);
  }

  /**
   * Update proposed swarm setup overlay
   * @param {Object|null} setup - { side: 'LONG'|'SHORT', entryPrice, tpPrice, slPrice, sizeUsdt, marginUsdt, leverage }
   */
  setProposedSetup(setup) {
    this.proposedSetup = setup ? { ...setup } : null;
    this.requestRender();
  }

  /**
   * Update active open position overlay
   * @param {Object|null} position - { side: 'LONG'|'SHORT', entryPrice, tpPrice, slPrice, sizeUsdt, marginUsdt, leverage }
   */
  setActivePosition(position) {
    this.activePosition = position ? { ...position } : null;
    this.requestRender();
  }

  /**
   * Update both execution overlays simultaneously
   */
  setExecutionOverlays({ proposedSetup, activePosition } = {}) {
    if (proposedSetup !== undefined) this.proposedSetup = proposedSetup ? { ...proposedSetup } : null;
    if (activePosition !== undefined) this.activePosition = activePosition ? { ...activePosition } : null;
    this.requestRender();
  }

  /**
   * Toggle or set indicator visibility
   * @param {string} key - 'ema9' | 'ema21' | 'ema50' | 'vwap' | 'bb' | 'volume' | 'proposedSetup' | 'activePosition'
   * @param {boolean} [force] - Optional explicit boolean state
   * @returns {boolean} New state
   */
  toggleOverlay(key, force) {
    if (!(key in this.overlays)) return false;
    this.overlays[key] = typeof force === 'boolean' ? force : !this.overlays[key];
    this.requestRender();
    return this.overlays[key];
  }

  /**
   * Alias for toggleOverlay
   */
  toggleIndicator(key, force) {
    return this.toggleOverlay(key, force);
  }

  /**
   * Set multiple indicator visibility states at once
   */
  setOverlays(overlayMap = {}) {
    Object.assign(this.overlays, overlayMap);
    this.requestRender();
  }

  /**
   * Register callback for interactive TP/SL line dragging
   */
  setOnTpSlDrag(callback) {
    this.options.onTpSlDrag = callback;
  }

  /**
   * Reset zoom and pan to latest candles
   */
  resetView() {
    this.visibleBars = this.options.defaultVisibleBars;
    this.panOffset = 0;
    this.requestRender();
  }

  /**
   * Infer decimal precision from asset price
   */
  _inferPrecision(price) {
    if (!price || price <= 0) return 2;
    if (price >= 1000) return 2;
    if (price >= 10) return 3;
    if (price >= 1) return 4;
    if (price >= 0.01) return 5;
    return 6;
  }

  /**
   * Format price with tabular commas and exact precision
   */
  formatPrice(price) {
    if (price === null || price === undefined || Number.isNaN(Number(price))) return '—';
    const num = Number(price);
    return num.toLocaleString('en-US', {
      minimumFractionDigits: this.pricePrecision,
      maximumFractionDigits: this.pricePrecision
    });
  }

  /**
   * Compute fallback technical indicators if not all series are passed in
   */
  _computeOrMergeIndicators(ext) {
    const n = this.candles.length;
    if (n === 0) return;

    const closes = this.candles.map((c) => Number(c.close));

    const calcEMA = (period) => {
      const k = 2 / (period + 1);
      const out = new Array(n).fill(null);
      let ema = closes[0];
      out[0] = ema;
      for (let i = 1; i < n; i++) {
        ema = closes[i] * k + ema * (1 - k);
        out[i] = ema;
      }
      return out;
    };

    const calcVWAP = () => {
      const out = new Array(n).fill(null);
      let cumPV = 0;
      let cumV = 0;
      let currentDay = null;
      for (let i = 0; i < n; i++) {
        const c = this.candles[i];
        const ts = c.time > 1e11 ? c.time : c.time * 1000;
        const day = Math.floor(ts / 86400000);
        if (day !== currentDay) {
          currentDay = day;
          cumPV = 0;
          cumV = 0;
        }
        const typical = (c.high + c.low + c.close) / 3;
        const vol = Math.max(0.0001, c.volume || 1);
        cumPV += typical * vol;
        cumV += vol;
        out[i] = cumPV / cumV;
      }
      return out;
    };

    const calcBB = (period = 20, mult = 2) => {
      const out = new Array(n).fill(null);
      for (let i = 0; i < n; i++) {
        if (i < period - 1) continue;
        let sum = 0;
        for (let j = i - period + 1; j <= i; j++) sum += closes[j];
        const mean = sum / period;
        let sqSum = 0;
        for (let j = i - period + 1; j <= i; j++) {
          const d = closes[j] - mean;
          sqSum += d * d;
        }
        const std = Math.sqrt(sqSum / period);
        out[i] = {
          upper: mean + mult * std,
          middle: mean,
          lower: mean - mult * std
        };
      }
      return out;
    };

    const calcRSI = (period = 14) => {
      const out = new Array(n).fill(50);
      if (n < 2) return out;
      let avgGain = 0;
      let avgLoss = 0;
      for (let i = 1; i < n; i++) {
        const diff = closes[i] - closes[i - 1];
        const gain = diff > 0 ? diff : 0;
        const loss = diff < 0 ? -diff : 0;
        if (i <= period) {
          avgGain += gain / period;
          avgLoss += loss / period;
          if (i === period) {
            const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
            out[i] = 100 - 100 / (1 + rs);
          }
        } else {
          avgGain = (avgGain * (period - 1) + gain) / period;
          avgLoss = (avgLoss * (period - 1) + loss) / period;
          const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
          out[i] = 100 - 100 / (1 + rs);
        }
      }
      return out;
    };

    const calcATR = (period = 14) => {
      const out = new Array(n).fill(0);
      let atr = this.candles[0].high - this.candles[0].low;
      out[0] = atr;
      for (let i = 1; i < n; i++) {
        const c = this.candles[i];
        const prevClose = this.candles[i - 1].close;
        const tr = Math.max(
          c.high - c.low,
          Math.abs(c.high - prevClose),
          Math.abs(c.low - prevClose)
        );
        atr = (atr * (period - 1) + tr) / period;
        out[i] = atr;
      }
      return out;
    };

    const calcRVOL = (period = 20) => {
      const out = new Array(n).fill(1);
      for (let i = 0; i < n; i++) {
        const start = Math.max(0, i - period + 1);
        let sum = 0;
        let count = 0;
        for (let j = start; j <= i; j++) {
          sum += this.candles[j].volume || 0;
          count++;
        }
        const avg = count > 0 ? sum / count : 1;
        out[i] = avg > 0 ? (this.candles[i].volume || 0) / avg : 1;
      }
      return out;
    };

    this.indicators.ema9 = (ext && Array.isArray(ext.ema9) && ext.ema9.length === n) ? ext.ema9 : calcEMA(9);
    this.indicators.ema21 = (ext && Array.isArray(ext.ema21) && ext.ema21.length === n) ? ext.ema21 : calcEMA(21);
    this.indicators.ema50 = (ext && Array.isArray(ext.ema50) && ext.ema50.length === n) ? ext.ema50 : calcEMA(50);
    this.indicators.vwap = (ext && Array.isArray(ext.vwap) && ext.vwap.length === n) ? ext.vwap : calcVWAP();
    this.indicators.rsi = (ext && Array.isArray(ext.rsi) && ext.rsi.length === n) ? ext.rsi : calcRSI(14);
    this.indicators.atr = (ext && Array.isArray(ext.atr) && ext.atr.length === n) ? ext.atr : calcATR(14);
    this.indicators.rvol = (ext && Array.isArray(ext.rvol) && ext.rvol.length === n) ? ext.rvol : calcRVOL(20);

    // Normalize Bollinger Bands format
    if (ext && Array.isArray(ext.bb) && ext.bb.length === n) {
      this.indicators.bb = ext.bb;
    } else if (ext && Array.isArray(ext.bbUpper) && Array.isArray(ext.bbLower)) {
      this.indicators.bb = ext.bbUpper.map((u, idx) => (u !== null && ext.bbLower[idx] !== null ? {
        upper: u,
        middle: ext.bbMiddle ? ext.bbMiddle[idx] : (u + ext.bbLower[idx]) / 2,
        lower: ext.bbLower[idx]
      } : null));
    } else {
      this.indicators.bb = calcBB(20, 2);
    }
  }

  /**
   * Schedule a single animation frame render
   */
  requestRender() {
    if (this._rafId) return;
    this._rafId = requestAnimationFrame(() => {
      this._rafId = null;
      this.render();
    });
  }

  /**
   * Convert price to Y pixel coordinate
   */
  priceToY(price) {
    const { minPrice, maxPrice, chartHeight } = this.layout;
    const top = this.options.topPadding;
    const usableHeight = Math.max(40, chartHeight - top - this.options.bottomPadding);
    const range = Math.max(1e-9, maxPrice - minPrice);
    return top + ((maxPrice - price) / range) * usableHeight;
  }

  /**
   * Convert Y pixel coordinate to price
   */
  yToPrice(y) {
    const { minPrice, maxPrice, chartHeight } = this.layout;
    const top = this.options.topPadding;
    const usableHeight = Math.max(40, chartHeight - top - this.options.bottomPadding);
    const clampedY = Math.max(top, Math.min(chartHeight - this.options.bottomPadding, y));
    const ratio = (clampedY - top) / usableHeight;
    return maxPrice - ratio * (maxPrice - minPrice);
  }

  /**
   * Convert candle index to center X pixel coordinate
   */
  indexToX(index) {
    const { startIndex, barStep } = this.layout;
    const localIdx = index - startIndex;
    return (localIdx + 0.5) * barStep;
  }

  /**
   * Convert X pixel coordinate to candle array index
   */
  xToIndex(x) {
    const { startIndex, endIndex, barStep } = this.layout;
    if (barStep <= 0) return endIndex;
    const localIdx = Math.floor(x / barStep);
    return Math.max(startIndex, Math.min(endIndex, startIndex + localIdx));
  }

  /**
   * Main render routine
   */
  render() {
    const ctx = this.ctx;
    const { width, height, chartWidth, chartHeight } = this.layout;
    if (!width || !height) return;

    // 1. Clear background
    ctx.fillStyle = this.theme.bgCanvas;
    ctx.fillRect(0, 0, width, height);

    if (!this.candles || this.candles.length === 0) {
      this._drawEmptyState(ctx, width, height);
      return;
    }

    // 2. Calculate visible slice & price scale
    const total = this.candles.length;
    const visCount = Math.max(
      this.options.minVisibleBars,
      Math.min(this.options.maxVisibleBars, Math.min(total, this.visibleBars))
    );
    const maxPan = Math.max(0, total - visCount);
    this.panOffset = Math.max(0, Math.min(maxPan, this.panOffset));

    const endIndex = total - 1 - Math.floor(this.panOffset);
    const startIndex = Math.max(0, endIndex - visCount + 1);
    const count = Math.max(1, endIndex - startIndex + 1);

    // Leave subtle right margin (~2.5 bars) when pinned to latest candle for clear TP/SL tag visibility
    const rightMarginBars = this.panOffset === 0 ? 3 : 0.5;
    const barStep = chartWidth / (count + rightMarginBars);

    this.layout.startIndex = startIndex;
    this.layout.endIndex = endIndex;
    this.layout.barStep = barStep;

    let minPrice = Infinity;
    let maxPrice = -Infinity;
    let maxVolume = 0;

    for (let i = startIndex; i <= endIndex; i++) {
      const c = this.candles[i];
      if (!c) continue;
      if (c.low < minPrice) minPrice = c.low;
      if (c.high > maxPrice) maxPrice = c.high;
      if (c.volume > maxVolume) maxVolume = c.volume;

      if (this.overlays.bb && this.indicators.bb[i]) {
        const bb = this.indicators.bb[i];
        if (bb.lower < minPrice) minPrice = bb.lower;
        if (bb.upper > maxPrice) maxPrice = bb.upper;
      }
    }

    // Include Active Position & Proposed Setup TP/SL/Entry in vertical range so draggable lines are always reachable
    const includeSetupInScale = (setup) => {
      if (!setup) return;
      const prices = [setup.entryPrice, setup.tpPrice, setup.slPrice].filter(
        (p) => typeof p === 'number' && !Number.isNaN(p) && p > 0
      );
      for (const p of prices) {
        if (p < minPrice) minPrice = p;
        if (p > maxPrice) maxPrice = p;
      }
    };

    if (this.overlays.activePosition && this.activePosition) {
      includeSetupInScale(this.activePosition);
    }
    if (this.overlays.proposedSetup && this.proposedSetup) {
      includeSetupInScale(this.proposedSetup);
    }

    if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || minPrice === maxPrice) {
      minPrice = 90000;
      maxPrice = 95000;
    }

    const pad = (maxPrice - minPrice) * 0.085;
    this.layout.minPrice = minPrice - pad;
    this.layout.maxPrice = maxPrice + pad;
    this.layout.maxVolume = Math.max(1, maxVolume);

    // 3. Draw Grid & Axes background
    this._drawGridAndAxes(ctx);

    // 4. Clip to primary chart plotting area
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, chartWidth, chartHeight);
    ctx.clip();

    // 5. Draw Active Position / Proposed Setup Shaded Zones (behind candles)
    this._drawExecutionZones(ctx);

    // 6. Draw Bollinger Bands (20, 2)
    if (this.overlays.bb) {
      this._drawBollingerBands(ctx);
    }

    // 7. Draw Volume Histogram along bottom of chart
    if (this.overlays.volume) {
      this._drawVolumeHistogram(ctx);
    }

    // 8. Draw Technical Indicator Lines (EMA 50, EMA 21, EMA 9, Intraday VWAP)
    if (this.overlays.ema50) {
      this._drawIndicatorLine(ctx, this.indicators.ema50, this.theme.ema50, 1.5, []);
    }
    if (this.overlays.ema21) {
      this._drawIndicatorLine(ctx, this.indicators.ema21, this.theme.ema21, 1.5, []);
    }
    if (this.overlays.ema9) {
      this._drawIndicatorLine(ctx, this.indicators.ema9, this.theme.ema9, 1.6, []);
    }
    if (this.overlays.vwap) {
      this._drawIndicatorLine(ctx, this.indicators.vwap, this.theme.vwap, 1.4, [5, 4]);
    }

    // 9. Draw Candlesticks + Backtest Entry/Exit Markers
    this._drawCandlesticks(ctx);
    this._drawTradeMarkers(ctx);

    // 10. Draw Current Price Horizontal Line
    this._drawCurrentPriceLine(ctx);

    // 11. Draw Interactive TP / Entry / SL Execution Lines & Canvas Labels
    this._drawExecutionLinesAndLabels(ctx);

    // 12. Draw Crosshair Lines inside chart area
    if (this.mouse.inside && !this.mouse.draggingLine) {
      this._drawCrosshairLines(ctx);
    }

    ctx.restore();

    // 13. Draw Right Price Axis Tags (Execution badges, Current price badge, Crosshair price badge)
    this._drawRightAxisBadges(ctx);

    // 14. Draw Top-Left OHLCV & Indicator HUD Readout
    this._drawTopLeftHUD(ctx);

    // 15. Draw TradingView-style "»" Jump-to-Live button when panned back in history
    this._drawJumpToLiveButton(ctx);
  }

  _getJumpBtnRect() {
    if (!this.layout || this.panOffset < 1.5) return null;
    const w = 54;
    const h = 24;
    const x = Math.max(8, this.layout.chartWidth - w - 10);
    const y = Math.max(8, this.layout.chartHeight - h - 10);
    return { x, y, w, h };
  }

  _isInJumpBtn(x, y) {
    const r = this._getJumpBtnRect();
    if (!r) return false;
    return x >= r.x - 4 && x <= r.x + r.w + 4 && y >= r.y - 4 && y <= r.y + r.h + 4;
  }

  _drawJumpToLiveButton(ctx) {
    const r = this._getJumpBtnRect();
    if (!r) return;
    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.65)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#22d3ee';
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('LIVE »', r.x + r.w / 2, r.y + r.h / 2 + 0.5);
    ctx.restore();
  }

  /**
   * Render fallback empty state
   */
  _drawEmptyState(ctx, width, height) {
    ctx.fillStyle = this.theme.textSecondary;
    ctx.font = '500 12px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('INITIALIZING 15M QUANT FEED...', width / 2, height / 2);
  }

  /**
   * Draw background grid lines, right price scale labels, and bottom 15m time scale
   */
  _drawGridAndAxes(ctx) {
    const { width, height, chartWidth, chartHeight, minPrice, maxPrice, startIndex, endIndex } = this.layout;

    // Right & Bottom axis surface backgrounds
    ctx.fillStyle = '#0B0F15';
    ctx.fillRect(chartWidth, 0, width - chartWidth, height);
    ctx.fillRect(0, chartHeight, chartWidth, height - chartHeight);

    ctx.font = '500 11px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';

    // Horizontal price grid lines
    const priceSteps = 7;
    const priceRange = maxPrice - minPrice;

    for (let i = 0; i <= priceSteps; i++) {
      const ratio = i / priceSteps;
      const price = maxPrice - ratio * priceRange;
      const y = Math.round(this.priceToY(price)) + 0.5;

      if (y < 14 || y > chartHeight - 10) continue;

      ctx.strokeStyle = this.theme.gridLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(chartWidth, y);
      ctx.stroke();

      // Right axis tick & text
      ctx.fillStyle = this.theme.textSecondary;
      ctx.textAlign = 'left';
      ctx.fillText(this.formatPrice(price), chartWidth + 8, y);
    }

    // Vertical time grid lines & bottom timestamps
    const visCount = Math.max(1, endIndex - startIndex + 1);
    const labelStride = Math.max(5, Math.round(visCount / 7));

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = startIndex; i <= endIndex; i++) {
      if ((i - startIndex) % labelStride !== 0) continue;
      const candle = this.candles[i];
      if (!candle) continue;

      const x = Math.round(this.indexToX(i)) + 0.5;
      if (x < 35 || x > chartWidth - 25) continue;

      ctx.strokeStyle = this.theme.gridLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, chartHeight);
      ctx.stroke();

      const timeStr = this._formatCandleTime(candle.time);
      ctx.fillStyle = this.theme.textSecondary;
      ctx.fillText(timeStr, x, chartHeight + this.options.bottomAxisHeight / 2);
    }

    // Axis border lines
    ctx.strokeStyle = this.theme.axisBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(chartWidth + 0.5, 0);
    ctx.lineTo(chartWidth + 0.5, height);
    ctx.moveTo(0, chartHeight + 0.5);
    ctx.lineTo(width, chartHeight + 0.5);
    ctx.stroke();
  }

  /**
   * Format unix timestamp (ms or s) as HH:MM
   */
  _formatCandleTime(ts) {
    if (!ts) return '00:00';
    const ms = ts > 1e11 ? ts : ts * 1000;
    const d = new Date(ms);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  /**
   * Format unix timestamp with date for crosshair badge
   */
  _formatFullTime(ts) {
    if (!ts) return '00:00';
    const ms = ts > 1e11 ? ts : ts * 1000;
    const d = new Date(ms);
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${mo}/${dd} ${hh}:${mm}`;
  }

  /**
   * Draw translucent Bollinger Bands (20, 2) channel and boundary lines
   */
  _drawBollingerBands(ctx) {
    const { startIndex, endIndex } = this.layout;
    const bb = this.indicators.bb;
    if (!bb || bb.length === 0) return;

    const points = [];
    for (let i = startIndex; i <= endIndex; i++) {
      if (bb[i] && bb[i].upper !== null && bb[i].lower !== null) {
        points.push({
          x: this.indexToX(i),
          upperY: this.priceToY(bb[i].upper),
          lowerY: this.priceToY(bb[i].lower)
        });
      }
    }

    if (points.length < 2) return;

    // Channel fill
    ctx.save();
    ctx.fillStyle = this.theme.bbFill;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].upperY);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].upperY);
    }
    for (let i = points.length - 1; i >= 0; i--) {
      ctx.lineTo(points[i].x, points[i].lowerY);
    }
    ctx.closePath();
    ctx.fill();

    // Upper & Lower band lines
    ctx.strokeStyle = this.theme.bbStroke;
    ctx.lineWidth = 1;

    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].upperY);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].upperY);
    }
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].lowerY);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].lowerY);
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draw bottom Volume Histogram with RVOL spike highlights
   */
  _drawVolumeHistogram(ctx) {
    const { startIndex, endIndex, barStep, chartHeight, maxVolume } = this.layout;
    const maxVolHeight = Math.min(82, chartHeight * 0.21);
    const bodyWidth = Math.max(2, Math.min(18, barStep * 0.72));

    for (let i = startIndex; i <= endIndex; i++) {
      const c = this.candles[i];
      if (!c) continue;
      const isBull = c.close >= c.open;
      const rvol = this.indicators.rvol[i] || 1;
      const isSpike = rvol >= 1.75;

      const volRatio = Math.min(1, (c.volume || 0) / maxVolume);
      const barH = Math.max(2, volRatio * maxVolHeight);
      const x = this.indexToX(i) - bodyWidth / 2;
      const y = chartHeight - barH;

      if (isBull) {
        ctx.fillStyle = isSpike ? this.theme.bullVolSpike : this.theme.bullVol;
      } else {
        ctx.fillStyle = isSpike ? this.theme.bearVolSpike : this.theme.bearVol;
      }

      ctx.fillRect(x, y, bodyWidth, barH);

      // Subtle top cap on RVOL spike bars
      if (isSpike) {
        ctx.fillStyle = isBull ? this.theme.bull : this.theme.bear;
        ctx.fillRect(x, y, bodyWidth, 1.5);
      }
    }
  }

  /**
   * Draw continuous technical indicator line
   */
  _drawIndicatorLine(ctx, series, color, lineWidth = 1.5, dash = []) {
    if (!series || series.length === 0) return;
    const { startIndex, endIndex } = this.layout;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dash);
    ctx.lineJoin = 'round';
    ctx.beginPath();

    let started = false;
    for (let i = startIndex; i <= endIndex; i++) {
      const val = series[i];
      if (val === null || val === undefined || Number.isNaN(val)) continue;
      const x = this.indexToX(i);
      const y = this.priceToY(val);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }

    if (started) ctx.stroke();
    ctx.restore();
  }

  /**
   * Draw 15m Bullish (#10B981) and Bearish (#F43F5E) candlesticks with wicks
   */
  _drawCandlesticks(ctx) {
    const { startIndex, endIndex, barStep } = this.layout;
    const bodyWidth = Math.max(2.5, Math.min(20, Math.floor(barStep * 0.72)));

    for (let i = startIndex; i <= endIndex; i++) {
      const c = this.candles[i];
      if (!c) continue;

      const isBull = c.close >= c.open;
      const color = isBull ? this.theme.bull : this.theme.bear;

      const centerX = Math.round(this.indexToX(i)) + 0.5;
      const highY = Math.round(this.priceToY(c.high));
      const lowY = Math.round(this.priceToY(c.low));
      const openY = Math.round(this.priceToY(c.open));
      const closeY = Math.round(this.priceToY(c.close));

      // Wick
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(centerX, highY);
      ctx.lineTo(centerX, lowY);
      ctx.stroke();

      // Body
      const topY = Math.min(openY, closeY);
      const bodyH = Math.max(1.5, Math.abs(closeY - openY));
      ctx.fillStyle = color;
      ctx.fillRect(centerX - bodyWidth / 2, topY, bodyWidth, bodyH);
    }
  }

  /**
   * Draw Backtest BUY / SELL entry markers, TP / SL exit markers, and dashed trade connectors
   */
  _drawTradeMarkers(ctx) {
    if (!Array.isArray(this.tradeMarkers) || this.tradeMarkers.length === 0) return;
    const { startIndex, endIndex } = this.layout;

    ctx.save();
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';

    for (const m of this.tradeMarkers) {
      const eIdx = m.entryIdx;
      const xIdx = m.exitIdx;
      if (eIdx == null) continue;
      // Skip trades completely outside the visible viewport
      const maxIdx = xIdx != null ? Math.max(eIdx, xIdx) : eIdx;
      const minIdx = xIdx != null ? Math.min(eIdx, xIdx) : eIdx;
      if (maxIdx < startIndex - 2 || minIdx > endIndex + 2) continue;

      const isLong = m.side === 'LONG' || m.side === 'BUY';
      const entryX = Math.round(this.indexToX(eIdx)) + 0.5;
      const entryY = Math.round(this.priceToY(m.entryPrice));
      const entryCandle = this.candles[eIdx];

      // 1. Dashed connector line from Entry -> Exit
      if (xIdx != null && m.exitPrice != null) {
        const exitX = Math.round(this.indexToX(xIdx)) + 0.5;
        const exitY = Math.round(this.priceToY(m.exitPrice));
        const isWin = m.outcome === 'TP' || (m.pnlUsd || 0) > 0;

        ctx.save();
        ctx.strokeStyle = isWin ? 'rgba(16, 185, 129, 0.7)' : 'rgba(244, 63, 94, 0.7)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(entryX, entryY);
        ctx.lineTo(exitX, exitY);
        ctx.stroke();
        ctx.restore();

        // Exit Marker (✓ TP or ✕ SL)
        if (xIdx >= startIndex && xIdx <= endIndex) {
          const exitColor = isWin ? '#10b981' : '#f43f5e';
          ctx.fillStyle = exitColor;
          ctx.beginPath();
          ctx.arc(exitX, exitY, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#0b1120';
          ctx.lineWidth = 1.2;
          ctx.stroke();

          // Small pill badge above/below exit dot
          const tagY = isWin ? exitY - 12 : exitY + 14;
          const label = isWin ? 'TP' : 'SL';
          const tw = ctx.measureText(label).width + 8;
          ctx.fillStyle = isWin ? 'rgba(6, 78, 59, 0.92)' : 'rgba(136, 19, 55, 0.92)';
          ctx.fillRect(exitX - tw / 2, tagY - 7, tw, 12);
          ctx.fillStyle = '#ffffff';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, exitX, tagY - 1);
        }
      }

      // 2. Entry Marker (▲ BUY below candle, ▼ SELL above candle)
      if (eIdx >= startIndex && eIdx <= endIndex) {
        const entryColor = isLong ? '#10b981' : '#f43f5e';
        const anchorY = isLong
          ? Math.round(this.priceToY(entryCandle ? entryCandle.low : m.entryPrice)) + 8
          : Math.round(this.priceToY(entryCandle ? entryCandle.high : m.entryPrice)) - 8;

        ctx.fillStyle = entryColor;
        ctx.beginPath();
        if (isLong) {
          // Upward triangle ▲
          ctx.moveTo(entryX, anchorY - 4);
          ctx.lineTo(entryX - 5, anchorY + 5);
          ctx.lineTo(entryX + 5, anchorY + 5);
        } else {
          // Downward triangle ▼
          ctx.moveTo(entryX, anchorY + 4);
          ctx.lineTo(entryX - 5, anchorY - 5);
          ctx.lineTo(entryX + 5, anchorY - 5);
        }
        ctx.closePath();
        ctx.fill();

        const label = isLong ? 'BUY' : 'SELL';
        const labelY = isLong ? anchorY + 14 : anchorY - 14;
        const tw = ctx.measureText(label).width + 8;
        ctx.fillStyle = isLong ? 'rgba(6, 78, 59, 0.92)' : 'rgba(136, 19, 55, 0.92)';
        ctx.fillRect(entryX - tw / 2, labelY - 6, tw, 12);
        ctx.fillStyle = '#ffffff';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, entryX, labelY);
      }
    }
    ctx.restore();
  }

  /**
   * Draw subtle dotted horizontal line at latest close price
   */
  _drawCurrentPriceLine(ctx) {
    if (this.candles.length === 0) return;
    const last = this.candles[this.candles.length - 1];
    const isBull = last.close >= last.open;
    const y = Math.round(this.priceToY(last.close)) + 0.5;

    ctx.save();
    ctx.strokeStyle = isBull ? 'rgba(16, 185, 129, 0.45)' : 'rgba(244, 63, 94, 0.45)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(this.layout.chartWidth, y);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draw shaded Profit Zone (Entry -> TP) and Risk Zone (Entry -> SL)
   */
  _drawExecutionZones(ctx) {
    const { chartWidth } = this.layout;

    // 1. Active Open Position (High-contrast shaded zones across chart)
    if (this.overlays.activePosition && this.activePosition) {
      const { entryPrice, tpPrice, slPrice } = this.activePosition;
      if (entryPrice && tpPrice) {
        const yEntry = this.priceToY(entryPrice);
        const yTp = this.priceToY(tpPrice);
        const top = Math.min(yEntry, yTp);
        const h = Math.abs(yTp - yEntry);
        ctx.fillStyle = this.theme.profitZone;
        ctx.fillRect(0, top, chartWidth, h);
      }
      if (entryPrice && slPrice) {
        const yEntry = this.priceToY(entryPrice);
        const ySl = this.priceToY(slPrice);
        const top = Math.min(yEntry, ySl);
        const h = Math.abs(ySl - yEntry);
        ctx.fillStyle = this.theme.riskZone;
        ctx.fillRect(0, top, chartWidth, h);
      }
    } else if (this.overlays.proposedSetup && this.proposedSetup) {
      // 2. Proposed Swarm Setup (Subtle preview zones over right 45% of chart)
      const { entryPrice, tpPrice, slPrice } = this.proposedSetup;
      const startX = chartWidth * 0.48;
      const zoneW = chartWidth - startX;

      if (entryPrice && tpPrice) {
        const yEntry = this.priceToY(entryPrice);
        const yTp = this.priceToY(tpPrice);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.065)';
        ctx.fillRect(startX, Math.min(yEntry, yTp), zoneW, Math.abs(yTp - yEntry));
      }
      if (entryPrice && slPrice) {
        const yEntry = this.priceToY(entryPrice);
        const ySl = this.priceToY(slPrice);
        ctx.fillStyle = 'rgba(244, 63, 94, 0.065)';
        ctx.fillRect(startX, Math.min(yEntry, ySl), zoneW, Math.abs(ySl - yEntry));
      }
    }
  }

  /**
   * Compute percentage and USDT profit/loss for a given TP or SL target
   */
  _computeTargetMetrics(setup, targetPrice, isTp = true) {
    const entry = Number(setup.entryPrice) || 0;
    if (entry <= 0 || !targetPrice) return { pctStr: '0.00%', usdtStr: '$0.00' };

    const side = (setup.side || 'LONG').toUpperCase();
    const leverage = Number(setup.leverage) || 5;
    const margin = Number(setup.marginUsdt || setup.allocationUsdt || setup.sizeUsdt || 100);
    // If caller supplied notional sizeUsdt vs margin, detect or compute notional
    const notional = setup.notionalUsdt
      ? Number(setup.notionalUsdt)
      : (setup.isNotional ? margin : margin * leverage);

    const rawDiffPct = side === 'SHORT'
      ? ((entry - targetPrice) / entry) * 100
      : ((targetPrice - entry) / entry) * 100;

    const usdtDelta = (rawDiffPct / 100) * notional;
    const signPct = rawDiffPct >= 0 ? '+' : '';
    const signUsdt = usdtDelta >= 0 ? '+$' : '-$';

    return {
      pctStr: `${signPct}${rawDiffPct.toFixed(2)}%`,
      usdtStr: `${signUsdt}${Math.abs(usdtDelta).toFixed(2)}`
    };
  }

  /**
   * Draw Interactive TP / Entry / SL horizontal lines, drag handles, and on-canvas pill labels
   */
  _drawExecutionLinesAndLabels(ctx) {
    // Draw Proposed Setup if present (dashed lines)
    if (this.overlays.proposedSetup && this.proposedSetup) {
      const isDimmed = Boolean(this.overlays.activePosition && this.activePosition);
      this._renderSetupOverlay(ctx, this.proposedSetup, {
        isActivePosition: false,
        alpha: isDimmed ? 0.55 : 0.95
      });
    }

    // Draw Active Open Position (solid high-contrast lines)
    if (this.overlays.activePosition && this.activePosition) {
      this._renderSetupOverlay(ctx, this.activePosition, {
        isActivePosition: true,
        alpha: 1.0
      });
    }
  }

  /**
   * Render a single setup overlay (either Proposed Setup or Active Position)
   */
  _renderSetupOverlay(ctx, setup, { isActivePosition, alpha = 1 }) {
    if (!setup || !setup.entryPrice) return;
    const { chartWidth } = this.layout;
    const isNarrow = chartWidth < 460;
    const side = (setup.side || 'LONG').toUpperCase();
    const dash = isActivePosition ? [] : [6, 4];
    const lineWidth = isActivePosition ? 1.8 : 1.35;
    const startX = isActivePosition ? 0 : isNarrow ? 6 : Math.floor(chartWidth * 0.18);
    const labelX = isActivePosition ? 8 : isNarrow ? 8 : startX + 10;

    ctx.save();
    ctx.globalAlpha = alpha;

    // 1. ENTRY LINE
    const yEntry = Math.round(this.priceToY(setup.entryPrice)) + 0.5;
    ctx.strokeStyle = this.theme.entryColor;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(startX, yEntry);
    ctx.lineTo(chartWidth, yEntry);
    ctx.stroke();

    this._drawCanvasLineLabel(ctx, {
      y: yEntry,
      x: labelX,
      text: `${side} ENTRY $${this.formatPrice(setup.entryPrice)}`,
      borderColor: this.theme.entryColor,
      bgColor: 'rgba(15, 20, 28, 0.92)',
      textColor: '#F0F6FC',
      isDraggable: false
    });

    // 2. TAKE PROFIT (TP) LINE
    if (setup.tpPrice) {
      const yTp = Math.round(this.priceToY(setup.tpPrice)) + 0.5;
      const lineId = isActivePosition ? 'active-tp' : 'proposed-tp';
      const isHoveredOrDragged = this.mouse.hoverLine === lineId || this.mouse.draggingLine === lineId;
      const metrics = this._computeTargetMetrics(setup, setup.tpPrice, true);
      const tpPrefix = isActivePosition ? 'TP' : isNarrow ? 'TP' : 'PROPOSED TP';

      ctx.strokeStyle = this.theme.tpColor;
      ctx.lineWidth = isHoveredOrDragged ? 2.5 : lineWidth;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(startX, yTp);
      ctx.lineTo(chartWidth, yTp);
      ctx.stroke();

      this._drawCanvasLineLabel(ctx, {
        y: yTp,
        x: labelX,
        text: `${tpPrefix} $${this.formatPrice(setup.tpPrice)} (${metrics.pctStr} | ${metrics.usdtStr})`,
        borderColor: this.theme.tpColor,
        bgColor: isHoveredOrDragged ? 'rgba(16, 185, 129, 0.22)' : 'rgba(15, 20, 28, 0.94)',
        textColor: '#10B981',
        isDraggable: true,
        isHovered: isHoveredOrDragged
      });
    }

    // 3. STOP LOSS (SL) LINE
    if (setup.slPrice) {
      const ySl = Math.round(this.priceToY(setup.slPrice)) + 0.5;
      const lineId = isActivePosition ? 'active-sl' : 'proposed-sl';
      const isHoveredOrDragged = this.mouse.hoverLine === lineId || this.mouse.draggingLine === lineId;
      const metrics = this._computeTargetMetrics(setup, setup.slPrice, false);
      const slPrefix = isActivePosition ? 'SL' : isNarrow ? 'SL' : 'PROPOSED SL';

      ctx.strokeStyle = this.theme.slColor;
      ctx.lineWidth = isHoveredOrDragged ? 2.5 : lineWidth;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(startX, ySl);
      ctx.lineTo(chartWidth, ySl);
      ctx.stroke();

      this._drawCanvasLineLabel(ctx, {
        y: ySl,
        x: labelX,
        text: `${slPrefix} $${this.formatPrice(setup.slPrice)} (${metrics.pctStr} | ${metrics.usdtStr})`,
        borderColor: this.theme.slColor,
        bgColor: isHoveredOrDragged ? 'rgba(244, 63, 94, 0.22)' : 'rgba(15, 20, 28, 0.94)',
        textColor: '#F43F5E',
        isDraggable: true,
        isHovered: isHoveredOrDragged
      });
    }

    ctx.restore();
  }

  /**
   * Draw an institutional pill label on an execution line with drag grip indicator
   */
  _drawCanvasLineLabel(ctx, { x, y, text, borderColor, bgColor, textColor, isDraggable, isHovered }) {
    ctx.save();
    ctx.setLineDash([]);
    const isNarrow = this.layout.chartWidth < 460;
    ctx.font = isNarrow
      ? '600 9.5px "JetBrains Mono", monospace'
      : '600 10.5px "JetBrains Mono", monospace';
    const gripText = isDraggable ? ' ⇅' : '';
    const fullText = `${text}${gripText}`;
    const textWidth = ctx.measureText(fullText).width;
    const padX = isNarrow ? 6 : 8;
    const maxBoxW = Math.max(80, this.layout.chartWidth - 10);
    const boxW = Math.min(maxBoxW, textWidth + padX * 2);
    const boxH = isNarrow ? 18 : 20;
    const clampedX = Math.max(4, Math.min(x, this.layout.chartWidth - boxW - 4));
    const boxY = Math.max(28, Math.min(this.layout.chartHeight - boxH - 4, y - boxH / 2));

    // Pill background
    ctx.fillStyle = bgColor;
    this._roundRect(ctx, clampedX, boxY, boxW, boxH, 3);
    ctx.fill();

    // Left accent bar
    ctx.fillStyle = borderColor;
    ctx.fillRect(clampedX, boxY, 3, boxH);

    // Border
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = isHovered ? 1.5 : 1;
    this._roundRect(ctx, clampedX, boxY, boxW, boxH, 3);
    ctx.stroke();

    // Label text (clipped to pill box so it never spills into the right axis)
    ctx.beginPath();
    ctx.rect(clampedX, boxY, boxW - 3, boxH);
    ctx.clip();
    ctx.fillStyle = textColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(fullText, clampedX + padX + 2, boxY + boxH / 2 + 0.5);
    ctx.restore();
  }

  /**
   * Draw right price axis tags for TP, Entry, SL, Latest Price, and Crosshair
   */
  _drawRightAxisBadges(ctx) {
    const { width, chartWidth, chartHeight } = this.layout;
    const axisW = width - chartWidth;

    const drawAxisTag = (price, bgColor, textColor, prefix = '') => {
      if (!price || Number.isNaN(price)) return;
      const y = Math.max(10, Math.min(chartHeight - 10, Math.round(this.priceToY(price))));
      const tagH = 18;
      const top = y - tagH / 2;

      ctx.fillStyle = bgColor;
      ctx.fillRect(chartWidth + 1, top, axisW - 2, tagH);

      ctx.fillStyle = textColor;
      ctx.font = '600 10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const label = prefix ? `${prefix} ${this.formatPrice(price)}` : this.formatPrice(price);
      ctx.fillText(label, chartWidth + 6, y + 0.5);
    };

    // Proposed Setup tags
    if (this.overlays.proposedSetup && this.proposedSetup) {
      const s = this.proposedSetup;
      drawAxisTag(s.tpPrice, 'rgba(16, 185, 129, 0.22)', '#10B981');
      drawAxisTag(s.slPrice, 'rgba(244, 63, 94, 0.22)', '#F43F5E');
      drawAxisTag(s.entryPrice, 'rgba(6, 182, 212, 0.22)', '#06B6D4');
    }

    // Active Position tags (solid badges)
    if (this.overlays.activePosition && this.activePosition) {
      const p = this.activePosition;
      drawAxisTag(p.tpPrice, '#10B981', '#090C10');
      drawAxisTag(p.slPrice, '#F43F5E', '#FFFFFF');
      drawAxisTag(p.entryPrice, '#06B6D4', '#090C10');
    }

    // Latest Candle Close Badge
    if (this.candles.length > 0) {
      const last = this.candles[this.candles.length - 1];
      const isBull = last.close >= last.open;
      drawAxisTag(last.close, isBull ? '#10B981' : '#F43F5E', '#090C10');
    }

    // Crosshair Hover Price & Time Badges
    if (this.mouse.inside && this.mouse.x <= chartWidth && this.mouse.y <= chartHeight) {
      const hoverPrice = this.yToPrice(this.mouse.y);
      drawAxisTag(hoverPrice, '#2B3646', '#F0F6FC');

      const hoverIndex = this.xToIndex(this.mouse.x);
      const hoverCandle = this.candles[hoverIndex];
      if (hoverCandle) {
        const timeText = this._formatFullTime(hoverCandle.time);
        const x = Math.round(this.indexToX(hoverIndex));
        ctx.font = '600 10.5px "JetBrains Mono", monospace';
        const badgeW = ctx.measureText(timeText).width + 14;
        const badgeX = Math.max(2, Math.min(chartWidth - badgeW - 2, x - badgeW / 2));

        ctx.fillStyle = '#2B3646';
        ctx.fillRect(badgeX, chartHeight + 2, badgeW, this.options.bottomAxisHeight - 4);
        ctx.strokeStyle = '#3B485E';
        ctx.strokeRect(badgeX, chartHeight + 2, badgeW, this.options.bottomAxisHeight - 4);

        ctx.fillStyle = '#F0F6FC';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(timeText, badgeX + badgeW / 2, chartHeight + this.options.bottomAxisHeight / 2);
      }
    }
  }

  /**
   * Draw Crosshair vertical & horizontal dashed lines
   */
  _drawCrosshairLines(ctx) {
    const { chartWidth, chartHeight } = this.layout;
    if (this.mouse.x < 0 || this.mouse.x > chartWidth || this.mouse.y < 0 || this.mouse.y > chartHeight) {
      return;
    }

    const hoverIdx = this.xToIndex(this.mouse.x);
    const snapX = Math.round(this.indexToX(hoverIdx)) + 0.5;
    const snapY = Math.round(this.mouse.y) + 0.5;

    ctx.save();
    ctx.strokeStyle = 'rgba(139, 148, 158, 0.45)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);

    ctx.beginPath();
    ctx.moveTo(snapX, 0);
    ctx.lineTo(snapX, chartHeight);
    ctx.moveTo(0, snapY);
    ctx.lineTo(chartWidth, snapY);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draw top-left institutional OHLCV + EMA / VWAP / RSI / ATR readout HUD
   */
  _drawTopLeftHUD(ctx) {
    if (this.candles.length === 0) return;

    const idx = (this.mouse.inside && this.mouse.x >= 0 && this.mouse.x <= this.layout.chartWidth)
      ? this.xToIndex(this.mouse.x)
      : this.candles.length - 1;

    const c = this.candles[idx] || this.candles[this.candles.length - 1];
    if (!c) return;

    const isBull = c.close >= c.open;
    const changePct = ((c.close - c.open) / c.open) * 100;
    const valColor = isBull ? this.theme.bull : this.theme.bear;

    ctx.save();
    // Subtle dark HUD backdrop strip
    ctx.fillStyle = 'rgba(9, 12, 16, 0.82)';
    ctx.fillRect(6, 4, Math.min(this.layout.chartWidth - 12, 760), 24);

    ctx.font = '500 11px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    let cursorX = 12;
    const y = 16;

    const drawSegment = (label, value, color = this.theme.textPrimary) => {
      if (label) {
        ctx.fillStyle = this.theme.textMuted;
        ctx.fillText(label, cursorX, y);
        cursorX += ctx.measureText(label).width + 3;
      }
      ctx.fillStyle = color;
      ctx.fillText(value, cursorX, y);
      cursorX += ctx.measureText(value).width + 11;
    };

    drawSegment('O', this.formatPrice(c.open), valColor);
    drawSegment('H', this.formatPrice(c.high), valColor);
    drawSegment('L', this.formatPrice(c.low), valColor);
    drawSegment('C', this.formatPrice(c.close), valColor);
    drawSegment('', `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%`, valColor);

    if (this.overlays.ema9 && this.indicators.ema9[idx]) {
      drawSegment('EMA9', this.formatPrice(this.indicators.ema9[idx]), this.theme.ema9);
    }
    if (this.overlays.ema21 && this.indicators.ema21[idx]) {
      drawSegment('EMA21', this.formatPrice(this.indicators.ema21[idx]), this.theme.ema21);
    }
    if (this.overlays.ema50 && this.indicators.ema50[idx]) {
      drawSegment('EMA50', this.formatPrice(this.indicators.ema50[idx]), this.theme.ema50);
    }
    if (this.overlays.vwap && this.indicators.vwap[idx]) {
      drawSegment('VWAP', this.formatPrice(this.indicators.vwap[idx]), this.theme.vwap);
    }
    if (this.indicators.rsi[idx] !== undefined) {
      drawSegment('RSI', Number(this.indicators.rsi[idx]).toFixed(1), this.theme.textSecondary);
    }
    if (this.indicators.atr[idx]) {
      drawSegment('ATR', this.formatPrice(this.indicators.atr[idx]), this.theme.textSecondary);
    }

    ctx.restore();
  }

  /**
   * Helper to draw rounded rectangle path
   */
  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  /**
   * Hit-test whether mouse/touch Y is within grab distance of a draggable TP or SL line
   */
  _hitTestTpSlLine(x, y, threshold = 9) {
    if (x < 0 || x > this.layout.chartWidth || y < 0 || y > this.layout.chartHeight) {
      return null;
    }
    const candidates = [];

    if (this.overlays.activePosition && this.activePosition) {
      if (this.activePosition.tpPrice) {
        candidates.push({ id: 'active-tp', dist: Math.abs(y - this.priceToY(this.activePosition.tpPrice)) });
      }
      if (this.activePosition.slPrice) {
        candidates.push({ id: 'active-sl', dist: Math.abs(y - this.priceToY(this.activePosition.slPrice)) });
      }
    }

    if (this.overlays.proposedSetup && this.proposedSetup) {
      if (this.proposedSetup.tpPrice) {
        candidates.push({ id: 'proposed-tp', dist: Math.abs(y - this.priceToY(this.proposedSetup.tpPrice)) });
      }
      if (this.proposedSetup.slPrice) {
        candidates.push({ id: 'proposed-sl', dist: Math.abs(y - this.priceToY(this.proposedSetup.slPrice)) });
      }
    }

    candidates.sort((a, b) => a.dist - b.dist);
    if (candidates.length > 0 && candidates[0].dist <= threshold) {
      return candidates[0].id;
    }
    return null;
  }

  /**
   * Handle mouse move: TP/SL line dragging, chart panning, or crosshair & hover detection
   */
  _handleMouseMove(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    this.mouse.x = x;
    this.mouse.y = y;
    this.mouse.inside = true;

    // 1. Active dragging of a TP or SL line
    if (this.mouse.draggingLine) {
      const rawPrice = this.yToPrice(y);
      const factor = Math.pow(10, this.pricePrecision);
      const newPrice = Math.max(0.000001, Math.round(rawPrice * factor) / factor);

      const isActive = this.mouse.draggingLine.startsWith('active-');
      const isTp = this.mouse.draggingLine.endsWith('-tp');
      const targetObj = isActive ? this.activePosition : this.proposedSetup;

      if (targetObj) {
        if (isTp) {
          targetObj.tpPrice = newPrice;
        } else {
          targetObj.slPrice = newPrice;
        }

        if (typeof this.options.onTpSlDrag === 'function') {
          this.options.onTpSlDrag({
            tpPrice: targetObj.tpPrice,
            slPrice: targetObj.slPrice,
            entryPrice: targetObj.entryPrice,
            side: targetObj.side,
            target: isTp ? 'tp' : 'sl',
            mode: isActive ? 'active' : 'proposed'
          });
        }
      }

      this.canvas.style.cursor = 'ns-resize';
      this.requestRender();
      return;
    }

    // 2. Active horizontal chart panning
    if (this.mouse.isPanning) {
      const dx = x - this.mouse.panStartX;
      const barsDelta = dx / Math.max(2, this.layout.barStep);
      const maxPan = Math.max(0, this.candles.length - this.visibleBars);
      this.panOffset = Math.max(0, Math.min(maxPan, this.mouse.panStartOffset + barsDelta));
      this.canvas.style.cursor = 'grabbing';
      this.requestRender();
      return;
    }

    // 3. Hover check for draggable TP/SL lines
    const hitLine = this._hitTestTpSlLine(x, y);
    this.mouse.hoverLine = hitLine;

    if (hitLine) {
      this.canvas.style.cursor = 'ns-resize';
    } else if (x <= this.layout.chartWidth && y <= this.layout.chartHeight) {
      this.canvas.style.cursor = 'crosshair';
    } else {
      this.canvas.style.cursor = 'default';
    }

    if (typeof this.options.onCrosshairMove === 'function' && this.candles.length > 0) {
      const idx = this.xToIndex(x);
      this.options.onCrosshairMove({
        candle: this.candles[idx],
        index: idx,
        price: this.yToPrice(y)
      });
    }

    this.requestRender();
  }

  /**
   * Handle mousedown: begin TP/SL line drag or horizontal pan
   */
  _handleMouseDown(e) {
    if (e.button !== 0) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (this._isInJumpBtn(x, y)) {
      this.panOffset = 0;
      this.requestRender();
      return;
    }

    const hitLine = this._hitTestTpSlLine(x, y);
    if (hitLine) {
      this.mouse.draggingLine = hitLine;
      this.canvas.style.cursor = 'ns-resize';
      this.requestRender();
      return;
    }

    if (x <= this.layout.chartWidth && y <= this.layout.chartHeight) {
      this.mouse.isPanning = true;
      this.mouse.panStartX = x;
      this.mouse.panStartOffset = this.panOffset;
      this.canvas.style.cursor = 'grabbing';
    }
  }

  /**
   * Handle mouseup: finish TP/SL drag or pan
   */
  _handleMouseUp() {
    if (this.mouse.draggingLine || this.mouse.isPanning) {
      this.mouse.draggingLine = null;
      this.mouse.isPanning = false;
      this.canvas.style.cursor = this.mouse.hoverLine ? 'ns-resize' : 'grab';
      this.requestRender();
    }
  }

  /**
   * Handle mouseleave
   */
  _handleMouseLeave() {
    this.mouse.inside = false;
    this.mouse.hoverLine = null;
    if (!this.mouse.draggingLine) {
      this.mouse.isPanning = false;
    }
    this.requestRender();
  }

  /**
   * Handle mobile touchstart: 22px forgiving hit zone for TP/SL drag, 1-finger pan, or 2-finger pinch zoom
   */
  _handleTouchStart(e) {
    if (!e.touches || e.touches.length === 0) return;
    const rect = this.canvas.getBoundingClientRect();

    if (e.touches.length === 2) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      this._pinchStartDist = Math.hypot(dx, dy);
      this._pinchStartBars = this.visibleBars;
      this.mouse.draggingLine = null;
      this.mouse.isPanning = false;
      return;
    }

    const t = e.touches[0];
    const x = t.clientX - rect.left;
    const y = t.clientY - rect.top;

    this.mouse.x = x;
    this.mouse.y = y;
    this.mouse.inside = true;

    // TradingView-style "LIVE »" jump-back button tap
    if (this._isInJumpBtn(x, y)) {
      e.preventDefault();
      this.panOffset = 0;
      this.requestRender();
      return;
    }

    // 22px touch hit target for TP / SL lines
    const hitLine = this._hitTestTpSlLine(x, y, 22);
    if (hitLine) {
      e.preventDefault();
      this.mouse.draggingLine = hitLine;
      this.mouse.hoverLine = hitLine;
      this.requestRender();
      return;
    }

    if (x <= this.layout.chartWidth && y <= this.layout.chartHeight) {
      e.preventDefault();
      this.mouse.isPanning = true;
      this.mouse.panStartX = x;
      this.mouse.panStartY = y;
      this.mouse.panStartOffset = this.panOffset;
      this.requestRender();
    }
  }

  /**
   * Handle mobile touchmove: drag TP/SL line, horizontal chart pan, or pinch zoom
   */
  _handleTouchMove(e) {
    if (!e.touches || e.touches.length === 0) return;
    const rect = this.canvas.getBoundingClientRect();

    // Two-finger pinch zoom
    if (e.touches.length === 2 && this._pinchStartDist > 10) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const scale = this._pinchStartDist / Math.max(10, dist);
      const nextBars = Math.round(
        Math.max(
          this.options.minVisibleBars,
          Math.min(this.options.maxVisibleBars, this._pinchStartBars * scale)
        )
      );
      if (nextBars !== this.visibleBars) {
        this.visibleBars = nextBars;
        const maxPan = Math.max(0, this.candles.length - this.visibleBars);
        this.panOffset = Math.max(0, Math.min(maxPan, this.panOffset));
        this.requestRender();
      }
      return;
    }

    const t = e.touches[0];
    const x = t.clientX - rect.left;
    const y = t.clientY - rect.top;

    this.mouse.x = x;
    this.mouse.y = y;

    if (this.mouse.draggingLine) {
      e.preventDefault();
      const rawPrice = this.yToPrice(y);
      const factor = Math.pow(10, this.pricePrecision);
      const newPrice = Math.max(0.000001, Math.round(rawPrice * factor) / factor);

      const isActive = this.mouse.draggingLine.startsWith('active-');
      const isTp = this.mouse.draggingLine.endsWith('-tp');
      const targetObj = isActive ? this.activePosition : this.proposedSetup;

      if (targetObj) {
        if (isTp) targetObj.tpPrice = newPrice;
        else targetObj.slPrice = newPrice;

        if (typeof this.options.onTpSlDrag === 'function') {
          this.options.onTpSlDrag({
            tpPrice: targetObj.tpPrice,
            slPrice: targetObj.slPrice,
            entryPrice: targetObj.entryPrice,
            side: targetObj.side,
            target: isTp ? 'tp' : 'sl',
            mode: isActive ? 'active' : 'proposed'
          });
        }
      }
      this.requestRender();
      return;
    }

    if (this.mouse.isPanning) {
      e.preventDefault();
      const dx = x - this.mouse.panStartX;
      const barsDelta = dx / Math.max(1.5, this.layout.barStep);
      const maxPan = Math.max(0, this.candles.length - this.visibleBars);
      this.panOffset = Math.max(0, Math.min(maxPan, this.mouse.panStartOffset + barsDelta));
      this.requestRender();
    }
  }

  /**
   * Handle mobile touchend
   */
  _handleTouchEnd() {
    this._pinchStartDist = 0;
    if (this.mouse.draggingLine || this.mouse.isPanning) {
      this.mouse.draggingLine = null;
      this.mouse.isPanning = false;
      this.mouse.hoverLine = null;
      this.requestRender();
    }
  }

  /**
   * Handle mouse wheel zoom (vertical) and TradingView-style horizontal trackpad pan
   */
  _handleWheel(e) {
    e.preventDefault();
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 2) {
      const barsDelta = -e.deltaX / Math.max(4, this.layout.barStep * 1.5);
      const maxPan = Math.max(0, this.candles.length - this.visibleBars);
      this.panOffset = Math.max(0, Math.min(maxPan, this.panOffset + barsDelta));
      this.requestRender();
      return;
    }

    const zoomStep = Math.max(3, Math.round(this.visibleBars * 0.1));
    const delta = e.deltaY > 0 ? zoomStep : -zoomStep;

    const nextBars = Math.max(
      this.options.minVisibleBars,
      Math.min(this.options.maxVisibleBars, this.visibleBars + delta)
    );

    if (nextBars !== this.visibleBars) {
      this.visibleBars = nextBars;
      const maxPan = Math.max(0, this.candles.length - this.visibleBars);
      this.panOffset = Math.max(0, Math.min(maxPan, this.panOffset));
      this.requestRender();
    }
  }
}

export default CandlestickChart;
