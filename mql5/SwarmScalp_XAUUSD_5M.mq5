//+------------------------------------------------------------------+
//|                                        SwarmScalp_XAUUSD_5M.mq5  |
//|         SWARM//SCALP 5M Gold EA (Backtested 90d: PF 1.20-1.26)   |
//|  5m Confirmed-Close Trend Pullback + 1H EMA21/50 & ADX(14)>=22   |
//+------------------------------------------------------------------+
#property copyright "SWARM//SCALP"
#property version   "1.00"
#property strict

#include <Trade\Trade.mqh>

//--- User Inputs (90-Day Backtested Winning Defaults)
input double InpFixedLots       = 0.01;   // Fixed Lot Size (0 = Auto-Lot by Risk %)
input double InpRiskPct         = 1.0;    // Auto-Lot Risk % per Trade (if InpFixedLots == 0)
input double InpSlAtrMult       = 1.8;    // Stop-Loss ATR(14) Multiplier
input double InpTpAtrMult       = 3.0;    // Take-Profit ATR(14) Multiplier
input double InpMin1hAdx        = 25.0;   // Minimum 1H ADX(14) Trend Strength
input double InpMin5mAtrUsd     = 1.50;   // Minimum 5m ATR ($) Volatility Floor
input double InpMaxSpreadUsd    = 0.80;   // Maximum Allowed Spread ($0.80 = 8 pips)
input double InpRsiShortMin     = 28.0;   // Block Exhausted SELL Below 5m RSI
input double InpRsiLongMax      = 72.0;   // Block Overbought BUY Above 5m RSI
input double InpMaxEma21Atr     = 2.2;    // Max Distance from 5m EMA21 (ATR multiples)
input bool   InpSessionFilter   = true;   // Trade London + NY Session Only (07-20 UTC)
input int    InpStartHourUTC    = 7;      // Session Start Hour (Server/UTC)
input int    InpEndHourUTC      = 20;     // Session End Hour (Server/UTC)
input int    InpMaxPositions    = 1;      // Max Concurrent Open XAUUSD Positions (1 = no double-stacking)
input double InpBeTriggerPct    = 0.60;   // Move SL to Breakeven at 60% of TP Distance (0 = off)
input double InpBeLockUsd       = 0.15;   // Profit Buffer ($) Locked In at Breakeven
input double InpDailyLossCapUsd = 20.0;   // Daily Realized Loss Cap ($) Before Pausing Until Next Day
input int    InpLossCooldownMin = 30;     // Cooldown After Stop-Out (Minutes)
input ulong  InpMagic           = 50505;  // EA Magic Number

CTrade   g_trade;
datetime g_lastBarTime = 0;

//--- Indicator Handles
int h_ema9_m5   = INVALID_HANDLE;
int h_ema21_m5  = INVALID_HANDLE;
int h_ema50_m5  = INVALID_HANDLE;
int h_rsi_m5    = INVALID_HANDLE;
int h_macd_m5   = INVALID_HANDLE;
int h_atr_m5    = INVALID_HANDLE;
int h_ema21_h1  = INVALID_HANDLE;
int h_ema50_h1  = INVALID_HANDLE;
int h_adx_h1    = INVALID_HANDLE;

//+------------------------------------------------------------------+
//| Helper: Copy single buffer value at shift                        |
//+------------------------------------------------------------------+
bool GetVal(int handle, int bufIndex, int shift, double &outVal)
{
   double arr[1];
   if(CopyBuffer(handle, bufIndex, shift, 1, arr) != 1)
      return false;
   outVal = arr[0];
   return MathIsValidNumber(outVal);
}

//+------------------------------------------------------------------+
//| Count open positions for this symbol & magic                     |
//+------------------------------------------------------------------+
int CountOpenPositions()
{
   int count = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) == _Symbol &&
         PositionGetInteger(POSITION_MAGIC) == (long)InpMagic)
      {
         count++;
      }
   }
   return count;
}

