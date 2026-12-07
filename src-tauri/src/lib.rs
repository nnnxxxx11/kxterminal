mod ai;
mod applog;
mod alerts;
mod calendar;
mod journal;
mod market;
mod providers;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;

use market::depth::{DepthInspection, DepthStore, Heatmap, HeatmapRequest};
use market::engine::{CandleUpdate, Engine};
use market::footprint::{FootprintBar, FootprintService};
use market::model::{
    Candle, Exchange, FeedState, FeedStatus, Instrument, SymbolId, Ticker, Timeframe,
};
use market::storage::{CandleStore, Refresh, plan_refresh};
use market::watchlist::{self, WatchItem};
use providers::binance_depth::{self, DepthEvent};
use providers::capital::{CapitalClient, CapitalConfig};
use providers::ig::{
    AccountHistory, AccountSnapshot, Allowance, DealResult, DealingInfo, IgClient, IgConfig,
    OrderAmend, OrderRequest,
};
use providers::{FeedEvent, binance, capital, ig};
use tokio::sync::watch;

/// Crypto symbols streamed at startup. Becomes user-editable with watchlists (Milestone 4).
const DEFAULT_CRYPTO: &[&str] = &["BTCUSDT", "ETHUSDT", "SOLUSDT"];

/// How often batched candle updates are pushed to the UI.
const CANDLE_PUSH_INTERVAL: Duration = Duration::from_millis(100);

/// Event names the UI listens to (see `src/lib/market.ts`).
mod events {
    pub const TICKER: &str = "market:ticker";
    pub const CANDLES: &str = "market:candles";
    pub const STATUS: &str = "market:status";
    pub const INSTRUMENTS: &str = "market:instruments";
    pub const ACCOUNT: &str = "account:balance";
    pub const TRADE: &str = "account:trade";
    pub const ALERT_FIRED: &str = "alerts:fired";
    pub const ALERTS_CHANGED: &str = "alerts:changed";
}

/// Candles read from local storage when a chart opens (stored history is free).
const STORED_LOAD: usize = 2_000;

struct AppState {
    engine: Arc<Engine>,
    http: reqwest::Client,
    /// Local candle history; `None` if the database could not be opened (app still works).
    store: Option<CandleStore>,
    watchlist: Arc<WatchlistState>,
    /// Binance pair list for search, fetched on first use.
    footprint: Option<FootprintService>,
    depth_store: Option<DepthStore>,
    depth_target: watch::Sender<Option<String>>,
    pairs: tokio::sync::Mutex<Option<Vec<binance::PairHit>>>,
    /// `None` when IG credentials are missing from `.env`.
    ig: Option<Arc<IgClient>>,
    /// `None` when Capital.com credentials are missing from `.env`.
    capital: Option<Arc<CapitalClient>>,
    /// Trade journal; `None` if its database could not be opened.
    journal: Option<Arc<journal::JournalStore>>,
    ai: Arc<ai::Ai>,
    alerts: Arc<alerts::AlertStore>,
    calendar: Arc<calendar::Calendar>,
}

#[derive(Serialize)]
struct AppInfo {
    name: &'static str,
    version: &'static str,
}

/// Enable recording only for the active Binance symbol. No broker account calls.
#[tauri::command]
fn set_depth_target(state: State<'_, AppState>, symbol: Option<String>) -> Result<(), String> {
    let symbol = symbol.map(|s| s.to_ascii_uppercase());
    if let Some(s) = &symbol
        && (s.len() > 30 || s.is_empty() || !s.bytes().all(|c| c.is_ascii_alphanumeric()))
    {
        return Err("invalid depth symbol".into());
    }
    if state.depth_store.is_none() {
        return Err("local order-book storage is unavailable".into());
    }
    state.depth_target.send_if_modified(|current| {
        if *current == symbol {
            false
        } else {
            *current = symbol;
            true
        }
    });
    Ok(())
}

#[tauri::command]
async fn inspect_depth(
    state: State<'_, AppState>,
    exchange: Exchange,
    symbol: String,
    start: i64,
    timeframe: Timeframe,
) -> Result<DepthInspection, String> {
    let end = start
        .checked_add(timeframe.millis())
        .ok_or("invalid candle time")?;
    state
        .depth_store
        .as_ref()
        .ok_or("local order-book storage is unavailable")?
        .read(SymbolId::new(exchange, &symbol), start, end)
        .await
}

/// Liquidity heatmap: recorded resting depth over time plus live trades, binned in Rust.
#[tauri::command]
async fn depth_heatmap(
    state: State<'_, AppState>,
    exchange: Exchange,
    symbol: String,
    request: HeatmapRequest,
) -> Result<Heatmap, String> {
    state
        .depth_store
        .as_ref()
        .ok_or("local order-book storage is unavailable")?
        .heatmap(SymbolId::new(exchange, &symbol), request)
        .await
}

/// Executed volume, not resting depth. Provider-specific trade parsing stays in Rust.
#[tauri::command]
async fn candle_footprint(
    state: State<'_, AppState>,
    exchange: Exchange,
    symbol: String,
    start: i64,
    timeframe: Timeframe,
    step: f64,
) -> Result<FootprintBar, String> {
    if exchange != Exchange::Binance {
        return Err(
            "This provider has no aggressor-side trade feed. Select a Binance spot market.".into(),
        );
    }
    state
        .footprint
        .as_ref()
        .ok_or("local trade storage unavailable")?
        .load(
            &state.http,
            symbol.to_ascii_uppercase(),
            start,
            timeframe,
            step,
        )
        .await
}

/// Basic app metadata, used by the UI status bar.
#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: env!("CARGO_PKG_NAME"),
        version: env!("CARGO_PKG_VERSION"),
    }
}

/// Current feed connection states (events sent before the UI loaded are otherwise missed).
#[tauri::command]
fn feed_status(state: State<'_, AppState>) -> Vec<FeedStatus> {
    state.engine.statuses()
}

/// "Retry now" on the feed banner: skip the rest of a provider's reconnect backoff.
#[tauri::command]
fn feed_retry(exchange: Exchange) {
    providers::retry_now(exchange);
}

/// Latest tickers for all streamed symbols.
#[tauri::command]
fn tickers(state: State<'_, AppState>) -> Vec<Ticker> {
    state.engine.tickers()
}

/// Watchlist entries, with provider symbols once resolved.
#[tauri::command]
fn instruments(state: State<'_, AppState>) -> Vec<Instrument> {
    state.engine.instruments()
}

/// Remaining IG price-history allowance (IG allows ~10,000 points per week).
#[tauri::command]
fn ig_allowance(state: State<'_, AppState>) -> Option<Allowance> {
    state.ig.as_ref().and_then(|c| c.allowance())
}

fn capital_client(state: &AppState) -> Result<&Arc<CapitalClient>, String> {
    state
        .capital
        .as_ref()
        .ok_or_else(|| "Capital.com is not configured: fill in .env and restart".to_string())
}

