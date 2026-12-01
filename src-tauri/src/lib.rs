mod market;
mod providers;

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;

use market::engine::Engine;
use market::model::{Candle, Exchange, FeedStatus, SymbolId, Ticker, Timeframe};
use providers::{FeedEvent, binance};

/// Crypto symbols streamed at startup. Becomes user-editable with watchlists (Milestone 4).
const DEFAULT_CRYPTO: &[&str] = &["BTCUSDT", "ETHUSDT", "SOLUSDT"];

/// How often batched candle updates are pushed to the UI.
const CANDLE_PUSH_INTERVAL: Duration = Duration::from_millis(100);

/// Event names the UI listens to (see `src/lib/market.ts`).
mod events {
    pub const TICKER: &str = "market:ticker";
    pub const CANDLES: &str = "market:candles";
    pub const STATUS: &str = "market:status";
}

struct AppState {
    engine: Arc<Engine>,
    http: reqwest::Client,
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

/// Latest 24h tickers for all streamed symbols.
#[tauri::command]
fn tickers(state: State<'_, AppState>) -> Vec<Ticker> {
    state.engine.tickers()
}

/// Candles for a Binance symbol. The first request for a symbol/timeframe fetches
/// history from the exchange; after that the series is kept live from trades and
/// later calls return it from memory.
#[tauri::command]
async fn get_candles(
    state: State<'_, AppState>,
    symbol: String,
    timeframe: Timeframe,
) -> Result<Vec<Candle>, String> {
    let id = SymbolId::new(Exchange::Binance, &symbol);
    if let Some(c) = state.engine.candles(&id, timeframe) {
        return Ok(c);
    }
    let history = binance::fetch_klines(
        &state.http,
        &id.symbol,
        timeframe,
        binance::MAX_KLINES,
        None,
    )
    .await?;
    Ok(state.engine.load_history(&id, timeframe, history))
}

/// One page of candles that opened before `before` (ms), oldest first, for scrolling
/// back in history. Also merged into the live series. An empty result means there
/// is no older data.
#[tauri::command]
async fn load_older_candles(
    state: State<'_, AppState>,
    symbol: String,
    timeframe: Timeframe,
    before: i64,
) -> Result<Vec<Candle>, String> {
    let id = SymbolId::new(Exchange::Binance, &symbol);
    let page = binance::fetch_klines(
        &state.http,
        &id.symbol,
        timeframe,
        binance::MAX_KLINES,
        Some(before - 1),
    )
    .await?;
    state.engine.load_history(&id, timeframe, page.clone());
    Ok(page)
}

/// Start provider feeds and the tasks that move their data into the engine and UI.
fn start_feeds(app: AppHandle, engine: Arc<Engine>) {
    let (tx, mut rx) = mpsc::unbounded_channel::<FeedEvent>();

    let symbols = DEFAULT_CRYPTO.iter().map(|s| s.to_string()).collect();
    tauri::async_runtime::spawn(binance::run(symbols, tx));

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
            let engine = Arc::new(Engine::default());
            let http = reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .user_agent(concat!("kxterminal/", env!("CARGO_PKG_VERSION")))
                .build()?;
            app.manage(AppState {
                engine: engine.clone(),
                http,
            });
            start_feeds(app.handle().clone(), engine);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            feed_status,
            tickers,
            get_candles,
            load_older_candles
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
