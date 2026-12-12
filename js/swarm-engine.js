/**
 * @fileoverview SwarmEngine & PaperExecutionEngine
 * 5-Agent Autonomous Quantitative Crypto Scalping Swarm (15m Timeframe)
 * + Full-Featured Paper Trading & Auto-Scalp Execution Engine with Live Editable Capital,
 * Leverage, TP/SL Geometry, and Optional Live LLM Synthesis (Gemini, OpenAI, Anthropic).
 */

import { PAIR_METADATA } from './market-feed.js';

const STORAGE_KEY = 'SWARM_SCALPER_STATE_V1';

function roundToDecimals(value, decimals = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Number(num.toFixed(decimals));
}

function getSymbolDecimals(symbol) {
  return PAIR_METADATA[symbol]?.decimals ?? 2;
}

/**
 * 5-Agent Autonomous Quantitative Swarm Engine for 15-Minute Crypto Scalping
 */
export class SwarmEngine {
  /**
   * @param {object} [config]
   */
  constructor(config = {}) {
    this.config = {
      capitalAllocation: config.capitalAllocation ?? 25.0,
      leverage: config.leverage ?? 5,
      riskPerTradePct: config.riskPerTradePct ?? 1.5,
      slAtrMult: config.slAtrMult ?? 1.4,
      tpAtrMult: config.tpAtrMult ?? 2.6,
      minRR: config.minRR ?? 1.5,
      vetoMinRR: config.vetoMinRR ?? 1.35,
      consensusThreshold: config.consensusThreshold ?? 74
    };

    /** @type {Object<string, object>} */
    this.latestSwarmReports = {};

    /** @type {Object<string, {timestamp:number, result:object}>} */
    this.llmCache = {};

    this.agentMetadata = [
      {
        id: 'SCANNER-01',
        name: 'Opportunity Hunter',
        role: '15m RVOL, ATR% Sweet-Spot & Structure Proximity',
        optimalModel: 'gemini-2.5-flash',
        tier: 'ULTRA_LOW_LATENCY_SCANNER'
      },
      {
        id: 'TECH-02',
        name: '15m Price Action & Trend',
        role: 'EMA 9/21/50 Stack, VWAP Reclaim & Bollinger Squeeze',
        optimalModel: 'claude-3-7-sonnet-latest',
        tier: 'STRUCTURAL_REGIME_ANALYST'
      },
      {
        id: 'FLOW-03',
        name: 'Oscillator & Order-Flow',
        role: '15m RSI(14), MACD Inflection & Buy/Sell Pressure',
        optimalModel: 'deepseek-reasoner',
        tier: 'QUANT_MOMENTUM_DELTA'
      },
      {
        id: 'RISK-04',
        name: 'Position & Exit Architect',
        role: 'ATR(14) Stop/Target Geometry, Sizing & Veto Guard',
        optimalModel: 'o3-mini',
        tier: 'MATH_RISK_GEOMETRY'
      },
      {
        id: 'EXEC-05',
        name: 'Swarm Consensus & LLM Synth',
        role: 'Weighted Consensus & Hybrid Quant/LLM Decision',
        optimalModel: 'gemini-2.5-pro',
        tier: 'FRONTIER_REASONING_ORCHESTRATOR'
      }
    ];

    this.providerModels = {
      NONE: [
        { id: 'QUANT_ENSEMBLE_V2', label: 'Deterministic Quant Multi-Agent Ensemble (0ms Latency, Zero API Cost)' }
      ],
      GEMINI: [
        { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Recommended • Latest Fast Quant & Reasoning)' },
        { id: 'gemini-4-neon', label: 'Gemini 4 Neon (Deep Multi-Agent Quantitative Synthesis)' },
        { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Free-Tier Compatible Fast Synthesis)' },
        { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Ultra-Low Latency Screening)' }
      ],
      OPENAI: [
        { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (Recommended • Latest Agentic & Quantitative Workhorse)' },
        { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra (Flagship Deep Reasoning & Risk Geometry)' },
        { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra (Fast Visual & Price-Action Reasoning)' },
        { id: 'gpt-6-luna', label: 'GPT-6 Luna (Ultra-Fast High-Volume 8-Pair Screening)' },
        { id: 'gpt-4o', label: 'OpenAI GPT-4o (Legacy Compatibility Fallback)' }
      ],
      ANTHROPIC: [
        { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (Recommended • Best Speed & Intelligence)' },
        { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (Strongest Agentic & Structure Critique)' },
        { id: 'claude-fable-5-2', label: 'Claude Fable 5.2 (Maximum-Horizon Deep Reasoning)' },
        { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (Fastest Signal Verification)' }
      ],
      DEEPSEEK: [
        { id: 'deepseek-chat', label: 'DeepSeek-V3 Chat (Recommended • Fast Quantitative Consensus & JSON)' },
        { id: 'deepseek-reasoner', label: 'DeepSeek-R1 Reasoner (Chain-of-Thought Quant & ATR Math)' }
      ]
    };
  }

  /**
   * Updates user-configurable risk & sizing parameters in real time
   * @param {Partial<typeof this.config>} partial
   */
  updateConfig(partial = {}) {
    this.config = {
      ...this.config,
      ...partial
    };
  }

  /**
   * 1. SCANNER AGENT (SCANNER-01 - Opportunity Hunter)
   * Ranks all 8 pairs on the 15m timeframe by Scalp Opportunity Score (0-100)
   * combining RVOL (rvol > 1.15), ATR% scalping sweet-spot (0.25% to 1.8% per 15m bar),
   * and breakout / mean-reversion proximity.
   * @param {Object<string, object>} allAnalyses
   * @returns {Array<{symbol:string, opportunityScore:number, rank:number, rvolScore:number, atrScore:number, setupType:string, reasoning:string}>}
   */
  runScannerAgent(allAnalyses) {
    const rankings = [];

    Object.values(allAnalyses || {}).forEach((a) => {
      if (!a) return;

      // 1) RVOL Score (0-38 pts): sweet spot > 1.15x
      let rvolScore = 15;
      if (a.rvol >= 1.6) rvolScore = 38;
      else if (a.rvol >= 1.3) rvolScore = 33;
      else if (a.rvol >= 1.15) rvolScore = 28;
      else if (a.rvol >= 0.95) rvolScore = 20;
      else rvolScore = Math.max(8, Math.round(a.rvol * 18));

      // 2) ATR% 15m Scalping Sweet-Spot (0-32 pts): ideal 0.25% to 1.80% per 15m bar
      let atrScore = 14;
      if (a.atrPct >= 0.35 && a.atrPct <= 1.45) {
        atrScore = 32;
      } else if (a.atrPct >= 0.25 && a.atrPct <= 1.80) {
        atrScore = 26;
      } else if (a.atrPct < 0.25) {
        atrScore = Math.max(8, Math.round((a.atrPct / 0.25) * 20));
      } else {
        // Excessively erratic (>1.8% per 15m candle)
        atrScore = Math.max(10, 26 - Math.round((a.atrPct - 1.8) * 10));
      }

      // 3) Breakout / Mean-Reversion / Momentum Proximity (0-30 pts)
      let proxScore = 12;
      let setupType = 'TREND_FLOW';

      if (a.vwap.reclaimed || a.vwap.rejected) {
        proxScore += 14;
        setupType = a.vwap.reclaimed ? 'VWAP_RECLAIM' : 'VWAP_REJECT';
      } else if (a.structure.nearBreakoutHigh || a.structure.nearBreakdownLow) {
        proxScore += 13;
        setupType = a.structure.nearBreakoutHigh ? '15M_HIGH_BREAK' : '15M_LOW_FLUSH';
      } else if (a.bollinger.isSqueeze) {
        proxScore += 11;
        setupType = 'BB_SQUEEZE_COIL';
      } else if (a.bollinger.percentB > 0.92 || a.bollinger.percentB < 0.08) {
        proxScore += 12;
        setupType = 'BAND_EXTREME';
      }

      if (a.macd.bullCross || a.macd.bearCross) {
        proxScore += 5;
      }
      proxScore = Math.min(30, proxScore);

      const opportunityScore = Math.min(99, Math.max(15, Math.round(rvolScore + atrScore + proxScore)));
      const reasoning = `15m RVOL ${a.rvol.toFixed(2)}x | ATR ${a.atrPct.toFixed(2)}% | Setup: ${setupType.replace(/_/g, ' ')}`;

      rankings.push({
        symbol: a.symbol,
        opportunityScore,
        rvolScore,
        atrScore,
        proxScore,
        setupType,
        rvol: a.rvol,
        atrPct: a.atrPct,
        reasoning
      });
    });

    rankings.sort((x, y) => y.opportunityScore - x.opportunityScore);
    rankings.forEach((item, idx) => {
      item.rank = idx + 1;
    });

    return rankings;
  }

  /**
   * 2. TECHNICAL STRUCTURE AGENT (TECH-02 - 15m Price Action & Trend)
   * Evaluates EMA 9 / EMA 21 / EMA 50 alignment, VWAP position & reclaim/rejection,
   * Bollinger squeeze/expansion, and recent 15m swing highs/lows.
   * @param {object} a - Pair analysis object from INDICATORS.analyzePair
   * @returns {{ agentId:string, name:string, vote:'LONG'|'SHORT'|'NEUTRAL', score:number, confidence:number, reasoning:string, metrics:object }}
   */
  runTechnicalAgent(a) {
    let score = 0;
    const notes = [];

    // 1) EMA 9 / 21 / 50 Alignment (-42 to +42)
    if (a.ema9 > a.ema21 && a.ema21 > a.ema50) {
      score += 36;
      notes.push('Bullish EMA 9>21>50 stack');
    } else if (a.ema9 < a.ema21 && a.ema21 < a.ema50) {
      score -= 36;
      notes.push('Bearish EMA 9<21<50 stack');
    } else if (a.ema9 > a.ema21) {
      score += 18;
      notes.push('EMA 9 above EMA 21');
    } else if (a.ema9 < a.ema21) {
      score -= 18;
      notes.push('EMA 9 below EMA 21');
    }

    if (a.price > a.ema9) score += 8;
    else score -= 8;

    // 2) Rolling 8h VWAP Position & Reclaim/Rejection (-30 to +30)
    if (a.vwap.reclaimed) {
      score += 28;
      notes.push(`Fresh 15m VWAP reclaim (+${a.vwap.devPct.toFixed(2)}%)`);
    } else if (a.vwap.rejected) {
      score -= 28;
      notes.push(`Fresh 15m VWAP rejection (${a.vwap.devPct.toFixed(2)}%)`);
    } else if (a.price > a.vwap.current) {
      score += 16;
      notes.push(`Holding above VWAP (+${a.vwap.devPct.toFixed(2)}%)`);
    } else {
      score -= 16;
      notes.push(`Trading below VWAP (${a.vwap.devPct.toFixed(2)}%)`);
    }

    // 3) Bollinger Squeeze / Expansion & Swing Structure (-28 to +28)
    const pB = a.bollinger.percentB;
    if (a.bollinger.isSqueeze) {
      const dir = score >= 0 ? 1 : -1;
      score += dir * 10;
      notes.push(`BB Squeeze (BW ${a.bollinger.bandwidth.toFixed(2)}%) coiling`);
    } else if (pB > 0.82 && score > 0) {
      score += 12;
      notes.push(`Upper BB expansion (%B ${(pB * 100).toFixed(0)}%)`);
    } else if (pB < 0.18 && score < 0) {
      score -= 12;
      notes.push(`Lower BB expansion (%B ${(pB * 100).toFixed(0)}%)`);
    } else if (pB < 0.08 && a.price > a.ema50) {
      // Oversold bounce in macro uptrend
      score += 14;
      notes.push('Lower BB mean-reversion bounce setup');
    } else if (pB > 0.92 && a.price < a.ema50) {
      score -= 14;
      notes.push('Upper BB exhaustion fade setup');
    }

    // 15m EMA21 Trend Pullback vs Overextension Filter
    if (a.structure.pullbackLong && score > 0) {
      score += 22;
      notes.unshift('High-prob EMA21 uptrend pullback reclaim');
    } else if (a.structure.pullbackShort && score < 0) {
      score -= 22;
      notes.unshift('High-prob EMA21 downtrend pullback rejection');
    } else if (a.structure.overextended) {
      // Penalize chasing stretched candles > 1.85 ATR away from EMA21
      score = Math.round(score * 0.55);
      notes.push(`Stretched ${a.structure.distFromEma21Atr.toFixed(1)}x ATR from EMA21 (chasing penalty)`);
    } else if (a.structure.nearBreakoutHigh && score > 0 && a.rvol >= 1.35) {
      score += 10;
      notes.push('High-RVOL 4h swing high breakout');
    } else if (a.structure.nearBreakdownLow && score < 0 && a.rvol >= 1.35) {
      score -= 10;
      notes.push('High-RVOL 4h swing low breakdown');
    }

    score = Math.max(-100, Math.min(100, Math.round(score)));
    const vote = score >= 16 ? 'LONG' : score <= -16 ? 'SHORT' : 'NEUTRAL';
    const confidence = Math.min(98, Math.max(35, Math.round(42 + Math.abs(score) * 0.56)));

    return {
      agentId: 'TECH-02',
      name: 'Technical Structure',
      vote,
      score,
      confidence,
      reasoning: notes.slice(0, 3).join(' • '),
      metrics: {
        trendState: a.trendState,
        vwapDevPct: roundToDecimals(a.vwap.devPct, 2),
        bbPercentB: roundToDecimals(pB * 100, 1)
      }
    };
  }

  /**
   * 3. MOMENTUM & ORDER-FLOW AGENT (FLOW-03 - Oscillator & Delta)
   * Evaluates 15m RSI(14) divergence/momentum zones, MACD histogram inflection,
   * and Buy/Sell candle pressure + RVOL delta.
   * @param {object} a - Pair analysis object
   * @returns {{ agentId:string, name:string, vote:'LONG'|'SHORT'|'NEUTRAL', score:number, confidence:number, reasoning:string, metrics:object }}
   */
  runMomentumFlowAgent(a) {
    let score = 0;
    const notes = [];

    // 1) 15m RSI(14) Momentum & Mean-Reversion Zones (-34 to +34)
    const rsi = a.rsi;
    const rsiDelta = a.rsi - a.prevRsi;
    if (rsi >= 53 && rsi <= 69) {
      score += 24 + (rsiDelta > 0 ? 8 : 0);
      notes.push(`Bullish 15m RSI zone (${rsi.toFixed(1)})`);
    } else if (rsi <= 47 && rsi >= 31) {
      score -= 24 + (rsiDelta < 0 ? 8 : 0);
      notes.push(`Bearish 15m RSI zone (${rsi.toFixed(1)})`);
    } else if (rsi < 31) {
      // Oversold inflection check
      if (rsiDelta > 0 || a.buyPressure > 0.55) {
        score += 26;
        notes.push(`Oversold RSI(${rsi.toFixed(1)}) bullish hook`);
      } else {
        score -= 14;
        notes.push(`Heavy oversold RSI(${rsi.toFixed(1)})`);
      }
    } else if (rsi > 69) {
      if (rsiDelta < 0 || a.buyPressure < 0.45) {
        score -= 26;
        notes.push(`Overbought RSI(${rsi.toFixed(1)}) bearish hook`);
      } else {
        score += 14;
        notes.push(`High-velocity RSI(${rsi.toFixed(1)}) breakout`);
      }
    } else {
      score += Math.round((rsi - 50) * 1.5);
      notes.push(`Neutral RSI(${rsi.toFixed(1)})`);
    }

    // 2) MACD Histogram Inflection & Cross (-34 to +34)
    if (a.macd.bullCross) {
      score += 32;
      notes.push('Fresh MACD bullish cross');
    } else if (a.macd.bearCross) {
      score -= 32;
      notes.push('Fresh MACD bearish cross');
    } else if (a.macd.histogram > 0 && a.macd.histDelta > 0) {
      score += 22;
      notes.push('MACD histogram expanding positive');
    } else if (a.macd.histogram < 0 && a.macd.histDelta < 0) {
      score -= 22;
      notes.push('MACD histogram expanding negative');
    } else if (a.macd.histogram > 0) {
      score += 10;
      notes.push('MACD positive momentum decelerating');
    } else {
      score -= 10;
      notes.push('MACD negative momentum decelerating');
    }

    // 3) Intrabar Buy/Sell Pressure + RVOL Delta (-34 to +34)
    const bpPct = Math.round(a.buyPressure * 100);
    const flowDelta = (a.buyPressure - 0.5) * 60; // -30 to +30
    const rvolBoost = Math.min(1.45, Math.max(0.85, a.rvol));
    score += Math.round(flowDelta * rvolBoost);

    if (bpPct >= 58) {
      notes.push(`Aggressive buyer flow (${bpPct}% buy pressure, ${a.rvol.toFixed(2)}x RVOL)`);
    } else if (bpPct <= 42) {
      notes.push(`Aggressive seller flow (${100 - bpPct}% sell pressure, ${a.rvol.toFixed(2)}x RVOL)`);
    } else {
      notes.push(`Balanced tape (${bpPct}% buy ratio)`);
    }

    score = Math.max(-100, Math.min(100, Math.round(score)));
    const vote = score >= 16 ? 'LONG' : score <= -16 ? 'SHORT' : 'NEUTRAL';
    const confidence = Math.min(98, Math.max(36, Math.round(44 + Math.abs(score) * 0.54)));

    return {
      agentId: 'FLOW-03',
      name: 'Momentum & Order-Flow',
      vote,
      score,
      confidence,
      reasoning: notes.slice(0, 3).join(' • '),
      metrics: {
        rsi: roundToDecimals(rsi, 1),
        buyPressurePct: bpPct,
        rvol: a.rvol,
        obvSlope: a.obvSlope
      }
    };
  }

  /**
   * 4. RISK & TP/SL ARCHITECT AGENT (RISK-04 - Position Sizing & Exit Geometry)
   * Computes exact entry price, Stop-Loss (SL) price, Take-Profit (TP) price,
   * Risk-to-Reward ratio (R:R), position notional (margin * leverage), quantity in base asset,
   * estimated liquidation price, and dollar reward / dollar risk at TP and SL.
   * Can VETO a trade if spread/volatility is too erratic or R:R < 1.3.
   * @param {object} a - Pair analysis object
   * @param {'LONG'|'SHORT'} proposedSide
   * @param {object} [overrideParams]
   */
  runRiskArchitectAgent(a, proposedSide = 'LONG', overrideParams = {}) {
    const side = proposedSide === 'SHORT' ? 'SHORT' : 'LONG';
    const decimals = getSymbolDecimals(a.symbol);
    const marginUsdt = Math.max(1, Number(overrideParams.capitalAllocation ?? this.config.capitalAllocation ?? 100));
    const leverage = Math.max(1, Math.min(50, Number(overrideParams.leverage ?? this.config.leverage ?? 5)));
    const slAtrMult = Math.max(0.3, Number(overrideParams.slAtrMult ?? this.config.slAtrMult ?? 1.2));
    const tpAtrMult = Math.max(0.5, Number(overrideParams.tpAtrMult ?? this.config.tpAtrMult ?? 2.2));

    const entryPrice = a.price;
    const effectiveAtr = Math.max(a.atr, entryPrice * 0.0025);

    // Compute ATR-based Stop-Loss & Take-Profit blended with 15m swing structure
    const rawSlDist = effectiveAtr * slAtrMult;
    const rawTpDist = effectiveAtr * tpAtrMult;

    let slPrice = side === 'LONG' ? entryPrice - rawSlDist : entryPrice + rawSlDist;
    let tpPrice = side === 'LONG' ? entryPrice + rawTpDist : entryPrice - rawTpDist;

    // Allow custom explicit TP/SL price override if passed
    if (overrideParams.customSlPrice && Number(overrideParams.customSlPrice) > 0) {
      slPrice = Number(overrideParams.customSlPrice);
    }
    if (overrideParams.customTpPrice && Number(overrideParams.customTpPrice) > 0) {
      tpPrice = Number(overrideParams.customTpPrice);
    }

    slPrice = roundToDecimals(Math.max(entryPrice * 0.05, slPrice), decimals);
    tpPrice = roundToDecimals(Math.max(entryPrice * 0.05, tpPrice), decimals);

    const slDistance = Math.max(Math.abs(entryPrice - slPrice), entryPrice * 0.0005);
    const tpDistance = Math.max(Math.abs(tpPrice - entryPrice), entryPrice * 0.0005);
    const slPct = (slDistance / entryPrice) * 100;
    const tpPct = (tpDistance / entryPrice) * 100;
    const rrRatio = roundToDecimals(tpDistance / slDistance, 2);

    const notionalUsdt = roundToDecimals(marginUsdt * leverage, 2);
    const quantity = roundToDecimals(notionalUsdt / entryPrice, decimals === 2 ? 4 : 2);

    // Dollar profit at TP and dollar loss at SL based on leveraged notional
    const rewardUsdt = roundToDecimals(notionalUsdt * (tpDistance / entryPrice), 2);
    const riskUsdt = roundToDecimals(notionalUsdt * (slDistance / entryPrice), 2);
    const rewardRoePct = roundToDecimals((rewardUsdt / marginUsdt) * 100, 2);
    const riskRoePct = roundToDecimals((riskUsdt / marginUsdt) * 100, 2);

    // Estimated Isolated Liquidation Price (maintenance margin buffer ~0.5%)
    const liqMovePct = Math.max(0.005, (1 / leverage) * 0.95);
    const liquidationPrice = roundToDecimals(
      side === 'LONG' ? entryPrice * (1 - liqMovePct) : entryPrice * (1 + liqMovePct),
      decimals
    );

    // Veto Checks: erratic volatility or insufficient R:R (< 1.3) or SL beyond liquidation
    let veto = false;
    let vetoReason = null;

    if (rrRatio < this.config.vetoMinRR) {
      veto = true;
      vetoReason = `R:R (${rrRatio}) below minimum 1.30 institutional threshold`;
    } else if (a.atrPct > 2.65) {
      veto = true;
      vetoReason = `15m ATR% (${a.atrPct.toFixed(2)}%) too erratic for leveraged scalp`;
    } else if (side === 'LONG' && slPrice <= liquidationPrice) {
      veto = true;
      vetoReason = `Stop-Loss (${slPrice}) crosses isolated liquidation (${liquidationPrice}) at ${leverage}x`;
    } else if (side === 'SHORT' && slPrice >= liquidationPrice) {
      veto = true;
      vetoReason = `Stop-Loss (${slPrice}) crosses isolated liquidation (${liquidationPrice}) at ${leverage}x`;
    }

    const vote = veto ? 'VETO' : 'APPROVED';
    const confidence = veto ? 20 : Math.min(98, Math.round(70 + Math.min(25, (rrRatio - 1.3) * 18)));
    const reasoning = veto
      ? `VETOED: ${vetoReason}`
      : `${side} Sizing: $${marginUsdt.toFixed(0)} × ${leverage}x ($${notionalUsdt.toFixed(0)} Notional) | TP ${tpPrice} (+$${rewardUsdt.toFixed(2)}) | SL ${slPrice} (-$${riskUsdt.toFixed(2)}) | R:R 1:${rrRatio}`;

    return {
      agentId: 'RISK-04',
      name: 'Risk & TP/SL Architect',
      vote,
      veto,
      vetoReason,
      confidence,
      side,
      symbol: a.symbol,
      entryPrice: roundToDecimals(entryPrice, decimals),
      tpPrice,
      slPrice,
      tpPct: roundToDecimals(tpPct, 2),
      slPct: roundToDecimals(slPct, 2),
      slAtrMult,
      tpAtrMult,
      atrValue: roundToDecimals(effectiveAtr, decimals),
      rrRatio,
      marginUsdt,
      leverage,
      notionalUsdt,
      quantity,
      liquidationPrice,
      rewardUsdt,
      riskUsdt,
      rewardRoePct,
      riskRoePct,
      reasoning
    };
  }

  /**
   * 5. SWARM ORCHESTRATOR & HYBRID LLM SYNTHESIZER (EXEC-05 - Consensus & Execution)
   * Combines votes from SCANNER-01, TECH-02, FLOW-03, and RISK-04 into a weighted
   * Swarm Consensus Score (-100 to +100) and Confidence (0-100%).
   * @param {string} symbol
   * @param {Object<string, object>} allAnalyses
   * @param {object} [overrideRiskParams]
   */
  evaluatePairSwarm(symbol, allAnalyses, overrideRiskParams = {}) {
    const a = allAnalyses[symbol];
    if (!a) return null;

    const rankings = this.runScannerAgent(allAnalyses);
    const scannerReport = rankings.find(r => r.symbol === symbol) || {
      symbol,
      opportunityScore: 50,
      rank: 4,
      setupType: 'TREND_FLOW',
      reasoning: 'Standard 15m volatility regime'
    };

    const techAgent = this.runTechnicalAgent(a);
    const flowAgent = this.runMomentumFlowAgent(a);

    // Weighted directional score combining Technical Structure (52%) + Momentum/Order-Flow (48%)
    const rawDirectional = techAgent.score * 0.52 + flowAgent.score * 0.48;

    // Scanner opportunity multiplier (high RVOL & sweet-spot ATR amplifies conviction by up to 18%)
    const oppAmplifier = 0.88 + (scannerReport.opportunityScore / 100) * 0.28;
    let consensusScore = Math.max(-100, Math.min(100, Math.round(rawDirectional * oppAmplifier)));

    const proposedSide = consensusScore >= 0 ? 'LONG' : 'SHORT';
    const riskPlan = this.runRiskArchitectAgent(a, proposedSide, overrideRiskParams);

    // Agreement factor between TECH-02 and FLOW-03
    const agentsAligned =
      (techAgent.score > 12 && flowAgent.score > 12) ||
      (techAgent.score < -12 && flowAgent.score < -12);

    let confidence = Math.round(
      Math.abs(consensusScore) * 0.55 +
      scannerReport.opportunityScore * 0.25 +
      (agentsAligned ? 18 : 4)
    );
    confidence = Math.max(25, Math.min(98, confidence));

    // Determine actionable signal
    let signal = 'NEUTRAL / WAIT';
    if (riskPlan.veto) {
      signal = 'NEUTRAL / WAIT';
      consensusScore = Math.round(consensusScore * 0.35);
      confidence = Math.min(confidence, 38);
    } else if (consensusScore >= 52 && confidence >= 74) {
      signal = 'STRONG LONG';
    } else if (consensusScore >= 22 && confidence >= 58) {
      signal = 'SCALP LONG';
    } else if (consensusScore <= -52 && confidence >= 74) {
      signal = 'STRONG SHORT';
    } else if (consensusScore <= -22 && confidence >= 58) {
      signal = 'SCALP SHORT';
    }

    const action = signal.includes('LONG')
      ? 'LONG'
      : signal.includes('SHORT')
      ? 'SHORT'
      : 'WAIT';

    // Check if there is a fresh cached LLM synthesis for this symbol
    const cachedLLM = this.llmCache[symbol];
    const hasFreshLLM = cachedLLM && (Date.now() - cachedLLM.timestamp < 60000);

    const quantThesis = this._buildDeterministicThesis(a, scannerReport, techAgent, flowAgent, riskPlan, signal, confidence);

    const execAgent = {
      agentId: 'EXEC-05',
      name: 'Swarm Orchestrator',
      vote: action,
      signal,
      score: consensusScore,
      confidence,
      reasoning: hasFreshLLM ? cachedLLM.result.thesis : quantThesis,
      llmEnhanced: Boolean(hasFreshLLM),
      llmProvider: hasFreshLLM ? cachedLLM.result.provider : 'QUANT_DETERMINISTIC'
    };

    const report = {
      symbol,
      price: a.price,
      timestamp: Date.now(),
      consensusScore,
      confidence,
      signal,
      action,
      proposedSide,
      agentsAligned,
      scannerRank: scannerReport.rank,
      opportunityScore: scannerReport.opportunityScore,
      setupType: scannerReport.setupType,
      agents: {
        scanner: {
          agentId: 'SCANNER-01',
          name: 'Opportunity Hunter',
          vote: scannerReport.opportunityScore >= 65 ? 'HIGH_OPP' : 'MODERATE',
          score: scannerReport.opportunityScore,
          confidence: scannerReport.opportunityScore,
          rank: scannerReport.rank,
          setupType: scannerReport.setupType,
          reasoning: `Rank #${scannerReport.rank}/8 (Score ${scannerReport.opportunityScore}/100) • ${scannerReport.reasoning}`
        },
        tech: techAgent,
        flow: flowAgent,
        risk: riskPlan,
        exec: execAgent
      },
      riskPlan,
      rankings
    };

    this.latestSwarmReports[symbol] = report;
    return report;
  }

  /**
   * Evaluates all 8 pairs and returns sorted swarm intelligence reports
   * @param {Object<string, object>} allAnalyses
   * @param {object} [overrideRiskParams]
   */
  evaluateAllPairs(allAnalyses, overrideRiskParams = {}) {
    const reports = {};
    Object.keys(allAnalyses || {}).forEach((symbol) => {
      reports[symbol] = this.evaluatePairSwarm(symbol, allAnalyses, overrideRiskParams);
    });
    return reports;
  }

  _buildDeterministicThesis(a, scanner, tech, flow, risk, signal, confidence) {
    if (risk.veto) {
      return `[RISK-04 VETO] ${a.symbol} blocked: ${risk.vetoReason}. Waiting for cleaner 15m volatility geometry.`;
    }
    const dirWord = signal.includes('LONG') ? 'BULLISH' : signal.includes('SHORT') ? 'BEARISH' : 'NEUTRAL';
    return `[${signal} • ${confidence}% CONF] ${a.symbol} (#${scanner.rank} Opp, ${scanner.setupType.replace(/_/g, ' ')}): ${tech.reasoning}. Flow shows ${flow.reasoning}. Target TP ${risk.tpPrice} (+$${risk.rewardUsdt.toFixed(2)}) / SL ${risk.slPrice} (-$${risk.riskUsdt.toFixed(2)}, R:R 1:${risk.rrRatio}) on ${dirWord} 15m alignment.`;
  }

  /**
   * Optional Live LLM Integration for EXEC-05 Hybrid Synthesizer
   * Supports Google Gemini (gemini-2.5-flash), OpenAI (gpt-4o-mini), and Anthropic (claude-3-5-haiku-latest).
   * Falls back to deterministic institutional quant reasoning if no API key is configured or on network error.
   *
   * @param {{provider:'GEMINI'|'OPENAI'|'ANTHROPIC'|'NONE', apiKey:string, model?:string}} llmConfig
   * @param {object} pairAnalysis
   * @param {object} agentVotes
   * @param {object} riskPlan
   * @returns {Promise<{action:string, confidence:number, customTpPrice:number, customSlPrice:number, thesis:string, provider:string, isLiveLLM:boolean}>}
   */
  async queryLLMReasoning(llmConfig, pairAnalysis, agentVotes, riskPlan) {
    const decimals = getSymbolDecimals(pairAnalysis.symbol);
    const fallbackResult = () => {
      const rep = this.latestSwarmReports[pairAnalysis.symbol];
      return {
        action: rep ? rep.action : (riskPlan.side || 'WAIT'),
        confidence: rep ? rep.confidence : 68,
        customTpPrice: riskPlan.tpPrice,
        customSlPrice: riskPlan.slPrice,
        thesis: rep
          ? rep.agents.exec.reasoning
          : `Deterministic Quant Consensus on ${pairAnalysis.symbol}: 15m ${pairAnalysis.trendState} with RSI ${pairAnalysis.rsi.toFixed(1)} & RVOL ${pairAnalysis.rvol.toFixed(2)}x.`,
        provider: 'QUANT_ENGINE (No API Key)',
        isLiveLLM: false
      };
    };

    if (!llmConfig || !llmConfig.apiKey || !llmConfig.apiKey.trim() || llmConfig.provider === 'NONE') {
      return fallbackResult();
    }

    let provider = (llmConfig.provider || 'GEMINI').toUpperCase();
    const apiKey = llmConfig.apiKey.trim();

    // Auto-detect provider if the user pasted a recognizable key prefix for a different provider
    if (apiKey.startsWith('AIza')) {
      provider = 'GEMINI';
    } else if (apiKey.startsWith('sk-ant-')) {
      provider = 'ANTHROPIC';
    } else if (apiKey.startsWith('sk-proj-') || apiKey.startsWith('sk-svcacct-')) {
      provider = 'OPENAI';
    }

    const systemPrompt = `You are EXEC-05, an institutional 15-minute crypto scalping AI orchestrator. Respond ONLY with a valid JSON object matching: {"action": "LONG" | "SHORT" | "WAIT", "confidence": number (0-100), "customTpPrice": number, "customSlPrice": number, "thesis": "concise 2-sentence institutional scalping thesis with exact 15m levels"}`;

    const userPrompt = JSON.stringify({
      task: 'Synthesize 15m crypto scalp consensus and optimal ATR TP/SL levels',
      symbol: pairAnalysis.symbol,
      price: pairAnalysis.price,
      timeframe: '15m',
      indicators: {
        ema9: roundToDecimals(pairAnalysis.ema9, decimals),
        ema21: roundToDecimals(pairAnalysis.ema21, decimals),
        ema50: roundToDecimals(pairAnalysis.ema50, decimals),
        vwap: roundToDecimals(pairAnalysis.vwap.current, decimals),
        vwapDevPct: roundToDecimals(pairAnalysis.vwap.devPct, 2),
        rsi14: roundToDecimals(pairAnalysis.rsi, 1),
        macdHist: roundToDecimals(pairAnalysis.macd.histogram, 4),
        atr14: roundToDecimals(pairAnalysis.atr, decimals),
        atrPct: roundToDecimals(pairAnalysis.atrPct, 2),
        rvol: pairAnalysis.rvol,
        buyPressurePct: Math.round(pairAnalysis.buyPressure * 100),
        swingHigh: pairAnalysis.structure.swingHigh,
        swingLow: pairAnalysis.structure.swingLow
      },
      swarmVotes: {
        scannerRank: agentVotes?.scanner?.rank,
        opportunityScore: agentVotes?.scanner?.score,
        techVote: agentVotes?.tech?.vote,
        techScore: agentVotes?.tech?.score,
        flowVote: agentVotes?.flow?.vote,
        flowScore: agentVotes?.flow?.score
      },
      proposedRiskPlan: {
        side: riskPlan.side,
        marginUsdt: riskPlan.marginUsdt,
        leverage: riskPlan.leverage,
        entryPrice: riskPlan.entryPrice,
        tpPrice: riskPlan.tpPrice,
        slPrice: riskPlan.slPrice,
        rrRatio: riskPlan.rrRatio
      }
    });

    // Build ordered model fallback cascade so an HTTP 404 (tier restriction / model ID alias) automatically falls back to universally available models
    const buildModelCascade = (prov, preferred) => {
      const defaults = {
        GEMINI: ['gemini-3.8-flash', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'],
        OPENAI: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5', 'gpt-4o', 'gpt-4o-mini'],
        ANTHROPIC: [
          'claude-sonnet-5-5',
          'claude-opus-5-5',
          'claude-fable-5-2',
          'claude-haiku-5-5',
          'claude-sonnet-4-6',
          'claude-3-5-sonnet-20241022'
        ],
        DEEPSEEK: ['deepseek-chat', 'deepseek-reasoner']
      };
      const baseList = defaults[prov] || [];
      const validPreferred = preferred && baseList.includes(preferred) ? [preferred] : [];
      return [...new Set([...validPreferred, ...baseList])];
    };

    const modelsToTry = buildModelCascade(provider, llmConfig.model);
    let lastErrorMsg = '';

    for (const model of modelsToTry) {
      try {
        let rawText = '';

        if (provider === 'GEMINI') {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: [{ parts: [{ text: userPrompt }] }],
              generationConfig: {
                temperature: 0.15,
                responseMimeType: 'application/json'
              }
            })
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            const apiMsg = errJson?.error?.message || `HTTP ${res.status}`;
            // If 404 (model not found on this key tier), try next model in cascade
            if (res.status === 404 || res.status === 400) {
              lastErrorMsg = `${model}: ${apiMsg}`;
              continue;
            }
            throw new Error(apiMsg);
          }
          const data = await res.json();
          rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        } else if (provider === 'OPENAI') {
          const isReasoningModel = model.startsWith('o1') || model.startsWith('o3');
          const payload = isReasoningModel
            ? {
                model,
                messages: [
                  { role: 'user', content: `${systemPrompt}\n\nData:\n${userPrompt}` }
                ]
              }
            : {
                model,
                temperature: 0.15,
                response_format: { type: 'json_object' },
                messages: [
                  { role: 'system', content: systemPrompt },
                  { role: 'user', content: userPrompt }
                ]
              };
          const res = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify(payload)
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            const apiMsg = errJson?.error?.message || `HTTP ${res.status}`;
            if (res.status === 404 || res.status === 403 || res.status === 400) {
              lastErrorMsg = `${model}: ${apiMsg}`;
              continue;
            }
            throw new Error(apiMsg);
          }
          const data = await res.json();
          rawText = data?.choices?.[0]?.message?.content || '';
        } else if (provider === 'ANTHROPIC') {
          const res = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
              'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify({
              model,
              max_tokens: 450,
              temperature: 0.15,
              system: systemPrompt,
              messages: [{ role: 'user', content: userPrompt }]
            })
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            const apiMsg = errJson?.error?.message || `HTTP ${res.status}`;
            if (res.status === 404 || res.status === 400) {
              lastErrorMsg = `${model}: ${apiMsg}`;
              continue;
            }
            throw new Error(apiMsg);
          }
          const data = await res.json();
          rawText = data?.content?.[0]?.text || '';
        } else if (provider === 'DEEPSEEK') {
          const res = await fetch('https://api.deepseek.com/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
              model,
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
              ]
            })
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            const apiMsg = errJson?.error?.message || `HTTP ${res.status}`;
            if (res.status === 404 || res.status === 400) {
              lastErrorMsg = `${model}: ${apiMsg}`;
              continue;
            }
            throw new Error(apiMsg);
          }
          const data = await res.json();
          rawText = data?.choices?.[0]?.message?.content || '';
        }

