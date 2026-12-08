# Decision log

Short entries, newest at the bottom. Record the decision, the reason, and what was rejected.

## 2026-12-01: Product principles

- Far better than TradingView, not a clone. Drawings, indicators, watchlists, layouts: free and unlimited.
- Local-first: user data and market history stored on the user's machine.

## 2026-12-01: Initial markets

- Crypto, forex, metals (gold, silver), oil. Stocks and futures later.
- Crypto data: free public exchange WebSockets (Binance first).
- FX / metals / oil: OANDA v20 (free practice account) for live prices; Dukascopy for free tick history.
  These have no central exchange, so prices are broker quotes and volume is tick volume only.
  OANDA does not offer every instrument in every country (e.g. oil CFDs for US residents).
  Providers must stay pluggable so another source can be added.

## 2026-12-01: Desktop stack: Tauri 2 + Rust + React/TypeScript

- Desktop app for speed, local storage and multi-monitor use.
- Tauri over Electron: much smaller and lighter, and Rust is the right place for the data engine.
- React + TypeScript for the UI: fastest to build panels, and well-known to every coding agent.
- Charts: to be decided in Milestone 2 (custom Canvas/WebGL renderer vs. an existing library).

## 2026-12-01: Visual style: monochrome

- UI is black, white and grays only. White is the accent. No colored accents, gradients or glows.
- Green/red are reserved for price direction (up/down) and nothing else.
- Rejected: blue-gray theme, violet accent theme (owner disliked both).
- All colors live as CSS variables at the top of `src/App.css`.

## 2026-12-01: Data engine design (Milestone 1)

- Providers send `FeedEvent`s over a channel; the `Engine` holds all live state. UI only sees the common
  model, never exchange payloads. New exchanges = new module in `src-tauri/src/providers/`.
- Prices are `f64` for now. Fine for display and indicators; revisit (fixed-point/decimal) before any
  order entry or P&L math.
- Candle series are built lazily: only symbol/timeframe pairs that were requested. Exchange history is
  authoritative except for the newest candle, where live trades may be fresher.
- The UI gets candle updates batched every 100ms, not every trade (BTC can do hundreds per second).
- TLS via the OS (`native-tls`) for both WebSocket and HTTP, avoiding two competing rustls crypto backends.
- Binance spot (`api.binance.com`) is reachable from the owner's network. It is blocked in some regions
  (e.g. the US); Binance.US or Bybit would be the fallback.

## 2026-12-01: Chart engine: custom Canvas 2D renderer

- Own renderer in `src/chart/engine.ts`, no charting library. Full control over look (monochrome),
  interactions and performance, and no dependency on TradingView's open-source library.
- Canvas 2D, drawing only visible bars each frame via requestAnimationFrame. Fast enough for now;
  move to WebGL only if profiling shows a need (e.g. many panes or order-book heatmaps).
- The engine is imperative and framework-free; `ChartView.tsx` just feeds it data. Colors come from
  the CSS variables in `src/App.css`.
- Axis math lives in `src/chart/scale.ts` (pure, unit-tested with vitest).
- Interaction model: wheel / pinch zooms around the cursor, sideways swipe or drag pans,
  drag on the price axis scales vertically, double-click resets.

## 2026-12-01: IG for forex, metals and oil (replaces OANDA)

- Owner chose IG (has an IG demo CFD account). One API covers FX, spot gold/silver and WTI/Brent.
- Credentials in `.env` (git-ignored): `IG_API_KEY`, `IG_USERNAME`, `IG_PASSWORD`, `IG_ENV`, `IG_ACCOUNT_ID`.
  Loaded from the project root in dev, or the app config folder in an installed build.
- Prices are mid ((bid+ask)/2), like IG's own charts. Volume is tick count (no central FX volume).
- Live candles are built from the `CHART:{epic}:TICK` stream by the same candle builder as crypto,
  so every timeframe works live. Watchlist tickers come from `MARKET:{epic}`.
- Epics are looked up by search at startup (`pick_market` prefers undated/spot CFDs) because they
  differ by country and account.
- Own minimal Lightstreamer TLCP client instead of a third-party crate: the protocol subset we need
  is small, and it keeps dependencies down.
- IG rations history (~10k points/week): pages of 300 candles, allowance shown in the status bar.
  Local storage is the real fix.

## 2026-12-01: IG price units and watchlist source (verified live)

- IG quotes some markets in "points": if `snapshot.scalingFactor` is 1, real price = quote × pip size
  from `instrument.onePipMeans` (×0.01 when it says cents). EUR/USD 10918.3 → 1.09183, WTI 8315.2 →
  83.152. Brent's pip text is just "1", so oil specs carry a `cents` hint. Markets with a larger scaling
  factor (GBP/USD, USD/JPY, silver) are already real prices. All prices in the app are real prices.
- Watchlist tickers: last = tick mid; open/high/low from `GET /markets?epics=` (v2), refreshed every
  5 minutes. `MARKET:` stream items are rejected on this account.
- Display precision follows quoting conventions: ≥1000 → 2 dp, ≥10 → 3, ≥1 → 5 (FX majors).

