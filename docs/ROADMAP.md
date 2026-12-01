# Roadmap

## Current status

_Update this section at the end of every work session._

- **Last done (2026-12-01):** Milestone 1 first half. Rust data engine with a common market model
  (`src-tauri/src/market/`), candle builder from trades (any timeframe, merges with exchange history),
  Binance provider (`src-tauri/src/providers/binance.rs`: live trades + 24h tickers over WebSocket with
  auto-reconnect, candle history over REST). UI watchlist shows live BTC/ETH/SOL prices and 24h change;
  the chart area shows the live price and the 1m candle count for the active symbol.
- **Next step:** local storage of candles (pick an embedded DB, record it in DECISIONS.md), then more
  exchanges. The chart engine (Milestone 2) can already use `get_candles` + the `market:candles` event.
- **Gotchas:**
  - Live network tests are `#[ignore]`d: run `cargo test --manifest-path src-tauri/Cargo.toml -- --ignored binance_live`.
  - Candle series are only built for symbol/timeframe pairs the UI has requested via `get_candles`.
  - Streamed symbols are the hardcoded `DEFAULT_CRYPTO` list in `src-tauri/src/lib.rs` for now.
  - The `tauri dev` build is not a registered macOS app, so desktop screenshot tools can't see its window.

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
- [ ] Backfill more than 1000 candles (paginate)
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