        const jsonMatch = rawText.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
          lastErrorMsg = `${model}: Invalid JSON response`;
          continue;
        }
        const parsed = JSON.parse(jsonMatch[0]);

        const result = {
          action: ['LONG', 'SHORT', 'WAIT'].includes(parsed.action) ? parsed.action : riskPlan.side,
          confidence: Math.max(10, Math.min(99, Number(parsed.confidence) || 75)),
          customTpPrice: roundToDecimals(Number(parsed.customTpPrice) || riskPlan.tpPrice, decimals),
          customSlPrice: roundToDecimals(Number(parsed.customSlPrice) || riskPlan.slPrice, decimals),
          thesis: `[${provider} • ${model}] ${parsed.thesis || '15m quantitative alignment confirmed.'}`,
          provider,
          model,
          isLiveLLM: true
        };

        this.llmCache[pairAnalysis.symbol] = {
          timestamp: Date.now(),
          result
        };
        return result;
      } catch (err) {
        lastErrorMsg = err.message;
        break;
      }
    }

    const fb = fallbackResult();
    fb.thesis = `[Quant Ensemble Active • ${provider}: ${lastErrorMsg || 'Model unavailable on key tier'}] ${fb.thesis}`;
    return fb;
  }
}

/**
 * Paper Trading & Auto-Scalp Execution Engine
 * Manages Editable Capital Pool (default 100.00 USDT), Leverage, Margin per Scalp,
 * Active Positions with live TP/SL/Trailing/Reversal monitoring, Trade History, Equity Curve,
 * and localStorage persistence.
 */
