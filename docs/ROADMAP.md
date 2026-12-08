# Roadmap

## Current status

_Update this section at the end of every work session._

- **DOL clean view (2026-12-08):** new "Display" setting, Clean by default: only the target zone
  (label "DOL kind price · PoT%") and the best-scored level on the other side of price
  (`DolResult.opposite`, UI only, not in the Rust port). Full shows everything as before. The
  computation is the same in both views, so alerts are unchanged. Not checked on screen yet.
- **DOL: order blocks, breakers, low volume nodes, alerts (2026-12-07):** order block = last
  opposite candle before a close beyond the last swing (break of structure); closed through, it
  becomes a breaker on the other side; both are DOL candidates (touch counts as reached) and
  drawn as boxes (breakers dashed). Low volume nodes (off by default): profile of the last N bars,
  rows under 25% of the busiest, two nearest above / below. Target hysteresis: the target holds
  until swept / out of range unless another level beats it by 10 points. Zones beyond the max
  ATR distance are not drawn. Alerts: Rust port in `src-tauri/src/market/dol.rs` (no LVN), kept
  identical to `dol.ts` by `dol_fixture.json` (written by `src/chart/dolParity.test.ts` with
  `UPDATE_DOL_FIXTURE=1`, checked by both test suites). New alert target `dol` (events: new
  target, target reached, new inversion FVG) chosen in the alert dialog's "Alert on" when a DOL
  indicator is on the chart; evaluated in `on_bars` per closed bar, sweeps checked every second;
  a new target is announced once it holds two closed bars; nothing fires on the first check. Not
  verified on screen: the DOL part of the alert dialog (the browser pane refused input).
- **Draw on Liquidity indicator (2026-12-07):** "Draw on Liquidity (DOL)" in Indicators, our own
  version of the idea behind a closed-source TradingView script (built from its public
  description, no code or branding copied). Maths in `src/chart/dol.ts` (tested): candidate levels
  are swing / equal highs (BSL), lows (SSL), previous UTC day high / low and fair value gaps of at
  least 0.15 ATR; each scored 0-100 = 35% proximity (ATR distance, beyond "Max distance" not
  eligible) + 25% freshness (half-life) + 20% confluence (near PDH / PDL / day open / mid, HTF bias
  side) + 20% density (equal highs / lows, probes, coiling). Highs / lows must be traded through to
  count as swept (so equal highs build up); gaps only need touching. Structure uses closed bars
  only; the engine caches per closed bar and the live bar only updates sweep and probability of
  touch (random-walk reflection formula with ATR as volatility, capped 95%). Drawn by
  `drawDol` in the engine: target zone anchored at its bar with label, other levels dashed, ghost
  trail of swept / ejected targets, newest active inversion FVGs, bias table (3 timeframes per
  mode, resampled from the chart's own bars, so timeframes below the chart's use the chart).
- **Edit orders and positions (2026-12-07):** Positions and Orders tabs have an Edit button next
  to Close / Cancel, opening `trading/EditTradeDialog.tsx` (order level, stop loss, take profit;
  stop / target can be removed). `editProblems` checks the sides before sending (tested); it uses
  the existing `amend_order` / `amend_position` commands. Every dealing command now logs the broker's
  answer (`deal_outcome` in `lib.rs`), so rejections are in the log. Open question: on 2026-12-07 a
  Capital.com BTCUSD buy limit (level 48034.34, placed with stop 47642.56 and a guaranteed stop)
  was read back with stop 48426.09, the same distance on the wrong side, so chart drags on it were
  refused. `parse_order` in `capital.rs` looks right for `stopLevel` / `stopDistance`; next time a
  Capital.com pending order with a guaranteed stop exists, dump the raw `/workingorders` JSON to see
  which field Capital.com sends.
- **Volume profiles (2026-12-07):** fixed range volume profile reworked and anchored volume
  profile added (both in the Measure tools group). Shared `profileShapes` in `drawings.ts`: rows
  adapt to the drawn height (`profileRows`, ~5 px per row, 12-120), each row split into up-bar and
  down-bar volume (`volumeProfile` now returns `up` and `total`), 70% value area drawn stronger,
  POC solid and VAH / VAL dashed lines, labels (VAH / VAL only when selected) flip inside near the
  price axis, colours from the chart theme instead of hard-coded white. Anchored: one click, covers
  the anchor to the newest bar and grows with live bars. No settings yet for rows / value area %
  / colours (next step if wanted: fields in `DrawingOptions.tsx`).
- **Drawing tools rail fixed at the left (2026-12-07):** with 2+ charts the rail used to sit inside
  the focused chart, so it jumped to the middle when the right chart was focused. App renders one
  `.tool-rail-slot` left of `.chart-grid-wrap`; the focused `ChartView` portals its `Toolbar` into
  it (`toolSlot` prop). Tool state is still per chart. Phone keeps the bar inside the chart.
- **Claude Design redesign, pass 5 (2026-12-07):** the last design pieces. Feed banner has
  "Retry now" while a feed is reconnecting: `feed_retry` command → `providers::retry_now`, which
  wakes the provider's backoff sleep (`providers::backoff_sleep`, a `tokio::sync::Notify` per
  exchange, `notify_waiters` so no permit is stored). Closed markets: `src/lib/marketHours.ts`
  (weekend Fri 17:00 → Sun 17:00 New York for IG / Capital.com, never Binance); the chart shades the
  time right of the last bar with "Market closed / Opens Sun 23:00 / in 1d 05h" (`drawClosedBand`
  in the engine), only when the last candle is also over 5 minutes old so weekend-trading CFDs
  (crypto) are not marked closed. Settings Chart tab has a live preview column (`ChartPreview.tsx`,
  the real chart engine on fixed sample candles); hidden below 980px. Not seen on screen yet: the
  Retry button and the closed band (it was a weekday with feeds up); check them on a weekend or by
  pulling the network. Still open: folding the older "Redesign 2026-12" / "unslop" overrides in
  `App.css` into the base rules (cleanup only, no visual change).
- **Claude Design redesign, pass 4 (2026-12-06):** footprint and liquidity heatmap follow the
  design and the light theme. New `src/chart/canvasTheme.ts` reads the app tokens (cached per shade)
  for both canvases and builds the heat ramp from the design stops (`--hm1` … `--hm8`, dark and
  light). Footprint: bid / ask volume is a gray intensity of the text colour, colour only on 3×
  imbalances (tint + coloured number), point of control outlined in the text colour, mono numbers,
  delta in green / red. Heatmap: gray ramp, best ask off-white and best bid gray (no colour), trade
  bubbles green / red at half fill with a solid edge, book profile bids light / asks gray, neutral
  tags. Tests updated to expect grays instead of the old teal / red. Remaining from the design:
  "Retry now" on the feed banner (needs a reconnect command), market-hours shading for closed
  markets, chart preview pane in settings, and folding the older "Redesign 2026-12" / "unslop"
  overrides in `App.css` into the base rules.
