/**
 * @fileoverview MarketFeed & INDICATORS - 15-Minute Crypto Scalping Data Engine
 * Supports live Binance REST + WebSocket 15m klines with seamless zero-latency fallback
 * to a deterministic + live-ticking GBM/Fractal 15m market simulator.
 */

export const SUPPORTED_PAIRS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'AVAXUSDT'
];

export const PAIR_METADATA = {
  BTCUSDT:  { base: 'BTC',  quote: 'USDT', seedPrice: 94500.0, decimals: 2, baseVol: 480,  atrPctSeed: 0.0048 },
  ETHUSDT:  { base: 'ETH',  quote: 'USDT', seedPrice: 3120.0,  decimals: 2, baseVol: 3200, atrPctSeed: 0.0062 },
  SOLUSDT:  { base: 'SOL',  quote: 'USDT', seedPrice: 195.0,   decimals: 2, baseVol: 18500, atrPctSeed: 0.0085 },
  BNBUSDT:  { base: 'BNB',  quote: 'USDT', seedPrice: 645.0,   decimals: 2, baseVol: 4100, atrPctSeed: 0.0052 },
  XRPUSDT:  { base: 'XRP',  quote: 'USDT', seedPrice: 2.35,    decimals: 4, baseVol: 1450000, atrPctSeed: 0.0095 },
  DOGEUSDT: { base: 'DOGE', quote: 'USDT', seedPrice: 0.34,    decimals: 5, baseVol: 8900000, atrPctSeed: 0.0110 },
  ADAUSDT:  { base: 'ADA',  quote: 'USDT', seedPrice: 0.95,    decimals: 4, baseVol: 2100000, atrPctSeed: 0.0088 },
  AVAXUSDT: { base: 'AVAX', quote: 'USDT', seedPrice: 38.50,   decimals: 2, baseVol: 42000, atrPctSeed: 0.0092 }
};

const FIFTEEN_MIN_MS = 15 * 60 * 1000;

/**
 * Quantitative Technical Indicators Suite for 15-Minute Crypto Scalping
 */
