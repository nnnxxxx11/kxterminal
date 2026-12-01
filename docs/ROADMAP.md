# Roadmap

## Current status

_Update this section at the end of every work session._

- **Last done (2026-12-01):** Project scaffolded: Tauri 2 + React + TypeScript app with a dark terminal
  layout (top bar, watchlist sidebar with placeholder symbols, chart area placeholder, status bar).
  Docs and agent handoff rules added.
  Restyled to a monochrome (black/white) look.
- **Next step:** Milestone 1, first item: define the common market-data model in Rust.
- **Gotchas:** none yet.

## Milestone 0: Foundation ✅

- [x] Tauri 2 + React + TypeScript scaffold
- [x] Terminal shell layout (top bar, watchlist, chart area, status bar)
- [x] Handoff docs (AGENTS.md, ROADMAP, DECISIONS)
- [x] GitHub repo
- [ ] CI: build + clippy + tests on push (GitHub Actions)

## Milestone 1: Data engine (crypto first)

- [ ] Common data model in Rust: `Symbol`, `Tick`/`Trade`, `Candle`, `Timeframe`, `Provider` trait
- [ ] Binance WebSocket provider: live trades + klines for a symbol
- [ ] Stream live data from Rust to the UI via Tauri events
- [ ] Candle aggregation from trades for any timeframe (1s to 1M)
- [ ] Historical backfill from Binance REST
- [ ] Local storage of candles/ticks (embedded DB; see DECISIONS.md once chosen)
- [ ] Add Bybit, Coinbase, Kraken providers

## Milestone 2: Chart engine

- [ ] Candlestick chart with pan / zoom / crosshair, smooth with 100k+ bars
- [ ] Price and time axes, live last-price line
- [ ] Timeframe switcher
- [ ] Volume pane
- [ ] Multiple chart panes / split layouts

## Milestone 3: Forex, metals, oil

- [ ] OANDA v20 provider (practice account token via `.env`): streaming prices + candles
- [ ] Dukascopy historical tick import
- [ ] Session markers (Asia / London / New York), market-closed handling for weekends

## Milestone 4: Workspace (all free, all unlimited)

- [ ] Watchlists: unlimited lists and symbols, live price / change / custom columns, saved locally
- [ ] Drawings: trendline, horizontal line, ray, rectangle, fib retracement, text; saved per symbol
- [ ] Indicators: SMA, EMA, VWAP, RSI, MACD, Bollinger, ATR; unlimited per chart
- [ ] Layouts / workspaces saved and restored, multi-window support
- [ ] Command palette + keyboard shortcuts

## Later

- Alerts (price, indicator, drawing-cross) with desktop notifications
- Custom indicators and strategies in a real scripting language
- Bar replay and tick-accurate backtesting on local data
- Order flow on crypto: footprint, volume profile, order book heatmap, time & sales
- AI query layer over local data ("show every time X happened")
- Stocks and futures via user-supplied data feeds