- **Claude Design redesign, pass 3 (2026-12-06):** details panel rebuilt (`MarketPanel.tsx`):
  quote details as key/value rows with a day-range bar, trading sessions (Tokyo, London, New York)
  with hours in local time and a progress bar (`sessionRows` in `pro/live.tsx`), economic calendar
  rows with time, title, impact as three bars (shape, not colour) and countdown. Chart trade lines
  are neutral (entry solid, stop / target dashed) with dark chips near the axis where only the money
  is green / red, grey axis tags, sentence-case labels ("Long 1", "Sell limit 1"). Chart states:
  loading draws placeholder candles under a pill ("Loading candles from Binance…"), other messages
  are "title: reason" drawn as title over reason (`drawState` in the engine); a banner shows when
  the chart's feed is reconnecting or failed. Watchlist: empty state with Add market, placeholder
  bars while waiting for the first price, rows with no tick for 5 minutes (app only) dimmed with
  "Closed". Not done: footprint / heatmap grayscale ramps (`--fp*`, `--hm*` in the design export),
  "Retry now" on the feed banner (no reconnect command in the backend yet), market-hours shading on
  the chart for closed markets, chart preview pane in settings, phone check of the new states.
- **Claude Design redesign, pass 2 (2026-12-06):** order ticket is now a centred two-step dialog
  (`OrderTicket.tsx`): step 1 form on the left (side, type, price, risk % / amount, size, stop and
  target with money and pips) and an order summary on the right (entry, size, margin, risk-to-reward
  bar, checks list built from `validateOrder` errors); step 2 "Confirm order" reviews it and only
  "Confirm buy/sell order" sends. Settings dialog has a side navigation (Chart with section links,
  Appearance, Drawings, Shortcuts), scrolling content, switch toggles, fixed footer. Command palette
  restyled (search icon, Esc key, mono market names, key hints) and opens with Cmd/Ctrl+K as well
  as by typing. Not verifiable in the browser preview: the confirm step (orders are off there), so
  check it in the app on a demo account. Still to do from the design: right panel sessions with
  progress bars and the calendar list, chart price tags and order line labels (canvas engine),
  footprint / heatmap grayscale ramps, empty / loading / closed states (`States-*`), and a chart
  preview pane in settings.
- **Claude Design redesign, pass 1 (2026-12-06):** the owner made a full design in Claude Design;
  the export is in `docs/design/2026-12-06-claude-design/` (open a `.dc.html` through a local web
  server, see its README; `canvas.json` lists the artboards). Done: the design's colour tokens
  (graphite `#070808` ground, `--bg-chart`, `--text-4`, tints), a Light theme (Settings →
  Appearance → Theme, plus a "Light" chart preset), 12px panels without outlines, quieter shadows,
  top bar 44 / status bar 24 with the chart tabs and timeframes moved into the top bar (one row
  less above the chart), market name over its source with the change stacked by the price, watch
  lists as tabs with group counts and 24px rows, flat 44px drawing rail, 32px bottom tab strip with
  underline, 28px table rows, connection dots by shape (no green for "live"). All in the "Design
  2026-12-06" block of `App.css` (before the phone rules). Next, still to match the design:
  order ticket and confirm step (`Order-Ticket`, `Order-Confirm`), settings dialog layout,
  command palette (`Command-Palette`), right panel sessions with progress bars and the economic
  calendar list, chart price tags and position/order line labels in the canvas engine, footprint
  and heatmap grayscale ramps (`--fp*`, `--hm*` in the design), empty/loading/closed states
  (`States-*`). Older overrides in `App.css` ("Redesign 2026-12", "unslop pass") could be folded
  into the base rules once the redesign is complete.
- **Phone: swipe between markets (2026-12-06):** `MarketSwipe` wraps the market row on phone. A
  mostly-sideways touch swipe (> 56px, or a quick flick) goes to the next / previous market of the
  active watchlist, wrapping around; ‹ › arrows do the same on a tap, with an "n/total" count. Order
  is the list's manual order, or by name when sorted by name (change / volume sorts would reshuffle
  live). The chart keeps its own horizontal pan. Next phone item: day range / volume are hidden on
  the phone row; the change can still be cut off on long prices.
- **Phone tool picker (2026-12-06):** the group list (trend line, cross line, …) was a fixed popup
  inside the horizontally scrolling tool row; on iOS taps there were lost. On phone it is now a bottom
  sheet rendered in a portal on `document.body` (`.tool-sheet`), 48px rows, Close + backdrop; the
  desktop popup is unchanged.
- **Phone drawings and long / short (2026-12-05):** finger-sized targets when the last input was a
  touch (`setTouchTargets` in drawings.ts: line hit 16px, handle grab 26px, handle dot 7px; mouse
  keeps 6 / 9 / 4). Phone tool row starts with Long and Short buttons (one tap, then one tap on the
  chart). Selected long / short: the position bar sits above the buttons with **Trade…**, which opens
  the order sheet with side, SL and TP filled; broker orders are checked against the drawing's entry
  (the ticket can place a limit / stop there), paper against the market price.
- **iOS startup speed (2026-12-05):** the slow start on the iPhone came from running the debug build
  from Xcode (393 MB unoptimised Rust library, LLDB attached). The shared Xcode scheme
  (`kxterminal_iOS.xcscheme`) now runs the **release** configuration without the debugger
  (release profile: LTO, opt-level 3, stripped). Re-running `tauri ios init` regenerates the scheme:
  set Run → Build Configuration = release and untick "Debug executable" again.
- **Phone: long-press crosshair + order sheet (2026-12-05):**
  - Engine (touch only): hold 350 ms on empty chart → crosshair; the finger moves it; it stays after
    lifting (legend shows OHLC / volume then, even with those off) until the next tap. A move > 8px
    first, a second finger, or a press on a drawing / trade line keeps the normal pan / drag. Touch
    never shows the crosshair while panning. `setPointerCapture` failures are ignored.
  - `TradeSheet` (phone): Sell / Buy on the chart open a bottom sheet: side, size stepper, optional
    SL / TP (validated against the price), Paper or the market's broker. Paper fills at once; broker
    opens the normal order ticket (confirm required, nothing sent from the sheet). Replay: paper only.
