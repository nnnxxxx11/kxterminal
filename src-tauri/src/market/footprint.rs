//! Executed buy/sell volume at price, backed by deduplicated aggregate trades.
use super::model::Timeframe;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Debug, PartialEq)]
pub struct ExecutedTrade {
    pub id: i64,
    pub time: i64,
    pub price: f64,
    pub quantity: f64,
    pub sell: bool,
}
#[derive(Clone, Debug, Serialize)]
pub struct FootprintRow {
    pub price: f64,
    pub bid: f64,
    pub ask: f64,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FootprintBar {
    pub time: i64,
    pub step: f64,
    pub rows: Vec<FootprintRow>,
    pub total_bid: f64,
    pub total_ask: f64,
    pub delta: f64,
    pub trades: i64,
    pub complete: bool,
    pub loading_more: bool,
}
#[derive(Clone, Default)]
struct Progress {
    cursor: Option<i64>,
    next_time: i64,
    complete: bool,
    updated: i64,
}

/// Advance by aggregate ID, preserving prints with identical millisecond timestamps.
fn advance_page(
    p: &mut Progress,
    trades: &[ExecutedTrade],
    end: i64,
    window_end: i64,
    limit_end: i64,
    observed_now: i64,
) -> Result<bool, String> {
    let used_cursor = p.cursor.is_some();
    let reached_end = trades.last().is_some_and(|t| t.time >= end);
    let drained = trades.len() < 1000;
    if let Some(last) = trades.last() {
        if p.cursor.is_some_and(|id| last.id < id) {
            return Err("trade history cursor did not advance".into());
        }
        p.cursor = Some(last.id.checked_add(1).ok_or("invalid aggregate id")?);
    }
    if drained && p.cursor.is_none() {
        p.next_time = window_end;
    }
    p.complete = observed_now >= end.saturating_add(2000)
        && (reached_end || (drained && (used_cursor || window_end >= end)));
    p.updated = observed_now;
    Ok(!p.complete && !reached_end && (!drained || (!used_cursor && window_end < limit_end)))
}

pub struct FootprintService {
    db: Arc<Mutex<Connection>>,
    /// A single public-data request sequence across UI requests. No broker/account calls.
    network: tokio::sync::Mutex<()>,
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
impl FootprintService {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        if let Some(parent) = path.as_ref().parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let db = Connection::open(path).map_err(|e| e.to_string())?;
        db.busy_timeout(Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        db.execute_batch("PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS agg_trades(symbol TEXT NOT NULL,id INTEGER NOT NULL,time INTEGER NOT NULL,
                price REAL NOT NULL,quantity REAL NOT NULL,sell INTEGER NOT NULL,PRIMARY KEY(symbol,id)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS agg_trades_time ON agg_trades(symbol,time);
            CREATE TABLE IF NOT EXISTS footprint_progress(symbol TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,
                cursor INTEGER,next_time INTEGER NOT NULL,complete INTEGER NOT NULL,updated INTEGER NOT NULL,
                PRIMARY KEY(symbol,start,end)) WITHOUT ROWID;").map_err(|e|e.to_string())?;
        Ok(Self {
            db: Arc::new(Mutex::new(db)),
            network: tokio::sync::Mutex::new(()),
        })
    }
    async fn with_db<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let db = self.db.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut db = db.lock().map_err(|e| e.to_string())?;
            f(&mut db)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    async fn progress(&self, symbol: String, start: i64, end: i64) -> Result<Progress, String> {
        self.with_db(move |db| db.query_row("SELECT cursor,next_time,complete,updated FROM footprint_progress WHERE symbol=?1 AND start=?2 AND end=?3",
            params![symbol,start,end], |r| Ok(Progress { cursor:r.get(0)?,next_time:r.get(1)?,complete:r.get(2)?,updated:r.get(3)? }))
            .optional().map(|p|p.unwrap_or(Progress { next_time:start,..Progress::default() })).map_err(|e|e.to_string())).await
    }
    /// Persist the raw page and its cursor atomically. Idempotent IDs prevent double volume.
    async fn save_page(
        &self,
        symbol: String,
        start: i64,
        end: i64,
        trades: Vec<ExecutedTrade>,
        progress: Progress,
    ) -> Result<(), String> {
        self.with_db(move |db| {
            let transaction = db.transaction().map_err(|e| e.to_string())?;
            {
                let mut statement = transaction
                    .prepare("INSERT OR IGNORE INTO agg_trades VALUES (?1,?2,?3,?4,?5,?6)")
                    .map_err(|e| e.to_string())?;
                for trade in trades
                    .into_iter()
                    .filter(|t| t.time >= start && t.time < end)
                {
                    let price = trade.price;
                    let quantity = trade.quantity;
                    if !price.is_finite()
                        || price <= 0.0
                        || !quantity.is_finite()
                        || quantity <= 0.0
                        || trade.id < 0
                    {
                        return Err("invalid aggregate trade".into());
                    }
                    statement
                        .execute(params![
                            symbol, trade.id, trade.time, price, quantity, trade.sell
                        ])
                        .map_err(|e| e.to_string())?;
                }
            }
            transaction
                .execute(
                    "INSERT OR REPLACE INTO footprint_progress VALUES (?1,?2,?3,?4,?5,?6,?7)",
                    params![
                        symbol,
                        start,
                        end,
                        progress.cursor,
                        progress.next_time,
                        progress.complete,
                        progress.updated
                    ],
                )
                .map_err(|e| e.to_string())?;
            transaction.commit().map_err(|e| e.to_string())
        })
        .await
    }
    async fn aggregate(
        &self,
        symbol: String,
        start: i64,
        end: i64,
        requested_step: f64,
        complete: bool,
        loading_more: bool,
    ) -> Result<FootprintBar, String> {
        self.with_db(move |db| {
            let (lo,hi,count):(Option<f64>,Option<f64>,i64) = db.query_row("SELECT min(price),max(price),count(*) FROM agg_trades WHERE symbol=?1 AND time>=?2 AND time<?3",
                params![symbol,start,end], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|e|e.to_string())?;
            // Bound display resolution, not recorded data. All trades stay available for regrouping.
            let minimum = (hi.unwrap_or(1.0)-lo.unwrap_or(1.0))/255.0;
            let step = requested_step.max(minimum).max(hi.unwrap_or(1.0)*1e-12);
            let mut statement = db.prepare("SELECT CAST(price/?4+0.00000001 AS INTEGER) AS bucket,
                sum(CASE WHEN sell=1 THEN quantity ELSE 0 END),
                sum(CASE WHEN sell=0 THEN quantity ELSE 0 END)
                FROM agg_trades WHERE symbol=?1 AND time>=?2 AND time<?3 GROUP BY bucket ORDER BY bucket").map_err(|e|e.to_string())?;
            let rows = statement.query_map(params![symbol,start,end,step], |r|Ok(FootprintRow { price:r.get::<_,i64>(0)? as f64*step,bid:r.get(1)?,ask:r.get(2)? }))
                .map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
            let total_bid = rows.iter().map(|r|r.bid).sum::<f64>();
            let total_ask = rows.iter().map(|r|r.ask).sum::<f64>();
            Ok(FootprintBar { time:start,step,rows,total_bid,total_ask,delta:total_ask-total_bid,trades:count,complete,loading_more })
        }).await
    }
    pub async fn load(
        &self,
        http: &reqwest::Client,
        symbol: String,
        start: i64,
        timeframe: Timeframe,
        step: f64,
    ) -> Result<FootprintBar, String> {
        if symbol.is_empty()
            || symbol.len() > 30
            || !symbol.bytes().all(|c| c.is_ascii_alphanumeric())
            || start < 0
            || !step.is_finite()
            || step <= 0.0
        {
            return Err("invalid footprint request".into());
        }
        let end = start
            .checked_add(timeframe.millis())
            .ok_or("invalid candle time")?;
        let _guard = self.network.lock().await;
        let mut p = self.progress(symbol.clone(), start, end).await?;
        let mut loading_more = false;
        if !p.complete && now().saturating_sub(p.updated) >= 1500 && start < now() {
            for page in 0..4 {
                let limit_end = end.min(now());
                let window_end = limit_end.min(p.next_time.saturating_add(3_600_000));
                if p.cursor.is_none() && p.next_time >= limit_end {
                    break;
                }
                // Bound public API traffic across all footprint windows, including one-page requests.
                tokio::time::sleep(Duration::from_millis(150)).await;
                let trades = crate::providers::binance_footprint::fetch_page(
                    http,
                    &symbol,
                    p.cursor,
                    p.next_time,
                    window_end,
                )
                .await?;
                let more = advance_page(&mut p, &trades, end, window_end, limit_end, now())?;
                self.save_page(symbol.clone(), start, end, trades, p.clone())
                    .await?;
                loading_more = more;
                if !more {
                    break;
                }
                if page == 3 {
                    loading_more = true;
                }
            }
        } else if !p.complete && end < now() {
            loading_more = true;
        }
        self.aggregate(symbol, start, end, step, p.complete, loading_more)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    fn path() -> std::path::PathBuf {
        static N: AtomicU64 = AtomicU64::new(0);
        std::env::temp_dir().join(format!(
            "kx-footprint-{}-{}.sqlite3",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ))
    }
    fn clean(p: &Path) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", p.display()));
        }
    }
    fn trade(id: i64, time: i64, price: f64, quantity: f64, sell: bool) -> ExecutedTrade {
        ExecutedTrade {
            id,
            time,
            price,
            quantity,
            sell,
        }
    }
    #[test]
    fn sparse_first_hour_does_not_mark_a_whole_day_complete() {
        let end = 86_400_000;
        let mut p = Progress::default();
        let more = advance_page(
            &mut p,
            &[trade(10, 1000, 100.0, 1.0, true)],
            end,
            3_600_000,
            end,
            end + 10_000,
        )
        .unwrap();
        assert!(more);
        assert!(!p.complete);
        assert_eq!(p.cursor, Some(11));
        // The next from-ID page is drained through the candle end.
        assert!(
            !advance_page(
                &mut p,
                &[trade(11, end + 1, 101.0, 1.0, false)],
                end,
                3_600_000,
                end,
                end + 10_000
            )
            .unwrap()
        );
        assert!(p.complete);
    }
    #[test]
    fn full_pages_continue_by_id_even_when_all_prints_share_a_timestamp() {
        let mut p = Progress::default();
        let trades = (0..1000)
            .map(|id| trade(id, 1000, 100.0, 1.0, false))
            .collect::<Vec<_>>();
        assert!(advance_page(&mut p, &trades, 60_000, 60_000, 60_000, 100_000).unwrap());
        assert_eq!(p.cursor, Some(1000));
        assert!(!p.complete);
    }
    #[tokio::test]
    async fn deduplicates_trade_ids_and_preserves_totals_across_price_grouping_and_reopen() {
        let path = path();
        let trades = vec![
            trade(1, 1000, 100.1, 2.0, true),
            trade(2, 1000, 100.2, 3.0, false),
            trade(3, 2000, 101.1, 4.0, true),
            trade(4, 60_000, 102.0, 99.0, false),
        ];
        {
            let service = FootprintService::open(&path).unwrap();
            for _ in 0..2 {
                service
                    .save_page(
                        "BTCUSDT".into(),
                        0,
                        60_000,
                        trades.clone(),
                        Progress {
                            complete: true,
                            ..Progress::default()
                        },
                    )
                    .await
                    .unwrap();
            }
        }
        let service = FootprintService::open(&path).unwrap();
        // A complete cached candle can be loaded with no network access.
        let fine = service
            .aggregate("BTCUSDT".into(), 0, 60_000, 0.1, true, false)
            .await
            .unwrap();
        let coarse = service
            .aggregate("BTCUSDT".into(), 0, 60_000, 10.0, true, false)
            .await
            .unwrap();
        assert_eq!(fine.trades, 3);
        assert_eq!(fine.total_bid, 6.0);
        assert_eq!(fine.total_ask, 3.0);
        assert_eq!(fine.delta, -3.0);
        assert_eq!(coarse.rows.len(), 1);
        assert_eq!(
            fine.total_bid + fine.total_ask,
            coarse.total_bid + coarse.total_ask
        );
        let cached = service
            .load(
                &reqwest::Client::new(),
                "BTCUSDT".into(),
                0,
                Timeframe::M1,
                1.0,
            )
            .await
            .unwrap();
        assert!(cached.complete);
        assert_eq!(cached.total_bid, 6.0);
        drop(service);
        clean(&path);
    }
    #[tokio::test]
    async fn invalid_page_rolls_back_both_trades_and_cursor() {
        let path = path();
        let service = FootprintService::open(&path).unwrap();
        let p = Progress {
            cursor: Some(3),
            updated: 1000,
            ..Progress::default()
        };
        assert!(
            service
                .save_page(
                    "BTCUSDT".into(),
                    0,
                    60_000,
                    vec![
                        trade(1, 1000, 100.0, 2.0, true),
                        trade(2, 2000, 101.0, f64::NAN, false)
                    ],
                    p
                )
                .await
                .is_err()
        );
        assert!(
            service
                .progress("BTCUSDT".into(), 0, 60_000)
                .await
                .unwrap()
                .cursor
                .is_none()
        );
        assert_eq!(
            service
                .aggregate("BTCUSDT".into(), 0, 60_000, 1.0, false, false)
                .await
                .unwrap()
                .trades,
            0
        );
        drop(service);
        clean(&path);
    }
    #[tokio::test]
    async fn timeframe_boundaries_symbols_and_row_budget_do_not_change_volume() {
        let path = path();
        let service = FootprintService::open(&path).unwrap();
        let trades = (0..1000)
            .map(|id| trade(id, 1000, 100.0 + id as f64 * 0.01, 1.0, id % 2 == 0))
            .collect();
        service
            .save_page("BTCUSDT".into(), 0, 60_000, trades, Progress::default())
            .await
            .unwrap();
        service
            .save_page(
                "ETHUSDT".into(),
                0,
                60_000,
                vec![trade(1, 1000, 3000.0, 99.0, false)],
                Progress::default(),
            )
            .await
            .unwrap();
        let bar = service
            .aggregate("BTCUSDT".into(), 0, 60_000, 0.00001, false, false)
            .await
            .unwrap();
        assert!(bar.rows.len() <= 257);
        assert_eq!(bar.total_bid + bar.total_ask, 1000.0);
        assert_eq!(
            service
                .aggregate("BTCUSDT".into(), 60_000, 120_000, 1.0, false, false)
                .await
                .unwrap()
                .trades,
            0
        );
        drop(service);
        clean(&path);
    }
    #[tokio::test]
    #[ignore = "public executed-trade history and kline volume comparison; no account or trading"]
    async fn binance_live_footprint_matches_candle_volume() {
        let path = path();
        let service = FootprintService::open(&path).unwrap();
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap();
        let start = Timeframe::M1.bucket_start(now()) - 180_000;
        let mut bar = service
            .load(&http, "BTCUSDT".into(), start, Timeframe::M1, 10.0)
            .await
            .unwrap();
        for _ in 0..15 {
            if bar.complete {
                break;
            }
            tokio::time::sleep(Duration::from_millis(1600)).await;
            bar = service
                .load(&http, "BTCUSDT".into(), start, Timeframe::M1, 10.0)
                .await
                .unwrap();
        }
        assert!(bar.complete, "pagination did not finish");
        assert!(bar.trades > 0);
        let candles = crate::providers::binance::fetch_klines(
            &http,
            "BTCUSDT",
            Timeframe::M1,
            1,
            Some(start + 59_999),
        )
        .await
        .unwrap();
        assert_eq!(candles[0].time, start);
        assert!(
            (bar.total_bid + bar.total_ask - candles[0].volume).abs() < candles[0].volume * 1e-8,
            "footprint and candle volume differ"
        );
        drop(service);
        clean(&path);
    }
}
