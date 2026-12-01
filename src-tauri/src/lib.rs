mod market;
mod providers;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;

use market::engine::Engine;
use market::model::{
    Candle, Exchange, FeedState, FeedStatus, Instrument, SymbolId, Ticker, Timeframe,
};
use providers::ig::{
    AccountHistory, AccountSnapshot, Allowance, DealResult, DealingInfo, IgClient, IgConfig,
    OrderAmend, OrderRequest,
};
use providers::{FeedEvent, binance, ig};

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
}

struct AppState {
    engine: Arc<Engine>,
    http: reqwest::Client,
    /// `None` when IG credentials are missing from `.env`.
    ig: Option<Arc<IgClient>>,
}

#[derive(Serialize)]
struct AppInfo {
    name: &'static str,
    version: &'static str,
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

fn ig_client(state: &AppState) -> Result<&Arc<IgClient>, String> {
    state
        .ig
        .as_ref()
        .ok_or_else(|| "IG is not configured: fill in .env and restart".to_string())
}

/// Candles for a symbol. The first request for a symbol/timeframe fetches history
/// from the provider; after that the series is kept live and served from memory.
#[tauri::command]
async fn get_candles(
    state: State<'_, AppState>,
    exchange: Exchange,
    symbol: String,
    timeframe: Timeframe,
) -> Result<Vec<Candle>, String> {
    let id = SymbolId::new(exchange, &symbol);
    if let Some(c) = state.engine.candles(&id, timeframe) {
        return Ok(c);
    }
    let history = match exchange {
        Exchange::Binance => {
            binance::fetch_klines(
                &state.http,
                &id.symbol,
                timeframe,
                binance::MAX_KLINES,
                None,
            )
            .await?
        }
        Exchange::Ig => {
            ig_client(&state)?
                .fetch_prices(&id.symbol, timeframe, ig::HISTORY_PAGE, None)
                .await?
        }
    };
    Ok(state.engine.load_history(&id, timeframe, history))
}

/// One page of candles that opened before `before` (ms), oldest first, for scrolling
/// back in history. Also merged into the live series. Empty means no older data.
#[tauri::command]
async fn load_older_candles(
    state: State<'_, AppState>,
    exchange: Exchange,
    symbol: String,
    timeframe: Timeframe,
    before: i64,
) -> Result<Vec<Candle>, String> {
    let id = SymbolId::new(exchange, &symbol);
    let page = match exchange {
        Exchange::Binance => {
            binance::fetch_klines(
                &state.http,
                &id.symbol,
                timeframe,
                binance::MAX_KLINES,
                Some(before - 1),
            )
            .await?
        }
        Exchange::Ig => {
            ig_client(&state)?
                .fetch_prices(&id.symbol, timeframe, ig::HISTORY_PAGE, Some(before))
                .await?
        }
    };
    state.engine.load_history(&id, timeframe, page.clone());
    Ok(page)
}

/// Account balance, contract specs and dealing rules for the order ticket.
#[tauri::command]
async fn ig_dealing_info(state: State<'_, AppState>, epic: String) -> Result<DealingInfo, String> {
    ig_client(&state)?
        .dealing_info(&epic)
        .await
        .map_err(|e| e.to_string())
}

/// Send an order to IG and return its deal confirmation. Only called from the order
/// ticket after the user pressed its confirm button.
#[tauri::command]
async fn ig_place_order(
    state: State<'_, AppState>,
    order: OrderRequest,
) -> Result<DealResult, String> {
    log::info!("placing IG order: {order:?}");
    ig_client(&state)?
        .place_order(&order)
        .await
        .map_err(|e| e.to_string())
}

/// Balance, open positions and pending orders on the IG account.
#[tauri::command]
async fn ig_account(state: State<'_, AppState>) -> Result<AccountSnapshot, String> {
    ig_client(&state)?
        .account_snapshot()
        .await
        .map_err(|e| e.to_string())
}

/// Closed trades and activity log since `from` (ms).
#[tauri::command]
async fn ig_history(state: State<'_, AppState>, from: i64) -> Result<AccountHistory, String> {
    ig_client(&state)?
        .history(from)
        .await
        .map_err(|e| e.to_string())
}

/// Close an open position at market. Only called after the user confirmed in the account panel.
#[tauri::command]
async fn ig_close_position(
    state: State<'_, AppState>,
    deal_id: String,
) -> Result<DealResult, String> {
    log::info!("closing IG position {deal_id}");
    ig_client(&state)?
        .close_position(&deal_id)
        .await
        .map_err(|e| e.to_string())
}

/// Cancel a pending order. Only called after the user confirmed in the account panel.
#[tauri::command]
async fn ig_cancel_order(
    state: State<'_, AppState>,
    deal_id: String,
) -> Result<DealResult, String> {
    log::info!("cancelling IG order {deal_id}");
    ig_client(&state)?
        .cancel_order(&deal_id)
        .await
        .map_err(|e| e.to_string())
}

/// Move an open position's stop / take profit. Only called after the user confirmed on the chart.
#[tauri::command]
async fn ig_amend_position(
    state: State<'_, AppState>,
    deal_id: String,
    epic: String,
    stop: Option<f64>,
    limit: Option<f64>,
) -> Result<DealResult, String> {
    log::info!("amending IG position {deal_id}: stop {stop:?} limit {limit:?}");
    ig_client(&state)?
        .amend_position(&deal_id, &epic, stop, limit)
        .await
        .map_err(|e| e.to_string())
}

/// Move a pending order's level / stop / take profit. Only called after the user confirmed on the chart.
#[tauri::command]
async fn ig_amend_order(
    state: State<'_, AppState>,
    amend: OrderAmend,
) -> Result<DealResult, String> {
    log::info!("amending IG order: {amend:?}");
    ig_client(&state)?
        .amend_order(&amend)
        .await
        .map_err(|e| e.to_string())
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

fn default_instruments(ig_markets: &[ig::MarketSpec]) -> Vec<Instrument> {
    let crypto = DEFAULT_CRYPTO.iter().map(|s| Instrument {
        group: "Crypto".into(),
        label: s.to_string(),
        exchange: Exchange::Binance,
        symbol: Some(s.to_string()),
    });
    let igs = ig_markets.iter().map(|m| Instrument {
        group: m.group.into(),
        label: m.label.into(),
        exchange: Exchange::Ig,
        symbol: None,
    });
    crypto.chain(igs).collect()
}

/// Start provider feeds and the tasks that move their data into the engine and UI.
fn start_feeds(
    app: AppHandle,
    engine: Arc<Engine>,
    ig_client: Option<Arc<IgClient>>,
    ig_setup_error: Option<String>,
) {
    let (tx, mut rx) = mpsc::unbounded_channel::<FeedEvent>();

    let symbols = DEFAULT_CRYPTO.iter().map(|s| s.to_string()).collect();
    tauri::async_runtime::spawn(binance::run(symbols, tx.clone()));

    match ig_client {
        Some(client) => {
            tauri::async_runtime::spawn(ig::run(client, ig::DEFAULT_MARKETS.to_vec(), tx));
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
                FeedEvent::Trade(sym, trade) => engine_ev.on_trade(&sym, &trade),
                FeedEvent::Ticker(sym, ticker) => {
                    let _ = app_ev.emit(events::TICKER, &ticker);
                    engine_ev.on_ticker(sym, ticker);
                }
                FeedEvent::Status(status) => {
                    let _ = app_ev.emit(events::STATUS, &status);
                    engine_ev.set_status(status);
                }
                FeedEvent::Resolved { label, symbol } => {
                    if engine_ev.resolve_instrument(Exchange::Ig, &label, &symbol) {
                        let _ = app_ev.emit(events::INSTRUMENTS, engine_ev.instruments());
                    }
                }
            }
        }
    });