export class PaperExecutionEngine {
  /**
   * @param {SwarmEngine} swarmEngine
   * @param {object} [options]
   */
  constructor(swarmEngine, options = {}) {
    this.swarmEngine = swarmEngine;
    this.onStateChange = options.onStateChange || null;
    this.onTradeEvent = options.onTradeEvent || null;
    this.getActiveBroker = options.getActiveBroker || (() => null);
    this.onBrokerOpenRequest = options.onBrokerOpenRequest || null;
    this.onBrokerCloseRequest = options.onBrokerCloseRequest || null;
    this._pendingBrokerCloses = new Set();
    this._pendingBrokerOpen = false;

    this.state = this._getDefaultState();
    this.loadState();
  }

  setBrokerHooks({ getActiveBroker, alpacaBroker, onBrokerOpenRequest, onBrokerCloseRequest }) {
    if (getActiveBroker) this.getActiveBroker = getActiveBroker;
    else if (alpacaBroker) this.getActiveBroker = () => (alpacaBroker.isEnabled() ? { type: 'ALPACA', instance: alpacaBroker } : null);
    this.onBrokerOpenRequest = onBrokerOpenRequest || null;
    this.onBrokerCloseRequest = onBrokerCloseRequest || null;
  }

  _hydrateSyncedPosition(pos) {
    const entry = Number(pos.entryPrice) || 1;
    const cur = Number(pos.currentPrice) || entry;
    const notional = Number(pos.notionalUsdt) || Number(pos.marginUsdt) || 1;
    const margin = Number(pos.marginUsdt) || 1;
    const tp = Number(pos.tpPrice) || (pos.side === 'SHORT' ? entry * 0.99 : entry * 1.01);
    const sl = Number(pos.slPrice) || (pos.side === 'SHORT' ? entry * 1.006 : entry * 0.994);
    const tpDist = Math.abs(tp - entry);
    const slDist = Math.abs(entry - sl);
    const pnl = Number(pos.unrealizedPnl) || 0;
    const roe = margin > 0 ? roundToDecimals((pnl / margin) * 100, 2) : 0;
    const expectedRewardUsdt = roundToDecimals(notional * (tpDist / entry), 2);
    const expectedRiskUsdt = roundToDecimals(notional * (slDist / entry), 2);
    const rrRatio = slDist > 0 ? roundToDecimals(tpDist / slDist, 2) : 1.85;
    const distToTpPct = cur > 0 ? roundToDecimals((Math.abs(tp - cur) / cur) * 100, 2) : 0;
    const distToSlPct = cur > 0 ? roundToDecimals((Math.abs(cur - sl) / cur) * 100, 2) : 0;

    return {
      ...pos,
      quantity: pos.quantity ?? pos.qty ?? roundToDecimals(notional / entry, 4),
      qty: pos.qty ?? pos.quantity ?? roundToDecimals(notional / entry, 4),
      tpPrice: tp,
      slPrice: sl,
      roePct: roe,
      unrealizedRoePct: roe,
      expectedRewardUsdt,
      expectedRiskUsdt,
      rrRatio,
      distToTpPct,
      distToSlPct
    };
  }