- **Phone chart UX (2026-12-05):** after a first look on a real iPhone 16. Top bar is one price row
  plus one swipeable row (timeframes, chart type, indicators, settings); Footprint / Heatmap /
  Journal tabs hidden on phone. Drawing tools sit behind a round button (`draw-fab`); groups open a
  named list above the bar (the last-used icon was easy to misread: a "trend line" tap drew a
  parallel channel); picking a tool closes the bar and shows "tap the chart (n points)" with
  Cancel. Selected-drawing options are a swipeable strip at the top; chart controls are undo /
  redo / Replay / Compare only; legend without OHLC / volume on phone. `ChartView` / `Toolbar`
  take `phone`. Next: long-press crosshair, buy / sell sheet, swipe between markets.
- **iOS port, step 1 (2026-12-05):** Tauri 2 iOS project in `src-tauri/gen/apple` (`tauri ios init`);
  the Rust backend compiles for `aarch64-apple-ios(-sim)` unchanged. Phone layout (`usePhone`,
  width ≤ 700px): bottom tabs Chart / Markets / Account, compact two-row top bar, full-screen
  watchlist and account panel, no status bar, safe-area padding, `touch-action: none` on the chart.
  Desktop layout unchanged.
  - Runs in the iOS Simulator with live Binance and IG prices. Build:
    `npx tauri ios build --debug --target aarch64-sim` (needs the iOS 26.5 simulator runtime:
    `xcodebuild -downloadPlatform iOS`), then install `src-tauri/gen/apple/build/arm64-sim/kxterminal.app`.
  - `ios_fit_webview` (lib.rs) sets the WKWebView scroll view's content inset adjustment to "never",
    otherwise the page stops ~100pt above the bottom; the UI pads itself with `env(safe-area-inset-*)`.
  - Rust now logs (info+) to stderr and `kxterminal.log` in the app data folder (`applog.rs`), so
    phone problems are readable: `xcrun simctl get_app_container <device> com.kxterminal.app data`.
  - The simulator's DNS can fail for the first seconds after it boots; feeds retry and recover.
  - On a real iPhone there is no `.env` (the simulator reads the project's): Binance works without
    keys; IG / Capital.com need an in-app credentials screen (next step), stored in the Keychain.
- **Formula builder (2026-12-05):** `src/formula/`.
  - Language (`formula.ts`): prices (open … ohlc4, hour, dayofweek), history `close[1]`, + − * /,
    comparisons, `crosses above / below`, and / or / not, series functions (sma/ema/wma/rma/rsi/roc/
    highest/lowest/sum/stdev/change with any source) and every built-in indicator by type, e.g.
    `macd.signal(12, 26, 9)`, `bb.upper(20, 2)` (same `compute()` as the chart). Errors carry a position.
    Registered with indicators.ts via `setFormulaRunner` (avoids a circular import; main.tsx imports it).
  - "Formula" indicator type (group Custom): numbers draw a line, conditions draw markers; option for
    its own pane (`placementOf`). Excluded from Rust indicator alerts and the Rust parity loop.
  - Formulas tab in the bottom panel: editor with autocomplete and the live result on the chart's
    market, Plot on chart, Save, Backtest (next-open fills, SL/TP/fee, stop first, equity curve,
    trades), Scan markets (watchlist, 3 at a time), Alerts (UI-side, closed bars, toast + sound),
    Examples. Saved formulas and alerts in `kx.formulas`.
  - Formula alerts also send a desktop notification through the `notify` Tauri command.
  - Not yet: `on 1h` (other timeframe inside a formula), formula alerts while the app is closed.
- **Bar replay + paper trading (2026-12-05):**
  - Replay (`ChartView`, `ReplayBar`): "Replay" in the chart's top controls, click a bar to start;
    play / pause (Shift+Space), next bar (Shift+Right), 1-20 bars per second, pick a new start, Esc /
    "Live" to leave. The full series is kept in `replayRef`; live candles are merged into it, not
    drawn, until you leave. Changing market or timeframe ends the replay.
  - Paper (`src/paper/`): local account in `kx.paper` (default $10,000, reset with a new start
    balance). Market orders with optional SL / TP, filled at the chart price (replay price while
    replaying). SL / TP fill from bar high / low (stop first if both). Paper tab in the bottom panel
    (ticket, positions, closed trades, win rate). Paper entry / SL / TP lines on the chart; SL / TP
    drag to move. Chart Buy / Sell trade paper during replay, or always with "Chart Buy / Sell
    buttons trade on paper" (`kx.paperMode`). Broker lines are hidden while replaying.
  - Next ideas: replay step back, a paper equity curve, paper pending (limit / stop) orders.
- **Compare / overlay markets (2026-12-04):** "Compare" button on the chart (and right-click menu)
  overlays other watchlist markets: line or candles, own colour, scale "%" (same start on the first
  visible bar) or "Fit" (stretched over the chart so shapes overlap). Live updates via `onCandles`;
  saved per pane in `kx.compare.<paneId>`. Engine: `CompareSeries`, `mapCompare`, `drawCompares`.
  Search finds any market (provider search); picking one outside the watchlist also adds it to the
  watchlist so its feed streams live. Each overlay has its own price tag on the left edge, and the
  first one gets faint left-side ticks (both scales are linear, derived from two visible bars).
- **Floating drawing panel (2026-12-04):** the drawing toolbar can float (button at its bottom):
  drag by the grip anywhere over the chart, switch vertical / horizontal, collapse to a small chip
  (or double-click the grip), pin back to the left. Place is saved in `kx.drawPanel` and kept
  inside the chart on resize (`clampPlace`). Group menus open below the panel when horizontal.
- **Quick search options (2026-12-04):** the type-anywhere switcher now also finds options
  (`src/commands.ts`, `matchCommands` in QuickSwitcher): chart toggles (volume, grid, timer, Buy/Sell
  buttons, scales, legend), chart types, panels, settings / indicators / add alert, add any
  indicator by name, and per-indicator show / remove plus every bool and option param (session
  marks, FVG). Toggles show On / Off.
- **Session marks + Buy/Sell toggle (2026-12-04):** Sessions indicator gained fill opacity, border
  (solid / dashed / none), range in the label, middle line, session open line, extend the latest
  high / low to the right, and days shown. `SessionBox` now carries `open`. Chart style
  `showTradeButtons` hides the chart Buy / Sell buttons (Chart settings and right-click menu).
- **Pro live layer (2026-12-04):** answer to "feels flat, not professional". New `src/pro/`:
  `SymbolHeader` (top bar: price with tick flash, change, day-range bar, volume, Live/Closed after
  5 min without a tick), `MarketPanel` (right aside, toggled by the sidebar icon in the top bar and
  saved in `kx.marketPanel`; figures, open sessions, your position P&L, upcoming news for this
  market, alerts with Add), `StatusBar` (per-feed tick age, next high-impact event countdown,
  active alerts, local/UTC clocks), `live.tsx` (`useTickFlash`, `RollingNumber` for account
  figures only, never prices; `sessionState`). Chart gets Sell/Buy quick buttons that only open the
  order ticket, nothing is sent without the owner confirming. `npm run dev` simulates ticks for
  the watchlist so the preview looks live. Next: bar replay + paper trading, a real logo,
  first-run setup.
- **Unslop pass (2026-12-04):** audited the UI with the unslop skill's sign list
  (github.com/heydamir/unslop, by Damir Sokolovsky, CC BY 4.0). Verdict: light slop, so polish mode.
  Fixed: uppercase tracked labels → sentence case (7 CSS rules + "DRAWING OPTIONS", "LIQUIDITY",
  "SYNTHETIC PREVIEW", "DEMO"/"LIVE"); text glyph icons (× ✓ ↶ ↷ ▾ ▴ ★ ☆) → Phosphor; weights over
  600 → 600 (CSS and canvas); negative tracking on small text removed; 76 off-grid spacing values
  moved to the 4px grid; graphite neutral ramp from unslop's tokens with brighter muted text (#85858b);
  glass blur removed from dialog backdrop, position bar, toasts and order ticket; one easing curve.
  Automated checklist (uppercase labels, weights, tracking, odd spacing, glows, gradient text, blur,
  loops, transition-all, emoji, glyph icons, em-dashes) all at zero.
- **UI redesign (2026-12-04), "preserve" mode:** same layout, features and monochrome rule.
  Type: Geist (UI) + Geist Mono (prices, P&L, sizes, times, chart axis labels); Inter removed.
  Tokens: one cool neutral scale (off-black / off-white), three radii (10 / 6 / 4 px, pills 999),
  `--ease`; all stray hex colours mapped to tokens. Icons: Phosphor (one size / weight via
  `IconContext` in `main.tsx`) for generic controls; drawing-tool and chart-type glyphs stay
  custom (no library has them). States: visible keyboard focus, 1px press on buttons, short
  enter animation for menus / dialogs (off with reduced motion), dark form controls everywhere.
  Copy: no em / en dashes in visible text (placeholders are "-"). Chrome slimmer (46px top bar,
  36px panel header); position / move notices moved to the chart bottom (no overlap with the top
  controls). Rules written in DECISIONS.md.
- **Sessions + economic calendar (2026-12-04):**
  - Indicator "Trading Sessions": Asia (Tokyo 09:00–18:00), London (08:00–16:30), New York
    (08:00–17:00) in each market's own time zone (DST-aware via `zoneOffsetMinutes` in `scale.ts`),
    boxes around each session's high / low or full-height bands, labels, editable hours and colours
    (`sessionBoxes` in `indicatorMath.ts`, `drawSessions` in the engine). Intraday charts only.
  - Calendar: `src-tauri/src/calendar.rs` downloads the public ForexFactory JSON (this + next
    week), refreshes at most hourly, keeps `calendar.json` for offline use; command
    `calendar_events`. UI `src/calendar/`: Calendar tab in the bottom panel (impact filters, only
    this market's currencies, countdown to next high-impact event), chart markers above the time
    axis with a hover tooltip and dotted lines for upcoming high-impact news, reminders 10 and 2
    minutes before high-impact news for the markets on screen. `currenciesFor()` maps markets to
    currencies (FX pairs both sides, indices their home currency, else USD).
  Not done: market open / closed status per market, actual results (the feed has no actuals).
- **Personalisation (2026-12-04):** the gear opens a tabbed Settings dialog.
  - Chart tab: new "Chart look" (time zone: this Mac / UTC / London / Frankfurt / Zurich / New York /
    Chicago / Tokyo / Hong Kong / Singapore / Sydney, via `setChartTimeZone` in `scale.ts`; crosshair
    dashed / dotted / solid; legend parts OHLC / change / volume / indicator values; watermark).
  - Appearance: app size 85–125 % (Tauri `setZoom`, capability `core:webview:allow-set-webview-zoom`),
    density compact / normal / roomy, background black / graphite / dim (`data-shade`, `data-density`).
  - Drawings: favourite tools (shown at the bottom of the drawing toolbar; ☆ in the toolbar menus) and
    default styles per tool (★ "save as default" in the drawing edit bar; `engine.withDefaults`).
  - Shortcuts: every chart / tool / timeframe / layout action rebindable (`src/settings/prefs.ts`
    `ACTIONS`, `comboOf` by key position, `actionFor`); chart actions handled in ChartView, app ones
    (timeframes, layouts, watchlist, settings, indicators) in App. Plain letters stay for search.
  Stored in settings.json "prefs".
- **Position tool zone colours (2026-12-04):** long / short positions have their own target and
  stop zone colours (`DrawingStyle.targetColor` / `stopColor`; zones and labels): TP / SL buttons in
  the drawing bar and pickers in Drawing settings, with "use chart up / down colour" to reset. The
  last picked colours (localStorage `kx.positionColors`) are used for new positions.
- **Candle close timer (2026-12-04):** time left in the current candle under the last price
  label (`countdownText()` in `engine.ts`, `formatCountdown()` in `scale.ts`; 1 s redraw timer).
  Hidden on 1s charts and when the newest candle is already past its close (quiet or closed
  market). Toggle: Chart settings → Candle close timer, or the chart's right-click menu.
- **Capital.com silent-feed fix (2026-12-04):** the stream went quiet at 22:38 (around gold's
  daily break) while the socket stayed open: ping replies kept resetting the idle timeout, so the
  app still showed "live" and charts froze. `capital.rs` now watches quotes themselves: no quote
  for 5 min → subscribe again, 12 min → reconnect with a fresh login (`watchdog()`, tested). IG
  has server-side keepalives and was not changed (reconnect loops risk IG login lockouts).
- **Auto FVG indicator (2026-12-03):** "Fair Value Gaps (auto)" in Indicators → Trend. Finds
  3-candle gaps (bull: low[i] > high[i−2]; bear: high[i] < low[i−2]) with `fvgs()` in
  `indicatorMath.ts`, draws them as zones from the middle candle to where they were filled (open
  ones extend to the right edge). Settings: min gap size (% of price), filled when touched / 50% /
  fully, shrink as price fills it, show filled gaps (dimmed, dashed), max open gaps shown, colours.
  Zones are cached per data version (`engine.fvgCache`). Indicator params can now be checkboxes
  (`bool`) or choices (`options`); output style `zone` (colour only, no legend values, not an alert
  source). Next: alerts on "price enters an open FVG", FVGs from a higher timeframe.
- **Quick switcher and watchlists (2026-12-03):** typing any letter/digit outside text fields
  opens `src/QuickSwitcher.tsx`: timeframes ("15" → 15m, "60"/"1h", "240"/"4h", "d", "w"), your
  markets, and Binance / IG / Capital.com search results (selecting one adds it to the shown list
  and opens it); applies to the focused chart. Magnet shortcut moved from M to Alt+M. Watchlist:
  named lists (`src/watchlist/lists.ts`, settings.json "watchlists"; the backend still streams one
  combined list = every market in any list, removing a market from its last list stops streaming
  it), list menu (switch / new / rename / delete, columns Change % / Change / Volume 24h), filter
  box, sort by symbol / change / volume (click headers), drag to reorder, right-click flag colours /
  copy to another list / remove. New markets go next to their group.
- **Multi-chart layouts (2026-12-03):** 1, 2 side by side, 2 stacked, 1 large + 2, 2×2 (layout
  button left of the chart type picker). Each chart has its own market and timeframe; the focused
  chart (outlined) gets watchlist clicks, timeframe buttons, keyboard shortcuts, the drawing toolbar
  and the drawing bar; click a chart to focus it. Link options: same market, same timeframe,
  crosshair (on by default; other charts draw a vertical line and show that bar in the legend).
  `src/chart/chartLayout.ts` (saved in localStorage `kx.chartLayout`), `LayoutMenu.tsx`; App keeps
  `active`/`timeframe` as the focused pane's values and the rest in `chartLayout.panes`. New panes
  start on 1m / 15m / 1h / 4h of the focused market. Not done: separate windows, named layouts,
  per-chart indicator sets, resizing panes inside the grid.
- **Core indicator set (2026-12-03):** 16 more, 23 total: WMA, Hull MA, Ichimoku (cloud, shifted
  spans past the last bar), Supertrend (up/down lines), Parabolic SAR (dots), classic pivot points
  (step lines; day / week / month by chart timeframe), Keltner, Donchian, Stochastic, Stochastic
  RSI, CCI, ADX/DMI, Williams %R, ROC, MFI, OBV. Maths in `src/chart/indicatorMath.ts`, mirrored in
  `src-tauri/src/market/indicators.rs` so every output can drive alerts; Rust test
  `matches_the_ui_for_every_indicator` checks all 46 outputs against values from the TS code (same
  `WAVE` series). Indicator defs gained `group`, `fill` (bands/cloud) and default `colors`; output
  styles `dots` and `step`. Indicators dialog grouped by Trend / Momentum / Volatility / Volume.
  Next ideas: anchored VWAP / volume profile as indicators, indicator-on-indicator, higher-timeframe
  indicators, resizable indicator panes.
- **Chart types and price scales (2026-12-03):** candles, hollow candles, Heikin Ashi, bars (OHLC),
  line, area, baseline (`ChartStyle.chartType`, picker in the top bar next to Indicators, also in
  Chart settings); regular / logarithmic / percent price scale and invert (`priceScale`,
  `invertScale`; right-click menu, Alt+L / Alt+P / Alt+I, Chart settings). Mapping lives in
  `yOfPrice` / `priceOfY` (scale space via `toScale`/`fromScale` in `scale.ts`), used by drawings,
  trade lines, alerts and indicators, so everything follows log/inverted scales; panning and axis
  scaling work in scale space. Heikin Ashi in `chartTypes.ts` (cached per data version); legend,
  last price and alerts keep the real prices. Line colour/width in settings. Not done: Renko,
  range bars, point & figure (they need a non-time x axis).
- **Indicator alerts (2026-12-03):** alert on price or any indicator output on the chart (SMA,
  EMA, VWAP, Bollinger, RSI, MACD line/signal/hist, ATR) crossing / above / below a value, the price
  or another indicator, on a chosen timeframe, by default only on bar close. Rust port of the
  indicator maths in `src-tauri/src/market/indicators.rs` (same formulas/seeding as
  `src/chart/indicators.ts`); `AlertStore::on_bars` runs every second (`start_alert_timer`) on the
  newest `warmup` candles; `ensure_alert_series` loads the alert's candle series (via the shared
  `load_candles`, same as `get_candles`) on save, at start and every 30 s if missing, so alerts work
  without the chart open. Dialog: "Alert on" / "Than / with" pickers; menu "Add indicator alert…".
  Browser preview does not fire indicator alerts (backend only). Not yet seen firing live.
- **Alerts (2026-12-03):** price, trend-line and zone alerts. Backend `src-tauri/src/alerts.rs`
  (`AlertStore`, `alerts.json` in app data): checked on every live trade in the feed loop for any
  streamed (watchlist) market; conditions crossing / up / down / above / below (level, line) and
  entering / exiting / inside / outside (zone); trigger once or every time (max 1/min); expiry; log
  of the last 200 firings; desktop notification via `tauri-plugin-notification`; events
  `alerts:fired` / `alerts:changed`. UI `src/alerts/`: dialog (create/edit), Alerts tab in the bottom
  panel (list + log, pause/restart/edit/delete, sound toggle), toast + Web Audio beep on fire.
  Create from right-click "Add alert at <price>", Alt+A (crosshair price, else last), the bell on a
  selected drawing (hline/hray, trendline/ray/extended/info line/arrow, rect/price range) or the
  panel's "+ New alert". Drawing alerts follow their drawing when it moves. Level alerts show as a
  dotted line with a bell. Not verified live: desktop notification in `tauri dev` (unbundled app)
  and a real fire on a live feed; browser preview fires them from demo prices.
  Next: indicator alerts (RSI/MA cross), alert on markets outside the watchlist, drag alert lines.
- **Chart options, resizable panels, drawing edit bar (2026-12-03):** owner said options were
  missing (resize UI, hide volume, modify drawings). Added: right-click menu on the chart (reset
  view, auto scale, volume / grid / last price line toggles, hide/show/remove all drawings, drawing
  list, chart settings) and on a drawing (settings, edit text, clone, lock, hide, order, delete);
  right-click while placing cancels; right/middle button never pans or places. Floating drawing bar
  for the selected drawing (`src/chart/DrawingBar.tsx`: colour, background + opacity, width, line
  style, text, settings, lock, hide, clone, delete). New style option `volumeHeight` (Settings →
  Volume height). Splitters (`src/Splitter.tsx`): drag the gap between watchlist and chart
  (double-click or drag narrow to hide/show the watchlist) and between chart and bottom panel
  (double-click resets); sizes in localStorage `kx.layout`. Engine paints synchronously on resize.
  Not done yet: resizable indicator panes.
- **Drawing colours (2026-12-03):** owner approved colour for drawings. Palette = 6 grays + 10
  TradingView colours + custom picker (`src/chart/ColorSwatches.tsx`), used by the edit bar and the
  options panel; any `#rrggbb` is accepted when loading.
- **Drawing editing polish (2026-12-03):** owner said drawing "feels sloppy". Fixed in
  `engine.ts` / `drawings.ts`: a click on a drawing only selects it (3 px drag slop before a move or
  handle edit, so clicks no longer nudge it a bar or onto a magnet level and don't add undo steps);
  moving a drawing shifts every point by the same whole number of bars (index space, so shapes don't
  distort across weekend gaps) with free price (magnet no longer makes the body hop); Esc mid-drag
  puts it back; hovering a drawing shows its handles, round handles, the handle under the pointer
  grows, nearest handle wins inside a 9 px grab radius, hovered handles can be grabbed without
  selecting first; selected lines no longer get thicker. Next: ask the owner what still feels off.
- **Last done (2026-12-03):** Liquidity heatmap tab (owner chose Bookmap-style over a market grid).
  New "Heatmap" tab next to Candles / Footprint / Journal, own market selection (default BTCUSDT).
  Recorder now runs one combined Binance stream: `depth20` (exact top-20, unchanged for the candle
  inspector) + `depth@100ms` diffs + `aggTrade`. `providers/binance_book.rs` keeps a local full book
  (REST 5000-level snapshot + diffs, Binance's documented sync; gap → resnapshot, ≥3 s apart) and
  every second records a ±1% band bucketed at ~0.005% of price (BTC: $2–5) as a compact blob in
  `depth_bands`; live trades go to `depth_trades` (both in `depth.sqlite3`). `depth_heatmap` bins
  books × rows × columns in Rust (book held ≤3 s, gaps stay dark, 95th-percentile + sqrt brightness,
  contrast setting), sums trades per cell in SQL, returns best bid/ask per column and the latest
  book profile. Canvas `heatmapEngine.ts`: grayscale heat, green/red best bid/ask lines and
  buy/sell bubbles, bid/ask profile, follows the clock; wheel zooms with the right edge fixed, pinch
  at the cursor, drag pans time + price (4px threshold), axis drags scale, double-click price axis =
  auto, "Go live". Windows with no band fall back to top-20 books. Checks: build + 137 UI tests +
  cargo check + Clippy + 100 Rust tests; ignored live tests for book sync and recorder → storage →
  heatmap passed. Browser preview verified with labelled synthetic data. **Not yet seen in the
  desktop app**: the running app binary predates the new command and needs a restart (owner asked to
  be asked first). Gotchas: history exists only where the tab (or the candle inspector) was open;
  storage ≈ 5 KB/s per recorded symbol, no retention limit yet.
- **Last done (2026-12-01):** AI trade journal (owner asked; AI = GPT by default, switchable).
  New "Journal" tab next to Candles / Footprint. Auto-log: `useJournalTracker` hands each account
  refresh's open positions to `journal_track`; new positions become open entries (first stop kept as
  the risk for R), vanished ones are matched to the broker's closed-trade history (name + open level +
  size; retried every 2 min, given up after 1 h). Notes per trade: setup, tags, mistakes, emotion,
  plan rating, free notes (autosaved). AI review per trade (`journal_review`: trade + candles around
  it + MFE/MAE + the trader's rules) and an AI coach (`journal_coach`: stats by setup/market/weekday/
  hour/mistake/emotion + trades, report or free question). Stats strip with equity curve.
  Journal → Settings: auto-log, auto AI review on close (off by default: costs credits), stats/coach
  on/off; AI provider OpenAI (default `gpt-5-mini`) / Anthropic (`claude-sonnet-5-5`) / local
  OpenAI-compatible server (Ollama), model (list from the API), key, "my trading rules", test button.
  Storage `<app data>/journal.sqlite3`; AI config `ai.json`; keys `ai_keys.json` (0600, never sent to
  the UI). Checked in the browser preview with sample trades. **Not yet tried live:** no AI key has
  been entered and no real trade has been auto-logged; the first real close should be checked
  (matching depends on the broker's history names). Screenshots per trade are not in yet.
- **Last done (2026-12-01):** Fixed footprint-chart vertical dragging (owner request). Dragging the
  chart moves both time and price; a 4px vertical threshold avoids accidental price movement during
  sideways pans. Manual price bounds survive live updates, horizontal zoom/pan and axis scaling.
  Fit, price-axis double-click, candle focus and a new market/timeframe restore automatic fitting.
  Regression tests verify pixel movement, unchanged scale/row grouping, live-update stability,
  sideways jitter, axis scaling and reset. Build + 123 UI tests + cargo check + Clippy + 81 Rust tests
  passed (12 network tests ignored). Preview server running with hot reload; browser automation was
  unavailable this turn, so physical pointer behavior was verified through canvas event regressions.

- **Last done (2026-12-01):** TradingView-style zoom on the candle chart (owner asked). Mouse wheel /
  two-finger vertical swipe zooms with the newest bar staying in place (right edge when it is off
  screen); pinch still zooms around the fingers. Drag the time axis to zoom; drag the price axis to
  scale. Vertical chart drag moves the price and turns the new "auto" button (corner under the price
  axis) off; click it or double-click the price axis to fit again. Double-click time axis resets bar
  width; double-click on the chart no longer resets the view (Alt+R does). Arrow up/down zoom,
  left/right scroll (Shift = 10 bars). Engine tests added; checked in the browser preview.
- **Last done (2026-12-01):** Dedicated Footprint workspace, matching the owner's supplied reference
  (clarification: executed bid/ask volume inside candles, not the resting-depth inspector).
  Candles / Footprint tabs keep separate market/timeframe selections. Footprint has a full-size black
  chart, bid/sell × ask/buy cells, thin candle bodies, diagonal 3× imbalance highlights, highest-volume
  row outlines, delta and total volume. Zoom out for candles; pinch/wheel in or double-click to focus
  a candle and reveal numbers. Native WebKit pinch, drag-to-pan, price-axis scaling, grouping presets,
  zoom buttons, older-history loading, and Open window are implemented.
  Binance crypto first (owner confirmed). Aggregate trades fetched/paginated by ID, deduplicated and
  cached in `<app data>/footprint.sqlite3`; grouping happens in Rust. Partial/current candles are
  labelled. Closed cached candles regroup locally without refetching. Browser preview is synthetic.
  Checks: build + 117 UI tests + cargo check + Clippy + 81 Rust tests passed (12 network tests ignored).
  The dedicated live footprint test also passed: bid+ask quantity matches Binance kline volume.
  Browser verified tab layout, zoom-out/focus, cell rendering and standalone window route. Desktop
  relaunched with main + BTC footprint windows via a temporary dev config; the standalone native UI
  populated real trade storage (verified SQL counts and completed candle jobs). No trading actions.
- **Previous:** Fixed desktop trackpad pinch support in `ChartEngine`: handle
  WebKit gesturestart/change/end events, anchor zoom at the cursor (pointer/centre fallback), use
  cumulative scale correctly, suppress duplicate wheel events during native pinches, and keep the
  anchor stable when older history loads. Ctrl-wheel pinch still works even with horizontal delta.
  Also fixed one-pixel candle bodies disappearing at minimum spacing with wicks disabled.
  Build + 111 UI tests + cargo check + Clippy + 74 Rust tests passed (11 network tests ignored).
  Gesture handlers exercised through engine regressions; physical trackpad gestures in the native
  WKWebView cannot be driven by CUA. Existing app/Vite processes running; UI updated by hot reload.
- **Previous:** Candle depth inspector: Heatmap / Book button in chart controls.
  Binance spot full top-20 partial-book snapshots at 1s cadence, recorded locally while enabled in
  `<app data>/depth.sqlite3`. Hover a candle (or scroll beneath the cursor) for its liquidity grid and
  the last book observed within that candle; Follow latest resumes the newest candle. Missing history
  is explicitly empty, not reconstructed from OHLCV. IG/Capital.com show unsupported depth state.
  Heatmap is a separate inspector, not an overlay on the main price chart. Rust aggregates 32 price
  bins and caps display sampling at 240 observed timestamps; all snapshots remain in storage.
  Checks: build + 107 UI tests + cargo check + Clippy + 74 Rust tests passed (11 network tests ignored).
  The dedicated public `binance_live_depth_snapshot` test also passed; no broker/trading tests run.
  Browser preview verified heatmap/book rendering, earlier-candle selection, and unsupported markets
  with synthetic data clearly labelled. Desktop app relaunched with the new commands; native UI
  inspection remains unavailable to CUA for this unregistered dev binary.
- **Previous:** Drawing options (`DrawingOptions.tsx`): double-click a drawing or
  select it → Options. Monochrome line/text colours, width/dashes, shape fill/opacity, text/font,
  line extensions, custom Fibonacci retracement/extension/channel levels, exact time/price anchors,
  names, lock/unlock, hide/show, duplicate, delete, front/back ordering and a recoverable Objects list.
  Undo/redo buttons and Cmd/Ctrl-Z, Cmd/Ctrl-Shift-Z / Ctrl-Y; edits persist per symbol in the existing
  drawing JSON. Old drawings retain defaults. History is session-only and resets on symbol change.
  Build + 103 UI tests + cargo check + Clippy + 70 Rust tests passed (10 network tests ignored).
  Browser verified styling/text, duplication, locks, visibility, reload persistence, coordinate edits,
  undo and redo. Preview test objects removed. Desktop app receives the UI through hot reload.
- **Previous:** Hold Shift for horizontal, vertical, or 45° line segments when
  placing/dragging trend lines, rays, extended/info/angle lines, arrows, polylines, and paths;
  also works when dragging either endpoint. Shift takes precedence over OHLC magnet snapping.
  Press/release updates the preview without moving the mouse; window blur resets the modifier.
  Browser verified a horizontal Shift line; build + 90 UI tests + cargo check + Clippy + 70 Rust
  tests passed (10 network tests ignored). Drawing batch 2 remains next.
- **Previous:** Drawing magnet: clearer horseshoe icon and On/Off label in the
  toolbar, accessible pressed state, M shortcut (ignored in text/select fields and with modifiers),
  local preference `kx.drawMagnet`, and a square marker at the snapped OHLC anchor during drawing
  placement/handle edits. Existing 30px snapping radius retained; freehand paths stay unsnapped.
  Browser verified button, shortcut, and reload persistence; build + 80 UI tests + cargo check +
  Clippy + 70 Rust tests passed (10 network tests ignored). Drawing batch 2 remains next.
- **Previous:** Capital.com phase 2, trading. Trading types moved to
  `src-tauri/src/providers/trading.rs`; commands are broker-aware (`dealing_info`, `place_order`,
  `account`, `history`, `close_position`, `cancel_order`, `amend_position`, `amend_order`, each with a
  `broker` argument). Capital.com: market orders `POST /positions`, pending `POST /workingorders`
  (real-price levels), confirms, close/cancel via DELETE, amend via PUT, sizes rounded to the market's
  `minSizeIncrement` (EUR/USD 100 units), min stop from `minStopOrProfitDistance` (percent of price),
  FX to account currency via the FX market. UI: ticket/chart lines/account panel work for IG and
  Capital.com; panel has an IG / Capital.com switch; Capital.com account is polled every 10s (its
  stream has prices only). Read-only parts verified on the owner's Capital.com demo ($1,000, USD).
  **No Capital.com order has been sent yet** — the owner places the first one.
- **Capital.com guaranteed stops:** the owner's first demo order was rejected with
  `error.validation.guaranteed-stop-loss.required` (account requires guaranteed stops). The ticket now
  has a "Guaranteed stop" option (Capital.com), switches it on and explains when the broker demands it,
  remembers that per broker, and checks `minGuaranteedStopDistance` (EUR/USD ≈ 10.9 pips, gold ≈ 90).
  SL/TP amends keep the position's guaranteed flag.
- Owner's Capital.com demo order with a guaranteed stop was **accepted** (2026-12-01): trading through
  Capital.com verified end to end.
- **Drawing tools, batch 1 (2026-12-01):** 60 TradingView-style tools in `src/chart/drawings.ts`
  (`TOOLS` registry): lines (info, extended, angle, horizontal ray, cross), parallel/flat channels,
  regression trend, pitchfork + Schiff, fib extension/channel/time zones/speed fan/circles, Gann box and
  fan, XABCD/cypher/ABCD/H&S/triangle/three drives, Elliott waves, cyclic lines, time cycles, sine,
  price/date/date+price range, anchored VWAP, fixed range volume profile, circle/ellipse/triangle/arc,
  polyline/path (double-click or Enter to finish), arrows, brush, highlighter, note, callout, price
  label, flag. Toolbar is grouped with flyout menus (arrow in the corner or right-click); each group
  remembers the last tool. Checked in the browser preview (channel, XABCD, volume profile, VWAP,
  polyline, brush). Not yet tried in the desktop app by the owner.
- **Next step:** footprint workspace refinements (saved viewport/layouts and more custom settings),
  then more footprint-capable execution feeds. The separate resting-depth inspector can later gain
  deeper coverage, a main-chart overlay and per-snapshot replay. Drawing defaults/alerts remain pending.
- **Earlier:** indicators; editable watchlist + TradingView import; local candle storage.
- **Before that:** editable watchlist + TradingView import; local candle storage.
- **Before that:** local candle storage (SQLite) finished from the Codex WIP.
- **Earlier today:** Codex session added CI and fixed two review findings (committed by Claude);
  chart settings + the owner's TradingView preset; redesign; IG trading.
- **Next step:** more indicators (Stochastic, Ichimoku, Supertrend),
  per-chart indicator sets. Decide review follow-up 3 with the owner.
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
  - Capital.com login: `CAPITAL_IDENTIFIER` must be the email Capital.com has on file. The owner signs
    in with Apple, so it is an `@privaterelay.appleid.com` address, not their own email.
    `CAPITAL_PASSWORD` is the API key's custom password. Wrong values → `error.invalid.details`.
  - Capital.com `?epics=` returns `marketDetails[]` (instrument + snapshot), search returns `markets[]`.
  - IG streaming: `MARKET:{epic}` → REQERR 21 "Invalid group" on this account; `CHART:{epic}:TICK`
    and `CHART:{epic}:1MINUTE`/`HOUR` work.
  - Candle series are only built for symbol/timeframe pairs the UI has requested via `get_candles`.
  - Streamed symbols come from the watchlist (`watch` channels in `lib.rs`); `DEFAULT_CRYPTO` /
    `ig::DEFAULT_MARKETS` are only the first-start defaults.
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
- [x] Local storage of candles (SQLite; see DECISIONS.md)
- [ ] Add Bybit, Coinbase, Kraken providers

## Milestone 2: Chart engine

- [x] Candlestick chart with pan / zoom / crosshair (draws only visible bars)
- [x] Price and time axes, live last-price line, OHLCV legend
- [x] Timeframe switcher
- [x] Volume pane
- [x] Load older history when scrolling back
- [x] Vertical price zoom (drag price axis; double-click resets)
- [ ] Keyboard shortcuts for chart (arrows pan, +/- zoom, Home = latest)
- [x] Multiple chart panes / split layouts (1–4 charts, linked market / timeframe / crosshair)

## Milestone 3: Forex, metals, oil (IG)

- [x] IG provider (replaces the OANDA plan): login via `.env`, epic lookup, mid-price history,
      Lightstreamer streaming of bid/offer ticks → candles for any timeframe
- [x] Verify IG provider against the owner's demo account (live test)
- [ ] Show market open/closed state from IG `MARKET_STATE`
- [ ] Dukascopy historical tick import (free deep history, saves IG allowance)
- [x] Session markers (Asia / London / New York); market-closed handling for weekends still to do

## Milestone 4: Workspace (all free, all unlimited)

- [x] Watchlist: add (search Binance + IG), remove, saved locally, live subscribe/unsubscribe
- [x] Import TradingView watchlist export
- [x] Multiple named watchlists, drag to reorder, custom columns (plus flags, filter, sort)
- [x] Drawings: trendline, horizontal/vertical line, ray, rectangle, fib retracement, text; saved per symbol
- [x] TradingView drawing set (60 tools: lines, channels, pitchforks, fib/Gann, patterns, Elliott, cycles, measure, VWAP, volume profile, shapes, brush, notes) with grouped flyout toolbar
- [x] Long/Short position tool: entry, target, stop, R:R, distances and %
- [x] Drawing options: undo/redo, colours/line styles, fills/text, extend lines, coordinates, lock,
      hide/show all, duplicate, front/back ordering, object list
- [x] Drawing alerts on lines (plus price and zone alerts; indicator alerts still to do)
- [x] Order ticket from the position tool (IG): market/limit/stop, risk-based size, TP/SL
- [x] Verify a real demo order end to end (owner)
- [x] Account panel: positions, orders, history, activity; close / cancel
- [x] Show open positions and orders on the chart; drag stop/target/order level to modify them
- [x] Live P&L for open positions (panel)
- [x] Indicators: 23 (SMA, EMA, WMA, HMA, VWAP, Bollinger, Keltner, Donchian, Ichimoku, Supertrend, SAR, pivots, RSI, MACD, Stoch, Stoch RSI, CCI, ADX, %R, ROC, MFI, OBV, ATR); unlimited, editable, saved
- [ ] Layouts / workspaces saved and restored, multi-window support
- [x] Quick switcher (type to search markets / timeframes); full command palette still to do

## Milestone 5: Settings

- [x] Chart settings: candle colours, borders, wicks, body width, background, grid, volume, crosshair
- [ ] Settings for drawings (default colours, line widths), price scale (log/percent), time zone
- [ ] Workspace layouts saved and restored

## Order flow

- [x] Dedicated footprint tab and pop-out chart window (Binance executed trades)
- [x] Zoom-dependent bid × ask price rows, candle delta/volume, diagonal imbalances, POC outline
- [x] Local trade-ID deduplication, progressive pagination, complete/partial state, price regrouping
- [ ] Persistent per-window footprint layouts and settings; further execution-data providers

### Resting-depth inspection

- [x] Opt-in Binance spot top-20 book snapshots with local recording
- [x] Candle hover / scroll inspection: liquidity heatmap and last recorded book in candle
- [x] Monochrome heat intensity, missing/stale/unsupported states, clearly synthetic browser preview
- [x] Full-depth local book (REST snapshot + diff stream), ±1% bucketed band recorded each second
- [x] Dedicated liquidity heatmap tab: depth over time, best bid/ask, trade bubbles, book profile
- [ ] Heatmap: storage retention setting, finer bands when zoomed in, volume-profile/delta panes
- [ ] Heatmap overlay on the main chart, snapshot replay within a candle
- [ ] Multi-symbol/background recording and historical depth imports

## Later

- Alerts (price, indicator, drawing-cross) with desktop notifications
- Custom indicators and strategies in a real scripting language
- Bar replay and tick-accurate backtesting on local data
- Order flow on crypto: footprint, volume profile, order book heatmap, time & sales
- AI query layer over local data ("show every time X happened")
- Stocks and futures via user-supplied data feeds