fn ig_client(state: &AppState) -> Result<&Arc<IgClient>, String> {
    state
        .ig
        .as_ref()
        .ok_or_else(|| "IG is not configured: fill in .env and restart".to_string())
}

/// Candles for a symbol. The first request for a symbol/timeframe loads stored history
/// and fetches only what's missing from the provider (see `plan_refresh`); after that the
/// series is kept live and served from memory.
#[tauri::command]
async fn get_candles(
    state: State<'_, AppState>,
    exchange: Exchange,
    symbol: String,
    timeframe: Timeframe,
) -> Result<Vec<Candle>, String> {
    load_candles(&state, exchange, symbol, timeframe).await
}

/// `get_candles` without the Tauri wrapper, so background tasks (indicator alerts) can load
/// a series too.
async fn load_candles(
    state: &AppState,
    exchange: Exchange,
    symbol: String,
    timeframe: Timeframe,
) -> Result<Vec<Candle>, String> {
    let id = SymbolId::new(exchange, &symbol);
    if let Some(c) = state.engine.candles(&id, timeframe) {
        return Ok(c);
    }
    let stored = match &state.store {
        Some(store) => store
            .read_recent(id.clone(), timeframe, STORED_LOAD)
            .await
            .unwrap_or_else(|e| {
                log::warn!("reading stored candles failed: {e}");
                Vec::new()
            }),
        None => Vec::new(),
    };
    let now = now_ms();
    // Free = no weekly history allowance, so the latest page is simply re-fetched.
    let (page, free) = match exchange {
        Exchange::Binance => (binance::MAX_KLINES, true),
        Exchange::Ig => (ig::HISTORY_PAGE, false),
        Exchange::Capital => (capital::HISTORY_PAGE, true),
    };
    let plan = plan_refresh(stored.last().map(|c| c.time), now, timeframe, page, free);
    let fetched = match (exchange, plan) {
        (Exchange::Binance, _) => {
            binance::fetch_klines(&state.http, &id.symbol, timeframe, page, None).await
        }
        (Exchange::Ig, Refresh::Latest) => {
            ig_client(state)?
                .fetch_prices(&id.symbol, timeframe, page, None)
                .await
        }
        (Exchange::Ig, Refresh::Since(from)) => {
            ig_client(state)?
                .fetch_since(&id.symbol, timeframe, from)
                .await
        }
        (Exchange::Capital, _) => {
            capital_client(state)?
                .fetch_prices(&id.symbol, timeframe, page, None)
                .await
        }
    };
    let fetched = match fetched {
        Ok(f) => f,
        // Offline or rate-limited: stored history is still worth showing.
        Err(e) if !stored.is_empty() => {
            log::warn!("history refresh failed, showing stored candles: {e}");
            Vec::new()
        }
        Err(e) => {
            log::warn!("loading {} {timeframe:?} candles failed: {e}", id.symbol);
            return Err(e);
        }
    };
    if let Some(store) = &state.store {
        let covered = match plan {
            Refresh::Since(from) => Some((from, now)),
            Refresh::Latest => fetched.first().map(|c| (c.time, now)),
        };
        if let Err(e) = store
            .write_history(id.clone(), timeframe, fetched.clone(), now, covered)
            .await
        {
            log::warn!("saving candles failed: {e}");
        }
    }
    // Stored first, then the fresh fetch (provider data wins where they overlap).
    state.engine.load_history(&id, timeframe, stored);
    Ok(state.engine.load_history(&id, timeframe, fetched))
}

