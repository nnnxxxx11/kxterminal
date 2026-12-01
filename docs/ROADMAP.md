# Roadmap

## Current status

_Update this section at the end of every work session._

- **Last review (2026-12-01):** Project orientation; no application code changed. Build, UI tests
  (53 passed), `cargo check`, warning-free Clippy, and Rust tests (38 passed, 6 live-network tests
  ignored) all passed. Browser demo chart and settings dialog rendered with no captured console
  warnings/errors. Live feeds and trading were not exercised. Account polling documentation corrected.
- **Last implementation (2026-12-01):** Owner's TradingView appearance imported as the default preset
  (`MY_TRADINGVIEW`, style version 2). Chart settings dialog (⚙ in the top bar, `src/settings/ChartSettings.tsx`):
  candle body/border/wick colours with toggles, body width, background, grid (H/V, colour, opacity),
  volume (on/off, opacity), last price line, crosshair colour, presets (TradingView, Classic, Soft,
  Mono, Hollow), reset. Applied live, saved to `<app data>/settings.json` (`load_settings` /
  `save_settings`). Candle colours optionally drive `--up`/`--down` app-wide. Style model in
  `src/chart/style.ts`. Before that: redesign (Inter, floating panels), TradingView-like candles.
- **Codex session (2026-12-01, ran out of budget mid-task), committed by Claude:** CI workflow
  (`.github/workflows/ci.yml`, macOS, the five checks on every push/PR; action SHAs verified against
  their release tags). Fixed review follow-ups 1 and 2: the chart starts from a live candle when there
  is no history, and `take_dirty()` now sends every changed candle (late corrections, inserted past
  bars), bounded to retained candles. Tests added for both.
- **Work in progress (uncommitted, not compiled):** `src-tauri/src/market/storage.rs`, a SQLite candle
  store (`rusqlite`). Not declared in `market/mod.rs`, `rusqlite` not in Cargo.toml, not wired into
  `get_candles` / live updates yet.
- **Next step:** finish local candle storage from that WIP, or indicators. Decide follow-up 3 with the owner.
- **Review follow-ups (static findings; no provider reproduction or fixes yet):**
  - ~~`ChartEngine.update()` ignores live candles when history is empty~~ fixed.
  - ~~`Engine.take_dirty()` emits only the newest candle per series~~ fixed.
  - `IG_ALLOW_LIVE_TRADING` guards new orders only. Amend/close/cancel methods have no equivalent
    guard; clarify the intended scope before changing existing-position management behavior.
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
- [x] CI: build + clippy + tests on push (GitHub Actions)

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
- [x] Verify a real demo order end to end (owner)
- [x] Account panel: positions, orders, history, activity; close / cancel
- [x] Show open positions and orders on the chart; drag stop/target/order level to modify them
- [x] Live P&L for open positions (panel)
- [ ] Indicators: SMA, EMA, VWAP, RSI, MACD, Bollinger, ATR; unlimited per chart
- [ ] Layouts / workspaces saved and restored, multi-window support
- [ ] Command palette + keyboard shortcuts

## Milestone 5: Settings

- [x] Chart settings: candle colours, borders, wicks, body width, background, grid, volume, crosshair
- [ ] Settings for drawings (default colours, line widths), price scale (log/percent), time zone
- [ ] Workspace layouts saved and restored

## Later

- Alerts (price, indicator, drawing-cross) with desktop notifications
- Custom indicators and strategies in a real scripting language
- Bar replay and tick-accurate backtesting on local data
- Order flow on crypto: footprint, volume profile, order book heatmap, time & sales
- AI query layer over local data ("show every time X happened")
- Stocks and futures via user-supplied data feeds