export const INDICATORS = {
  /**
   * Exponential Moving Average (EMA)
   * @param {number[]} closes
   * @param {number} period
   * @returns {number[]}
   */
  calcEMA(closes, period) {
    if (!closes || closes.length === 0) return [];
    const k = 2 / (period + 1);
    const ema = new Array(closes.length);
    let sum = 0;
    const initLen = Math.min(period, closes.length);
    for (let i = 0; i < initLen; i++) {
      sum += closes[i];
    }
    let prevEma = sum / initLen;
    for (let i = 0; i < closes.length; i++) {
      if (i < period - 1) {
        // Progressive warm-up EMA
        prevEma = closes[i] * k + prevEma * (1 - k);
        ema[i] = prevEma;
      } else if (i === period - 1) {
        ema[i] = prevEma;
      } else {
        prevEma = closes[i] * k + prevEma * (1 - k);
        ema[i] = prevEma;
      }
    }
    return ema;
  },

  /**
   * Wilder's Relative Strength Index (RSI)
   * @param {number[]} closes
   * @param {number} period
   * @returns {number[]}
   */
  calcRSI(closes, period = 14) {
    if (!closes || closes.length === 0) return [];
    const rsi = new Array(closes.length).fill(50);
    if (closes.length <= period) return rsi;

    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= period; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) gains += diff;
      else losses -= diff;
    }

    let avgGain = gains / period;
    let avgLoss = losses / period;
    rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

    for (let i = period + 1; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }

    // Backfill initial warm-up bars with first valid reading
    for (let i = 0; i < period; i++) {
      rsi[i] = rsi[period];
    }
    return rsi;
  },

  /**
   * Moving Average Convergence Divergence (MACD)
   * @param {number[]} closes
   * @param {number} fast
   * @param {number} slow
   * @param {number} signalPeriod
   * @returns {{ macd: number[], signal: number[], histogram: number[] }}
   */
  calcMACD(closes, fast = 12, slow = 26, signalPeriod = 9) {
    if (!closes || closes.length === 0) {
      return { macd: [], signal: [], histogram: [] };
    }
    const emaFast = this.calcEMA(closes, fast);
    const emaSlow = this.calcEMA(closes, slow);
    const macdLine = closes.map((_, i) => emaFast[i] - emaSlow[i]);
    const signalLine = this.calcEMA(macdLine, signalPeriod);
    const histogram = macdLine.map((m, i) => m - signalLine[i]);

    return {
      macd: macdLine,
      signal: signalLine,
      histogram
    };
  },

  /**
   * Wilder's Average True Range (ATR)
   * @param {Array<{high:number, low:number, close:number}>} candles
   * @param {number} period
   * @returns {number[]}
   */
  calcATR(candles, period = 14) {
    if (!candles || candles.length === 0) return [];
    const tr = new Array(candles.length);
    const atr = new Array(candles.length);

    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      if (i === 0) {
        tr[i] = Math.max(c.high - c.low, c.close * 0.0015);
      } else {
        const prevClose = candles[i - 1].close;
        tr[i] = Math.max(
          c.high - c.low,
          Math.abs(c.high - prevClose),
          Math.abs(c.low - prevClose)
        );
      }
    }

    let sumTr = 0;
    const initLen = Math.min(period, candles.length);
    for (let i = 0; i < initLen; i++) {
      sumTr += tr[i];
    }
    let prevAtr = sumTr / initLen;

    for (let i = 0; i < candles.length; i++) {
      if (i < period) {
        atr[i] = prevAtr;
      } else {
        prevAtr = (prevAtr * (period - 1) + tr[i]) / period;
        atr[i] = prevAtr;
      }
    }
    return atr;
  },

  /**
   * Bollinger Bands (20, 2) with Bandwidth & %B
   * @param {number[]} closes
   * @param {number} period
   * @param {number} mult
   * @returns {{ upper: number[], middle: number[], lower: number[], bandwidth: number[], percentB: number[] }}
   */
  calcBollinger(closes, period = 20, mult = 2) {
    const len = closes ? closes.length : 0;
    const upper = new Array(len);
    const middle = new Array(len);
    const lower = new Array(len);
    const bandwidth = new Array(len);
    const percentB = new Array(len);

    for (let i = 0; i < len; i++) {
      const start = Math.max(0, i - period + 1);
      const slice = closes.slice(start, i + 1);
      const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
      const variance = slice.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) / slice.length;
      const stdDev = Math.sqrt(variance);

      middle[i] = mean;
      upper[i] = mean + mult * stdDev;
      lower[i] = mean - mult * stdDev;
      const range = upper[i] - lower[i];
      bandwidth[i] = mean > 0 ? (range / mean) * 100 : 0;
      percentB[i] = range > 0 ? (closes[i] - lower[i]) / range : 0.5;
    }

    return { upper, middle, lower, bandwidth, percentB };
  },

  /**
   * Rolling Intraday 8-Hour (32 x 15m candles) VWAP with +/- 1.5 Sigma Bands
   * @param {Array<{high:number, low:number, close:number, volume:number}>} candles
   * @param {number} lookback
   * @returns {{ vwap: number[], upperBand: number[], lowerBand: number[], current: number, upper: number, lower: number, devPct: number }}
   */
  calcVWAP(candles, lookback = 32) {
    const len = candles ? candles.length : 0;
    if (len === 0) {
      return { vwap: [], upperBand: [], lowerBand: [], current: 0, upper: 0, lower: 0, devPct: 0 };
    }
    const vwap = new Array(len);
    const upperBand = new Array(len);
    const lowerBand = new Array(len);

    for (let i = 0; i < len; i++) {
      const start = Math.max(0, i - lookback + 1);
      let cumPV = 0;
      let cumVol = 0;
      const typPrices = [];
      const vols = [];

      for (let j = start; j <= i; j++) {
        const c = candles[j];
        const tp = (c.high + c.low + c.close) / 3;
        const v = Math.max(c.volume || 1, 1e-6);
        cumPV += tp * v;
        cumVol += v;
        typPrices.push(tp);
        vols.push(v);
      }

      const vw = cumVol > 0 ? cumPV / cumVol : candles[i].close;
      vwap[i] = vw;

      // Volume-weighted standard deviation
      let varSum = 0;
      for (let k = 0; k < typPrices.length; k++) {
        varSum += vols[k] * Math.pow(typPrices[k] - vw, 2);
      }
      const vwStd = cumVol > 0 ? Math.sqrt(varSum / cumVol) : 0;
      upperBand[i] = vw + 1.5 * vwStd;
      lowerBand[i] = vw - 1.5 * vwStd;
    }

    const lastIdx = len - 1;
    const currentClose = candles[lastIdx].close;
    const currentVwap = vwap[lastIdx];
    const devPct = currentVwap > 0 ? ((currentClose - currentVwap) / currentVwap) * 100 : 0;

    return {
      vwap,
      upperBand,
      lowerBand,
      current: currentVwap,
      upper: upperBand[lastIdx],
      lower: lowerBand[lastIdx],
      devPct
    };
  },

  /**
   * Volume Profile, Relative Volume (RVOL), Intrabar Buy Pressure & OBV Slope
   * @param {Array<{open:number, high:number, low:number, close:number, volume:number}>} candles
   * @param {number} lookback
   * @returns {{ rvol: number, buyPressure: number, obvSlope: number, avgVolume: number, currentVolume: number }}
   */
  calcVolumeProfile(candles, lookback = 20) {
    if (!candles || candles.length === 0) {
      return { rvol: 1.0, buyPressure: 0.5, obvSlope: 0, avgVolume: 0, currentVolume: 0 };
    }
    const len = candles.length;
    const last = candles[len - 1];
    const prevSlice = candles.slice(Math.max(0, len - lookback - 1), len - 1);
    const avgVol = prevSlice.length > 0
      ? prevSlice.reduce((sum, c) => sum + c.volume, 0) / prevSlice.length
      : last.volume || 1;

    // Normalize live forming candle volume against elapsed fraction of 15m bar so RVOL is accurate
    const now = Date.now();
    const isHistoricalClosed = last.isClosed || (now - (last.time || 0) >= FIFTEEN_MIN_MS);
    const elapsedMs = Math.max(45000, Math.min(FIFTEEN_MIN_MS, now - (last.time || now - 300000)));
    const paceFactor = Math.min(2.8, Math.max(0.45, FIFTEEN_MIN_MS / elapsedMs));
    const projectedVol = isHistoricalClosed ? last.volume : last.volume * Math.min(1.65, Math.sqrt(paceFactor));
    const rvol = avgVol > 0 ? Number((projectedVol / avgVol).toFixed(2)) : 1.0;

    // Intrabar buy pressure over last 3 candles weighted towards latest bar
    let weightedBuy = 0;
    let weightSum = 0;
    const recentCount = Math.min(3, len);
    for (let i = 0; i < recentCount; i++) {
      const c = candles[len - 1 - i];
      const w = i === 0 ? 0.6 : i === 1 ? 0.25 : 0.15;
      const range = c.high - c.low;
      const barPressure = range > 0
        ? (c.close - c.low) / range
        : c.close >= c.open ? 0.65 : 0.35;
      weightedBuy += barPressure * w;
      weightSum += w;
    }
    const buyPressure = Number(Math.max(0.02, Math.min(0.98, weightedBuy / weightSum)).toFixed(3));

    // Normalized OBV slope over last 8 bars
    let obv = 0;
    const obvSeries = [0];
    const obvStart = Math.max(1, len - 10);
    for (let i = obvStart; i < len; i++) {
      const diff = candles[i].close - candles[i - 1].close;
      if (diff > 0) obv += candles[i].volume;
      else if (diff < 0) obv -= candles[i].volume;
      obvSeries.push(obv);
    }
    const obvDelta = obvSeries[obvSeries.length - 1] - obvSeries[0];
    const obvSlope = avgVol > 0 ? Number((obvDelta / (avgVol * Math.max(1, obvSeries.length))).toFixed(3)) : 0;

    return {
      rvol,
      buyPressure,
      obvSlope,
      avgVolume: avgVol,
      currentVolume: last.volume
    };
  },

  /**
   * Comprehensive 15-Minute Quantitative Analysis Snapshot for a Pair
   * @param {string} symbol
   * @param {Array<{time:number, open:number, high:number, low:number, close:number, volume:number}>} candles
   * @param {object} [tickerStats]
   * @returns {object}
   */
  analyzePair(symbol, candles, tickerStats = {}) {
    if (!candles || candles.length === 0) {
      return null;
    }
    const meta = PAIR_METADATA[symbol] || { base: symbol.replace('USDT', ''), decimals: 2 };
    const len = candles.length;
    const closes = candles.map(c => c.close);
    const lastCandle = candles[len - 1];
    const prevCandle = candles[Math.max(0, len - 2)];
    const price = lastCandle.close;

    const ema9Series = this.calcEMA(closes, 9);
    const ema21Series = this.calcEMA(closes, 21);
    const ema50Series = this.calcEMA(closes, 50);
    const rsiSeries = this.calcRSI(closes, 14);
    const macdObj = this.calcMACD(closes, 12, 26, 9);
    const atrSeries = this.calcATR(candles, 14);
    const bbObj = this.calcBollinger(closes, 20, 2);
    const vwapObj = this.calcVWAP(candles, 32);
    const volProf = this.calcVolumeProfile(candles, 20);

    const idx = len - 1;
    const prevIdx = Math.max(0, len - 2);

    const ema9 = ema9Series[idx];
    const ema21 = ema21Series[idx];
    const ema50 = ema50Series[idx];
    const rsi = rsiSeries[idx];
    const prevRsi = rsiSeries[prevIdx];
    const atr = atrSeries[idx];
    const atrPct = price > 0 ? (atr / price) * 100 : 0;

    const macd = {
      macd: macdObj.macd[idx],
      signal: macdObj.signal[idx],
      histogram: macdObj.histogram[idx],
      prevHistogram: macdObj.histogram[prevIdx],
      bullCross: macdObj.histogram[idx] > 0 && macdObj.histogram[prevIdx] <= 0,
      bearCross: macdObj.histogram[idx] < 0 && macdObj.histogram[prevIdx] >= 0,
      histDelta: macdObj.histogram[idx] - macdObj.histogram[prevIdx]
    };

    const bollinger = {
      upper: bbObj.upper[idx],
      middle: bbObj.middle[idx],
      lower: bbObj.lower[idx],
      bandwidth: bbObj.bandwidth[idx],
      percentB: bbObj.percentB[idx],
      isSqueeze: bbObj.bandwidth[idx] < 1.35
    };

    // 15-minute swing structure (last 16 bars = 4 hours)
    const swingSlice = candles.slice(Math.max(0, len - 16));
    let swingHigh = -Infinity;
    let swingLow = Infinity;
    for (const c of swingSlice) {
      if (c.high > swingHigh) swingHigh = c.high;
      if (c.low < swingLow) swingLow = c.low;
    }
    const distToHighAtr = atr > 0 ? (swingHigh - price) / atr : 1;
    const distToLowAtr = atr > 0 ? (price - swingLow) / atr : 1;

    // Trend state classification
    let trendState = 'RANGING';
    if (ema9 > ema21 && ema21 > ema50 && price > vwapObj.current) {
      trendState = 'STRONG_UPTREND';
    } else if (ema9 > ema21 && price >= ema21) {
      trendState = 'BULLISH_BIAS';
    } else if (ema9 < ema21 && ema21 < ema50 && price < vwapObj.current) {
      trendState = 'STRONG_DOWNTREND';
    } else if (ema9 < ema21 && price <= ema21) {
      trendState = 'BEARISH_BIAS';
    }

    // 24h change percentage (96 x 15m candles = 24 hours)
    const ref24hClose = candles[0].open || price;
    const change24h = typeof tickerStats.change24h === 'number'
      ? tickerStats.change24h
      : ref24hClose > 0 ? ((price - ref24hClose) / ref24hClose) * 100 : 0;

    // 15m candle countdown remaining
    const now = Date.now();
    const candleCloseTime = (Math.floor(now / FIFTEEN_MIN_MS) + 1) * FIFTEEN_MIN_MS;
    const remainingMs = Math.max(0, candleCloseTime - now);
    const remMin = Math.floor(remainingMs / 60000);
    const remSec = Math.floor((remainingMs % 60000) / 1000);
    const countdownFormatted = `${String(remMin).padStart(2, '0')}:${String(remSec).padStart(2, '0')}`;

    return {
      symbol,
      base: meta.base,
      decimals: meta.decimals,
      price,
      prevClose: prevCandle.close,
      change15mPct: prevCandle.close > 0 ? ((price - prevCandle.close) / prevCandle.close) * 100 : 0,
      change24h,
      high24h: tickerStats.high24h || Math.max(...candles.map(c => c.high)),
      low24h: tickerStats.low24h || Math.min(...candles.map(c => c.low)),
      countdownMs: remainingMs,
      countdown: countdownFormatted,
      ema9,
      ema21,
      ema50,
      rsi,
      prevRsi,
      macd,
      atr,
      atrPct,
      vwap: {
        current: vwapObj.current,
        upper: vwapObj.upper,
        lower: vwapObj.lower,
        devPct: vwapObj.devPct,
        reclaimed: prevCandle.close < vwapObj.current && price >= vwapObj.current,
        rejected: prevCandle.close > vwapObj.current && price <= vwapObj.current
      },
      bollinger,
      rvol: volProf.rvol,
      buyPressure: volProf.buyPressure,
      obvSlope: volProf.obvSlope,
      trendState,
      structure: {
        swingHigh,
        swingLow,
        distToHighAtr,
        distToLowAtr,
        distFromEma21Atr: atr > 0 ? Math.abs(price - ema21) / atr : 0,
        pullbackLong:
          ema9 >= ema21 &&
          ema21 >= ema50 &&
          price >= ema21 &&
          (prevCandle.low <= ema21 * 1.0025 || lastCandle.low <= ema21 * 1.0025) &&
          lastCandle.close >= lastCandle.open,
        pullbackShort:
          ema9 <= ema21 &&
          ema21 <= ema50 &&
          price <= ema21 &&
          (prevCandle.high >= ema21 * 0.9975 || lastCandle.high >= ema21 * 0.9975) &&
          lastCandle.close <= lastCandle.open,
        overextended: atr > 0 ? Math.abs(price - ema21) / atr > 1.85 : false,
        nearBreakoutHigh: distToHighAtr <= 0.45,
        nearBreakdownLow: distToLowAtr <= 0.45
      },
      series: {
        ema9: ema9Series,
        ema21: ema21Series,
        ema50: ema50Series,
        vwap: vwapObj.vwap,
        bbUpper: bbObj.upper,
        bbLower: bbObj.lower,
        rsi: rsiSeries,
        macdHist: macdObj.histogram
      },
      timestamp: now
    };
  }
};