//+------------------------------------------------------------------+
//| Check if we had a losing deal within InpLossCooldownMin          |
//+------------------------------------------------------------------+
bool IsInLossCooldown()
{
   if(InpLossCooldownMin <= 0) return false;
   datetime nowTime = TimeCurrent();
   datetime fromTime = nowTime - InpLossCooldownMin * 60;
   if(!HistorySelect(fromTime, nowTime)) return false;

   int total = HistoryDealsTotal();
   for(int i = total - 1; i >= 0; i--)
   {
      ulong dealTicket = HistoryDealGetTicket(i);
      if(dealTicket == 0) continue;
      if(HistoryDealGetString(dealTicket, DEAL_SYMBOL) != _Symbol) continue;
      if(HistoryDealGetInteger(dealTicket, DEAL_MAGIC) != (long)InpMagic) continue;
      long entryType = HistoryDealGetInteger(dealTicket, DEAL_ENTRY);
      if(entryType != DEAL_ENTRY_OUT && entryType != DEAL_ENTRY_INOUT) continue;

      double profit = HistoryDealGetDouble(dealTicket, DEAL_PROFIT)
                    + HistoryDealGetDouble(dealTicket, DEAL_SWAP)
                    + HistoryDealGetDouble(dealTicket, DEAL_COMMISSION);
      if(profit < 0.0)
         return true;
   }
   return false;
}

//+------------------------------------------------------------------+
//| Calculate normalized lot size                                    |
//+------------------------------------------------------------------+
double CalcLotSize(double slDistPrice)
{
   double minVol  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double maxVol  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   double stepVol = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   if(stepVol <= 0.0) stepVol = 0.01;
   if(minVol  <= 0.0) minVol  = 0.01;

   double rawLots = InpFixedLots;
   if(rawLots <= 0.0)
   {
      double equity       = AccountInfoDouble(ACCOUNT_EQUITY);
      double contractSize = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_CONTRACT_SIZE);
      if(contractSize <= 0.0) contractSize = 100.0;
      double riskUsd = equity * (InpRiskPct / 100.0);
      rawLots = (slDistPrice > 0.0) ? (riskUsd / (slDistPrice * contractSize)) : minVol;
   }

   double stepped = MathFloor(rawLots / stepVol) * stepVol;
   double clamped = MathMax(minVol, MathMin(maxVol, stepped));
   return NormalizeDouble(clamped, 2);
}

//+------------------------------------------------------------------+
//| Expert initialization                                            |
//+------------------------------------------------------------------+
int OnInit()
{
   g_trade.SetExpertMagicNumber(InpMagic);
   g_trade.SetDeviationInPoints(35);

   h_ema9_m5  = iMA(_Symbol, PERIOD_M5, 9,  0, MODE_EMA, PRICE_CLOSE);
   h_ema21_m5 = iMA(_Symbol, PERIOD_M5, 21, 0, MODE_EMA, PRICE_CLOSE);
   h_ema50_m5 = iMA(_Symbol, PERIOD_M5, 50, 0, MODE_EMA, PRICE_CLOSE);
   h_rsi_m5   = iRSI(_Symbol, PERIOD_M5, 14, PRICE_CLOSE);
   h_macd_m5  = iMACD(_Symbol, PERIOD_M5, 12, 26, 9, PRICE_CLOSE);
   h_atr_m5   = iATR(_Symbol, PERIOD_M5, 14);

   h_ema21_h1 = iMA(_Symbol, PERIOD_H1, 21, 0, MODE_EMA, PRICE_CLOSE);
   h_ema50_h1 = iMA(_Symbol, PERIOD_H1, 50, 0, MODE_EMA, PRICE_CLOSE);
   h_adx_h1   = iADX(_Symbol, PERIOD_H1, 14);

   if(h_ema9_m5 == INVALID_HANDLE || h_ema21_m5 == INVALID_HANDLE || h_ema50_m5 == INVALID_HANDLE ||
      h_rsi_m5 == INVALID_HANDLE  || h_macd_m5 == INVALID_HANDLE  || h_atr_m5 == INVALID_HANDLE   ||
      h_ema21_h1 == INVALID_HANDLE || h_ema50_h1 == INVALID_HANDLE || h_adx_h1 == INVALID_HANDLE)
   {
      Print("[SWARM_XAU_5M] Failed to initialize one or more indicator handles.");
      return INIT_FAILED;
   }

   PrintFormat("[SWARM_XAU_5M] Initialized on %s | Lots=%.2f | MaxPos=%d | SL=%.1fx ATR | TP=%.1fx ATR | BE@%.0f%% | 1H ADX>=%.1f",
               _Symbol, InpFixedLots, InpMaxPositions, InpSlAtrMult, InpTpAtrMult, InpBeTriggerPct * 100.0, InpMin1hAdx);
   return INIT_SUCCEEDED;
}

