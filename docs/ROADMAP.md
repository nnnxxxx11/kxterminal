# Roadmap

## Current status

_Update this section at the end of every work session._

- **Last done (2026-12-01):** Milestone 2 core. Custom canvas candlestick chart (`src/chart/`):
  pan, zoom around cursor, crosshair with price/time labels, OHLCV legend, price and time axes,
  live last-price line, volume pane, timeframe switcher (1s to 1w, remembered locally), and
  automatic loading of older history when scrolling back (`load_older_candles` command).
  Before that: Milestone 1 data engine with live Binance feed.
- **Next step:** Milestone 1 local storage (pick an embedded DB, record in DECISIONS.md), or
  Milestone 2 split layouts. Ask the owner which comes first.
- **Gotchas:**
  - Live network tests are `#[ignore]`d: run `cargo test --manifest-path src-tauri/Cargo.toml -- --ignored binance_live`.
  - Candle series are only built for symbol/timeframe pairs the UI has requested via `get_candles`.
  - Streamed symbols are the hardcoded `DEFAULT_CRYPTO` list in `src-tauri/src/lib.rs` for now.
  - The `tauri dev` build is not a registered macOS app, so desktop screenshot tools can't see its window.
    `npm run dev` in a browser shows the UI with synthetic demo candles (`src/chart/demo.ts`) instead.

## Milestone 0: Foundation ✅

- [x] Tauri 2 + React + TypeScript scaffold
- [x] Terminal shell layout (top bar, watchlist, chart area, status bar)
- [x] Handoff docs (AGENTS.md, ROADMAP, DECISIONS)
- [x] GitHub repo
- [ ] CI: build + clippy + tests on push (GitHub Actions)

## Milestone 1: Data engine (crypto first)

- [x] Common data model in Rust: `SymbolId`, `Trade`, `Candle`, `Ticker`, `Timeframe`, `FeedEvent`
- [x] Binance WebSocket provider: live trades + 24h tickers, auto-reconnect with backoff
- [x] Stream live data from Rust to the UI via Tauri events (tickers, batched candle updates every 100ms)
- [x] Candle aggregation from trades for any timeframe (1s to 1w; monthly not yet)
- [x] Historical backfill from Binance REST (latest 1000 candles)
- [x] Live prices + 24h change in the watchlist
- [x] Backfill more than 1000 candles (paginate, via `load_older_candles`)
- [ ] Local storage of candles/ticks (embedded DB; see DECISIONS.md once chosen)
- [ ] Add Bybit, Coinbase, Kraken providers

## Milestone 2: Chart engine

- [x] Candlestick chart with pan / zoom / crosshair (draws only visible bars)
- [x] Price and time axes, live last-price line, OHLCV legend
- [x] Timeframe switcher
- [x] Volume pane
- [x] Load older history when scrolling back
- [x] Vertical price zoom (drag price axis; double-click resets)
- [ ] Keyboard shortcuts for chart (arrows pan, +/- zoom, Home = latest)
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