  syncWithBybitAccount(accountInfo, bybitPositions = [], analysesByPair = {}, closedPnlRecords = []) {
    if (!accountInfo) return;
    const equity = roundToDecimals(Number(accountInfo.equity || accountInfo.cash || 0), 2);
    const bySym = new Map();
    (bybitPositions || []).forEach((bp) => bySym.set(bp.symbol, bp));

    const reconciled = [];
    const seen = new Set();
    for (const pos of this.state.activePositions) {
      const bp = bySym.get(pos.symbol);
      if (bp) {
        const lev = Number(bp.leverage || pos.leverage || this.state.leverage || 5);
        const mv = Math.abs(Number(bp.market_value || pos.notionalUsdt || 0));
        const margin = pos.marginUsdt || roundToDecimals(mv / lev, 2);
        const pnl = Number(bp.unrealized_pl || 0);
        reconciled.push(this._hydrateSyncedPosition({
          ...pos,
          side: bp.side || pos.side,
          entryPrice: Number(bp.avg_entry_price || pos.entryPrice),
          currentPrice: Number(bp.current_price || pos.currentPrice),
          qty: Number(bp.qty || pos.qty || 0),
          notionalUsdt: roundToDecimals(mv, 2),
          marginUsdt: margin,
          leverage: lev,
          tpPrice: bp.tpPrice || pos.tpPrice,
          slPrice: bp.slPrice || pos.slPrice,
          unrealizedPnl: roundToDecimals(pnl, 2),
          alpacaMirrored: true
        }));
        seen.add(pos.symbol);
      }
    }

    bySym.forEach((bp, sym) => {
      if (seen.has(sym)) return;
      const entry = Number(bp.avg_entry_price || 0);
      const cur = Number(bp.current_price || entry);
      const lev = Number(bp.leverage || this.state.leverage || 5);
      const mv = Math.abs(Number(bp.market_value || 0));
      const margin = roundToDecimals(Math.max(1, mv / lev), 2);
      const pnl = Number(bp.unrealized_pl || 0);
      const a = analysesByPair[sym];
      const atr = a?.atr || entry * 0.005;
      const side = bp.side || 'LONG';
      const rp = a
        ? this.swarmEngine.runRiskArchitectAgent(a, side, {
            capitalAllocation: margin,
            leverage: lev,
            slAtrMult: this.state.slAtrMult,
            tpAtrMult: this.state.tpAtrMult
          })
        : {
            tpPrice: side === 'LONG' ? entry + atr * this.state.tpAtrMult : entry - atr * this.state.tpAtrMult,
            slPrice: side === 'LONG' ? entry - atr * this.state.slAtrMult : entry + atr * this.state.slAtrMult
          };

      reconciled.push(this._hydrateSyncedPosition({
        id: `byb_${sym}_${Date.now()}`,
        symbol: sym,
        side,
        source: 'BYBIT_SYNC',
        feedMode: 'LIVE_BINANCE',
        openTime: Date.now(),
        entryPrice: entry,
        currentPrice: cur,
        marginUsdt: margin,
        leverage: lev,
        notionalUsdt: roundToDecimals(mv, 2),
        qty: Number(bp.qty || 0),
        tpPrice: bp.tpPrice || rp.tpPrice,
        slPrice: bp.slPrice || rp.slPrice,
        initialSlPrice: bp.slPrice || rp.slPrice,
        trailingActive: false,
        bestPrice: cur,
        unrealizedPnl: roundToDecimals(pnl, 2),
        consensusScore: 75,
        confidence: 75,
        thesis: 'Synced from Bybit Testnet Unified Account',
        alpacaMirrored: true
      }));
    });

    this.state.activePositions = reconciled;

    // Keep only Bybit history when Bybit is active, and respect pnlResetAt
    const resetAt = Number(this.state.pnlResetAt || 0);
    this.state.tradeHistory = this.state.tradeHistory.filter(
      (t) => (t.source === 'BYBIT_SYNC' || String(t.id || '').startsWith('byb_')) && (t.closeTime || 0) >= resetAt
    );

    if (Array.isArray(closedPnlRecords) && closedPnlRecords.length > 0) {
      const existingIds = new Set(this.state.tradeHistory.map((t) => t.id));
      for (const rec of closedPnlRecords) {
        const closeTs = Number(rec.updatedTime || rec.createdTime || Date.now());
        if (closeTs < resetAt) continue;
        const openTs = Number(rec.createdTime || closeTs - 60000);
        const histId = `byb_hist_${rec.orderId || closeTs}_${rec.symbol}`;
        const already = existingIds.has(histId) || this.state.tradeHistory.some(
          (t) => t.symbol === rec.symbol && Math.abs((t.closeTime || 0) - closeTs) < 60000
        );
        if (!already) {
          const entry = Number(rec.avgEntryPrice || 0);
          const exit = Number(rec.avgExitPrice || 0);
          const qty = Number(rec.qty || 0);
          const lev = Number(rec.leverage || this.state.leverage || 5);
          const notional = roundToDecimals(entry * qty, 2);
          const margin = roundToDecimals(Math.max(1, notional / lev), 2);
          const pnl = roundToDecimals(Number(rec.closedPnl || 0), 2);
          const roe = margin > 0 ? roundToDecimals((pnl / margin) * 100, 2) : 0;
          // In Bybit closed-pnl, side is the closing order side ('Sell' closes LONG, 'Buy' closes SHORT)
          const posSide = rec.side === 'Buy' ? 'SHORT' : 'LONG';
          this.state.tradeHistory.push({
            id: histId,
            symbol: rec.symbol,
            side: posSide,
            source: 'BYBIT_SYNC',
            feedMode: 'LIVE_BINANCE',
            openTime: openTs,
            closeTime: closeTs,
            durationSec: Math.max(1, Math.round((closeTs - openTs) / 1000)),
            entryPrice: entry,
            exitPrice: exit,
            tpPrice: exit,
            slPrice: entry,
            marginUsdt: margin,
            leverage: lev,
            notionalUsdt: notional,
            realizedPnl: pnl,
            realizedRoePct: roe,
            reason: 'BYBIT_FILL',
            alpacaMirrored: true,
            balanceAfter: equity
          });
          existingIds.add(histId);
        }
      }
      this.state.tradeHistory.sort((a, b) => (b.closeTime || 0) - (a.closeTime || 0));
      if (this.state.tradeHistory.length > 100) {
        this.state.tradeHistory = this.state.tradeHistory.slice(0, 100);
      }
    }

    // Wallet balance excludes unrealizedPnL (NOT usedMargin, since getAvailableMargin subtracts usedMargin)
    const totalUnrealized = reconciled.reduce((s, p) => s + (Number(p.unrealizedPnl) || 0), 0);
    this.state.initialCapital = equity;
    this.state.walletBalance = roundToDecimals(Math.max(0, equity - totalUnrealized), 2);
    this.saveState();
    this._emitChange();
  }