    // Trades can arrive hundreds of times per second; the UI gets at most one
    // batch of changed candles per interval.
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(CANDLE_PUSH_INTERVAL);
        loop {
            tick.tick().await;
            let updates = engine.take_dirty();
            if !updates.is_empty() {
                let _ = app.emit(events::CANDLES, &updates);
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            load_env(app);
            let engine = Arc::new(Engine::default());
            engine.set_instruments(default_instruments(ig::DEFAULT_MARKETS));
            let http = reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .user_agent(concat!("kxterminal/", env!("CARGO_PKG_VERSION")))
                .build()?;
            let (ig, ig_error) = match IgConfig::from_env() {
                Ok(cfg) => (Some(Arc::new(IgClient::new(http.clone(), cfg))), None),
                Err(e) => (None, Some(e)),
            };
            app.manage(AppState {
                engine: engine.clone(),
                http,
                ig: ig.clone(),
            });
            start_feeds(app.handle().clone(), engine, ig, ig_error);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            feed_status,
            tickers,
            instruments,
            ig_allowance,
            get_candles,
            load_older_candles,
            load_drawings,
            save_drawings,
            ig_dealing_info,
            ig_place_order,
            ig_account,
            ig_history,
            ig_close_position,
            ig_cancel_order,
            ig_amend_position,
            ig_amend_order,
            load_settings,
            save_settings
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
}
