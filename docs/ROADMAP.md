# Roadmap

## Current status

_Update this section at the end of every work session._

- **Last done (2026-12-01):** Order placement on IG from the Long/Short position tool. Selecting a
  position shows a bar with "Place order…", which opens a TradingView-style ticket (`src/trading/`):
  Buy/Sell, Market/Limit/Stop (auto-picked from entry vs. current price), units or risk % / money,
  TP/SL prefilled with pips and account-currency amounts, validation against IG dealing rules.
  Rust: `ig_dealing_info`, `ig_place_order` (POST /positions/otc or /workingorders/otc, then
  /confirms). Dealing info verified read-only against the demo account.
  First demo attempts (owner, EUR/USD) were rejected: "Insufficient funds" (3.68 contracts from a
  2.7-pip stop ≈ €12k margin vs €9.1k) and "Order level too close to market level". The ticket now
  estimates margin (IG `marginFactor`), caps risk-based size at affordable margin, blocks pending
  entries within the minimum distance of the price, and shows rejection reasons in plain words.
  `GET /history/activity` (v3) shows rejected deals with IG's description.
- **Next step:** owner places a demo order and reports the result. Then: show open positions and
  working orders on the chart (and close/cancel them), then indicators and local storage.
- **Gotchas:**
  - Live network tests are `#[ignore]`d: `cargo test --manifest-path src-tauri/Cargo.toml -- --ignored binance_live`
    (Binance) and `... -- --ignored ig_live --nocapture` (IG, needs `.env`).
  - IG locks accounts after repeated failed logins: the IG feed stops on any `error.security.*`
    login error instead of retrying. Don't change that.
  - Agents must never send orders themselves (not even demo); only the owner presses the ticket's
    confirm button. Live accounts additionally need `IG_ALLOW_LIVE_TRADING=true` in `.env`.
  - IG non-trading REST requests are rate-limited per minute (`error.public-api.exceeded-*`). Every
    `tauri dev` restart logs in and runs 7 searches + 1 details call, so many quick restarts can hit it;
    the feed then waits 60s and retries.
  - IG streaming: `MARKET:{epic}` → REQERR 21 "Invalid group" on this account; `CHART:{epic}:TICK`
    and `CHART:{epic}:1MINUTE`/`HOUR` work.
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
- [x] Verify IG provider against the owner's demo account (live test)
- [ ] Show market open/closed state from IG `MARKET_STATE`
- [ ] Dukascopy historical tick import (free deep history, saves IG allowance)
- [ ] Session markers (Asia / London / New York), market-closed handling for weekends

## Milestone 4: Workspace (all free, all unlimited)

- [ ] Watchlists: unlimited lists and symbols, live price / change / custom columns, saved locally
- [x] Drawings: trendline, horizontal/vertical line, ray, rectangle, fib retracement, text; saved per symbol
- [x] Long/Short position tool: entry, target, stop, R:R, distances and %
- [ ] Drawing extras: undo/redo, colors/line styles, extend lines, lock, hide all, alerts on lines
- [x] Order ticket from the position tool (IG): market/limit/stop, risk-based size, TP/SL
- [ ] Verify a real demo order end to end (owner)
- [ ] Show open IG positions and working orders on the chart; close / cancel / modify them
- [ ] Live P&L on the chart for open positions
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