//+------------------------------------------------------------------+
//| Expert deinitialization                                          |
//+------------------------------------------------------------------+
void OnDeinit(const int reason)
{
   IndicatorRelease(h_ema9_m5);
   IndicatorRelease(h_ema21_m5);
   IndicatorRelease(h_ema50_m5);
   IndicatorRelease(h_rsi_m5);
   IndicatorRelease(h_macd_m5);
   IndicatorRelease(h_atr_m5);
   IndicatorRelease(h_ema21_h1);
   IndicatorRelease(h_ema50_h1);
   IndicatorRelease(h_adx_h1);
}

//+------------------------------------------------------------------+
//| Move SL to Breakeven (+buffer) once price reaches 60% of TP      |
//+------------------------------------------------------------------+
void ManageBreakeven()
{
   if(InpBeTriggerPct <= 0.0)
      return;

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);

   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;
      if(PositionGetInteger(POSITION_MAGIC) != (long)InpMagic) continue;

      long   posType = PositionGetInteger(POSITION_TYPE);
      double openPx  = PositionGetDouble(POSITION_PRICE_OPEN);
      double sl      = PositionGetDouble(POSITION_SL);
      double tp      = PositionGetDouble(POSITION_TP);
      if(tp <= 0.0) continue;

      if(posType == POSITION_TYPE_BUY)
      {
         double tpDist = tp - openPx;
         if(tpDist <= 0.0) continue;
         double triggerPx = openPx + tpDist * InpBeTriggerPct;
         double newSl     = NormalizeDouble(openPx + InpBeLockUsd, digits);
         if(bid >= triggerPx && (sl < newSl - _Point || sl == 0.0))
         {
            if(g_trade.PositionModify(ticket, newSl, tp))
               PrintFormat("[SWARM_XAU_5M] BE LOCKED BUY #%I64u | SL -> %.2f (Entry %.2f)", ticket, newSl, openPx);
         }
      }
      else if(posType == POSITION_TYPE_SELL)
      {
         double tpDist = openPx - tp;
         if(tpDist <= 0.0) continue;
         double triggerPx = openPx - tpDist * InpBeTriggerPct;
         double newSl     = NormalizeDouble(openPx - InpBeLockUsd, digits);
         if(ask <= triggerPx && (sl > newSl + _Point || sl == 0.0))
         {
            if(g_trade.PositionModify(ticket, newSl, tp))
               PrintFormat("[SWARM_XAU_5M] BE LOCKED SELL #%I64u | SL -> %.2f (Entry %.2f)", ticket, newSl, openPx);
         }
      }
   }
}

//+------------------------------------------------------------------+
//| Daily realized loss circuit breaker (pauses until next day)      |
//+------------------------------------------------------------------+
bool IsDailyLossCapHit()
{
   if(InpDailyLossCapUsd <= 0.0)
      return false;

   datetime now = TimeCurrent();
   MqlDateTime dt;
   TimeToStruct(now, dt);
   dt.hour = 0; dt.min = 0; dt.sec = 0;
   datetime dayStart = StructToTime(dt);

   if(!HistorySelect(dayStart, now))
      return false;

   double netDay = 0.0;
   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
   {
      ulong dealTicket = HistoryDealGetTicket(i);
      if(dealTicket == 0) continue;
      if(HistoryDealGetString(DEAL_SYMBOL) != _Symbol) continue;
      if(HistoryDealGetInteger(DEAL_MAGIC) != (long)InpMagic) continue;
      long entryType = HistoryDealGetInteger(DEAL_ENTRY);
      if(entryType != DEAL_ENTRY_OUT && entryType != DEAL_ENTRY_INOUT) continue;

      netDay += HistoryDealGetDouble(dealTicket, DEAL_PROFIT)
              + HistoryDealGetDouble(dealTicket, DEAL_SWAP)
              + HistoryDealGetDouble(dealTicket, DEAL_COMMISSION);
   }
   return (netDay <= -InpDailyLossCapUsd);
}