  /**
   * Synchronizes PaperExecutionEngine wallet & activePositions with real Alpaca Paper account
   */
  syncWithAlpacaAccount(accountInfo, alpacaPositions = [], analysesByPair = {}, closedOrders = []) {
    if (!accountInfo) return;
    const equity = roundToDecimals(Number(accountInfo.equity || accountInfo.cash || 0), 2);
    const buyingPower = roundToDecimals(Number(accountInfo.buyingPower || accountInfo.cash || 0), 2);

    // Map open Alpaca positions by Binance-style symbol (e.g. BTCUSD -> BTCUSDT)
    const alpacaBySym = new Map();
    (alpacaPositions || []).forEach((ap) => {
      const sym = this.alpacaBroker ? this.alpacaBroker.fromAlpacaSymbol(ap.symbol) : ap.symbol;
      alpacaBySym.set(sym, ap);
    });

    // Keep existing local TP/SL metadata for positions still open on Alpaca; drop any closed externally
    const reconciled = [];
    const seen = new Set();
    for (const pos of this.state.activePositions) {
      const ap = alpacaBySym.get(pos.symbol);
      if (ap) {
        const entry = Number(ap.avg_entry_price || pos.entryPrice);
        const cur = Number(ap.current_price || pos.currentPrice || entry);
        const mv = Math.abs(Number(ap.market_value || pos.notionalUsdt || pos.marginUsdt));
        const pnl = Number(ap.unrealized_pl || 0);
        const margin = pos.marginUsdt || roundToDecimals(mv / (pos.leverage || this.state.leverage || 1), 2);
        reconciled.push({
          ...pos,
          entryPrice: entry,
          currentPrice: cur,
          notionalUsdt: roundToDecimals(mv, 2),
          marginUsdt: margin,
          leverage: pos.leverage || this.state.leverage,
          unrealizedPnl: roundToDecimals(pnl, 2),
          unrealizedRoePct: margin > 0 ? roundToDecimals((pnl / margin) * 100, 2) : 0,
          alpacaMirrored: true
        });
        seen.add(pos.symbol);
      }
    }

    // Add any Alpaca open positions that weren't in local state yet
    alpacaBySym.forEach((ap, sym) => {
      if (seen.has(sym)) return;
      const entry = Number(ap.avg_entry_price || 0);
      const cur = Number(ap.current_price || entry);
      const mv = Math.abs(Number(ap.market_value || 0));
      const pnl = Number(ap.unrealized_pl || 0);
      const lev = this.state.leverage || 5;
      const margin = roundToDecimals(mv / lev, 2);
      const a = analysesByPair[sym];
      const atr = a?.atr || entry * 0.005;
      const rp = a
        ? this.swarmEngine.runRiskArchitectAgent(a, 'LONG', {
            capitalAllocation: margin,
            leverage: lev,
            slAtrMult: this.state.slAtrMult,
            tpAtrMult: this.state.tpAtrMult
          })
        : { tpPrice: entry + atr * this.state.tpAtrMult, slPrice: entry - atr * this.state.slAtrMult };

      reconciled.push({
        id: `alp_${ap.asset_id || sym}_${Date.now()}`,
        symbol: sym,
        side: 'LONG',
        source: 'ALPACA_SYNC',
        feedMode: 'LIVE_BINANCE',
        openTime: Date.now(),
        entryPrice: entry,
        currentPrice: cur,
        marginUsdt: margin,
        leverage: lev,
        notionalUsdt: roundToDecimals(mv, 2),
        qty: Number(ap.qty || 0),
        tpPrice: rp.tpPrice,
        slPrice: rp.slPrice,
        initialSlPrice: rp.slPrice,
        trailingActive: false,
        bestPrice: Math.max(entry, cur),
        unrealizedPnl: roundToDecimals(pnl, 2),
        unrealizedRoePct: margin > 0 ? roundToDecimals((pnl / margin) * 100, 2) : 0,
        consensusScore: 75,
        confidence: 75,
        thesis: 'Synced from Alpaca Paper Account',
        alpacaMirrored: true
      });
    });

    this.state.activePositions = reconciled;

    // Reconcile closed Alpaca buy/sell order pairs into tradeHistory (for GitHub Actions / external closes)
    if (Array.isArray(closedOrders) && closedOrders.length > 0) {
      const filled = closedOrders
        .filter((o) => o && o.status === 'filled' && Number(o.filled_qty) > 0 && Number(o.filled_avg_price) > 0)
        .sort((a, b) => Date.parse(a.filled_at || a.updated_at || 0) - Date.parse(b.filled_at || b.updated_at || 0));

      const openLots = new Map();
      const lev = this.state.leverage || 5;
      const existingIds = new Set(this.state.tradeHistory.map((t) => t.id));

      for (const ord of filled) {
        const sym = this.alpacaBroker ? this.alpacaBroker.fromAlpacaSymbol(ord.symbol) : ord.symbol;
        const price = Number(ord.filled_avg_price);
        const qty = Number(ord.filled_qty);
        const ts = Date.parse(ord.filled_at || ord.updated_at || Date.now());

        if (ord.side === 'buy') {
          openLots.set(sym, {
            openTime: ts,
            entryPrice: price,
            qty,
            clientOrderId: ord.client_order_id || ''
          });
        } else if (ord.side === 'sell' && openLots.has(sym)) {
          const buy = openLots.get(sym);
          openLots.delete(sym);
          const histId = `alp_hist_${ord.id}`;
          const alreadyTracked = existingIds.has(histId) || this.state.tradeHistory.some(
            (t) => t.symbol === sym && Math.abs((t.closeTime || 0) - ts) < 60000
          );
          if (!alreadyTracked) {
            const tradeQty = Math.min(qty, buy.qty);
            const notional = roundToDecimals(buy.entryPrice * tradeQty, 2);
            const margin = roundToDecimals(Math.max(1, notional / lev), 2);
            const pnl = roundToDecimals((price - buy.entryPrice) * tradeQty, 2);
            const roe = margin > 0 ? roundToDecimals((pnl / margin) * 100, 2) : 0;
            this.state.tradeHistory.push({
              id: histId,
              symbol: sym,
              side: 'LONG',
              source: buy.clientOrderId.startsWith('gha_') ? 'GHA_BOT' : 'ALPACA_SYNC',
              feedMode: 'LIVE_BINANCE',
              openTime: buy.openTime,
              closeTime: ts,
              durationSec: Math.max(1, Math.round((ts - buy.openTime) / 1000)),
              entryPrice: buy.entryPrice,
              exitPrice: price,
              tpPrice: price,
              slPrice: buy.entryPrice,
              marginUsdt: margin,
              leverage: lev,
              notionalUsdt: notional,
              realizedPnl: pnl,
              realizedRoePct: roe,
              reason: 'ALPACA_FILL',
              alpacaMirrored: true,
              balanceAfter: equity
            });
            existingIds.add(histId);
          }
        }
      }

      this.state.tradeHistory.sort((a, b) => (b.closeTime || 0) - (a.closeTime || 0));
      if (this.state.tradeHistory.length > 100) {
        this.state.tradeHistory = this.state.tradeHistory.slice(0, 100);
      }
    }

    // Wallet balance excludes unrealizedPnL (NOT usedMargin, since getAvailableMargin subtracts usedMargin)
    const totalUnrealized = reconciled.reduce((s, p) => s + (Number(p.unrealizedPnl) || 0), 0);
    this.state.initialCapital = equity;
    this.state.walletBalance = roundToDecimals(Math.max(0, equity - totalUnrealized), 2);
    this.saveState();
    this._emitChange();
  }