/// One page of candles that opened before `before` (ms), oldest first, for scrolling
/// back in history: from local storage when available, else from the provider (and then
/// stored). Also merged into the live series. Empty means no older data.
#[tauri::command]
async fn load_older_candles(
    state: State<'_, AppState>,
    exchange: Exchange,
    symbol: String,
    timeframe: Timeframe,
    before: i64,
) -> Result<Vec<Candle>, String> {
    let id = SymbolId::new(exchange, &symbol);
    let page_size = match exchange {
        Exchange::Binance => binance::MAX_KLINES,
        Exchange::Ig => ig::HISTORY_PAGE,
        Exchange::Capital => capital::HISTORY_PAGE,
    };
    if let Some(store) = &state.store {
        match store
            .read_older(id.clone(), timeframe, before, page_size as usize)
            .await
        {
            Ok(cached) if !cached.is_empty() => {
                state.engine.load_history(&id, timeframe, cached.clone());
                return Ok(cached);
            }
            Ok(_) => {}
            Err(e) => log::warn!("reading stored candles failed: {e}"),
        }
    }
    let page = match exchange {
        Exchange::Binance => {
            binance::fetch_klines(
                &state.http,
                &id.symbol,
                timeframe,
                page_size,
                Some(before - 1),
            )
            .await?
        }
        Exchange::Ig => {
            ig_client(&state)?
                .fetch_prices(&id.symbol, timeframe, page_size, Some(before))
                .await?
        }
        Exchange::Capital => {
            capital_client(&state)?
                .fetch_prices(&id.symbol, timeframe, page_size, Some(before))
                .await?
        }
    };
    if let Some(store) = &state.store {
        let covered = page.first().map(|c| (c.time, before));
        if let Err(e) = store
            .write_history(id.clone(), timeframe, page.clone(), now_ms(), covered)
            .await
        {
            log::warn!("saving candles failed: {e}");
        }
    }
    state.engine.load_history(&id, timeframe, page.clone());
    Ok(page)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---- Trading (IG and Capital.com) -------------------------------------------------------
// Every trading command names the broker; nothing is sent unless the user confirmed it in the UI.

fn no_trading(broker: Exchange) -> String {
    format!("trading is not available for {broker:?}")
}

/// Account balance, contract specs and dealing rules for the order ticket.
#[tauri::command]
async fn dealing_info(
    state: State<'_, AppState>,
    broker: Exchange,
    epic: String,
) -> Result<DealingInfo, String> {
    match broker {
        Exchange::Ig => ig_client(&state)?
            .dealing_info(&epic)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Capital => capital_client(&state)?
            .dealing_info(&epic)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Binance => Err(no_trading(broker)),
    }
}

/// Send an order and return its deal confirmation. Only called after the user pressed the
/// order ticket's confirm button.
#[tauri::command]
async fn place_order(
    state: State<'_, AppState>,
    broker: Exchange,
    order: OrderRequest,
) -> Result<DealResult, String> {
    log::info!("placing {broker:?} order: {order:?}");
    let result = match broker {
        Exchange::Ig => ig_client(&state)?
            .place_order(&order)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Capital => capital_client(&state)?
            .place_order(&order)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Binance => Err(no_trading(broker)),
    };
    deal_outcome("place order", &result);
    result
}

/// Log what the broker answered to a dealing request, so rejections show up in the log.
fn deal_outcome(what: &str, result: &Result<DealResult, String>) {
    match result {
        Ok(r) if r.status == "ACCEPTED" => log::info!("{what}: accepted ({})", r.reason),
        Ok(r) => log::warn!("{what}: {} ({})", r.status, r.reason),
        Err(e) => log::warn!("{what} failed: {e}"),
    }
}

/// Balance, open positions and pending orders.
#[tauri::command]
async fn account(state: State<'_, AppState>, broker: Exchange) -> Result<AccountSnapshot, String> {
    match broker {
        Exchange::Ig => ig_client(&state)?
            .account_snapshot()
            .await
            .map_err(|e| e.to_string()),
        Exchange::Capital => capital_client(&state)?
            .account_snapshot()
            .await
            .map_err(|e| e.to_string()),
        Exchange::Binance => Err(no_trading(broker)),
    }
}

/// Closed trades and activity log since `from` (ms).
#[tauri::command]
async fn history(
    state: State<'_, AppState>,
    broker: Exchange,
    from: i64,
) -> Result<AccountHistory, String> {
    match broker {
        Exchange::Ig => ig_client(&state)?
            .history(from)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Capital => capital_client(&state)?
            .history(from)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Binance => Err(no_trading(broker)),
    }
}

// ---- Trade journal and AI ------------------------------------------------------

fn journal_store(state: &AppState) -> Result<&Arc<journal::JournalStore>, String> {
    state
        .journal
        .as_ref()
        .ok_or_else(|| "The trade journal database could not be opened (see the log)".to_string())
}

/// This week's and next week's economic calendar (cached on disk, refreshed hourly).
#[tauri::command]
async fn calendar_events(state: State<'_, AppState>, force: Option<bool>) -> Result<calendar::CalendarView, String> {
    let cal = state.calendar.clone();
    Ok(cal.events(&state.http, now_ms(), force.unwrap_or(false)).await)
}

#[tauri::command]
fn alerts_list(state: State<'_, AppState>) -> alerts::AlertsView {
    state.alerts.view()
}

#[tauri::command]
fn alert_save(app: AppHandle, state: State<'_, AppState>, alert: alerts::Alert) -> Result<alerts::Alert, String> {
    let saved = state.alerts.save(alert, now_ms())?;
    let _ = app.emit(events::ALERTS_CHANGED, ());
    // Indicator alerts need the candle series of their timeframe kept live.
    tauri::async_runtime::spawn(ensure_alert_series(app.clone()));
    Ok(saved)
}

#[tauri::command]
fn alert_delete(app: AppHandle, state: State<'_, AppState>, id: String) {
    state.alerts.delete(&id);
    let _ = app.emit(events::ALERTS_CHANGED, ());
}

#[tauri::command]
fn alerts_clear_log(app: AppHandle, state: State<'_, AppState>) {
    state.alerts.clear_log();
    let _ = app.emit(events::ALERTS_CHANGED, ());
}

/// Load (once) the candle series that active indicator alerts watch, so their timeframe is
/// kept live even when no chart shows it. Series that fail (feed not connected yet) are
/// retried by the alert timer.
async fn ensure_alert_series(app: AppHandle) {
    let state = app.state::<AppState>();
    for (sym, tf, need) in state.alerts.watched_series() {
        let loaded = state.engine.candles_len(&sym, tf);
        if loaded >= need.min(500) {
            continue;
        }
        if let Err(e) = load_candles(&state, sym.exchange, sym.symbol.clone(), tf).await {
            log::warn!("loading candles for an indicator alert failed ({} {:?}): {e}", sym.symbol, tf);
        }
    }
}

/// Indicator alerts: checked once a second on the live candle series; missing series are
/// (re)loaded every 30 s.
fn start_alert_timer(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        let mut n: u64 = 0;
        loop {
            tick.tick().await;
            if n.is_multiple_of(30) {
                ensure_alert_series(app.clone()).await;
            }
            n += 1;
            let state = app.state::<AppState>();
            let out = state.alerts.on_bars(now_ms(), |sym, tf, need| state.engine.tail(sym, tf, need));
            for fired in &out.fired {
                log::info!("alert fired: {}", fired.text);
                let _ = app.emit(events::ALERT_FIRED, fired);
                notify_alert(&app, fired);
            }
            if out.changed {
                let _ = app.emit(events::ALERTS_CHANGED, ());
            }
        }
    });
}

/// Desktop notification for a fired alert (the UI also shows a toast and plays a sound).
fn notify_alert(app: &AppHandle, fired: &alerts::Fired) {
    use tauri_plugin_notification::NotificationExt;
    if let Err(e) = app.notification().builder().title(format!("Alert: {}", fired.label)).body(&fired.text).show() {
        log::warn!("alert notification failed: {e}");
    }
}

/// Desktop notification asked for by the UI (formula alerts run there). Text is capped so a
/// runaway caller cannot flood the notification centre with huge messages.
#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    let cap = |s: &str, n: usize| s.chars().take(n).collect::<String>();
    app.notification()
        .builder()
        .title(cap(&title, 120))
        .body(cap(&body, 400))
        .show()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn journal_list(state: State<'_, AppState>) -> Result<Vec<journal::Entry>, String> {
    journal_store(&state)?.list()
}

#[tauri::command]
fn journal_save(state: State<'_, AppState>, entry: journal::Entry) -> Result<journal::Entry, String> {
    let entry = journal::Entry {
        updated_at: now_ms(),
        ..entry
    };
    journal_store(&state)?.save(&entry)?;
    Ok(entry)
}

#[tauri::command]
fn journal_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    journal_store(&state)?.delete(&id)
}

/// Auto-log: record the broker's open positions; returns trades that just closed.
#[tauri::command]
async fn journal_track(
    state: State<'_, AppState>,
    broker: Exchange,
    positions: Vec<journal::Tracked>,
    currency: String,
) -> Result<Vec<journal::Entry>, String> {
    let store = journal_store(&state)?.clone();
    let key = exchange_name(broker);
    let now = now_ms();
    if !store.track(key, &positions, &currency, now)? {
        return Ok(Vec::new());
    }
    let from = store.pending_since(key)?.unwrap_or(now) - 86_400_000;
    let trades = match history(state.clone(), broker, from).await {
        Ok(h) => h.trades,
        Err(e) => {
            log::warn!("journal: {key} history failed: {e}");
            Vec::new()
        }
    };
    store.apply_history(key, &trades, now)
}

fn exchange_name(e: Exchange) -> &'static str {
    match e {
        Exchange::Binance => "binance",
        Exchange::Ig => "ig",
        Exchange::Capital => "capital",
    }
}

