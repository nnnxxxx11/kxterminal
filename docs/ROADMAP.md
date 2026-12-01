# Roadmap

## Current status

_Update this section at the end of every work session._

- **Last done (2026-12-01):** IG provider for forex, metals and oil (`src-tauri/src/providers/ig/`):
  REST login (with account switch), market lookup by search, mid-price history, and live
  bid/offer streaming over Lightstreamer (own minimal TLCP client). Watchlist now comes from the
  backend (`instruments` command); IG symbols appear once their epics are resolved. Status bar
  shows each feed and the IG weekly history allowance.
  **Not yet verified against IG**: waiting for the owner's IG demo API key in `.env`.
  Before that: Milestone 2 chart engine, Milestone 1 Binance data engine.
- **Next step:** owner fills `IG_API_KEY`, `IG_USERNAME`, `IG_PASSWORD` in `.env`, then run
  `cargo test --manifest-path src-tauri/Cargo.toml -- --ignored ig_live --nocapture` and fix whatever
  the real API disagrees with (epic picks in `pick_market`, field names, TLCP version).
  Then local storage (important now: IG history is rationed to ~10k points/week).
- **Gotchas:**
  - Live network tests are `#[ignore]`d: `cargo test --manifest-path src-tauri/Cargo.toml -- --ignored binance_live`
    (Binance) and `... -- --ignored ig_live --nocapture` (IG, needs `.env`).
  - IG locks accounts after repeated failed logins: the IG feed stops on any `error.security.*`
    login error instead of retrying. Don't change that.
  - IG docs site (labs.ig.com) returned HTTP 500 on 2026-12-01; the IG REST details are from memory
    of the public API and must be confirmed by the live test. The TLCP details are from the
    Lightstreamer TLCP 2.2.0 spec PDF.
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

## Milestone 3: Forex, metals, oil (IG)

- [x] IG provider (replaces the OANDA plan): login via `.env`, epic lookup, mid-price history,
      Lightstreamer streaming of bid/offer ticks → candles for any timeframe
- [ ] Verify IG provider against the owner's demo account (live test)
- [ ] Show market open/closed state from IG `MARKET_STATE`
- [ ] Dukascopy historical tick import (free deep history, saves IG allowance)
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