  _getDefaultState(initialCapital = 100.0) {
    const cap = roundToDecimals(Math.max(10, Number(initialCapital) || 100.0), 2);
    const defaultPerTradeMargin = roundToDecimals(Math.max(5, cap * 0.25), 2);
    return {
      initialCapital: cap,
      walletBalance: cap,
      allocatedMarginPerTrade: defaultPerTradeMargin,
      sizingVersion: 3,
      leverage: 5,
      slAtrMult: 1.4,
      tpAtrMult: 2.6,
      autoScalpEnabled: false,
      autoScalpThreshold: 74,
      trailingStopEnabled: true,
      reversalExitEnabled: false,
      maxConcurrentPositions: 3,
      activePositions: [],
      tradeHistory: [],
      equityCurve: [
        { time: Date.now() - 3600000, equity: cap },
        { time: Date.now(), equity: cap }
      ],
      agentLogs: [
        {
          id: 'log-init',
          timestamp: Date.now(),
          agentId: 'RISK-04',
          symbol: 'SYSTEM',
          type: 'INFO',
          message: `15m Swarm Scalper initialized: $${cap.toFixed(2)} USDT Capital Pool • Default 25% ($${defaultPerTradeMargin.toFixed(2)} USDT) Margin/Trade @ 5x • TP 2.6x / SL 1.4x ATR.`
        }
      ],
      llmConfig: {
        provider: 'NONE',
        apiKey: ''
      }
    };
  }