/// Candles around a journal trade, at a timeframe that fits its length.
async fn trade_candles(state: &State<'_, AppState>, e: &journal::Entry) -> (Vec<Candle>, Timeframe) {
    let end = e.closed_at.unwrap_or_else(now_ms);
    let tf = journal::review_timeframe(end - e.opened_at);
    let exchange = match e.broker.as_str() {
        "ig" => Exchange::Ig,
        "capital" => Exchange::Capital,
        "binance" => Exchange::Binance,
        _ => return (Vec::new(), tf),
    };
    let (from, to) = (e.opened_at - 40 * tf.millis(), end + 15 * tf.millis());
    let in_window = |list: Vec<Candle>| -> Vec<Candle> {
        let mut v: Vec<Candle> = list.into_iter().filter(|c| c.time >= from && c.time <= to).collect();
        if v.len() > 220 {
            v.drain(..v.len() - 220);
        }
        v
    };
    let id = SymbolId::new(exchange, &e.epic);
    let mut candles = match &state.store {
        Some(store) => in_window(store.read_older(id, tf, to + 1, 600).await.unwrap_or_default()),
        None => Vec::new(),
    };
    if candles.len() < 5 {
        candles = in_window(
            get_candles(state.clone(), exchange, e.epic.clone(), tf)
                .await
                .unwrap_or_default(),
        );
    }
    (candles, tf)
}

/// AI review of one trade; saved on the entry.
#[tauri::command]
async fn journal_review(
    state: State<'_, AppState>,
    id: String,
    tz_offset_min: i64,
) -> Result<journal::Entry, String> {
    let store = journal_store(&state)?.clone();
    let mut entry = store.get(&id)?.ok_or("This trade is no longer in the journal")?;
    let (candles, tf) = trade_candles(&state, &entry).await;
    if let Some((mfe, mae)) = journal::excursions(&entry, &candles, tf.millis()) {
        entry.mfe = Some(mfe);
        entry.mae = Some(mae);
    }
    let config = state.ai.config();
    let (system, user) = journal::review_prompt(&entry, &candles, tf, &config.rules, tz_offset_min);
    let review = state.ai.complete(&system, &user, 4000).await?;
    // Notes may have changed while the model was thinking: keep them, add the review.
    let mut latest = store.get(&id)?.unwrap_or(entry.clone());
    latest.ai_review = Some(review);
    latest.ai_model = Some(config.model());
    latest.ai_reviewed_at = Some(now_ms());
    latest.mfe = entry.mfe;
    latest.mae = entry.mae;
    latest.updated_at = now_ms();
    store.save(&latest)?;
    Ok(latest)
}

/// AI coach over the journal (optionally only trades opened in [from, to]).
#[tauri::command]
async fn journal_coach(
    state: State<'_, AppState>,
    question: String,
    from: Option<i64>,
    to: Option<i64>,
    tz_offset_min: i64,
) -> Result<String, String> {
    let entries: Vec<journal::Entry> = journal_store(&state)?
        .list()?
        .into_iter()
        .filter(|e| from.is_none_or(|f| e.opened_at >= f) && to.is_none_or(|t| e.opened_at <= t))
        .collect();
    if !entries.iter().any(|e| e.status == "closed") {
        return Err("No closed trades in this period yet".into());
    }
    let config = state.ai.config();
    let (system, user) = journal::coach_prompt(&entries, &question, &config.rules, tz_offset_min);
    state.ai.complete(&system, &user, 6000).await
}

#[tauri::command]
fn ai_config(state: State<'_, AppState>) -> ai::AiConfigView {
    state.ai.view()
}

#[tauri::command]
fn ai_save_config(state: State<'_, AppState>, config: ai::AiConfig) -> Result<ai::AiConfigView, String> {
    state.ai.save_config(&config)?;
    Ok(state.ai.view())
}

/// Save the API key for a provider (`None` removes it). The key never goes back to the UI.
#[tauri::command]
fn ai_set_key(
    state: State<'_, AppState>,
    provider: ai::Provider,
    key: Option<String>,
) -> Result<ai::AiConfigView, String> {
    state.ai.set_key(provider, key)?;
    Ok(state.ai.view())
}

#[tauri::command]
async fn ai_models(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state.ai.models().await
}

/// Tiny request to check key, model and connection.
#[tauri::command]
async fn ai_test(state: State<'_, AppState>) -> Result<String, String> {
    state
        .ai
        .complete("Reply with exactly: OK", "Connection test", 400)
        .await
}

/// Close an open position at market. Only called after the user confirmed in the account panel.
#[tauri::command]
async fn close_position(
    state: State<'_, AppState>,
    broker: Exchange,
    deal_id: String,
) -> Result<DealResult, String> {
    log::info!("closing {broker:?} position {deal_id}");
    let result = match broker {
        Exchange::Ig => ig_client(&state)?
            .close_position(&deal_id)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Capital => capital_client(&state)?
            .close_position(&deal_id)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Binance => Err(no_trading(broker)),
    };
    deal_outcome("close position", &result);
    result
}

/// Cancel a pending order. Only called after the user confirmed in the account panel.
#[tauri::command]
async fn cancel_order(
    state: State<'_, AppState>,
    broker: Exchange,
    deal_id: String,
) -> Result<DealResult, String> {
    log::info!("cancelling {broker:?} order {deal_id}");
    let result = match broker {
        Exchange::Ig => ig_client(&state)?
            .cancel_order(&deal_id)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Capital => capital_client(&state)?
            .cancel_order(&deal_id)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Binance => Err(no_trading(broker)),
    };
    deal_outcome("cancel order", &result);
    result
}

/// Move an open position's stop / take profit. Only called after the user confirmed on the chart.
#[tauri::command]
async fn amend_position(
    state: State<'_, AppState>,
    broker: Exchange,
    deal_id: String,
    epic: String,
    stop: Option<f64>,
    limit: Option<f64>,
) -> Result<DealResult, String> {
    log::info!("amending {broker:?} position {deal_id}: stop {stop:?} limit {limit:?}");
    let result = match broker {
        Exchange::Ig => ig_client(&state)?
            .amend_position(&deal_id, &epic, stop, limit)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Capital => capital_client(&state)?
            .amend_position(&deal_id, stop, limit)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Binance => Err(no_trading(broker)),
    };
    deal_outcome("amend position", &result);
    result
}

/// Move a pending order's level / stop / take profit. Only called after the user confirmed on the chart.
#[tauri::command]
async fn amend_order(
    state: State<'_, AppState>,
    broker: Exchange,
    amend: OrderAmend,
) -> Result<DealResult, String> {
    log::info!("amending {broker:?} order: {amend:?}");
    let result = match broker {
        Exchange::Ig => ig_client(&state)?
            .amend_order(&amend)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Capital => capital_client(&state)?
            .amend_order(&amend)
            .await
            .map_err(|e| e.to_string()),
        Exchange::Binance => Err(no_trading(broker)),
    };
    deal_outcome("amend order", &result);
    result
}

/// Folder for saved drawings: `<app data>/drawings/`.
fn drawings_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("drawings");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    Ok(dir)
}

/// File name for a chart key like `ig:CS.D.EURUSD.CFD.IP` (only safe characters kept).
fn drawings_file(key: &str) -> String {
    let safe: String = key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("{safe}.json")
}

/// Saved drawings for one chart (JSON array), or `[]` if none.
#[tauri::command]
fn load_drawings(app: AppHandle, key: String) -> Result<String, String> {
    let path = drawings_dir(&app)?.join(drawings_file(&key));
    match std::fs::read_to_string(&path) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("[]".into()),
        Err(e) => Err(format!("cannot read {}: {e}", path.display())),
    }
}

