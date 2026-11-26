# SWARM//SCALP 15M — Autonomous Multi-Agent Crypto Scalping Terminal

An institutional-grade, mobile- and desktop-ready **15-minute (`15m`) timeframe crypto scalping terminal** powered by a 5-agent quantitative swarm, live Binance 15m market streams (`data-api.binance.vision` & `wss://data-stream.binance.vision`), dynamic ATR Take-Profit (`TP`) and Stop-Loss (`SL`) exit geometry, an editable **`100.00 USDT`** default capital pool (`25%` / `$25 USDT` per-trade smart sizing), and a multi-provider Frontier AI Router (OpenAI, Gemini, Anthropic, DeepSeek).

## Key Features

- **5-Agent 15m Quantitative Swarm (`js/swarm-engine.js`)**:
  - **`SCANNER-01` (Opportunity Hunter)**: Screens and ranks 8 liquid pairs (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `DOGEUSDT`, `ADAUSDT`, `AVAXUSDT`) on the 15m timeframe by Relative Volume (`RVOL`), `ATR%` sweet-spot, and structure proximity.
  - **`TECH-02` (15m Price Action & Trend)**: Evaluates `EMA 9 / 21 / 50` alignment, intraday `VWAP` reclaim/rejection, `Bollinger Band (20, 2)` squeezes, and `EMA 21` trend-pullback entries while penalizing overextended breakout chasing.
  - **`FLOW-03` (Momentum & Order-Flow)**: Analyzes 15m `RSI(14)`, `MACD(12, 26, 9)` histogram acceleration, and intrabar buyer/seller aggression.
  - **`RISK-04` (Position Sizing & TP/SL Architect)**: Computes position size from your editable **`100.00 USDT`** capital pool (default `25%` / `$25.00 USDT` margin per trade at `5x` leverage), backtest-calibrated **`TP: 2.6x ATR`** and **`SL: 1.4x ATR`** (`1:1.86 R:R`), isolated liquidation price, and `R:R >= 1.35` veto protection.
  - **`EXEC-05` (Swarm Consensus & Frontier AI Router)**: Combines agent votes into a weighted consensus score (`-100` Short to `+100` Long) and supports optional live API key synthesis with automatic multi-model fallback cascades across **OpenAI (`gpt-4o`, `gpt-4o-mini`, `o3-mini`)**, **Google Gemini (`gemini-2.5-flash`, `gemini-2.5-pro`)**, **Anthropic (`claude-3-5-sonnet`, `claude-3-7-sonnet`)**, and **DeepSeek (`deepseek-chat`, `deepseek-reasoner`)**.
- **Interactive High-DPI 15m Candlestick Chart (`js/chart-renderer.js`)**:
  - Touch and mouse draggable **`TP`** and **`SL`** lines directly on the 15m chart canvas, two-finger pinch-to-zoom, pan, crosshair HUD, and toggleable `EMA 9/21/50`, `VWAP`, and `Bollinger Bands`.
- **Mobile & Desktop Institutional UI/UX (`index.html`, `css/styles.css`)**:
  - Responsive 3-column desktop terminal that adapts on mobile into a full-viewport (`100dvh`) 4-tab trading app (`15m Chart`, `Trade & TP/SL`, `Swarm & Pairs`, `Positions`) with a sticky 1-tap `LONG` / `SHORT` quick-trade dock and responsive position/history cards showing Entry and Exit timestamps.

## Running Locally

Serve the directory with any static HTTP server:

```bash
python3 -m http.server 8090
```

Then open `http://localhost:8090` in your desktop or mobile browser.