/**
 * Deterministic PRNG (Mulberry32) for reproducible realistic 15m fractal history seeding
 */
function createSeededRandom(seed) {
  let a = seed >>> 0;
  return function () {
    let t = (a += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 15-Minute Multi-Asset Market Data Engine (Live Binance REST + WebSocket with GBM/Fractal Simulator Fallback)
 */
export class MarketFeed {
  /**
   * @param {object} [options]
   * @param {function} [options.onTick] - Callback `(allAnalyses, connectionMode) => void`
   * @param {function} [options.onCandleClose] - Callback `(symbol, candle, analysis) => void`
   * @param {function} [options.onModeChange] - Callback `(mode, statusDetail) => void`
   */
  constructor(options = {}) {
    this.pairs = [...SUPPORTED_PAIRS];
    this.onTick = options.onTick || null;
    this.onCandleClose = options.onCandleClose || null;
    this.onModeChange = options.onModeChange || null;
    this.preferredSource = options.preferredSource || 'BINANCE'; // 'BINANCE' | 'BYBIT_DEMO' | 'BYBIT_TESTNET'

    /** @type {'LIVE_BINANCE' | 'SIMULATED_FEED'} */
    this.connectionMode = 'SIMULATED_FEED';
    this.statusDetail = 'Initializing 15m data engine...';
    this.forceSimulated = false;

    /** @type {Object<string, Array<{time:number, open:number, high:number, low:number, close:number, volume:number, isClosed:boolean}>>} */
    this.candlesByPair = {};

    /** @type {Object<string, object>} */
    this.tickerStatsByPair = {};

    /** @type {Object<string, object>} */
    this.analysesByPair = {};

    /** @type {Object<string, {drift:number, regime:string, momentum:number, ticksInRegime:number, shockBoost:number}>} */
    this.simStateByPair = {};

    this.ws = null;
    this.simTimer = null;
    this.activeSymbol = 'BTCUSDT';

    // Immediately seed deterministic 120-bar 15m history so UI & Swarm have zero blank state
    this._seedAllSimulatedHistory();
    this._recomputeAllAnalyses();
  }

  /**
   * Generates 120 realistic 15m candles per pair with trend regimes, pullbacks, and volume clusters
   */
  _seedAllSimulatedHistory() {
    const now = Date.now();
    const currentBarOpen = Math.floor(now / FIFTEEN_MIN_MS) * FIFTEEN_MIN_MS;
    const totalBars = 120;

    this.pairs.forEach((symbol, pairIdx) => {
      const meta = PAIR_METADATA[symbol];
      const rng = createSeededRandom(20261125 + pairIdx * 7919);

      // Start slightly offset from seedPrice and evolve across regimes toward seedPrice
      const rawCloses = new Array(totalBars);
      let p = meta.seedPrice * (0.97 + rng() * 0.05);
      let regimeDrift = (pairIdx % 2 === 0 ? 1 : -1) * meta.atrPctSeed * 0.14;
      let regimeCounter = 0;

      for (let i = 0; i < totalBars; i++) {
        regimeCounter++;
        if (regimeCounter > 14 + Math.floor(rng() * 16)) {
          regimeCounter = 0;
          // Switch between impulse trend, pullback, and consolidation
          const modeRoll = rng();
          if (modeRoll < 0.42) {
            regimeDrift = meta.atrPctSeed * (0.16 + rng() * 0.18); // Bullish 15m wave
          } else if (modeRoll < 0.82) {
            regimeDrift = -meta.atrPctSeed * (0.16 + rng() * 0.18); // Bearish 15m wave
          } else {
            regimeDrift = 0; // Mean-reversion squeeze
          }
        }
        const z = (rng() + rng() + rng() - 1.5) * 1.15;
        const pctMove = regimeDrift + z * meta.atrPctSeed * 0.65;
        p = Math.max(meta.seedPrice * 0.5, p * (1 + pctMove));
        rawCloses[i] = p;
      }

      // Rescale terminal price close to realistic target seedPrice with active setup signature
      const scaleFactor = meta.seedPrice / rawCloses[totalBars - 1];
      const candles = [];

      for (let i = 0; i < totalBars; i++) {
        const barTime = currentBarOpen - (totalBars - 1 - i) * FIFTEEN_MIN_MS;
        const close = this._roundPrice(symbol, rawCloses[i] * scaleFactor);
        const open = i === 0
          ? this._roundPrice(symbol, close * (1 - (rng() - 0.5) * meta.atrPctSeed * 0.5))
          : candles[i - 1].close;

        const bodySize = Math.abs(close - open);
        const wickUpper = (0.2 + rng() * 0.85) * Math.max(bodySize, close * meta.atrPctSeed * 0.45);
        const wickLower = (0.2 + rng() * 0.85) * Math.max(bodySize, close * meta.atrPctSeed * 0.45);
        const high = this._roundPrice(symbol, Math.max(open, close) + wickUpper);
        const low = this._roundPrice(symbol, Math.max(close * 0.1, Math.min(open, close) - wickLower));

        // Volume surges on high-momentum candles
        const moveRatio = bodySize / (close * meta.atrPctSeed || 1);
        const volMult = Math.max(0.45, 0.72 + rng() * 0.65 + moveRatio * 0.75 + (i >= totalBars - 3 ? 0.35 : 0));
        const volume = Number((meta.baseVol * volMult).toFixed(2));

        candles.push({
          time: barTime,
          open,
          high,
          low,
          close,
          volume,
          isClosed: i < totalBars - 1
        });
      }

      this.candlesByPair[symbol] = candles;
      this.simStateByPair[symbol] = {
        drift: (pairIdx % 3 === 0 ? 1 : pairIdx % 3 === 1 ? -1 : 0.4) * meta.atrPctSeed * 0.04,
        regime: pairIdx % 2 === 0 ? 'BULL_IMPULSE' : 'BEAR_PRESSURE',
        momentum: (pairIdx % 2 === 0 ? 0.35 : -0.35),
        ticksInRegime: 0,
        shockBoost: 1.0
      };

      const firstOpen = candles[Math.max(0, totalBars - 96)].open;
      const lastClose = candles[totalBars - 1].close;
      this.tickerStatsByPair[symbol] = {
        change24h: firstOpen > 0 ? ((lastClose - firstOpen) / firstOpen) * 100 : 0,
        high24h: Math.max(...candles.slice(-96).map(c => c.high)),
        low24h: Math.min(...candles.slice(-96).map(c => c.low))
      };
    });
  }

  /**
   * Starts the data feed: attempts live Binance 15m fetch + WebSocket first,
   * and only falls back to the GBM/Fractal Simulator if blocked or offline.
   */
  async setPreferredSource(source = 'BINANCE') {
    const normalized = source || 'BINANCE';
    if (this.preferredSource === normalized && this.connectionMode === 'LIVE_BINANCE') return true;
    this.preferredSource = normalized;
    if (this.forceSimulated) return false;
    this._closeWebSocket();
    const ok = await this._connectPreferredLive();
    if (!ok) {
      this._setMode('SIMULATED_FEED', 'CORS/Offline Fallback -> Live GBM/Fractal 15m Simulator');
    }
    return ok;
  }

  async _connectPreferredLive() {
    if (this.preferredSource === 'BYBIT_DEMO' || this.preferredSource === 'BYBIT_TESTNET') {
      const bybitOk = await this.tryConnectLiveBybit(this.preferredSource);
      if (bybitOk) return true;
    }
    return this.tryConnectLiveBinance();
  }

  async start() {
    if (this.forceSimulated) {
      this._setMode('SIMULATED_FEED', 'Deterministic + Live GBM/Fractal 15m Simulator Active');
      this._startSimulationLoop();
      return;
    }

    const liveSuccess = await this._connectPreferredLive();
    if (!liveSuccess) {
      this._setMode('SIMULATED_FEED', 'CORS/Offline Fallback -> Live GBM/Fractal 15m Simulator');
    }
    this._startSimulationLoop();
  }

  async init() {
    return this.start();
  }

  /**
   * Attempts to fetch 15m linear perpetual klines from Bybit (Demo/Testnet/Mainnet) and connect Bybit V5 WebSocket
   */
  async tryConnectLiveBybit(source = 'BYBIT_DEMO') {
    const endpoints = source === 'BYBIT_TESTNET'
      ? ['https://api-testnet.bybit.com', 'https://api.bybit.com']
      : ['https://api-demo.bybit.com', 'https://api.bybit.com'];

    for (const baseUrl of endpoints) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3800);

        const testRes = await fetch(
          `${baseUrl}/v5/market/kline?category=linear&symbol=BTCUSDT&interval=15&limit=120`,
          { signal: controller.signal }
        );
        clearTimeout(timeoutId);

        if (!testRes.ok) continue;
        const btcJson = await testRes.json();
        const btcList = btcJson?.result?.list;
        if (btcJson?.retCode !== 0 || !Array.isArray(btcList) || btcList.length < 30) continue;

        await Promise.all(
          this.pairs.map(async (symbol) => {
            if (symbol === 'BTCUSDT') {
              this._ingestBybitKlines(symbol, btcList);
              return;
            }
            const res = await fetch(`${baseUrl}/v5/market/kline?category=linear&symbol=${symbol}&interval=15&limit=120`);
            if (res.ok) {
              const raw = await res.json();
              const list = raw?.result?.list;
              if (raw?.retCode === 0 && Array.isArray(list) && list.length > 20) {
                this._ingestBybitKlines(symbol, list);
              }
            }
          })
        );

        this._recomputeAllAnalyses();
        const label = source === 'BYBIT_TESTNET' ? 'Bybit Testnet' : 'Bybit Demo';
        this._setMode('LIVE_BINANCE', `Connected to ${label} 15m Feed (${baseUrl.replace('https://', '')})`);
        this._connectBybitWebSocket();
        if (this.onTick) {
          this.onTick(this.analysesByPair, this.connectionMode);
        }
        return true;
      } catch {
        // Continue to next endpoint or Binance fallback
      }
    }
    return false;
  }

  _ingestBybitKlines(symbol, rawList) {
    // Bybit returns newest-first; reverse to chronological order
    const ordered = [...rawList].reverse();
    const parsed = ordered.map((k, idx) => ({
      time: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
      isClosed: idx < ordered.length - 1
    }));
    this.candlesByPair[symbol] = parsed;

    const firstOpen = parsed[Math.max(0, parsed.length - 96)].open;
    const lastClose = parsed[parsed.length - 1].close;
    this.tickerStatsByPair[symbol] = {
      change24h: firstOpen > 0 ? ((lastClose - firstOpen) / firstOpen) * 100 : 0,
      high24h: Math.max(...parsed.slice(-96).map(c => c.high)),
      low24h: Math.min(...parsed.slice(-96).map(c => c.low))
    };
  }

  _connectBybitWebSocket(wsUrl = 'wss://stream.bybit.com/v5/public/linear') {
    if (typeof WebSocket === 'undefined') return;
    this._closeWebSocket();

    try {
      const ws = new WebSocket(wsUrl);
      const args = this.pairs.map((s) => `kline.15.${s}`);

      ws.onopen = () => {
        ws.send(JSON.stringify({ op: 'subscribe', args }));
      };

      ws.onmessage = (event) => {
        if (this.forceSimulated) return;
        try {
          const msg = JSON.parse(event.data);
          if (!msg || !msg.topic || !msg.topic.startsWith('kline.15.') || !Array.isArray(msg.data)) return;
          const symbol = msg.topic.replace('kline.15.', '');
          const k = msg.data[0];
          if (!k || !this.candlesByPair[symbol]) return;

          const incomingCandle = {
            time: Number(k.start),
            open: Number(k.open),
            high: Number(k.high),
            low: Number(k.low),
            close: Number(k.close),
            volume: Number(k.volume),
            isClosed: Boolean(k.confirm)
          };

          const candles = this.candlesByPair[symbol];
          const lastIdx = candles.length - 1;
          if (candles[lastIdx].time === incomingCandle.time) {
            candles[lastIdx] = incomingCandle;
          } else if (incomingCandle.time > candles[lastIdx].time) {
            candles[lastIdx].isClosed = true;
            candles.push(incomingCandle);
            if (candles.length > 120) candles.shift();
          }

          const stats = this.tickerStatsByPair[symbol];
          if (stats) {
            const firstOpen = candles[Math.max(0, candles.length - 96)].open;
            stats.change24h = firstOpen > 0 ? ((incomingCandle.close - firstOpen) / firstOpen) * 100 : 0;
            stats.high24h = Math.max(stats.high24h, incomingCandle.high);
            stats.low24h = Math.min(stats.low24h, incomingCandle.low);
          }

          this.analysesByPair[symbol] = this._computeAnalysisForPair(symbol);
          if (incomingCandle.isClosed && this.onCandleClose) {
            this.onCandleClose(symbol, incomingCandle, this.analysesByPair[symbol]);
          }
          if (this.onTick) {
            this.onTick(this.analysesByPair, this.connectionMode);
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      ws.onerror = () => {
        // Silent; fallback onclose handles reconnect
      };

      ws.onclose = () => {
        // No-op if manually closed
      };

      this.ws = ws;
    } catch {
      // Non-fatal
    }
  }

  /**
   * Attempts to fetch 15m klines for all 8 pairs from Binance Public REST API and connect WebSocket
   * @returns {Promise<boolean>}
   */
  async tryConnectLiveBinance() {
    const endpoints = [
      'https://data-api.binance.vision/api/v3',
      'https://api.binance.com/api/v3'
    ];

    for (const baseUrl of endpoints) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3800);

        // Test fetch BTCUSDT 15m klines first
        const testRes = await fetch(`${baseUrl}/klines?symbol=BTCUSDT&interval=15m&limit=120`, {
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (!testRes.ok) continue;
        const btcData = await testRes.json();
        if (!Array.isArray(btcData) || btcData.length < 30) continue;

        // Fetch all remaining pairs in parallel
        await Promise.all(
          this.pairs.map(async (symbol) => {
            if (symbol === 'BTCUSDT') {
              this._ingestBinanceKlines(symbol, btcData);
              return;
            }
            const res = await fetch(`${baseUrl}/klines?symbol=${symbol}&interval=15m&limit=120`);
            if (res.ok) {
              const raw = await res.json();
              if (Array.isArray(raw) && raw.length > 20) {
                this._ingestBinanceKlines(symbol, raw);
              }
            }
          })
        );

        this._recomputeAllAnalyses();
        this._setMode('LIVE_BINANCE', `Connected to Binance 15m Feed (${baseUrl.replace('https://', '')})`);
        this._connectBinanceWebSocket();
        if (this.onTick) {
          this.onTick(this.analysesByPair, this.connectionMode);
        }
        return true;
      } catch (err) {
        // Continue to next endpoint or fallback
      }
    }
    return false;
  }

  /**
   * Parses raw Binance REST kline array into internal candle format
   */
  _ingestBinanceKlines(symbol, rawKlines) {
    const parsed = rawKlines.map((k, idx) => ({
      time: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
      isClosed: idx < rawKlines.length - 1
    }));
    this.candlesByPair[symbol] = parsed;

    const firstOpen = parsed[Math.max(0, parsed.length - 96)].open;
    const lastClose = parsed[parsed.length - 1].close;
    this.tickerStatsByPair[symbol] = {
      change24h: firstOpen > 0 ? ((lastClose - firstOpen) / firstOpen) * 100 : 0,
      high24h: Math.max(...parsed.slice(-96).map(c => c.high)),
      low24h: Math.min(...parsed.slice(-96).map(c => c.low))
    };
  }

  /**
   * Connects to Binance Market Data Vision combined 15m kline stream for all 8 pairs
   * (wss://data-stream.binance.vision/stream works globally without US/EU HTTP 451 geo-blocks)
   */
  _connectBinanceWebSocket(wsHost = 'wss://data-stream.binance.vision/stream') {
    if (typeof WebSocket === 'undefined') return;
    this._closeWebSocket();

    try {
      const streams = this.pairs.map(s => `${s.toLowerCase()}@kline_15m`).join('/');
      const wsUrl = `${wsHost}?streams=${streams}`;
      const ws = new WebSocket(wsUrl);

      ws.onmessage = (event) => {
        if (this.forceSimulated) return;
        try {
          const payload = JSON.parse(event.data);
          const data = payload.data || payload;
          if (!data || !data.k) return;
          const symbol = data.s;
          const k = data.k;
          const candles = this.candlesByPair[symbol];
          if (!candles || candles.length === 0) return;

          const incomingCandle = {
            time: Number(k.t),
            open: Number(k.o),
            high: Number(k.h),
            low: Number(k.l),
            close: Number(k.c),
            volume: Number(k.v),
            isClosed: Boolean(k.x)
          };

          const lastIdx = candles.length - 1;
          if (candles[lastIdx].time === incomingCandle.time) {
            candles[lastIdx] = incomingCandle;
          } else if (incomingCandle.time > candles[lastIdx].time) {
            candles[lastIdx].isClosed = true;
            candles.push(incomingCandle);
            if (candles.length > 120) candles.shift();
          }

          // Update 24h rolling stats from real candles
          const stats = this.tickerStatsByPair[symbol];
          if (stats) {
            const firstOpen = candles[Math.max(0, candles.length - 96)].open;
            stats.change24h = firstOpen > 0 ? ((incomingCandle.close - firstOpen) / firstOpen) * 100 : 0;
            if (incomingCandle.high > stats.high24h) stats.high24h = incomingCandle.high;
            if (incomingCandle.low < stats.low24h) stats.low24h = incomingCandle.low;
          }

          this.analysesByPair[symbol] = INDICATORS.analyzePair(
            symbol,
            candles,
            this.tickerStatsByPair[symbol]
          );

          if (incomingCandle.isClosed && this.onCandleClose) {
            this.onCandleClose(symbol, incomingCandle, this.analysesByPair[symbol]);
          }
          if (this.onTick) {
            this.onTick(this.analysesByPair, this.connectionMode);
          }
        } catch (_) {
          // Ignore malformed WS frame
        }
      };

      ws.onerror = () => {
        // If primary vision WS failed, try port 9443 fallback before switching to REST polling
        if (wsHost === 'wss://data-stream.binance.vision/stream' && !this.forceSimulated) {
          this._connectBinanceWebSocket('wss://data-stream.binance.vision:9443/stream');
        }
      };

      this.ws = ws;
    } catch (_) {
      // REST data remains active
    }
  }

  _closeWebSocket() {
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch (_) {}
      this.ws = null;
    }
  }

  /**
   * Starts the sub-second simulation heartbeat.
   * When in SIMULATED_FEED mode (or between WS ticks), generates realistic sub-second ticks.
   */
  _startSimulationLoop() {
    if (this.simTimer) clearInterval(this.simTimer);
    this.simTimer = setInterval(() => {
      if (this.connectionMode === 'SIMULATED_FEED') {
        this.simulateTick();
      } else {
        // Keep 15m countdown timer refreshed even between WS packets
        this._recomputeAllAnalyses();
        if (this.onTick) {
          this.onTick(this.analysesByPair, this.connectionMode);
        }
      }
    }, 850);
  }

  /**
   * Toggles between LIVE_BINANCE and SIMULATED_FEED modes
   * @param {'LIVE_BINANCE' | 'SIMULATED_FEED'} [targetMode]
   */
  async toggleFeedMode(targetMode) {
    const desired = targetMode || (this.connectionMode === 'LIVE_BINANCE' ? 'SIMULATED_FEED' : 'LIVE_BINANCE');
    if (desired === 'SIMULATED_FEED') {
      this.forceSimulated = true;
      this._closeWebSocket();
      this._setMode('SIMULATED_FEED', 'Manual Override -> GBM/Fractal 15m Simulator Active');
      this.simulateTick();
      return this.connectionMode;
    } else {
      this.forceSimulated = false;
      this._setMode('SIMULATED_FEED', 'Probing Live 15m Endpoints...');
      const ok = await this._connectPreferredLive();
      if (!ok) {
        this._setMode('SIMULATED_FEED', 'Live Feed Unreachable/CORS -> GBM/Fractal 15m Simulator Active');
      }
      return this.connectionMode;
    }
  }

  /**
   * Executes a realistic sub-second tick across all 8 pairs using Ornstein-Uhlenbeck + GBM dynamics
   */
  simulateTick() {
    const now = Date.now();
    const currentBucketTime = Math.floor(now / FIFTEEN_MIN_MS) * FIFTEEN_MIN_MS;

    this.pairs.forEach((symbol) => {
      const meta = PAIR_METADATA[symbol];
      const candles = this.candlesByPair[symbol];
      if (!candles || candles.length === 0) return;

      const sim = this.simStateByPair[symbol];
      sim.ticksInRegime++;

      // Periodically transition micro-regime so scalping signals evolve naturally
      if (sim.ticksInRegime > 22 + Math.floor(Math.random() * 25)) {
        sim.ticksInRegime = 0;
        const r = Math.random();
        if (r < 0.42) {
          sim.regime = 'BULL_IMPULSE';
          sim.drift = meta.atrPctSeed * 0.032;
          sim.momentum = 0.45;
        } else if (r < 0.84) {
          sim.regime = 'BEAR_PRESSURE';
          sim.drift = -meta.atrPctSeed * 0.032;
          sim.momentum = -0.45;
        } else {
          sim.regime = 'VWAP_MEAN_REVERT';
          sim.drift = 0;
          sim.momentum = 0;
        }
      }

      // Decay any injected volatility shock smoothly
      if (sim.shockBoost > 1.0) {
        sim.shockBoost = Math.max(1.0, sim.shockBoost * 0.92);
      }

      let lastCandle = candles[candles.length - 1];

      // Roll into a new 15m candle if wall-clock crossed a 15m boundary
      if (currentBucketTime > lastCandle.time) {
        lastCandle.isClosed = true;
        const newCandle = {
          time: currentBucketTime,
          open: lastCandle.close,
          high: lastCandle.close,
          low: lastCandle.close,
          close: lastCandle.close,
          volume: Number((meta.baseVol * 0.08).toFixed(2)),
          isClosed: false
        };
        candles.push(newCandle);
        if (candles.length > 120) candles.shift();
        lastCandle = newCandle;
      }

      // Gaussian noise approximation + regime drift
      const noise = (Math.random() + Math.random() + Math.random() - 1.5) * 0.85;
      const stepPct = (sim.drift + noise * meta.atrPctSeed * 0.095) * sim.shockBoost;
      const nextClose = this._roundPrice(
        symbol,
        Math.max(meta.seedPrice * 0.2, lastCandle.close * (1 + stepPct))
      );

      lastCandle.close = nextClose;
      if (nextClose > lastCandle.high) lastCandle.high = nextClose;
      if (nextClose < lastCandle.low) lastCandle.low = nextClose;

      const volIncrement = meta.baseVol * (0.015 + Math.abs(stepPct) / meta.atrPctSeed * 0.08) * sim.shockBoost;
      lastCandle.volume = Number((lastCandle.volume + volIncrement).toFixed(2));

      // Update 24h rolling stats
      const stats = this.tickerStatsByPair[symbol];
      const firstOpen = candles[Math.max(0, candles.length - 96)].open;
      stats.change24h = firstOpen > 0 ? ((nextClose - firstOpen) / firstOpen) * 100 : 0;
      if (nextClose > stats.high24h) stats.high24h = nextClose;
      if (nextClose < stats.low24h) stats.low24h = nextClose;
    });

    this._recomputeAllAnalyses();

    if (this.onTick) {
      this.onTick(this.analysesByPair, this.connectionMode);
    }
  }

  /**
   * Fast-forwards / closes the current 15-minute candle across all 8 pairs and opens the next 15m bar.
   * Ideal for immediately testing 15m candle close triggers, TP/SL hits, and new agent setups!
   * @param {'AUTO' | 'BULL_BREAKOUT' | 'BEAR_FLUSH' | 'VOL_SPIKE'} [scenario='AUTO']
   * @param {string} [focusSymbol]
   */
  stepNext15mCandle(scenario = 'AUTO', focusSymbol = null) {
    this.pairs.forEach((symbol) => {
      const meta = PAIR_METADATA[symbol];
      const candles = this.candlesByPair[symbol];
      if (!candles || candles.length === 0) return;

      const sim = this.simStateByPair[symbol];
      const lastCandle = candles[candles.length - 1];
      lastCandle.isClosed = true;

      // Determine directional impulse for the fast-forwarded 15m bar
      let dir = sim.momentum >= 0 ? 1 : -1;
      let magMult = 0.85 + Math.random() * 0.9;

      if (scenario === 'BULL_BREAKOUT') {
        dir = 1;
        magMult = symbol === focusSymbol ? 1.85 : 1.35;
        sim.regime = 'BULL_IMPULSE';
        sim.drift = meta.atrPctSeed * 0.045;
        sim.momentum = 0.7;
      } else if (scenario === 'BEAR_FLUSH') {
        dir = -1;
        magMult = symbol === focusSymbol ? 1.85 : 1.35;
        sim.regime = 'BEAR_PRESSURE';
        sim.drift = -meta.atrPctSeed * 0.045;
        sim.momentum = -0.7;
      } else if (scenario === 'VOL_SPIKE') {
        dir = (Math.random() > 0.45 ? 1 : -1) * (sim.momentum >= 0 ? 1 : -1);
        magMult = 2.1;
        sim.shockBoost = 2.2;
      } else {
        // AUTO: follow technical momentum with realistic variance
        dir = (Math.random() < 0.72) ? (sim.momentum >= 0 ? 1 : -1) : (sim.momentum >= 0 ? -1 : 1);
      }

      const open = lastCandle.close;
      const deltaPct = dir * meta.atrPctSeed * magMult * (0.55 + Math.random() * 0.65);
      const close = this._roundPrice(symbol, Math.max(meta.seedPrice * 0.2, open * (1 + deltaPct)));
      const body = Math.abs(close - open);
      const high = this._roundPrice(symbol, Math.max(open, close) + body * (0.25 + Math.random() * 0.45));
      const low = this._roundPrice(symbol, Math.min(open, close) - body * (0.25 + Math.random() * 0.45));
      const volume = Number((meta.baseVol * (1.25 + magMult * 0.55 + Math.random() * 0.4)).toFixed(2));

      const nextBarTime = lastCandle.time + FIFTEEN_MIN_MS;
      const newCandle = {
        time: nextBarTime,
        open,
        high,
        low,
        close,
        volume,
        isClosed: false
      };

      candles.push(newCandle);
      if (candles.length > 120) candles.shift();

      const stats = this.tickerStatsByPair[symbol];
      const firstOpen = candles[Math.max(0, candles.length - 96)].open;
      stats.change24h = firstOpen > 0 ? ((close - firstOpen) / firstOpen) * 100 : 0;
      if (high > stats.high24h) stats.high24h = high;
      if (low < stats.low24h) stats.low24h = low;
    });

    this._recomputeAllAnalyses();

    if (this.onCandleClose) {
      const target = focusSymbol || this.activeSymbol || 'BTCUSDT';
      const cList = this.candlesByPair[target];
      this.onCandleClose(target, cList[cList.length - 1], this.analysesByPair[target]);
    }
    if (this.onTick) {
      this.onTick(this.analysesByPair, this.connectionMode);
    }

    return this.analysesByPair;
  }

  /**
   * Injects an immediate price/volume impulse shock on a specific pair (or all pairs)
   * so the user can test breakout detection or TP/SL execution on demand.
   * @param {string} symbol
   * @param {'PUMP' | 'DUMP' | 'VOLATILITY'} [shockType='PUMP']
   * @param {number} [atrMultiple=1.4]
   */
  injectMarketShock(symbol = 'BTCUSDT', shockType = 'PUMP', atrMultiple = 1.4) {
    const targets = symbol === 'ALL' ? this.pairs : [symbol];
    targets.forEach((sym) => {
      const candles = this.candlesByPair[sym];
      const analysis = this.analysesByPair[sym];
      const meta = PAIR_METADATA[sym];
      if (!candles || !analysis || !meta) return;

      const lastCandle = candles[candles.length - 1];
      const sim = this.simStateByPair[sym];
      const atr = analysis.atr || lastCandle.close * meta.atrPctSeed;
      const dir = shockType === 'DUMP' ? -1 : shockType === 'PUMP' ? 1 : (Math.random() > 0.5 ? 1 : -1);

      const jump = dir * atr * atrMultiple;
      const nextClose = this._roundPrice(sym, Math.max(meta.seedPrice * 0.2, lastCandle.close + jump));

      lastCandle.close = nextClose;
      if (nextClose > lastCandle.high) lastCandle.high = nextClose;
      if (nextClose < lastCandle.low) lastCandle.low = nextClose;
      lastCandle.volume = Number((lastCandle.volume + meta.baseVol * 0.85).toFixed(2));

      sim.shockBoost = 2.0;
      sim.momentum = dir * 0.85;
      sim.drift = dir * meta.atrPctSeed * 0.05;
      sim.regime = dir > 0 ? 'BULL_IMPULSE' : 'BEAR_PRESSURE';
    });

    this._recomputeAllAnalyses();
    if (this.onTick) {
      this.onTick(this.analysesByPair, this.connectionMode);
    }
    return this.analysesByPair[symbol];
  }

  _recomputeAllAnalyses() {
    this.pairs.forEach((symbol) => {
      this.analysesByPair[symbol] = INDICATORS.analyzePair(
        symbol,
        this.candlesByPair[symbol],
        this.tickerStatsByPair[symbol]
      );
    });
  }

  _setMode(mode, detail) {
    this.connectionMode = mode;
    this.statusDetail = detail;
    if (this.onModeChange) {
      this.onModeChange(mode, detail);
    }
  }

  _roundPrice(symbol, value) {
    const decimals = PAIR_METADATA[symbol]?.decimals ?? 2;
    return Number(Number(value).toFixed(decimals));
  }

  /**
   * Returns 120 15m candles for a symbol
   * @param {string} symbol
   */
  getCandles(symbol) {
    return this.candlesByPair[symbol] || [];
  }

  /**
   * Returns the latest indicator & structure snapshot for a symbol
   * @param {string} symbol
   */
  getAnalysis(symbol) {
    return this.analysesByPair[symbol] || null;
  }

  /**
   * Returns map of all 8 pair analyses
   */
  getAllAnalyses() {
    return this.analysesByPair;
  }

  /**
   * Returns current price map `{ BTCUSDT: 94510.2, ... }`
   */
  getAllPrices() {
    const prices = {};
    this.pairs.forEach((sym) => {
      const a = this.analysesByPair[sym];
      if (a) prices[sym] = a.price;
    });
    return prices;
  }
}