/// Save drawings for one chart. Written to a temp file first so a crash never leaves half a file.
#[tauri::command]
fn save_drawings(app: AppHandle, key: String, json: String) -> Result<(), String> {
    let value: serde_json::Value =
        serde_json::from_str(&json).map_err(|e| format!("invalid drawings: {e}"))?;
    if !value.is_array() {
        return Err("drawings must be a JSON array".into());
    }
    let path = drawings_dir(&app)?.join(drawings_file(&key));
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &json).map_err(|e| format!("cannot write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("cannot save {}: {e}", path.display()))
}

/// App settings (chart style etc.) as a JSON object, or `{}` if none saved yet.
#[tauri::command]
fn load_settings(app: AppHandle) -> Result<String, String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("settings.json");
    match std::fs::read_to_string(&path) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("{}".into()),
        Err(e) => Err(format!("cannot read {}: {e}", path.display())),
    }
}

/// Save app settings (JSON object), via a temp file so a crash never leaves half a file.
#[tauri::command]
fn save_settings(app: AppHandle, json: String) -> Result<(), String> {
    let value: serde_json::Value =
        serde_json::from_str(&json).map_err(|e| format!("invalid settings: {e}"))?;
    if !value.is_object() {
        return Err("settings must be a JSON object".into());
    }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let path = dir.join("settings.json");
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &json).map_err(|e| format!("cannot write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("cannot save {}: {e}", path.display()))
}

/// Load `.env` from the project root (development) or the app config folder (installed app).
fn load_env(app: &tauri::App) {
    let mut candidates = vec![PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.env")];
    if let Ok(dir) = app.path().app_config_dir() {
        candidates.push(dir.join(".env"));
    }
    for path in candidates {
        if dotenvy::from_path(&path).is_ok() {
            log::info!("loaded settings from {}", path.display());
            return;
        }
    }
}

// ---- Watchlist --------------------------------------------------------------------

/// The saved watchlist and the channels that tell each feed which symbols to stream.
struct WatchlistState {
    path: PathBuf,
    binance: watch::Sender<Vec<String>>,
    ig: watch::Sender<Vec<String>>,
    capital: watch::Sender<Vec<String>>,
}

impl WatchlistState {
    /// Publish a watchlist: engine (for the UI), the feeds, and optionally the file.
    fn apply(
        &self,
        app: &AppHandle,
        engine: &Engine,
        items: Vec<Instrument>,
        save: bool,
    ) -> Result<(), String> {
        let symbols = |ex: Exchange| -> Vec<String> {
            items
                .iter()
                .filter(|i| i.exchange == ex)
                .filter_map(|i| i.symbol.clone())
                .collect()
        };
        let _ = self.binance.send(symbols(Exchange::Binance));
        let _ = self.ig.send(symbols(Exchange::Ig));
        let _ = self.capital.send(symbols(Exchange::Capital));
        if save {
            let saved: Vec<WatchItem> = items
                .iter()
                .filter_map(|i| {
                    Some(WatchItem {
                        group: i.group.clone(),
                        label: i.label.clone(),
                        exchange: i.exchange,
                        symbol: i.symbol.clone()?,
                    })
                })
                .collect();
            watchlist::save(&self.path, &saved)?;
        }
        engine.set_instruments(items);
        let _ = app.emit(events::INSTRUMENTS, engine.instruments());
        Ok(())
    }
}

/// First start: the default markets. IG ones are found by search once IG is connected.
fn default_watchlist() -> Vec<Instrument> {
    let crypto = DEFAULT_CRYPTO.iter().map(|s| Instrument {
        group: "Crypto".into(),
        label: s.to_string(),
        exchange: Exchange::Binance,
        symbol: Some(s.to_string()),
    });
    let igs = ig::DEFAULT_MARKETS.iter().map(|m| Instrument {
        group: m.group.into(),
        label: m.label.into(),
        exchange: Exchange::Ig,
        symbol: None,
    });
    crypto.chain(igs).collect()
}

/// Resolve the default IG markets by search and save the completed watchlist.
async fn bootstrap_ig_defaults(
    app: AppHandle,
    engine: Arc<Engine>,
    client: Arc<IgClient>,
    list: Arc<WatchlistState>,
) {
    let mut items = engine.instruments();
    let mut found = Vec::new();
    for spec in ig::DEFAULT_MARKETS {
        match client.resolve(spec).await {
            Ok(Some(epic)) => {
                log::info!("IG {} -> {epic}", spec.label);
                if let Some(i) = items
                    .iter_mut()
                    .find(|i| i.exchange == Exchange::Ig && i.label == spec.label)
                {
                    i.symbol = Some(epic.clone());
                }
                found.push((epic, spec.cents));
            }
            Ok(None) => log::warn!("IG: no market found for {}", spec.label),
            Err(e) => {
                log::warn!("IG: search for {} failed: {e}", spec.label);
                return; // try again next start rather than saving a half list
            }
        }
    }
    // Price units must be known before the UI asks for IG history.
    if let Err(e) = client.market_refs(&found).await {
        log::warn!("IG market details failed: {e}");
        return;
    }
    if let Err(e) = list.apply(&app, &engine, items, true) {
        log::error!("saving watchlist failed: {e}");
    }
}

/// A market found by search, ready to add to the watchlist.
#[derive(Serialize)]
struct SearchResult {
    exchange: Exchange,
    symbol: String,
    label: String,
    group: String,
    /// Extra text shown under the label (full name, quote asset, expiry).
    detail: String,
}

/// Search Binance pairs and IG markets.
#[tauri::command]
async fn search_markets(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<SearchResult>, String> {
    let q = query.trim().to_string();
    if q.len() < 2 {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let pairs = binance_pairs(&state).await;
    for p in binance::search_pairs(&pairs, &q, 8) {
        out.push(SearchResult {
            exchange: Exchange::Binance,
            label: p.symbol.clone(),
            detail: format!("{} / {} · Binance", p.base, p.quote),
            symbol: p.symbol,
            group: "Crypto".into(),
        });
    }
    if let Some(client) = &state.ig {
        match client.search(&q).await {
            Ok(hits) => {
                for h in hits.into_iter().take(12) {
                    let mut detail = format!("{} · IG", h.name);
                    if !h.undated {
                        detail = format!("{} · {} · IG", h.name, h.expiry);
                    }
                    out.push(SearchResult {
                        exchange: Exchange::Ig,
                        label: watchlist::ig_label(&h.name),
                        group: watchlist::ig_group(&h.instrument_type, &h.name),
                        symbol: h.epic,
                        detail,
                    });
                }
            }
            Err(e) => log::warn!("IG search failed: {e}"),
        }
    }
    if let Some(client) = &state.capital {
        match client.search(&q).await {
            Ok(hits) => {
                for h in hits.into_iter().take(12) {
                    out.push(SearchResult {
                        exchange: Exchange::Capital,
                        label: h.name.clone(),
                        group: watchlist::ig_group(&h.instrument_type, &h.name),
                        detail: format!("{} · Capital.com", h.epic),
                        symbol: h.epic,
                    });
                }
            }
            Err(e) => log::warn!("Capital.com search failed: {e}"),
        }
    }
    Ok(out)
}

/// Binance's pair list, fetched once and cached.
async fn binance_pairs(state: &AppState) -> Vec<binance::PairHit> {
    if let Some(p) = state.pairs.lock().await.as_ref() {
        return p.clone();
    }
    match binance::fetch_pairs(&state.http).await {
        Ok(p) => {
            *state.pairs.lock().await = Some(p.clone());
            p
        }
        Err(e) => {
            log::warn!("{e}");
            Vec::new()
        }
    }
}

/// Replace the watchlist (add / remove / reorder from the UI). Saved and streamed at once.
#[tauri::command]
async fn set_watchlist(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<WatchItem>,
) -> Result<(), String> {
    let items = watchlist::dedupe(items);
    // New IG markets need their price units before charts load.
    if let Some(client) = &state.ig {
        let ig: Vec<(String, bool)> = items
            .iter()
            .filter(|i| i.exchange == Exchange::Ig)
            .map(|i| (i.symbol.clone(), false))
            .collect();
        if !ig.is_empty() {
            client.market_refs(&ig).await.map_err(|e| e.to_string())?;
        }
    }
    let list: Vec<Instrument> = items.into_iter().map(Instrument::from).collect();
    state.watchlist.apply(&app, &state.engine, list, true)
}

/// One line of a TradingView import preview.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportRow {
    /// As written in the TradingView file, e.g. "OANDA:EURUSD".
    source: String,
    /// The matching market, if found.
    item: Option<WatchItem>,
    /// Why nothing matched, or how it was matched.
    note: String,
}

/// Match a TradingView watchlist export (text of the .txt file) to Binance / IG markets.
#[tauri::command]
async fn import_tradingview(
    state: State<'_, AppState>,
    text: String,
) -> Result<Vec<ImportRow>, String> {
    let pairs = binance_pairs(&state).await;
    match_tradingview(&text, &pairs, state.ig.clone(), state.capital.clone()).await
}

/// Match each symbol of a TradingView export to a Binance pair or IG market.
async fn match_tradingview(
    text: &str,
    pairs: &[binance::PairHit],
    ig: Option<Arc<IgClient>>,
    capital: Option<Arc<CapitalClient>>,
) -> Result<Vec<ImportRow>, String> {
    let symbols = watchlist::parse_tradingview(text);
    if symbols.is_empty() {
        return Err("no symbols found in that file".into());
    }
    let candidates: Vec<watchlist::Candidate> = symbols.iter().map(watchlist::classify).collect();

    // All candidate IG epics are checked in a few batched requests.
    let wanted: Vec<String> = candidates
        .iter()
        .filter_map(|c| match c {
            watchlist::Candidate::IgEpics(e) => Some(e.clone()),
            _ => None,
        })
        .flatten()
        .collect();
    let known: Vec<ig::IgHit> = match (&ig, wanted.is_empty()) {
        (Some(c), false) => c.lookup_epics(&wanted).await.map_err(|e| e.to_string())?,
        _ => Vec::new(),
    };

    // TradingView's CAPITALCOM: tickers are Capital.com epics; check them in one batch.
    let capital_wanted: Vec<String> = candidates
        .iter()
        .filter_map(|c| match c {
            watchlist::Candidate::CapitalEpic(e) => Some(e.clone()),
            _ => None,
        })
        .collect();
    let capital_known = match (&capital, capital_wanted.is_empty()) {
        (Some(c), false) => c
            .lookup_epics(&capital_wanted)
            .await
            .map_err(|e| e.to_string())?,
        _ => Vec::new(),
    };

    let mut rows = Vec::new();
    let mut searches = 0;
    for (sym, cand) in symbols.iter().zip(candidates) {
        let group_or = |auto: String| sym.section.clone().unwrap_or(auto);
        let (item, note) = match cand {
            watchlist::Candidate::Binance(pair) => match pairs.iter().find(|p| p.symbol == pair) {
                Some(p) => (
                    Some(WatchItem {
                        group: group_or("Crypto".into()),
                        label: p.symbol.clone(),
                        exchange: Exchange::Binance,
                        symbol: p.symbol.clone(),
                    }),
                    format!("Binance {}", p.symbol),
                ),
                None => (None, format!("{pair} is not traded on Binance")),
            },
            watchlist::Candidate::IgEpics(epics) => match epics
                .iter()
                .find_map(|e| known.iter().find(|k| &k.epic == e))
            {
                Some(h) => (
                    Some(ig_item(
                        h,
                        group_or(watchlist::ig_group(&h.instrument_type, &h.name)),
                    )),
                    format!("IG {}", h.name),
                ),
                None if ig.is_none() => (None, "IG is not connected".into()),
                None => (None, "not available on this IG account".into()),
            },
            watchlist::Candidate::IgSearch(term) => match &ig {
                None => (None, "IG is not connected".into()),
                Some(c) => {
                    // Searches count against IG's per-minute limit; pace them.
                    if searches > 0 {
                        tokio::time::sleep(Duration::from_millis(700)).await;
                    }
                    searches += 1;
                    match c.search(&term).await {
                        Ok(hits) => match ig::best_hit(&hits, &term) {
                            Some(h) => (
                                Some(ig_item(
                                    h,
                                    group_or(watchlist::ig_group(&h.instrument_type, &h.name)),
                                )),
                                format!("IG {}", h.name),
                            ),
                            None => (None, format!("no IG market found for \"{term}\"")),
                        },
                        Err(e) => (None, format!("IG search failed: {e}")),
                    }
                }
            },
            watchlist::Candidate::CapitalEpic(epic) => {
                match capital_known.iter().find(|h| h.epic == epic) {
                    Some(h) => (
                        Some(WatchItem {
                            group: group_or(watchlist::ig_group(&h.instrument_type, &h.name)),
                            label: h.name.clone(),
                            exchange: Exchange::Capital,
                            symbol: h.epic.clone(),
                        }),
                        format!("Capital.com {}", h.epic),
                    ),
                    None if capital.is_none() => (None, "Capital.com is not connected".into()),
                    None => (None, format!("{epic} not found on Capital.com")),
                }
            }
            watchlist::Candidate::Unsupported(why) => (None, why.to_string()),
        };
        rows.push(ImportRow {
            source: sym.full(),
            item,
            note,
        });
    }
    Ok(rows)
}

fn ig_item(h: &ig::IgHit, group: String) -> WatchItem {
    WatchItem {
        group,
        label: watchlist::ig_label(&h.name),
        exchange: Exchange::Ig,
        symbol: h.epic.clone(),
    }
}

/// Symbols each feed should stream: (Binance, IG, Capital.com), from the watchlist.
type FeedSymbols = (
    watch::Receiver<Vec<String>>,
    watch::Receiver<Vec<String>>,
    watch::Receiver<Vec<String>>,
);

/// Start provider feeds and the tasks that move their data into the engine and UI.
#[allow(clippy::too_many_arguments)]
fn start_feeds(
    app: AppHandle,
    engine: Arc<Engine>,
    alert_store: Arc<alerts::AlertStore>,
    store: Option<CandleStore>,
    ig_client: Option<Arc<IgClient>>,
    ig_setup_error: Option<String>,
    capital_client: Result<Arc<CapitalClient>, String>,
    feeds: FeedSymbols,
) {
    let (tx, mut rx) = mpsc::unbounded_channel::<FeedEvent>();
    let (binance_symbols, ig_epics, capital_epics) = feeds;

    match capital_client {
        Ok(client) => {
            tauri::async_runtime::spawn(capital::run(client, capital_epics, tx.clone()));
        }
        Err(reason) => {
            let _ = tx.send(FeedEvent::Status(FeedStatus {
                exchange: Exchange::Capital,
                state: FeedState::NotConfigured { reason },
            }));
        }
    }

    tauri::async_runtime::spawn(binance::run(binance_symbols, tx.clone()));

    match ig_client {
        Some(client) => {
            tauri::async_runtime::spawn(ig::run(client, ig_epics, tx));
        }
        None => {
            let reason = ig_setup_error.unwrap_or_else(|| "IG credentials missing".into());
            let _ = tx.send(FeedEvent::Status(FeedStatus {
                exchange: Exchange::Ig,
                state: FeedState::NotConfigured { reason },
            }));
        }
    }

    let (app_ev, engine_ev) = (app.clone(), engine.clone());
    tauri::async_runtime::spawn(async move {
        while let Some(ev) = rx.recv().await {
            match ev {
                FeedEvent::Trade(sym, trade) => {
                    engine_ev.on_trade(&sym, &trade);
                    let out = alert_store.on_price(&sym, trade.price, now_ms());
                    for fired in &out.fired {
                        log::info!("alert fired: {}", fired.text);
                        let _ = app_ev.emit(events::ALERT_FIRED, fired);
                        notify_alert(&app_ev, fired);
                    }
                    if out.changed {
                        let _ = app_ev.emit(events::ALERTS_CHANGED, ());
                    }
                }
                FeedEvent::Ticker(sym, ticker) => {
                    let _ = app_ev.emit(events::TICKER, &ticker);
                    engine_ev.on_ticker(sym, ticker);
                }
                FeedEvent::Status(status) => {
                    let _ = app_ev.emit(events::STATUS, &status);
                    engine_ev.set_status(status);
                }
                FeedEvent::Account(a) => {
                    let _ = app_ev.emit(events::ACCOUNT, &a);
                }
                FeedEvent::AccountTrade(t) => {
                    log::info!("IG trade event: {t:?}");
                    let _ = app_ev.emit(events::TRADE, &t);
                }
            }
        }
    });

    // Trades can arrive hundreds of times per second; the UI gets at most one
    // batch of changed candles per interval.
    // Live candles are saved by one writer task, in order, so a slow write never
    // reorders batches or delays the UI.
    let store_tx = store.map(|store| {
        let (tx, mut rx) = mpsc::unbounded_channel::<Vec<CandleUpdate>>();
        tauri::async_runtime::spawn(async move {
            while let Some(batch) = rx.recv().await {
                if let Err(e) = store.write_updates(batch).await {
                    log::warn!("saving live candles failed: {e}");
                }
            }
        });
        tx
    });

    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(CANDLE_PUSH_INTERVAL);
        loop {
            tick.tick().await;
            let updates = engine.take_dirty();
            if !updates.is_empty() {
                let _ = app.emit(events::CANDLES, &updates);
                if let Some(tx) = &store_tx {
                    let _ = tx.send(updates);
                }
            }
        }
    });
}

/// iOS: let the page use the whole screen. By default WKWebView shrinks the page by the notch and
/// home-bar areas; the UI handles those itself with `env(safe-area-inset-*)`.
#[cfg(target_os = "ios")]
fn ios_fit_webview(app: &tauri::App) {
    use objc2::runtime::AnyObject;
    use objc2::msg_send;
    let Some(window) = app.get_webview_window("main") else {
        log::warn!("no main webview to fit");
        return;
    };
    let _ = window.with_webview(|w| {
        let view = w.inner() as *mut AnyObject;
        if view.is_null() {
            return;
        }
        // SAFETY: `inner()` is the live WKWebView on the main thread; scrollView and
        // setContentInsetAdjustmentBehavior: exist on every supported iOS version.
        unsafe {
            let scroll: *mut AnyObject = msg_send![view, scrollView];
            if !scroll.is_null() {
                // UIScrollViewContentInsetAdjustmentNever = 2
                let _: () = msg_send![scroll, setContentInsetAdjustmentBehavior: 2isize];
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            if let Ok(dir) = app.path().app_data_dir() {
                applog::init(&dir);
            }
            #[cfg(target_os = "ios")]
            ios_fit_webview(app);
            load_env(app);
            let engine = Arc::new(Engine::default());
            let http = reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .user_agent(concat!("kxterminal/", env!("CARGO_PKG_VERSION")))
                .build()?;
            let (ig, ig_error) = match IgConfig::from_env() {
                Ok(cfg) => (Some(Arc::new(IgClient::new(http.clone(), cfg))), None),
                Err(e) => (None, Some(e)),
            };
            // Local candle history in the app data folder. If it can't be opened the app
            // still runs, just without stored history.
            let store = app
                .path()
                .app_data_dir()
                .map_err(|e| e.to_string())
                .and_then(|dir| CandleStore::open(dir.join("candles.sqlite3")))
                .map_err(|e| log::error!("candle storage unavailable: {e}"))
                .ok();
            // Watchlist: saved file, or the defaults on first start.
            let data_dir = app.path().app_data_dir()?;
            let saved = watchlist::load(&data_dir.join("watchlist.json"));
            let first_start = saved.is_none();
            let items: Vec<Instrument> = match saved {
                Some(items) => items.into_iter().map(Instrument::from).collect(),
                None => default_watchlist(),
            };
            let (binance_tx, binance_rx) = watch::channel(Vec::new());
            let (ig_tx, ig_rx) = watch::channel(Vec::new());
            let (capital_tx, capital_rx) = watch::channel(Vec::new());
            let capital: Result<Arc<CapitalClient>, String> = CapitalConfig::from_env()
                .map(|cfg| Arc::new(CapitalClient::new(http.clone(), cfg)));
            let list = Arc::new(WatchlistState {
                path: data_dir.join("watchlist.json"),
                binance: binance_tx,
                ig: ig_tx,
                capital: capital_tx,
            });
            list.apply(app.handle(), &engine, items, false)?;
            let footprint = FootprintService::open(data_dir.join("footprint.sqlite3"))
                .map_err(|e| log::error!("footprint storage unavailable: {e}"))
                .ok();
            let depth_store = DepthStore::open(data_dir.join("depth.sqlite3"))
                .map_err(|e| log::error!("depth storage unavailable: {e}"))
                .ok();
            let (depth_target, depth_rx) = watch::channel(None);
            let (depth_tx, mut depth_events) = mpsc::channel(8);
            tauri::async_runtime::spawn(binance_depth::run(depth_rx, depth_tx, http.clone()));
            let (depth_app, depth_db) = (app.handle().clone(), depth_store.clone());
            tauri::async_runtime::spawn(async move {
                while let Some(event) = depth_events.recv().await {
                    match event {
                        DepthEvent::Snapshot(snapshot) => {
                            if let Some(store) = &depth_db {
                                if let Err(error) = store.save(snapshot.clone()).await {
                                    let _ = depth_app.emit(
                                        "depth:status",
                                        market::depth::DepthStatus {
                                            symbol: snapshot.symbol,
                                            state: "error".into(),
                                            message: format!("Recording failed: {error}"),
                                        },
                                    );
                                    continue;
                                }
                                let _ = depth_app.emit(
                                    "depth:status",
                                    market::depth::DepthStatus {
                                        symbol: snapshot.symbol.clone(),
                                        state: "live".into(),
                                        message: binance_depth::LIVE_MESSAGE.into(),
                                    },
                                );
                                let _ = depth_app.emit("depth:snapshot", &snapshot);
                            }
                        }
                        DepthEvent::Trades(symbol, trades) => {
                            if let Some(store) = &depth_db
                                && let Err(error) =
                                    store.save_trades(Exchange::Binance, symbol, trades).await
                            {
                                log::warn!("recording trades failed: {error}");
                            }
                        }
                        DepthEvent::Band(band) => {
                            if let Some(store) = &depth_db
                                && let Err(error) = store.save_band(band).await
                            {
                                log::warn!("recording depth band failed: {error}");
                            }
                        }
                        DepthEvent::Status(status) => {
                            let _ = depth_app.emit("depth:status", status);
                        }
                    }
                }
            });
            let journal = journal::JournalStore::open(data_dir.join("journal.sqlite3"))
                .map_err(|e| log::error!("trade journal unavailable: {e}"))
                .ok()
                .map(Arc::new);
            let ai = Arc::new(ai::Ai::new(data_dir.clone(), http.clone()));
            let alert_store = Arc::new(alerts::AlertStore::open(data_dir.join("alerts.json")));
            let calendar = Arc::new(calendar::Calendar::open(data_dir.join("calendar.json")));
            app.manage(AppState {
                calendar,
                alerts: alert_store.clone(),
                journal,
                ai,
                engine: engine.clone(),
                http,
                ig: ig.clone(),
                capital: capital.as_ref().ok().cloned(),
                store: store.clone(),
                watchlist: list.clone(),
                pairs: tokio::sync::Mutex::new(None),
                footprint,
                depth_store,
                depth_target,
            });
            if let Some(client) = &ig {
                let (app_h, engine_c, client_c, list_c) = (
                    app.handle().clone(),
                    engine.clone(),
                    client.clone(),
                    list.clone(),
                );
                tauri::async_runtime::spawn(async move {
                    if first_start {
                        bootstrap_ig_defaults(app_h, engine_c, client_c, list_c).await;
                    } else {
                        // Price units for saved IG markets before the UI asks for history.
                        let ig_markets: Vec<(String, bool)> = engine_c
                            .instruments()
                            .into_iter()
                            .filter(|i| i.exchange == Exchange::Ig)
                            .filter_map(|i| Some((i.symbol?, false)))
                            .collect();
                        if !ig_markets.is_empty()
                            && let Err(e) = client_c.market_refs(&ig_markets).await
                        {
                            log::warn!("IG market details failed: {e}");
                        }
                    }
                });
            }
            start_alert_timer(app.handle().clone());
            start_feeds(
                app.handle().clone(),
                engine,
                alert_store,
                store,
                ig,
                ig_error,
                capital,
                (binance_rx, ig_rx, capital_rx),
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            notify,
            alerts_list,
            calendar_events,
            alert_save,
            alert_delete,
            alerts_clear_log,
            set_depth_target,
            inspect_depth,
            depth_heatmap,
            candle_footprint,
            feed_status,
            feed_retry,
            tickers,
            instruments,
            ig_allowance,
            get_candles,
            load_older_candles,
            load_drawings,
            save_drawings,
            load_settings,
            save_settings,
            search_markets,
            dealing_info,
            place_order,
            account,
            history,
            close_position,
            cancel_order,
            amend_position,
            amend_order,
            set_watchlist,
            import_tradingview,
            journal_list,
            journal_save,
            journal_delete,
            journal_track,
            journal_review,
            journal_coach,
            ai_config,
            ai_save_config,
            ai_set_key,
            ai_models,
            ai_test
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::drawings_file;

    #[test]
    fn drawings_file_names_are_safe() {
        assert_eq!(
            drawings_file("ig:CS.D.EURUSD.CFD.IP"),
            "ig_CS.D.EURUSD.CFD.IP.json"
        );
        assert_eq!(drawings_file("binance:BTCUSDT"), "binance_BTCUSDT.json");
        assert_eq!(drawings_file("../../etc/passwd"), ".._.._etc_passwd.json");
    }

    /// TradingView import against the real Binance pair list and the IG demo account.
    #[tokio::test]
    #[ignore]
    async fn live_tradingview_import() {
        let _ = dotenvy::from_path(concat!(env!("CARGO_MANIFEST_DIR"), "/../.env"));
        let http = reqwest::Client::new();
        let ig = std::sync::Arc::new(super::IgClient::new(
            http.clone(),
            super::IgConfig::from_env().unwrap(),
        ));
        let pairs = super::binance::fetch_pairs(&http).await.unwrap();
        let text = "###Crypto,BINANCE:BTCUSDT,BYBIT:ETHUSDT.P,COINBASE:SOLUSD,CRYPTOCAP:TOTAL,\
                    ###Forex,OANDA:EURUSD,FX:AUDJPY,FX_IDC:USDCHF,\
                    ###Commodities,TVC:GOLD,OANDA:XAGUSD,TVC:UKOIL,\
                    ###Indices,SP:SPX,XETR:DAX,\
                    ###Stocks,NASDAQ:AAPL";
        let rows = super::match_tradingview(text, &pairs, Some(ig), None)
            .await
            .unwrap();
        for r in &rows {
            let item = r
                .item
                .as_ref()
                .map(|i| format!("{} / {} [{}] {:?}", i.group, i.label, i.symbol, i.exchange));
            println!(
                "{:22} -> {:62} {}",
                r.source,
                item.unwrap_or_else(|| "-".into()),
                r.note
            );
        }
        assert!(rows.iter().filter(|r| r.item.is_some()).count() >= 12);
    }
}