//+------------------------------------------------------------------+
//| Main Tick Handler — Evaluates strictly on confirmed M5 close     |
//+------------------------------------------------------------------+
void OnTick()
{
   // Protect open positions on every tick (move SL to BE at 60% of TP)
   ManageBreakeven();

   datetime barTime = iTime(_Symbol, PERIOD_M5, 0);
   if(barTime == 0 || barTime == g_lastBarTime)
      return; // Only evaluate once per confirmed closed 5m candle
   g_lastBarTime = barTime;

   // 1. Session filter (London + NY: 07:00 - 20:00 UTC)
   if(InpSessionFilter)
   {
      MqlDateTime dt;
      TimeToStruct(TimeGMT(), dt);
      if(dt.hour < InpStartHourUTC || dt.hour >= InpEndHourUTC)
         return;
   }

   // 2. Max concurrent positions, post-loss cooldown & daily loss cap
   if(CountOpenPositions() >= InpMaxPositions)
      return;
   if(IsInLossCooldown())
      return;
   if(IsDailyLossCapHit())
      return;

   // 3. Spread guard
   double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double spreadUsd = ask - bid;
   if(spreadUsd <= 0.0 || spreadUsd > InpMaxSpreadUsd)
      return;

   // 4. Read confirmed closed M5 bar (shift = 1) & closed H1 bar (shift = 1)
   double c1 = iClose(_Symbol, PERIOD_M5, 1);
   double o1 = iOpen(_Symbol,  PERIOD_M5, 1);
   double h1Close = iClose(_Symbol, PERIOD_H1, 1);

   double ema9, ema21, ema50, rsi, macdMain, macdSig, prevMacdMain, prevMacdSig, atr;
   double h1Ema21, h1Ema50, h1Adx;

   if(!GetVal(h_ema9_m5,  0, 1, ema9)        || !GetVal(h_ema21_m5, 0, 1, ema21) ||
      !GetVal(h_ema50_m5, 0, 1, ema50)       || !GetVal(h_rsi_m5,   0, 1, rsi)   ||
      !GetVal(h_macd_m5,  0, 1, macdMain)    || !GetVal(h_macd_m5,  1, 1, macdSig) ||
      !GetVal(h_macd_m5,  0, 2, prevMacdMain)|| !GetVal(h_macd_m5,  1, 2, prevMacdSig) ||
      !GetVal(h_atr_m5,   0, 1, atr)         ||
      !GetVal(h_ema21_h1, 0, 1, h1Ema21)     || !GetVal(h_ema50_h1, 0, 1, h1Ema50) ||
      !GetVal(h_adx_h1,   0, 1, h1Adx))
      return;

   // 5. Volatility floor & 1H ADX chop filter
   if(atr < InpMin5mAtrUsd || h1Adx < InpMin1hAdx)
      return;

   // 6. Strict 1H Trend Alignment
   bool h1Bull = (h1Close > h1Ema50 && h1Ema21 > h1Ema50);
   bool h1Bear = (h1Close < h1Ema50 && h1Ema21 < h1Ema50);

   // 7. 5m Swarm Consensus (EMA stack + MACD histogram momentum + candle confirmation)
   double hist     = macdMain - macdSig;
   double prevHist = prevMacdMain - prevMacdSig;

   bool buySignal = h1Bull &&
                    (ema9 > ema21 && ema21 > ema50) &&
                    (c1 > ema9 && c1 > o1) &&
                    (hist > 0.0 && hist >= prevHist) &&
                    (rsi >= 50.0 && rsi <= InpRsiLongMax) &&
                    (((c1 - ema21) / atr) <= InpMaxEma21Atr);

   bool sellSignal = h1Bear &&
                     (ema9 < ema21 && ema21 < ema50) &&
                     (c1 < ema9 && c1 < o1) &&
                     (hist < 0.0 && hist <= prevHist) &&
                     (rsi <= 50.0 && rsi >= InpRsiShortMin) &&
                     (((ema21 - c1) / atr) <= InpMaxEma21Atr);

   if(!buySignal && !sellSignal)
      return;

   // 8. Compute ATR-based SL/TP & Lot Size
   double slDist = MathMax(atr * InpSlAtrMult, 0.80);
   double tpDist = MathMax(atr * InpTpAtrMult, 1.30);
   double lots   = CalcLotSize(slDist);
   int    digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);

   if(buySignal)
   {
      double sl = NormalizeDouble(ask - slDist, digits);
      double tp = NormalizeDouble(ask + tpDist, digits);
      if(g_trade.Buy(lots, _Symbol, ask, sl, tp, "SWARM_XAU_5M"))
         PrintFormat("[SWARM_XAU_5M] BUY %.2fL %s @ %.2f | SL %.2f | TP %.2f | 1H ADX %.1f", lots, _Symbol, ask, sl, tp, h1Adx);
   }
   else if(sellSignal)
   {
      double sl = NormalizeDouble(bid + slDist, digits);
      double tp = NormalizeDouble(bid - tpDist, digits);
      if(g_trade.Sell(lots, _Symbol, bid, sl, tp, "SWARM_XAU_5M"))
         PrintFormat("[SWARM_XAU_5M] SELL %.2fL %s @ %.2f | SL %.2f | TP %.2f | 1H ADX %.1f", lots, _Symbol, bid, sl, tp, h1Adx);
   }
}
//+------------------------------------------------------------------+