  /**
   * Loads persisted state from localStorage under SWARM_SCALPER_STATE_V1
   */
  loadState() {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.walletBalance === 'number') {
        const baseDefault = this._getDefaultState(parsed.initialCapital || 100);
        // Migrate legacy v1/v2 parameters to backtest-verified v3 parameters (25% margin, TP 2.6x / SL 1.4x ATR, 74% threshold)
        if (!parsed.sizingVersion || parsed.sizingVersion < 3) {
          parsed.allocatedMarginPerTrade = roundToDecimals(Math.max(5, (parsed.walletBalance || 100) * 0.25), 2);
          parsed.slAtrMult = 1.4;
          parsed.tpAtrMult = 2.6;
          parsed.autoScalpThreshold = 74;
          parsed.reversalExitEnabled = false;
          parsed.sizingVersion = 3;
          parsed.maxConcurrentPositions = 3;
        }
        this.state = {
          ...baseDefault,
          ...parsed,
          autoScalpEnabled: false,
          activePositions: Array.isArray(parsed.activePositions) ? parsed.activePositions : [],
          tradeHistory: Array.isArray(parsed.tradeHistory) ? parsed.tradeHistory : [],
          equityCurve: Array.isArray(parsed.equityCurve) && parsed.equityCurve.length > 0
            ? parsed.equityCurve
            : [{ time: Date.now(), equity: parsed.walletBalance }],
          agentLogs: Array.isArray(parsed.agentLogs) ? parsed.agentLogs.slice(0, 80) : []
        };
        this._syncSwarmConfig();
      }
    } catch (_) {
      // Ignore storage corruption
    }
  }

  /**
   * Saves state to localStorage under SWARM_SCALPER_STATE_V1
   */
  saveState() {
    try {
      if (typeof localStorage === 'undefined') return;
      const snapshot = {
        ...this.state,
        equityCurve: this.state.equityCurve.slice(-150),
        tradeHistory: this.state.tradeHistory.slice(0, 100),
        agentLogs: this.state.agentLogs.slice(0, 80)
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch (_) {}
  }

  _syncSwarmConfig() {
    if (this.swarmEngine) {
      this.swarmEngine.updateConfig({
        capitalAllocation: this.state.allocatedMarginPerTrade,
        leverage: this.state.leverage,
        slAtrMult: this.state.slAtrMult,
        tpAtrMult: this.state.tpAtrMult,
        consensusThreshold: this.state.autoScalpThreshold
      });
    }
  }

  /**
   * Resets paper trading account to a fresh balance (default 100.00 USDT)
   * @param {number} [newBalance=100]
   */
  resetAccount(newBalance = 100.0) {
    const cleanCap = roundToDecimals(Math.max(10, Number(newBalance) || 100.0), 2);
    const preservedLlm = this.state?.llmConfig || { provider: 'NONE', apiKey: '' };
    this.state = this._getDefaultState(cleanCap);
    this.state.llmConfig = preservedLlm;
    this._syncSwarmConfig();
    this.saveState();
    this._emitChange();
    return this.getAccountSummary();
  }

  resetBrokerPnL() {
    const currentEq = this.getTotalEquity();
    this.state.tradeHistory = [];
    this.state.pnlResetAt = Date.now();
    this.state.initialCapital = currentEq;
    this.state.equityCurve = [
      { time: Date.now() - 3600000, equity: currentEq },
      { time: Date.now(), equity: currentEq }
    ];
    this.saveState();
    this._emitChange();
    return this.getAccountSummary();
  }

  /**
   * Sets the active market feed mode ('LIVE_BINANCE' | 'SIMULATED_FEED')
   * and optionally purges any simulated positions, closed simulated trade history,
   * and synthetic PnL when transitioning into LIVE_BINANCE mode.
   * @param {'LIVE_BINANCE' | 'SIMULATED_FEED'} feedMode
   */
  setFeedMode(feedMode) {
    const prevMode = this.currentFeedMode;
    this.currentFeedMode = feedMode;
    if (feedMode === 'LIVE_BINANCE') {
      return this.cleanUpSimulatedTrades(prevMode === 'SIMULATED_FEED');
    }
    return { cleanedCount: 0 };
  }

  /**
   * Purges all active positions and closed trade history that were opened during SIMULATED_FEED
   * (or legacy untagged trades before LIVE_BINANCE tracking), restoring the wallet balance
   * to initialCapital + net realized PnL of purely LIVE_BINANCE trades.
   * @param {boolean} [forceLog=false]
   */
  cleanUpSimulatedTrades(forceLog = false) {
    const beforeOpen = this.state.activePositions.length;
    const beforeHist = this.state.tradeHistory.length;

    // Keep only positions & closed trades explicitly opened on LIVE_BINANCE
    this.state.activePositions = this.state.activePositions.filter(
      (p) => p.feedMode === 'LIVE_BINANCE'
    );
    this.state.tradeHistory = this.state.tradeHistory.filter(
      (t) => t.feedMode === 'LIVE_BINANCE'
    );

    const removedOpen = beforeOpen - this.state.activePositions.length;
    const removedHist = beforeHist - this.state.tradeHistory.length;
    const cleanedCount = removedOpen + removedHist;

    if (cleanedCount > 0 || forceLog) {
      // Recompute clean wallet balance from initialCapital + only LIVE_BINANCE realized PnL
      const liveRealizedPnl = this.state.tradeHistory.reduce(
        (sum, t) => sum + (Number(t.realizedPnl) || 0),
        0
      );
      this.state.walletBalance = roundToDecimals(
        Math.max(0, (Number(this.state.initialCapital) || 100.0) + liveRealizedPnl),
        2
      );

      // Filter out simulated logs and reset equity curve to live balance
      this.state.agentLogs = this.state.agentLogs.filter(
        (l) => l.feedMode === 'LIVE_BINANCE' || l.symbol === 'SYSTEM'
      );
      this.state.equityCurve = [
        { time: Date.now() - 60000, equity: this.state.initialCapital },
        { time: Date.now(), equity: this.getTotalEquity() }
      ];

      this.addAgentLog(
        'EXEC-05',
        'LIVE_FEED',
        'SIM_CLEANUP',
        `Switched to LIVE BINANCE 15M: Purged ${removedOpen} simulated open position(s) and ${removedHist} simulated history record(s). Live wallet balance: $${this.state.walletBalance.toFixed(2)} USDT.`
      );
      this.saveState();
      this._emitChange();
    }

    return { cleanedCount, removedOpen, removedHist };
  }

  /**
   * Allows the user to edit total wallet capital or allocated margin per trade anytime
   * @param {number} amount
   * @param {'BOTH' | 'WALLET_ONLY' | 'ALLOCATED_ONLY'} [mode='BOTH']
   */
  setInitialOrAllocatedCapital(amount, mode = 'BOTH') {
    const val = roundToDecimals(Math.max(5, Number(amount) || 100.0), 2);

    if (mode === 'WALLET_ONLY' || mode === 'BOTH') {
      this.state.initialCapital = val;
      this.state.walletBalance = val;
      this.state.equityCurve.push({ time: Date.now(), equity: this.getTotalEquity() });
    }
    if (mode === 'BOTH') {
      // Default per-trade margin to a disciplined 25% of the new total Capital Pool
      this.state.allocatedMarginPerTrade = roundToDecimals(Math.max(5, val * 0.25), 2);
    } else if (mode === 'ALLOCATED_ONLY') {
      this.state.allocatedMarginPerTrade = Math.min(val, this.state.walletBalance || val);
    }

    this._syncSwarmConfig();
    this.addAgentLog(
      'RISK-04',
      'ACCOUNT',
      'CONFIG',
      `Updated capital parameters: Capital Pool $${this.state.walletBalance.toFixed(2)} USDT | Margin/Scalp $${this.state.allocatedMarginPerTrade.toFixed(2)} USDT (25%) @ ${this.state.leverage}x.`
    );
    this.saveState();
    this._emitChange();
  }

  /**
   * Updates execution & risk settings (leverage, TP/SL ATR multipliers, Auto-Scalp toggle, threshold)
   * @param {object} partial
   */
  updateSettings(partial = {}) {
    if (partial.leverage !== undefined) {
      this.state.leverage = Math.max(1, Math.min(50, Number(partial.leverage) || 5));
    }
    if (partial.allocatedMarginPerTrade !== undefined) {
      this.state.allocatedMarginPerTrade = roundToDecimals(Math.max(5, Number(partial.allocatedMarginPerTrade) || 100), 2);
    }
    if (partial.slAtrMult !== undefined) {
      this.state.slAtrMult = roundToDecimals(Math.max(0.3, Number(partial.slAtrMult) || 1.2), 2);
    }
    if (partial.tpAtrMult !== undefined) {
      this.state.tpAtrMult = roundToDecimals(Math.max(0.5, Number(partial.tpAtrMult) || 2.2), 2);
    }
    if (partial.autoScalpEnabled !== undefined) {
      this.state.autoScalpEnabled = Boolean(partial.autoScalpEnabled);
      this.addAgentLog(
        'EXEC-05',
        'SWARM',
        this.state.autoScalpEnabled ? 'AUTOSCALP_ON' : 'AUTOSCALP_OFF',
        `Auto-Scalp Engine ${this.state.autoScalpEnabled ? 'ENABLED' : 'PAUSED'} (Consensus trigger >= ${this.state.autoScalpThreshold}%).`
      );
    }
    if (partial.autoScalpThreshold !== undefined) {
      this.state.autoScalpThreshold = Math.max(50, Math.min(95, Number(partial.autoScalpThreshold) || 68));
    }
    if (partial.trailingStopEnabled !== undefined) {
      this.state.trailingStopEnabled = Boolean(partial.trailingStopEnabled);
    }
    if (partial.reversalExitEnabled !== undefined) {
      this.state.reversalExitEnabled = Boolean(partial.reversalExitEnabled);
    }
    if (partial.llmConfig !== undefined) {
      this.state.llmConfig = { ...this.state.llmConfig, ...partial.llmConfig };
    }

    this._syncSwarmConfig();
    this.saveState();
    this._emitChange();
  }

  /**
   * Computes used margin across active open positions
   */
  getUsedMargin() {
    return roundToDecimals(
      this.state.activePositions.reduce((sum, p) => sum + (Number(p.marginUsdt) || 0), 0),
      2
    );
  }

  /**
   * Computes available free margin in USDT
   */
  getAvailableMargin() {
    return roundToDecimals(Math.max(0, this.state.walletBalance - this.getUsedMargin()), 2);
  }

  /**
   * Computes total unrealized PnL across all open positions
   */
  getTotalUnrealizedPnl() {
    return roundToDecimals(
      this.state.activePositions.reduce((sum, p) => sum + (Number(p.unrealizedPnl) || 0), 0),
      2
    );
  }

  /**
   * Computes live account equity (walletBalance + unrealizedPnl)
   */
  getTotalEquity() {
    return roundToDecimals(this.state.walletBalance + this.getTotalUnrealizedPnl(), 2);
  }

  /**
   * Opens a new LONG or SHORT paper position with full TP/SL geometry
   * @param {object} orderParams
   * @param {string} orderParams.symbol
   * @param {'LONG'|'SHORT'} orderParams.side
   * @param {number} orderParams.entryPrice
   * @param {number} [orderParams.marginUsdt]
   * @param {number} [orderParams.leverage]
   * @param {number} [orderParams.tpPrice]
   * @param {number} [orderParams.slPrice]
   * @param {string} [orderParams.source] - 'MANUAL' | 'SWARM_RECOMMENDED' | 'AUTO_SCALP'
   * @param {number} [orderParams.consensusScore]
   * @param {number} [orderParams.confidence]
   * @param {string} [orderParams.thesis]
   */
  openPosition(orderParams) {
    const symbol = orderParams.symbol || 'BTCUSDT';
    const side = orderParams.side === 'SHORT' ? 'SHORT' : 'LONG';
    const decimals = getSymbolDecimals(symbol);
    const entryPrice = roundToDecimals(Number(orderParams.entryPrice), decimals);
    if (!entryPrice || entryPrice <= 0) {
      return { ok: false, error: 'Invalid entry price' };
    }

    // Check if an active position on this symbol already exists
    const existing = this.state.activePositions.find(p => p.symbol === symbol);
    if (existing) {
      return { ok: false, error: `Active position already open on ${symbol}` };
    }

    const available = this.getAvailableMargin();
    let requestedMargin = Number(orderParams.marginUsdt ?? this.state.allocatedMarginPerTrade ?? 100);
    if (requestedMargin > available && available >= 5) {
      requestedMargin = available;
    }
    if (requestedMargin > available || available < 2) {
      return { ok: false, error: `Insufficient available margin ($${available.toFixed(2)} USDT free)` };
    }

    const marginUsdt = roundToDecimals(requestedMargin, 2);
    const leverage = Math.max(1, Math.min(50, Number(orderParams.leverage ?? this.state.leverage ?? 5)));
    const notionalUsdt = roundToDecimals(marginUsdt * leverage, 2);
    const quantity = roundToDecimals(notionalUsdt / entryPrice, decimals === 2 ? 4 : 2);

    // Default TP / SL if not explicitly passed
    const defaultSlDist = entryPrice * 0.0065;
    const defaultTpDist = entryPrice * 0.0125;

    const tpPrice = roundToDecimals(
      Number(orderParams.tpPrice) > 0
        ? Number(orderParams.tpPrice)
        : side === 'LONG' ? entryPrice + defaultTpDist : entryPrice - defaultTpDist,
      decimals
    );

    const slPrice = roundToDecimals(
      Number(orderParams.slPrice) > 0
        ? Number(orderParams.slPrice)
        : side === 'LONG' ? entryPrice - defaultSlDist : entryPrice + defaultSlDist,
      decimals
    );

    const slDist = Math.max(Math.abs(entryPrice - slPrice), entryPrice * 0.0005);
    const tpDist = Math.max(Math.abs(tpPrice - entryPrice), entryPrice * 0.0005);
    const rrRatio = roundToDecimals(tpDist / slDist, 2);

    const liqMovePct = Math.max(0.005, (1 / leverage) * 0.95);
    const liquidationPrice = roundToDecimals(
      side === 'LONG' ? entryPrice * (1 - liqMovePct) : entryPrice * (1 + liqMovePct),
      decimals
    );

    const expectedRewardUsdt = roundToDecimals(notionalUsdt * (tpDist / entryPrice), 2);
    const expectedRiskUsdt = roundToDecimals(notionalUsdt * (slDist / entryPrice), 2);

    const position = {
      id: `POS-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`,
      symbol,
      side,
      source: orderParams.source || 'MANUAL',
      feedMode: orderParams.feedMode || this.currentFeedMode || 'SIMULATED_FEED',
      openTime: Date.now(),
      entryPrice,
      currentPrice: entryPrice,
      tpPrice,
      slPrice,
      initialSlPrice: slPrice,
      trailingActive: false,
      liquidationPrice,
      marginUsdt,
      leverage,
      notionalUsdt,
      quantity,
      rrRatio,
      expectedRewardUsdt,
      expectedRiskUsdt,
      unrealizedPnl: 0,
      roePct: 0,
      distToTpPct: roundToDecimals((tpDist / entryPrice) * 100, 2),
      distToSlPct: roundToDecimals((slDist / entryPrice) * 100, 2),
      tpProgressPct: 0,
      consensusScore: orderParams.consensusScore ?? 0,
      confidence: orderParams.confidence ?? 75,
      thesis: orderParams.thesis || `${side} 15m scalp opened @ ${entryPrice}`
    };

    this.state.activePositions.unshift(position);
    this.addAgentLog(
      'EXEC-05',
      symbol,
      `OPEN_${side}`,
      `Opened ${side} ${symbol} @ ${entryPrice} ($${marginUsdt.toFixed(2)} × ${leverage}x = $${notionalUsdt.toFixed(2)}) | TP: ${tpPrice} (+$${expectedRewardUsdt.toFixed(2)}) | SL: ${slPrice} (-$${expectedRiskUsdt.toFixed(2)}) [${position.source}]`
    );

    this.saveState();
    this._emitChange();
    if (this.onTradeEvent) {
      this.onTradeEvent({ type: 'OPEN', position });
    }
    return { ok: true, position };
  }

  /**
   * Modifies an active position's Take-Profit (TP), Stop-Loss (SL), or moves SL to Breakeven in real time
   * @param {string} positionId
   * @param {{tpPrice?:number, slPrice?:number, moveToBreakeven?:boolean}} updates
   */
  updatePositionTpSl(positionId, updates = {}) {
    const pos = this.state.activePositions.find(p => p.id === positionId);
    if (!pos) return { ok: false, error: 'Position not found' };

    const decimals = getSymbolDecimals(pos.symbol);

    if (updates.moveToBreakeven) {
      pos.slPrice = pos.entryPrice;
      pos.trailingActive = true;
    } else {
      if (updates.tpPrice !== undefined && Number(updates.tpPrice) > 0) {
        pos.tpPrice = roundToDecimals(Number(updates.tpPrice), decimals);
      }
      if (updates.slPrice !== undefined && Number(updates.slPrice) > 0) {
        pos.slPrice = roundToDecimals(Number(updates.slPrice), decimals);
      }
    }

    const slDist = Math.max(Math.abs(pos.entryPrice - pos.slPrice), pos.entryPrice * 0.0002);
    const tpDist = Math.max(Math.abs(pos.tpPrice - pos.entryPrice), pos.entryPrice * 0.0002);
    pos.rrRatio = roundToDecimals(tpDist / slDist, 2);
    pos.expectedRewardUsdt = roundToDecimals(pos.notionalUsdt * (tpDist / pos.entryPrice), 2);
    pos.expectedRiskUsdt = roundToDecimals(Math.abs(pos.notionalUsdt * ((pos.entryPrice - pos.slPrice) / pos.entryPrice)), 2);

    this.addAgentLog(
      'RISK-04',
      pos.symbol,
      'MODIFY_TPSL',
      `Updated ${pos.symbol} ${pos.side} exits -> TP: ${pos.tpPrice} | SL: ${pos.slPrice} (R:R 1:${pos.rrRatio})`
    );

    this.saveState();
    this._emitChange();
    return { ok: true, position: pos };
  }

  /**
   * Closes an active position immediately and books realized PnL to walletBalance
   * @param {string} positionId
   * @param {number} [exitPriceOverride]
   * @param {'TP_HIT'|'SL_HIT'|'SWARM_REVERSAL'|'MANUAL_CLOSE'|'TRAILING_SL'|'LIQUIDATED'} [reason='MANUAL_CLOSE']
   */
  closePosition(positionId, exitPriceOverride = null, reason = 'MANUAL_CLOSE') {
    const idx = this.state.activePositions.findIndex(p => p.id === positionId);
    if (idx === -1) return { ok: false, error: 'Position not found' };

    const pos = this.state.activePositions[idx];
    const decimals = getSymbolDecimals(pos.symbol);
    const exitPrice = roundToDecimals(
      exitPriceOverride !== null && Number(exitPriceOverride) > 0
        ? Number(exitPriceOverride)
        : pos.currentPrice,
      decimals
    );

    const priceDelta = pos.side === 'LONG'
      ? (exitPrice - pos.entryPrice)
      : (pos.entryPrice - exitPrice);
    const pctMove = pos.entryPrice > 0 ? priceDelta / pos.entryPrice : 0;

    // Include realistic 0.04% taker fee adjustment
    const feeUsdt = pos.notionalUsdt * 0.0004;
    const realizedPnl = roundToDecimals(pos.notionalUsdt * pctMove - feeUsdt, 2);
    const realizedRoePct = roundToDecimals((realizedPnl / pos.marginUsdt) * 100, 2);

    this.state.walletBalance = roundToDecimals(Math.max(0, this.state.walletBalance + realizedPnl), 2);
    this.state.activePositions.splice(idx, 1);

    const closedTrade = {
      id: pos.id,
      symbol: pos.symbol,
      side: pos.side,
      source: pos.source,
      feedMode: pos.feedMode || this.currentFeedMode || 'SIMULATED_FEED',
      openTime: pos.openTime,
      closeTime: Date.now(),
      durationSec: Math.max(1, Math.round((Date.now() - pos.openTime) / 1000)),
      entryPrice: pos.entryPrice,
      exitPrice,
      tpPrice: pos.tpPrice,
      slPrice: pos.slPrice,
      marginUsdt: pos.marginUsdt,
      leverage: pos.leverage,
      notionalUsdt: pos.notionalUsdt,
      realizedPnl,
      realizedRoePct,
      reason,
      alpacaMirrored: Boolean(pos.alpacaMirrored),
      balanceAfter: this.state.walletBalance
    };

    this.state.tradeHistory.unshift(closedTrade);
    this.state.equityCurve.push({
      time: Date.now(),
      equity: this.getTotalEquity()
    });

    const pnlSign = realizedPnl >= 0 ? '+' : '';
    this.addAgentLog(
      'EXEC-05',
      pos.symbol,
      reason,
      `Closed ${pos.side} ${pos.symbol} @ ${exitPrice} [${reason}] | Realized PnL: ${pnlSign}$${realizedPnl.toFixed(2)} USDT (${pnlSign}${realizedRoePct.toFixed(2)}% ROE) | Wallet: $${this.state.walletBalance.toFixed(2)}`
    );

    this.saveState();
    this._emitChange();
    if (this.onTradeEvent) {
      this.onTradeEvent({ type: 'CLOSE', trade: closedTrade });
    }
    return { ok: true, trade: closedTrade };
  }

  /**
   * Closes all open positions immediately
   * @param {Object<string, number>} [allPrices]
   */
  closeAllPositions(allPrices = {}) {
    const ids = this.state.activePositions.map(p => p.id);
    const closed = [];
    ids.forEach((id) => {
      const pos = this.state.activePositions.find(p => p.id === id);
      const price = pos ? (allPrices[pos.symbol] || pos.currentPrice) : null;
      const res = this.closePosition(id, price, 'MANUAL_CLOSE');
      if (res.ok) closed.push(res.trade);
    });
    return closed;
  }

  /**
   * Processes every sub-second price tick and 15m analysis update:
   * 1) Updates unrealized PnL, ROE%, and distance to TP/SL for all open positions
   * 2) Checks TP hit, SL hit, Trailing SL activation, or Swarm Reversal exit
   * 3) If Auto-Scalp Mode is enabled, automatically opens high-conviction 15m setups
   *
   * @param {Object<string, number>} allPrices
   * @param {Object<string, object>} allAnalyses
   * @param {Object<string, object>} [swarmReports]
   */
  onPriceTick(allPrices = {}, allAnalyses = {}, swarmReports = null) {
    const reports = swarmReports || (this.swarmEngine ? this.swarmEngine.evaluateAllPairs(allAnalyses) : {});
    const activeBroker = this.getActiveBroker ? this.getActiveBroker() : null;
    const positionsToClose = [];

    this.state.activePositions.forEach((pos) => {
      const analysis = allAnalyses[pos.symbol];
      let livePrice = allPrices[pos.symbol] ?? analysis?.price ?? pos.currentPrice;
      if (!livePrice) return;

      // Guard against simulated seedPrice mismatch before live broker/kline sync completes
      if (activeBroker && pos.entryPrice > 0 && Math.abs(livePrice - pos.entryPrice) / pos.entryPrice > 0.35) {
        livePrice = pos.currentPrice || pos.entryPrice;
      }

      const decimals = getSymbolDecimals(pos.symbol);
      pos.currentPrice = roundToDecimals(livePrice, decimals);

      const priceDelta = pos.side === 'LONG'
        ? (livePrice - pos.entryPrice)
        : (pos.entryPrice - livePrice);
      const pctMove = pos.entryPrice > 0 ? priceDelta / pos.entryPrice : 0;

      pos.unrealizedPnl = roundToDecimals(pos.notionalUsdt * pctMove, 2);
      pos.roePct = roundToDecimals((pos.unrealizedPnl / pos.marginUsdt) * 100, 2);

      const distTp = Math.abs(pos.tpPrice - livePrice);
      const distSl = Math.abs(livePrice - pos.slPrice);
      pos.distToTpPct = roundToDecimals((distTp / livePrice) * 100, 2);
      pos.distToSlPct = roundToDecimals((distSl / livePrice) * 100, 2);

      const totalSpan = Math.max(Math.abs(pos.tpPrice - pos.entryPrice), livePrice * 0.0001);
      const rawProgress = pos.side === 'LONG'
        ? ((livePrice - pos.entryPrice) / totalSpan) * 100
        : ((pos.entryPrice - livePrice) / totalSpan) * 100;
      pos.tpProgressPct = Math.max(-100, Math.min(100, roundToDecimals(rawProgress, 1)));

      // When Bybit/Alpaca is active, exchange TP/SL + 24/7 OCI worker manage all autonomous exits.
      // Never auto-close real broker positions from browser ticks (only manual Close buttons may close).
      if (activeBroker) return;

      // Dynamic Trailing Stop (Local Sim only): once position reaches >= 75% of TP, lock SL to breakeven + 25%
      if (this.state.trailingStopEnabled && !pos.trailingActive && pos.tpProgressPct >= 75) {
        const lockOffset = Math.abs(pos.tpPrice - pos.entryPrice) * 0.25;
        const newSl = roundToDecimals(
          pos.side === 'LONG' ? pos.entryPrice + lockOffset : pos.entryPrice - lockOffset,
          decimals
        );
        pos.slPrice = newSl;
        pos.trailingActive = true;
        this.addAgentLog(
          'RISK-04',
          pos.symbol,
          'TRAILING_ARMED',
          `Auto-Trailing Stop armed on ${pos.symbol} ${pos.side} (+${pos.tpProgressPct}% to TP) -> SL locked in profit @ ${newSl}`
        );
      }

      // Check TP Hit / SL Hit (Local Sim only)
      if (pos.side === 'LONG') {
        if (livePrice >= pos.tpPrice) {
          positionsToClose.push({ id: pos.id, exitPrice: pos.tpPrice, reason: 'TP_HIT' });
          return;
        }
        if (livePrice <= pos.slPrice) {
          positionsToClose.push({
            id: pos.id,
            exitPrice: pos.slPrice,
            reason: pos.trailingActive ? 'TRAILING_SL' : 'SL_HIT'
          });
          return;
        }
      } else {
        // SHORT
        if (livePrice <= pos.tpPrice) {
          positionsToClose.push({ id: pos.id, exitPrice: pos.tpPrice, reason: 'TP_HIT' });
          return;
        }
        if (livePrice >= pos.slPrice) {
          positionsToClose.push({
            id: pos.id,
            exitPrice: pos.slPrice,
            reason: pos.trailingActive ? 'TRAILING_SL' : 'SL_HIT'
          });
          return;
        }
      }

      // Check Swarm Reversal Signal Exit if enabled (Local Sim only)
      if (this.state.reversalExitEnabled && reports[pos.symbol]) {
        const rep = reports[pos.symbol];
        if (
          (pos.side === 'LONG' && rep.action === 'SHORT' && rep.confidence >= 76) ||
          (pos.side === 'SHORT' && rep.action === 'LONG' && rep.confidence >= 76)
        ) {
          positionsToClose.push({ id: pos.id, exitPrice: livePrice, reason: 'SWARM_REVERSAL' });
        }
      }
    });

    // Execute queued Local Sim closes
    positionsToClose.forEach((item) => {
      this.closePosition(item.id, item.exitPrice, item.reason);
    });

    // Auto-Scalp Execution Check
    if (
      this.state.autoScalpEnabled &&
      this.state.activePositions.length < this.state.maxConcurrentPositions &&
      this.getAvailableMargin() >= 5
    ) {
      this._tryAutoScalpEntry(reports);
    }

    this._emitChange();
  }

  /**
   * Finds the highest-conviction 15m swarm signal above user threshold and opens an Auto-Scalp position
   */
  _tryAutoScalpEntry(reports) {
    const activeBroker = this.getActiveBroker ? this.getActiveBroker() : null;
    if (activeBroker && this._pendingBrokerOpen) return;

    const candidates = Object.values(reports || {})
      .filter((r) => {
        if (!r || r.riskPlan?.veto) return false;
        if (activeBroker?.type === 'ALPACA') {
          if (r.action !== 'LONG') return false;
          if (!activeBroker.instance.isPairTradable(r.symbol)) return false;
        } else {
          if (r.action !== 'LONG' && r.action !== 'SHORT') return false;
        }
        if (r.confidence < this.state.autoScalpThreshold) return false;
        if (!r.agentsAligned) return false;
        const alreadyOpen = this.state.activePositions.some(p => p.symbol === r.symbol);
        return !alreadyOpen;
      })
      .sort((a, b) => {
        const scoreA = a.confidence * 0.65 + a.opportunityScore * 0.35;
        const scoreB = b.confidence * 0.65 + b.opportunityScore * 0.35;
        return scoreB - scoreA;
      });

    if (candidates.length === 0) return;

    const best = candidates[0];
    const rp = best.riskPlan;
    const avail = this.getAvailableMargin();
    const marginToUse = Math.min(avail, this.state.allocatedMarginPerTrade);
    if (marginToUse < 5) return;

    const orderParams = {
      symbol: best.symbol,
      side: best.action,
      entryPrice: best.price,
      marginUsdt: marginToUse,
      leverage: this.state.leverage,
      tpPrice: rp.tpPrice,
      slPrice: rp.slPrice,
      source: 'AUTO_SCALP',
      consensusScore: best.consensusScore,
      confidence: best.confidence,
      thesis: best.agents.exec.reasoning
    };

    if (activeBroker && this.onBrokerOpenRequest) {
      this._pendingBrokerOpen = true;
      Promise.resolve(this.onBrokerOpenRequest(orderParams)).finally(() => {
        this._pendingBrokerOpen = false;
      });
    } else {
      this.openPosition(orderParams);
    }
  }

  /**
   * Appends a structured agent event to the live swarm execution log
   */
  addAgentLog(agentId, symbol, type, message) {
    const entry = {
      id: `LOG-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      timestamp: Date.now(),
      agentId,
      symbol,
      type,
      message,
      feedMode: this.currentFeedMode || 'SIMULATED_FEED'
    };
    this.state.agentLogs.unshift(entry);
    if (this.state.agentLogs.length > 80) {
      this.state.agentLogs.length = 80;
    }
  }

  /**
   * Computes complete portfolio KPIs: Win Rate %, Profit Factor, Net PnL, ROE%, Equity Curve
   */
  getAccountSummary() {
    const history = this.state.tradeHistory;
    const totalTrades = history.length;
    const wins = history.filter(t => t.realizedPnl > 0);
    const losses = history.filter(t => t.realizedPnl <= 0);

    const winRatePct = totalTrades > 0
      ? roundToDecimals((wins.length / totalTrades) * 100, 1)
      : 0;

    const grossProfit = wins.reduce((s, t) => s + t.realizedPnl, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.realizedPnl, 0));
    const profitFactor = grossLoss > 0
      ? roundToDecimals(grossProfit / grossLoss, 2)
      : grossProfit > 0 ? 9.99 : 0;

    const realizedNetPnl = roundToDecimals(grossProfit - grossLoss, 2);
    const unrealizedPnl = this.getTotalUnrealizedPnl();
    const totalEquity = this.getTotalEquity();
    const totalReturnPct = this.state.initialCapital > 0
      ? roundToDecimals(((totalEquity - this.state.initialCapital) / this.state.initialCapital) * 100, 2)
      : 0;

    return {
      initialCapital: this.state.initialCapital,
      walletBalance: this.state.walletBalance,
      allocatedMarginPerTrade: this.state.allocatedMarginPerTrade,
      usedMargin: this.getUsedMargin(),
      availableMargin: this.getAvailableMargin(),
      leverage: this.state.leverage,
      slAtrMult: this.state.slAtrMult,
      tpAtrMult: this.state.tpAtrMult,
      autoScalpEnabled: this.state.autoScalpEnabled,
      autoScalpThreshold: this.state.autoScalpThreshold,
      trailingStopEnabled: this.state.trailingStopEnabled,
      reversalExitEnabled: this.state.reversalExitEnabled,
      unrealizedPnl,
      realizedNetPnl,
      totalEquity,
      totalReturnPct,
      totalTrades,
      winCount: wins.length,
      lossCount: losses.length,
      winRatePct,
      profitFactor,
      activePositions: this.state.activePositions,
      tradeHistory: this.state.tradeHistory,
      equityCurve: this.state.equityCurve,
      agentLogs: this.state.agentLogs,
      llmConfig: this.state.llmConfig
    };
  }

  _emitChange() {
    if (this.onStateChange) {
      this.onStateChange(this.getAccountSummary());
    }
  }
}