## 2026-12-01: Drawings

- Anchored in data space (time ms, price), not bar index, so they survive timeframe changes and
  history loading. The engine maps time → x through the data (and extrapolates by timeframe into
  the empty future area).
- One file per instrument (`<app data>/drawings/<exchange>_<symbol>.json`), not per timeframe,
  like most charting tools. Saved 300ms after the last edit, written via temp file + rename.
- Drawing lines are monochrome (white/gray); only the position tool uses up/down colors for its
  target/stop zones (allowed: green/red mean price direction).
- Position tool default: stop 6% of the visible price range away, target at 2R, 30 bars wide.

## 2026-12-01: Placing orders on IG

- Orders start from a Long/Short position drawing and go through a confirm ticket modelled on
  TradingView's order panel. Nothing is ever sent without pressing the ticket's button.
- Order type like TradingView: entry better than market → Limit, worse → Stop, at market → Market.
- Market orders: `POST /positions/otc` (v2) with absolute `stopLevel`/`limitLevel`.
  Pending orders: `POST /workingorders/otc` (v2), GOOD_TILL_CANCELLED, stop/limit as distances in pips.
  Then `GET /confirms/{dealReference}` for ACCEPTED/REJECTED + reason.
- Prices are converted back from real prices to IG quote units with the same per-epic multiplier.
- Size from risk: risk money / (stop pips × pip value × instrument→account FX rate), rounded down
  to 0.01 and never below IG's minimum deal size.
- Safety: live accounts refuse orders unless `IG_ALLOW_LIVE_TRADING=true`; the ticket shows a
  DEMO/LIVE badge with the account id.

## 2026-12-01: Account panel

- Data from IG REST: `/accounts`, `/positions` (v2), `/workingorders` (v2), `/history/transactions`
  (v2, closed trades), `/history/activity` (v3, everything incl. rejections).
- Polling clarification (2026-12-01 review): `useAccount` polls the account snapshot every 10s
  whenever IG is ready, including while the panel is hidden, because chart trade overlays share it.
  History loads on demand and refreshes after account changes once requested. This supersedes the
  earlier description of polling only while the panel is open; IG still rate-limits REST per minute.
- Live P&L between polls: IG's close price (bid for longs, offer for shorts) from the last snapshot,
  shifted by the live mid move; × size × pip value / pip size × FX to account currency.
- Close = `POST /positions/otc` with `_method: DELETE` (v1, opposite direction, full size, MARKET).
  Cancel = `POST /workingorders/otc/{dealId}` with `_method: DELETE` (v2). Both then `/confirms`.
- Two-click confirm on Close/Cancel instead of `window.confirm` (unreliable in the macOS webview).
- Transaction names look like "EUR/USD converted at 0.92…"; the suffix is stripped to map to epics.

## 2026-12-01: Trades on the chart

- Lines like a broker panel in TradingView: solid entry line with a P&L label, dashed SL (down
  colour) and TP (up colour) with the money at each level, price tags on the axis.
- Dragging never changes anything by itself: dropping shows "Move … from X to Y?" with Confirm.
  IG replaces both stop and limit on an amend, so the untouched one is sent with its current value.
- Order amends send stop/limit as pip distances from the (possibly new) order level.

## 2026-12-01: Visual design refresh

- Typeface: Inter (variable, bundled via `@fontsource-variable/inter`, no network). Chosen by the
  owner over Geist, SF Pro and Manrope; the monospace font was disliked. Numbers use tabular figures
  so prices line up; the chart canvas uses the same font (`--font`).
- Layout: floating rounded panels (12px radius) on a near-black background with 8px gaps; more
  spacing (36px watchlist rows, 52px top bar); segmented controls for timeframes/tabs.
- Drawing toolbar is a floating vertical pill; the active tool is inverted (white on black).
- Still monochrome; green/red only for price direction.

## 2026-12-01: Candles like TradingView

- Owner found the first candles "too sharp" and asked for TradingView's look.
- Colours: TradingView defaults `#089981` (up) / `#f23645` (down), used app-wide via `--up`/`--down`
  (replacing mint `#2ee6a6` / pink `#ff4d6d`).
- Drawn in device pixels: 1-physical-pixel wicks centred in bodies 80% of bar spacing; default bar
  spacing 7px; volume bars in the same colours at 45% opacity.

## 2026-12-01: Chart settings

- One settings file `<app data>/settings.json` (JSON object; key `chartStyle` for now) so more
  settings can be added without new commands. Values are validated/clamped on load (`normalizeStyle`).
- Applied live while editing (no OK/Cancel); saved 400ms after the last change.
- "Hollow" candles = up body colour equal to the background; labels/volume then use the border colour.

## 2026-12-01: Owner's TradingView settings imported

- TradingView keeps chart settings in its cloud; nothing importable is stored on the Mac (checked
  its local storage read-only). The owner sent screenshots of TradingView's Settings → Symbol and
  Canvas tabs; colours were read from raw pixels (they match TradingView palette colours exactly).
- Preset "My TradingView" (`MY_TRADINGVIEW` in `src/chart/style.ts`) is the default: grey candles
  #B2B5BE / #434651 coloured by previous close, background #888177, no grid, crosshair #9C9C9C,
  scale text #B8B8B8 12px, margins top 10% / bottom 8% / right 10 bars.
  `chartStyleVersion: 2` in settings.json applies it once over older saved styles.
- New settings: colour by previous close, scale text colour/size, margins (top, bottom, right bars).
- Trading overlays keep green/red unless "use candle colours" is on (grey would hide gains vs losses).
- Label text on coloured boxes is black or white by contrast (`textOn`).

## 2026-12-01: Local candle storage (SQLite)

- `rusqlite` with the bundled SQLite (no system dependency), WAL mode, one file
  `<app data>/candles.sqlite3`. Store module written by Codex, finished and wired in by Claude.
- Rows carry `confirmed`: only bars a provider returned after they closed count as trusted history;
  live-built bars are stored unconfirmed until history overwrites them.
- `coverage(start, end)` ranges record what a provider delivered in full; scroll-back reads stored
  candles inside a covered range even across closures, and asks the provider only beyond it.
  Without coverage, the store falls back to returning only a gap-free run (Codex's original rule).
- Refresh on open: Binance (free) always fetches its latest page; IG (rationed) fetches only bars
  since the last stored candle unless the gap exceeds a page. A hole between old stored data and a
  fresh latest page is possible after a long absence and is not back-filled yet.
- If the database can't be opened the app keeps working without stored history.

## 2026-12-01: Editable watchlist

- The backend owns the watchlist (`watchlist.json`) and pushes symbol lists to the feeds through
  `tokio::sync::watch` channels; the UI sends the whole list with `set_watchlist`.
- Instruments are identified by `exchange:symbol` in the UI (labels can repeat across providers).
- New IG markets get `market_refs` (price units) before the list is applied, so charts load in real prices.
- IG search picks: undated/spot first, streaming, name match, CFD epics; ties keep IG's own order
  (its first hit is the main contract); weekend markets are ranked down.
- TradingView import never adds anything by itself: it returns a preview; the user chooses.

## 2026-12-01: Indicators

- Computed in the UI (TypeScript) from the chart's candles, cached per data version; cheap enough for
  live updates. Results align with candle indices (`null` until enough history).
- Conventions follow TradingView: EMA seeded with the SMA, Wilder smoothing for RSI/ATR, population
  standard deviation for Bollinger, VWAP of typical price reset each UTC day.
- One global indicator list (like TradingView's default layout), not per symbol; per-chart sets can
  come later.
- Pane layout: price, volume, then indicator panes (each 20% of the height, min 56px, all panes
  together at most 45%).
- Default line colours are monochrome (owner's rule); MACD histogram uses up/down colours.

## 2026-12-01: Account updates over the IG stream

- `ACCOUNT:` and `TRADE:` items work on this account (unlike `MARKET:`). Trade events are used as a
  trigger to re-read positions/orders over REST (simple, always consistent) rather than patching
  state from OPU/WOU payloads. Balances from `ACCOUNT:` are applied directly.
- Notifications only for position/order changes and rejected deals (accepted confirms would duplicate).

## 2026-12-01: Capital.com provider

- Owner trades on Capital.com (seen via TradingView); added as a third provider. Phase 1: data;
  phase 2: trading. Demo account first; live orders will need `CAPITAL_ALLOW_LIVE_TRADING=true`.
- API details from https://open-api.capital.com/ (read 2026-12-01). Similar to IG, but: sessions
  expire 10 min after last use; quotes stream as JSON over a plain WebSocket (no Lightstreamer);
  history allows 1000 points per request with no weekly allowance (treated as "free" for storage
  refresh); max 40 streamed instruments.
- Capital.com prices are assumed to be real prices (docs show decimals); to be confirmed live.

## 2026-12-01: Trading across brokers

- One set of trading types and commands for all brokers; each broker module maps its API onto them.
- Capital.com sizes are units of the instrument (P&L = price change × size × lotSize), so
  `pip_value = pip_size × lotSize` per unit; pip size from `decimalPlacesFactor` (EUR/USD 0.0001).
- `DealingInfo.size_step` added: IG 0.01; Capital.com `minSizeIncrement`. The ticket rounds to it.
- Capital.com has no account stream: its account panel polls every 10s; IG keeps stream-driven updates.
- Live Capital.com orders are refused unless `CAPITAL_ALLOW_LIVE_TRADING=true`.

## 2026-12-01: Drawing tool registry

- Each drawing tool is one `TOOLS` entry (kind, label, group, how it is placed: N clicks, "multi"
  click-by-click, or "free" brush) plus a `shapes()` case that turns its points into screen
  primitives (lines, fills, text, labels). Rendering and hit testing both read those primitives, so a
  new tool needs no hit-test code of its own.
- Drawings keep their stored shape `{id, kind, pts, text}`; old saved drawings load unchanged.
- Curves and circles are sampled polylines (no `arc` calls), which keeps hit testing generic.
- Regression, anchored VWAP and volume profile read candles through `View.bars(from, to)`; the
  volume profile spreads each bar's volume evenly over its high-low rows (no tick data needed).
- Drawings stay monochrome; green/red only where they mean price direction (positions, price
  ranges, arrow marks).


## 2026-12-01: Drawing magnet discoverability

- Reuse the existing nearest-OHLC snapping (30 CSS pixels) rather than introduce a second snap mode.
  The toolbar shows On/Off, M toggles it, and localStorage remembers the preference across restarts.
- A monochrome square identifies the snapped anchor during placement or handle/move edits.
  Freehand strokes remain free; broker trade-line drags keep their existing behavior.


## 2026-12-01: Shift straight-line constraints

- Shift projects supported line endpoints onto the nearest horizontal, vertical, or 45° direction
  in screen pixels, storing the resulting time/price anchor normally. Screen space keeps the
  gesture predictable across instruments with different price scales; diagonal appearance changes
  when the chart is later rescaled.
- Applies to line tools, arrows and polyline/path segments during placement and endpoint edits.
  Polyline edits constrain relative to the preceding anchor (first endpoint uses the next anchor).
  Shift constraints take precedence over the magnet so OHLC snapping cannot bend a straight line.
- Freehand tools, shape tools, whole-drawing moves and broker trade-line drags retain their behavior.


## 2026-12-01: Per-drawing options and history

- Extend saved drawing JSON with optional `style`, `name`, `locked`, and `hidden` properties; existing
  records need no migration. Style values are validated/clamped on load and edit in `drawingStyle.ts`.
- Apply styles to shared screen primitives before both rendering and hit testing, so thick/extended
  lines and resized text stay selectable. Price-direction fills keep green/red; other colour choices
  use the monochrome palette. Text annotations also work on non-text drawings.
- Lock prevents anchor edits and dragging, while keeping style controls and explicit deletion available.
  Hidden objects are omitted from rendering/hit testing and remain recoverable in the Objects list.
- History snapshots are local to the currently loaded symbol/session, include property and object-list
  operations, and coalesce each pointer drag into one entry. Text/number fields commit on blur/Enter
  rather than on every keystroke. Drawing contents persist normally; undo history is not saved.
- The options panel uses the window height rather than chart height so it stays usable above an open
  account panel. Double-click opens settings; text creation still uses the inline editor.
- Fibonacci ratios are editable for retracement, extension and channel tools. Other specialised tool
  parameters and per-tool defaults/templates remain future work.


## 2026-12-01: Recorded candle depth inspector

- Start with Binance spot's public `{symbol}@depth20` stream (default 1000ms). These are independent
  full top-20 partial books, not diff updates, so no REST-snapshot synchronisation is needed. A book
  beyond 20 levels will need a separate snapshot/diff implementation; this is not full-market depth.
  Source: https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams (read 2026-12-01).
- One opt-in active-symbol depth stream, independent of price feeds. Symbol changes/closing the
  inspector cancel it; reconnects discard the old connection. A bounded channel keeps slow storage
  from building an unbounded queue. Common depth types live in `market/depth.rs`; provider payloads
  stay in `providers/binance_depth.rs`. No trading/account endpoints are used.
- Store local receipt timestamps (the partial stream has no exchange event timestamp), full snapshots
  and provider/symbol keys in `<app data>/depth.sqlite3`, using WAL and blocking-pool SQL. Existing
  candle storage is untouched. No automatic history fabrication or historical depth backfill.
- For a candle, query only [open, open + timeframe), choose the final snapshot for the ladder, and
  build 32 heatmap price bins in Rust. Long candles display at most 240 representative timestamps
  (last sample in each time bin), while all observations remain on disk. Render each observed column
  at its actual time, without stretching it across recording gaps. Brightness means resting size,
  not executed volume or trade direction; the UI is monochrome.
- The initial heatmap lives in the candle inspector beside the chart; a main-chart overlay, deeper
  book and selection/replay of individual snapshots within a candle are future work. Hovered candle
  selection stays pinned when the pointer leaves the chart so the user can read/scroll the inspector.
- IG and Capital.com have no depth implementation here; show an explicit unavailable state. Browser
  preview uses labelled synthetic depth only and never writes it to the real depth database.
- Full default checks passed; the dedicated live public Binance depth test passed on 2026-12-01.
  Broker live tests and trading actions were not run.


## 2026-12-01: Native WebKit trackpad pinch compatibility

- Owner reported trackpad pinch was not zooming. The engine only listened for wheel events;
  add WebKit's gesturestart/change/end path alongside the Ctrl-wheel fallback. Gesture scale is
  cumulative from the start, so derive spacing from the initial spacing rather than compounding it.
  Source: https://developer.apple.com/documentation/webkitjs/gestureevent (read 2026-12-01).
- Keep the starting candle under the pointer; use the last pointer or plot centre if native events
  omit coordinates. History prepends shift the stored anchor index too. Suppress wheel processing
  during a native gesture to avoid applying one physical pinch twice; Ctrl-wheel always zooms.
- Keep one-pixel candle bodies visible even with wicks disabled, so zooming out does not hide them.


## 2026-12-01: Footprint chart clarification and dedicated workspace

- Owner clarified the desired feature with a screenshot: a second chart tab/window where zooming
  into a candle reveals bid × ask executions at each price. This is a footprint, distinct from the
  earlier resting-book heatmap/inspector. Owner confirmed Binance crypto first; CFD quote feeds
  cannot supply the needed aggressor-side executions and remain unsupported here.
- Separate `FootprintEngine` and `FootprintView`, independent of the drawing-heavy price renderer.
  Wide columns show sell/bid on the left and buy/ask on the right, with a candle body between them.
  Below 74px spacing, show regular candles. Double-click focuses a candle. Price and footprint tabs
  keep independent instrument/timeframe selections for the session; viewport/layout persistence
  remains future work. The native pop-out is a dedicated local route, with no account/trading UI.
- Red/green in footprint cells express aggressive selling/buying as explicitly requested by the
  image reference; workspace controls remain monochrome. Imbalances compare diagonally adjacent
  rows at 3× with nonzero opposing volume. Outline marks the highest-volume row. Delta = ask - bid.
  Quantities are in the base asset, not quote notional; row grouping preserves the total volume.
- Binance aggregate trade `m=true` means the buyer was maker, so volume belongs to sell/bid;
  `m=false` belongs to buy/ask. Parse and validate provider payloads in `binance_footprint.rs`,
  then aggregate canonical executed trades in Rust. Source (read 2026-12-01):
  https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints
- Save raw Binance aggregate prints and progress atomically in `<app data>/footprint.sqlite3`.
  Trade IDs, not milliseconds, are the dedup/pagination key, so executions sharing a timestamp are
  preserved. This first cache is Binance-specific; adding another execution source requires an
  exchange key/schema migration rather than mixing its IDs into the existing symbol namespace.
- Each request advances at most four 1000-print pages, with a globally serialized request sequence
  and at least 150ms between HTTP requests. Incomplete history continues on later requests and is
  labelled partial, with explicit provider errors/Retry. Empty one-hour windows advance without
  falsely completing longer candles. Closed complete candles can be regrouped entirely offline.
- Display resolution uses an automatic minimum price step (around 256 bins) to bound payload/render
  work while retaining all raw prints. This is not a trade-history retention limit. Visible detailed
  candles load on demand; zoomed-out candles do not trigger footprint downloads.
- `Open window` uses Tauri WebviewWindow with a local footprint-only URL and `footprint-*` capability.
  Main window gets the explicit create-webview-window permission; footprint windows get core events
  and window management. Browser preview opens the same route in another tab with synthetic data.
  Reference: https://v2.tauri.app/reference/javascript/api/namespacewebviewwindow/
- Verification: full default checks passed. The dedicated public live test compared footprint
  bid+ask totals to the matching Binance candle volume and passed. Native standalone UI loaded real
  aggregate prints into local storage; browser preview verified appearance and zoom behavior.

## 2026-12-01: Chart zoom like TradingView

- Wheel zoom anchors on the newest bar (or the right edge if it is scrolled away) instead of the
  cursor, as on TradingView. Pinch (native gesture and Ctrl-wheel) stays cursor-anchored.
- The price scale has an Auto mode (fit visible bars) and a manual range. Manual range is kept while
  scrolling; `priceZoom` (a multiplier on the auto range) was removed. A vertical chart drag only
  moves the price after 4 px, so sideways scrolling does not switch Auto off by accident.
- Loading a new symbol/timeframe (`setData` → `resetView`) turns Auto back on.


## 2026-12-01: Footprint vertical panning

- Footprint plot dragging now snapshots the current price bounds and translates them by the pointer's
  vertical displacement, independent of horizontal movement. The previous renderer only dragged time
  and recomputed price bounds on every redraw, which prevented moving the chart up/down.
- Keep manual bounds across live updates and time navigation; price-axis scaling changes their span
  around the same centre. This follows the normal chart's manual-range behavior. A 4px threshold
  keeps small sideways-drag jitter from disabling automatic price fitting. Existing Fit, axis
  double-click, candle focus and market/timeframe reset actions restore auto bounds.

## 2026-12-01: AI trade journal

- Owner chose GPT and wants it changeable in settings: providers OpenAI (default), Anthropic and any
  OpenAI-compatible local server (Ollama), one `Ai::complete` in Rust. Model names are free text with
  a list fetched from the provider, because model names change often.
- API keys are typed in the app and kept in `<app data>/ai_keys.json` with 0600 permissions, not the
  macOS Keychain: Keychain prompts on every dev rebuild (new binary signature). Keys never go back to
  the UI. `.env` keys are a fallback.
- Trades are sent to the AI provider only on request (review / coach) or with "auto review" on, which
  is off by default. The settings dialog says so.
- Auto-logging runs from the UI's account refreshes (no extra broker polling; IG is rate limited).
  Closed trades come from the existing history command; matching is heuristic because neither broker
  links an open position's deal id to its closing transaction in the same way.
- Entries are JSON documents in SQLite (no migrations when fields are added). Stats are computed in
  the UI (hundreds of rows); the coach's stats are computed in Rust for the prompt.


## 2026-12-03: Liquidity heatmap tab

- Owner asked for "a heatmap tab"; asked which kind and they chose the order-book / liquidity
  heatmap (Bookmap-style) over a market % change grid.
- What providers can give: Binance spot has public depth (`depth20` partial books, `depth@100ms`
  diffs + REST snapshots up to 5000 levels) and aggregate trades. IG and Capital.com CFD feeds have
  no market depth, so the tab shows an unavailable state for them. No provider sells historical
  depth for free, so history exists only where kxterminal recorded it (tab or candle inspector open).
- `depth20` covers ~20 ticks (about $0.20 on BTCUSDT): useless for a heatmap. Keep it for the exact
  top-20 inspector, and add a local full book synchronised per Binance's "manage a local order book"
  steps. Snapshot requests are serialised and at least 3 s apart (weight 250 each); 5 failed syncs
  drop the connection, which reconnects after 5 s. Levels outside the REST snapshot's range are never
  reported (the diff stream alone cannot know them).
- Storage: one band per second, ±1% around the mid, summed into buckets of ~0.005% of the price
  rounded to 1/2/5×10ⁿ (fixed per connection), as a binary blob (f64 price, f32 size, bids
  negative) in `depth_bands`. ≈400 buckets ≈ 5 KB/s instead of hundreds of KB/s for raw books. Live
  trades are stored by aggregate ID in `depth_trades` (separate from the footprint cache, whose
  completeness tracking is per REST window). Trade times are Binance's; book times are local receipt.
- Rendering contract: Rust returns a u8 grid (row-major, top row first) scaled by the window's 95th
  percentile ÷ contrast with a square root, so one wall cannot black out the rest and the UI only
  blits bytes. A book lights columns until the next book, at most 3 s, so recording gaps stay dark.
  Bucketed levels are spread over the rows they cover. Trades are summed per cell in SQL (largest
  4000 marks kept). The grid is grayscale; green/red only mark bid/ask (lines, profile) and
  aggressive buys/sells (bubbles), as allowed for this view.
- Interaction matches the other charts: wheel zoom keeps the right edge (live = now), pinch and
  Ctrl-wheel zoom at the cursor, drag pans time and (after 4 px) price, axis drags scale, double-
  click price axis = auto. Panning into the past stops following; reaching the present resumes it.


## 2026-12-03: Drawing edits use drag slop and move in bar space

A press on a drawing only becomes a move/handle drag after 3 px of travel. Moving a drawing shifts
each point by a whole number of *bars* (via data index, not milliseconds) and the price by the raw
pointer delta; the magnet applies to placing and to handle edits, not to moving the whole body.
Reason: ms deltas distort drawings across weekend/session gaps, and snapping the body made it hop
between OHLC levels — both read as "sloppy".

## 2026-12-03: Panel sizes in localStorage, quick options via right-click

- Watchlist width / hidden and bottom panel height are per-machine UI state like window size, so
  they live in localStorage (`kx.layout`), not settings.json.
- Quick chart toggles (volume, grid, last price line) in the right-click menu write the same
  `ChartStyle` as the settings dialog, so there is one source of truth.
- The selected drawing gets a floating edit bar (TradingView pattern); the full Drawing options
  panel stays for coordinates, fib levels, names and the object list.

## 2026-12-03: Drawings may use colour (exception to monochrome)

- Owner asked for coloured drawings (e.g. red resistance, green support). Drawings are the
  trader's own marks, so they may use any colour: 6 grays, TradingView's 10-colour row, or a custom
  `#rrggbb`. Defaults stay white/gray.
- The app UI itself (panels, buttons, menus) stays monochrome; green/red still only mean price
  direction there.

## 2026-12-03: Alerts are checked in Rust on every trade

- Alerts run in the backend feed loop (`alerts.rs`), not the UI, so they fire for any streamed
  market whatever chart is open, and stay cheap (a vector scan per trade; there are few alerts).
- Only markets the app streams (the watchlist) can fire. Alerts are created from charts, which only
  show watchlist markets; an alert stays saved but silent if its market is removed.
- Trend-line alerts interpolate linearly in time. That matches the chart for the future part of a
  line (the chart extrapolates time linearly past the last bar); across weekend gaps between the
  two anchors it can differ slightly from the drawn line.
- Crossing needs a previous price, so the first price after start never counts as a cross.
- "Every time" is limited to once a minute so a price hovering at a level cannot spam.
- Desktop notifications use the official `tauri-plugin-notification`, sent from Rust (no JS
  permission needed). Stored in `alerts.json` (small, human-readable, atomic temp+rename writes).

## 2026-12-03: Indicator alerts run in Rust on bar close by default

- Indicator maths is duplicated in Rust (`market/indicators.rs`) so alerts work in the background;
  formulas and seeding match `indicators.ts`. Keep the two in sync when adding indicators.
- Checked once a second on the newest N candles (N = 10 × longest length, 300–5000), not per
  trade, to keep the feed loop cheap. EMA/RSI on a tail can differ from the full-history chart
  value in far decimals; 10× the length makes that negligible.
- Default "only on bar close" (a closed bar = its time + timeframe ≤ now), like TradingView's
  "once per bar close", so a cross that reverts within the bar doesn't fire. Intrabar mode compares
  each second's live value with the previous one, at most once per bar.
- An alert's timeframe series is loaded and kept live in the engine even with no chart open
  (IG history then uses stored candles + a small `fetch_since`, like opening a chart).

## 2026-12-03: Chart type and scale are part of ChartStyle

- Chart type, price scale and invert live in `ChartStyle` (settings.json), applied to every
  chart like the colours; presets don't change them.
- All price↔pixel conversion goes through `yOfPrice` / `priceOfY` on the frame (mode + inverted),
  so drawings, indicators, alerts and trade lines need no special cases for log/inverted scales.
- Heikin Ashi only changes what is drawn and the auto range; legend values, last price, alerts and
  orders use the real candles (a Heikin Ashi "price" is not tradable).
- Line/area/baseline fit the auto range to closes only (TradingView does the same).
- Baseline uses the middle of the visible range as its base and the candle up/down colours.

## 2026-12-03: Indicator maths lives twice (TS for drawing, Rust for alerts), tested for parity

- The chart computes indicators in TS (instant on settings changes, no IPC per frame); alerts need
  them in Rust. Both follow TradingView's default formulas. `matches_the_ui_for_every_indicator`
  holds last-bar values produced by the TS code; regenerate them (dump `compute()` on `WAVE`)
  whenever a formula changes, and add new indicators to both sides.
- Ichimoku series are longer than the data (spans shifted `displacement − 1` bars forward); the
  renderer draws past the last bar for such series.
- Pivot period is picked from the candle spacing: intraday → previous UTC day, daily → previous
  week, weekly → previous month.

## 2026-12-03: Multi-chart = one ChartView per pane, focused pane drives the app

- Each grid cell is a full `ChartView` (own engine, data, drawings per market). Only the focused
  one shows the drawing toolbar and handles keyboard shortcuts (they listen on window).
- `active` / `timeframe` in App stay the focused chart's, so the watchlist, timeframe bar, account
  panel and alerts keep working unchanged; other panes live in `chartLayout.panes`.
- Linked crosshair goes through a window event (`kx:crosshair`), published from pointer events
  (not the draw loop, which a background webview throttles), so moving the mouse never re-renders
  React.
- Indicators and chart style stay global (as before); per-chart indicator sets can come later.

## 2026-12-03: Named watchlists are a UI layer over one streamed list

- The backend keeps a single watchlist (`watchlist.json`) that decides what streams. Named lists
  (settings.json "watchlists") hold ordered instrument keys, flags and sort on top. A market is
  streamed while any list contains it, so alerts and multi-chart panes keep working when you switch
  lists. No backend change was needed.
- Typing a letter or digit opens the quick switcher (TradingView behaviour). The plain M magnet
  shortcut moved to Alt+M so letters are free for search.
- Flags may use colour (the trader's own marks, same rule as drawings).

## 2026-12-04: Preferences and shortcuts

- App size uses the web view zoom (Tauri `setZoom`), not CSS zoom, so canvas pointer coordinates stay
  correct. Density and shade are CSS variables switched by `data-*` attributes on `<html>`.
- Shortcuts are one registry (`ACTIONS`) with defaults close to TradingView; combos are matched by
  physical key (`e.code`), because on a Mac Alt+letter types a symbol (Alt+R = ®). A combo belongs to
  one action; binding it elsewhere clears the old one. Plain letters/digits cannot be bound: they
  open the quick switcher.
- Chart time zone is part of ChartStyle (global, like TradingView's); all time labels and bucket
  boundaries go through one offset function with a per-hour cache.

## 2026-12-04: Economic calendar from the public ForexFactory feed

- Free, no key, JSON with title / currency / impact / forecast / previous; widely used. Downloaded
  by the backend (not the web view: CORS), refreshed at most hourly because the host rate-limits,
  cached to `calendar.json`. Only public data is fetched; nothing about the user is sent.
- The feed has no actual values. If actuals are wanted later, another source is needed.
- Session boxes use the markets' own zones (Tokyo / London / New York), so they move correctly
  with daylight saving whatever the chart's display time zone is.

## 2026-12-04: Design system (redesign using the "taste" skill, adapted to a terminal)

- The skill targets landing pages; for a dense trading terminal only its type, colour, shape,
  icon, state and copy rules apply. Dials used: variance 3, motion 3, density 8.
- Type: Geist for UI, Geist Mono for any number that must align (CSS `--mono`, chart `theme.mono`).
- Colour: monochrome stays (black / white / grays, green / red only for price direction). One cool
  neutral scale in `:root`; no pure #000 / #fff surfaces. User-chosen colours (drawings, sessions,
  FVG, position zones) are the trader's own marks and may be coloured.
- Shape lock: panels / dialogs / menus `--r-lg` 10px, controls `--r-md` 6px, chips / swatches
  `--r-sm` 4px, pills 999px. New CSS must use these tokens, never raw px radii.
- Icons: Phosphor only for generic controls (16px regular via IconContext). Domain glyphs (drawing
  tools, chart types) stay custom because no icon library has them.
- Motion: only feedback / state transitions (press, menu / dialog enter); nothing loops; honours
  `prefers-reduced-motion`.
- Copy: no em-dash or en-dash characters in visible text; empty values show "-".

## 2026-12-04: Unslop rules adopted on top of the design system

- Audit method and token values from unslop by Damir Sokolovsky (https://github.com/heydamir/unslop,
  CC BY 4.0). Direction: product = desktop trading terminal for an active retail trader; character =
  exact, quiet, quick; world = a trading desk at night; moments = the chart and the live P&L;
  signature = mono figures that flash on a price tick (the only animated detail).
- New UI must keep: sentence-case labels (no uppercase + tracking), weights 400 / 500 / 600 max,
  spacing on the 4px grid (2px steps only inside small controls), Phosphor icons instead of text
  glyphs, no blur / glass, graphite ramp tokens (`--bg` #0f0f10, `--panel` #141415, `--panel-2`
  #19191b, `--panel-3` #232325, muted text #85858b), one easing curve `--ease`.

## Paper trading is local and in USD (2026-12-05)

The paper account lives in the UI (`src/paper/paper.ts`, saved in localStorage) rather than Rust:
it is light bookkeeping on prices the UI already has, and it must follow bar replay, which only
exists in the chart. Sizes are units of the market. P&L is in USD: exact for USDT crypto, metals,
oil and XXX/USD pairs; USD/XXX pairs are converted at the exit price; other crosses stay in their
quote currency (approximation, noted in the code). Stops win over targets when both sit inside one
replayed bar, so results are never flattering.

## Formulas are evaluated in the UI (2026-12-05)

The formula language lives in TypeScript (`src/formula/`) and reuses the chart's indicator code,
so a formula always matches what is drawn. Backtests and scans are one-off runs on a few thousand
bars, fast enough in the UI. Formula alerts therefore only run while the app is open (the Rust alert
engine cannot evaluate formulas); if alerts must run headless, port the evaluator to Rust next to
`market/indicators.rs` and keep a parity test like the indicators have.

## iOS uses Tauri 2 mobile with the same Rust backend (2026-12-05)

The iPhone app is the same codebase built with `tauri ios` (project in `src-tauri/gen/apple`), so
feeds, storage, alerts and indicators are identical on phone and desktop. The UI switches to a
phone layout below 700px width (`usePhone`) rather than a separate mobile UI. Credentials still
come from `.env` (works in the simulator only); a real device needs an in-app credentials screen
backed by the Keychain before IG / Capital.com can be used there.

## Claude Design export is the visual source of truth (2026-12-06)

The owner designed the whole app in Claude Design (no purple, no gradients, graphite + off-white,
green/red only for price). The export lives in `docs/design/2026-12-06-claude-design/` and replaces
the 2026-12-04 palette values: tokens are the design's (`bg-app #070808`, `bg-panel #111213`,
`bg-raised #17191a`, `line #26292a`, `text-1 #ecece9` …). Existing CSS variable names were kept
(`--panel`, `--panel-2`, `--border`, `--muted`) and mapped onto the design tokens so the many
existing rules follow without a rename. The light theme is a fourth `shade` value ("light") rather
than a separate setting, because shade already switches the whole palette. The chart canvas keeps
its own colours from the chart style (the owner's saved preset wins), so a light app with a dark
chart is possible; the "Light" chart preset matches the light theme. Connection status is shown by
dot shape (filled / ring with centre / empty ring), never green, so green keeps meaning "price up".

## Closed-market shading uses a fixed weekend schedule plus staleness (2026-12-07)

Neither IG nor Capital.com gives us trading hours through the feeds we use, so the chart uses the
standard FX/CFD week (closed Friday 17:00 to Sunday 17:00 New York, via `Intl` so daylight saving
is right) and only shades when the last candle has also stopped for 5 minutes. The schedule gives
the "opens in" time; the staleness check keeps weekend-trading CFDs (crypto on Capital.com) from
being shown as closed while their prices still move. Daily breaks and exchange holidays are not
modelled; replace with per-instrument hours if a provider exposes them.

## Draw on Liquidity is computed in TypeScript like FVG and sessions (2026-12-07)

The DOL indicator draws zones, not series, and needs the bar indices it anchors to, the same as
the FVG and session indicators, which are already computed in the UI from the chart's candles.
It runs once per closed bar (cached in the engine, a few milliseconds for thousands of bars), so it
does not load the UI thread on every tick. Alerts need it without a chart open, so there is also a
Rust port (`market/dol.rs`); rather than have the chart call Rust asynchronously, both copies are
pinned to the same results by a shared fixture test. Change both together.

## DOL shows a clean view by default (2026-12-08)

The full DOL drawing (candidates with scores, order blocks, breakers, inversion FVGs, ghost trail,
bias table) was too busy to trade from. The default "Clean" display draws only what a trade
needs: the target and the strongest level on the opposite side, which is where price heads if the
target is wrong. It only changes drawing; the levels are computed the same way, so the target in
Clean, Full and the Rust alerts stays identical. Saved DOL indicators without the setting open in
Clean.
