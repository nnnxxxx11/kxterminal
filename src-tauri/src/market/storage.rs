//! Local candle history, shared by provider backfills and batched live updates.
//! SQLite work runs on the blocking pool; no connection lock crosses an await.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, Row, Statement, params};

use super::engine::CandleUpdate;
use super::model::{Candle, Exchange, SymbolId, Timeframe};

#[derive(Clone)]
pub struct CandleStore {
    connection: Arc<Mutex<Connection>>,
}

const UPSERT: &str = "
    INSERT INTO candles
        (exchange, symbol, timeframe_ms, time, open, high, low, close, volume, confirmed)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
    ON CONFLICT(exchange, symbol, timeframe_ms, time) DO UPDATE SET
        open = excluded.open,
        high = excluded.high,
        low = excluded.low,
        close = excluded.close,
        volume = excluded.volume,
        confirmed = MAX(candles.confirmed, excluded.confirmed)
";

impl CandleStore {
    /// Open the app's local database during startup. The primary key isolates
    /// providers, symbols and timeframes, and also indexes chronological reads.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref();
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("cannot create candle storage directory: {e}"))?;
        }
        let connection = Connection::open(path).map_err(sql_error)?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(sql_error)?;
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 CREATE TABLE IF NOT EXISTS candles (
                     exchange TEXT NOT NULL,
                     symbol TEXT NOT NULL,
                     timeframe_ms INTEGER NOT NULL CHECK(timeframe_ms > 0),
                     time INTEGER NOT NULL,
                     open REAL NOT NULL,
                     high REAL NOT NULL,
                     low REAL NOT NULL,
                     close REAL NOT NULL,
                     volume REAL NOT NULL CHECK(volume >= 0),
                     confirmed INTEGER NOT NULL CHECK(confirmed IN (0, 1)),
                     PRIMARY KEY (exchange, symbol, timeframe_ms, time)
                 ) WITHOUT ROWID;
                 CREATE INDEX IF NOT EXISTS candles_confirmed_history
                     ON candles(exchange, symbol, timeframe_ms, time)
                     WHERE confirmed = 1;
                 -- Time ranges [start, end) the provider has delivered in full. Gaps inside
                 -- a covered range are market closures, not missing data.
                 CREATE TABLE IF NOT EXISTS coverage (
                     exchange TEXT NOT NULL,
                     symbol TEXT NOT NULL,
                     timeframe_ms INTEGER NOT NULL,
                     start INTEGER NOT NULL,
                     end INTEGER NOT NULL CHECK(end > start),
                     PRIMARY KEY (exchange, symbol, timeframe_ms, start)
                 ) WITHOUT ROWID;",
            )
            .map_err(sql_error)?;
        Ok(Self {
            connection: Arc::new(Mutex::new(connection)),
        })
    }

    /// Most recent stored candles, including an incomplete live tail, oldest first.
    pub async fn read_recent(
        &self,
        symbol: SymbolId,
        timeframe: Timeframe,
        limit: usize,
    ) -> Result<Vec<Candle>, String> {
        self.with_connection(move |connection| {
            let mut statement = connection
                .prepare(
                    "SELECT time, open, high, low, close, volume FROM candles
                     WHERE exchange = ?1 AND symbol = ?2 AND timeframe_ms = ?3
                     ORDER BY time DESC LIMIT ?4",
                )
                .map_err(sql_error)?;
            let rows = statement
                .query_map(
                    params![
                        exchange_key(symbol.exchange),
                        symbol.symbol,
                        timeframe.millis(),
                        sql_limit(limit)
                    ],
                    read_candle,
                )
                .map_err(sql_error)?;
            let mut candles = rows.collect::<Result<Vec<_>, _>>().map_err(sql_error)?;
            candles.reverse();
            Ok(candles)
        })
        .await
    }

    /// Provider-confirmed candles immediately before `before`, oldest first.
    ///
    /// If `before` lies in a range the provider delivered in full (see `coverage`), every
    /// stored candle back to that range's start is returned (up to `limit`), so night and
    /// weekend closures don't force a re-download. Otherwise only the contiguous suffix is
    /// returned: a gap stops the page so callers ask the provider next, rather than
    /// silently skipping uncached history.
    pub async fn read_older(
        &self,
        symbol: SymbolId,
        timeframe: Timeframe,
        before: i64,
        limit: usize,
    ) -> Result<Vec<Candle>, String> {
        self.with_connection(move |connection| {
            let covered_from: Option<i64> = connection
                .query_row(
                    "SELECT start FROM coverage
                     WHERE exchange = ?1 AND symbol = ?2 AND timeframe_ms = ?3
                       AND start < ?4 AND end >= ?4",
                    params![
                        exchange_key(symbol.exchange),
                        symbol.symbol,
                        timeframe.millis(),
                        before
                    ],
                    |row| row.get(0),
                )
                .optional()
                .map_err(sql_error)?;
            if let Some(from) = covered_from {
                let mut statement = connection
                    .prepare(
                        "SELECT time, open, high, low, close, volume FROM candles
                         WHERE exchange = ?1 AND symbol = ?2 AND timeframe_ms = ?3
                           AND time >= ?4 AND time < ?5 AND confirmed = 1
                         ORDER BY time DESC LIMIT ?6",
                    )
                    .map_err(sql_error)?;
                let rows = statement
                    .query_map(
                        params![
                            exchange_key(symbol.exchange),
                            symbol.symbol,
                            timeframe.millis(),
                            from,
                            before,
                            sql_limit(limit)
                        ],
                        read_candle,
                    )
                    .map_err(sql_error)?;
                let mut candles = rows.collect::<Result<Vec<_>, _>>().map_err(sql_error)?;
                candles.reverse();
                return Ok(candles);
            }
            let mut statement = connection
                .prepare(
                    "SELECT time, open, high, low, close, volume FROM candles
                     WHERE exchange = ?1 AND symbol = ?2 AND timeframe_ms = ?3
                       AND time < ?4 AND confirmed = 1
                     ORDER BY time DESC LIMIT ?5",
                )
                .map_err(sql_error)?;
            let rows = statement
                .query_map(
                    params![
                        exchange_key(symbol.exchange),
                        symbol.symbol,
                        timeframe.millis(),
                        before,
                        sql_limit(limit)
                    ],
                    read_candle,
                )
                .map_err(sql_error)?;
            let mut expected = before.checked_sub(timeframe.millis());
            let mut candles = Vec::new();
            for row in rows {
                let candle = row.map_err(sql_error)?;
                if Some(candle.time) != expected {
                    break;
                }
                expected = candle.time.checked_sub(timeframe.millis());
                candles.push(candle);
            }
            candles.reverse();
            Ok(candles)
        })
        .await
    }

    /// Provider history is authoritative. Only bars closed when fetched become
    /// eligible for cached pagination; a current snapshot is still incomplete.
    ///
    /// `covered` is the time range [start, end) the request asked for and the provider
    /// answered in full; it is merged into the coverage table (see `read_older`).
    pub async fn write_history(
        &self,
        symbol: SymbolId,
        timeframe: Timeframe,
        candles: Vec<Candle>,
        now_ms: i64,
        covered: Option<(i64, i64)>,
    ) -> Result<(), String> {
        if candles.is_empty() && covered.is_none() {
            return Ok(());
        }
        self.with_connection(move |connection| {
            let transaction = connection.transaction().map_err(sql_error)?;
            if let Some((start, end)) = covered {
                // Only closed bars count as delivered history.
                let end = end.min(timeframe.bucket_start(now_ms));
                if end > start {
                    add_coverage(&transaction, &symbol, timeframe, start, end)?;
                }
            }
            {
                let mut statement = transaction.prepare(UPSERT).map_err(sql_error)?;
                let closed_before = timeframe.bucket_start(now_ms);
                for candle in candles {
                    write_candle(
                        &mut statement,
                        &symbol,
                        timeframe,
                        &candle,
                        candle.time < closed_before,
                    )?;
                }
            }
            transaction.commit().map_err(sql_error)
        })
        .await
    }

    /// Live writes preserve a row's existing confirmation flag, but cannot make
    /// a new row authoritative: trades may have been missed while disconnected.
    pub async fn write_updates(&self, updates: Vec<CandleUpdate>) -> Result<(), String> {
        if updates.is_empty() {
            return Ok(());
        }
        self.with_connection(move |connection| {
            let transaction = connection.transaction().map_err(sql_error)?;
            {
                let mut statement = transaction.prepare(UPSERT).map_err(sql_error)?;
                for update in updates {
                    write_candle(
                        &mut statement,
                        &SymbolId {
                            exchange: update.exchange,
                            symbol: update.symbol,
                        },
                        update.timeframe,
                        &update.candle,
                        false,
                    )?;
                }
            }
            transaction.commit().map_err(sql_error)
        })
        .await
    }

    async fn with_connection<T, F>(&self, work: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
    {
        let connection = self.connection.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut connection = connection
                .lock()
                .map_err(|_| "candle storage lock poisoned".to_string())?;
            work(&mut connection)
        })
        .await
        .map_err(|e| format!("candle storage task failed: {e}"))?
    }
}

/// What to download when a chart opens, given what is stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refresh {
    /// The provider's most recent page.
    Latest,
    /// Everything from this candle time (inclusive) up to now.
    Since(i64),
}

/// Decide what to fetch for a chart. Free providers (Binance) always refresh their latest
/// page. Rationed ones (IG) fetch only the bars since the last stored candle, unless that
/// gap is bigger than a page, in which case the latest page is cheaper.
pub fn plan_refresh(
    last_stored: Option<i64>,
    now_ms: i64,
    timeframe: Timeframe,
    page: u32,
    free: bool,
) -> Refresh {
    let Some(last) = last_stored else {
        return Refresh::Latest;
    };
    if free {
        return Refresh::Latest;
    }
    let missing_bars = (timeframe.bucket_start(now_ms) - last).max(0) / timeframe.millis() + 1;
    if missing_bars <= i64::from(page) {
        Refresh::Since(last)
    } else {
        Refresh::Latest
    }
}

/// Insert [start, end) and merge it with overlapping or touching ranges.
fn add_coverage(
    tx: &rusqlite::Transaction<'_>,
    symbol: &SymbolId,
    timeframe: Timeframe,
    start: i64,
    end: i64,
) -> Result<(), String> {
    let key = (
        exchange_key(symbol.exchange),
        symbol.symbol.as_str(),
        timeframe.millis(),
    );
    let (min_start, max_end): (Option<i64>, Option<i64>) = tx
        .query_row(
            "SELECT MIN(start), MAX(end) FROM coverage
             WHERE exchange = ?1 AND symbol = ?2 AND timeframe_ms = ?3
               AND start <= ?5 AND end >= ?4",
            params![key.0, key.1, key.2, start, end],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(sql_error)?;
    let merged_start = min_start.map_or(start, |s| s.min(start));
    let merged_end = max_end.map_or(end, |e| e.max(end));
    tx.execute(
        "DELETE FROM coverage
         WHERE exchange = ?1 AND symbol = ?2 AND timeframe_ms = ?3
           AND start <= ?5 AND end >= ?4",
        params![key.0, key.1, key.2, start, end],
    )
    .map_err(sql_error)?;
    tx.execute(
        "INSERT INTO coverage (exchange, symbol, timeframe_ms, start, end) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![key.0, key.1, key.2, merged_start, merged_end],
    )
    .map_err(sql_error)?;
    Ok(())
}

fn exchange_key(exchange: Exchange) -> &'static str {
    match exchange {
        Exchange::Binance => "binance",
        Exchange::Ig => "ig",
        Exchange::Capital => "capital",
    }
}

fn sql_limit(limit: usize) -> i64 {
    i64::try_from(limit).unwrap_or(i64::MAX)
}

fn sql_error(error: rusqlite::Error) -> String {
    format!("candle storage: {error}")
}

fn read_candle(row: &Row<'_>) -> rusqlite::Result<Candle> {
    Ok(Candle {
        time: row.get(0)?,
        open: row.get(1)?,
        high: row.get(2)?,
        low: row.get(3)?,
        close: row.get(4)?,
        volume: row.get(5)?,
    })
}

fn write_candle(
    statement: &mut Statement<'_>,
    symbol: &SymbolId,
    timeframe: Timeframe,
    candle: &Candle,
    confirmed: bool,
) -> Result<(), String> {
    if [
        candle.open,
        candle.high,
        candle.low,
        candle.close,
        candle.volume,
    ]
    .iter()
    .any(|value| !value.is_finite())
    {
        return Err("candle storage: cannot store non-finite OHLCV values".into());
    }
    statement
        .execute(params![
            exchange_key(symbol.exchange),
            symbol.symbol,
            timeframe.millis(),
            candle.time,
            candle.open,
            candle.high,
            candle.low,
            candle.close,
            candle.volume,
            confirmed,
        ])
        .map_err(sql_error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    const T0: i64 = 1_767_225_600_000;
    const MINUTE: i64 = 60_000;

    struct TestDatabase(PathBuf);

    impl TestDatabase {
        fn new() -> Self {
            static NEXT_ID: AtomicU64 = AtomicU64::new(0);
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            Self(std::env::temp_dir().join(format!(
                "kxterminal-candles-{}-{nonce}-{}",
                std::process::id(),
                NEXT_ID.fetch_add(1, Ordering::Relaxed)
            )))
        }

        fn path(&self) -> PathBuf {
            self.0.join("candles.sqlite3")
        }
    }

    impl Drop for TestDatabase {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn btc() -> SymbolId {
        SymbolId::new(Exchange::Binance, "BTCUSDT")
    }

    fn candle(time: i64, close: f64) -> Candle {
        Candle {
            time,
            open: 100.0,
            high: close.max(100.0),
            low: close.min(100.0),
            close,
            volume: 1.0,
        }
    }

    fn update(candle: Candle) -> CandleUpdate {
        CandleUpdate {
            exchange: Exchange::Binance,
            symbol: "BTCUSDT".into(),
            timeframe: Timeframe::M1,
            candle,
        }
    }

    #[tokio::test]
    async fn file_reopen_preserves_history_and_recent_reads_are_ordered_and_limited() {
        let database = TestDatabase::new();
        let store = CandleStore::open(database.path()).unwrap();
        store
            .write_history(
                btc(),
                Timeframe::M1,
                vec![
                    candle(T0 + 2 * MINUTE, 102.0),
                    candle(T0, 100.0),
                    candle(T0 + MINUTE, 101.0),
                ],
                T0 + 3 * MINUTE,
                None,
            )
            .await
            .unwrap();
        drop(store);

        let reopened = CandleStore::open(database.path()).unwrap();
        assert_eq!(
            reopened.read_recent(btc(), Timeframe::M1, 2).await.unwrap(),
            vec![candle(T0 + MINUTE, 101.0), candle(T0 + 2 * MINUTE, 102.0)]
        );
        assert!(
            reopened
                .read_recent(btc(), Timeframe::M1, 0)
                .await
                .unwrap()
                .is_empty()
        );
        let connection = reopened.connection.lock().unwrap();
        let journal: String = connection
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        let timeout: i64 = connection
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .unwrap();
        assert_eq!(journal, "wal");
        assert_eq!(timeout, 5_000);
    }

    #[tokio::test]
    async fn keys_isolate_providers_symbols_and_timeframes() {
        let database = TestDatabase::new();
        let store = CandleStore::open(database.path()).unwrap();
        let cases = [
            (btc(), Timeframe::M1, 101.0),
            (SymbolId::new(Exchange::Ig, "BTCUSDT"), Timeframe::M1, 102.0),
            (
                SymbolId::new(Exchange::Binance, "ETHUSDT"),
                Timeframe::M1,
                103.0,
            ),
            (btc(), Timeframe::H1, 104.0),
            (
                SymbolId::new(Exchange::Binance, "A'); DROP TABLE candles; --"),
                Timeframe::M1,
                105.0,
            ),
        ];
        for (symbol, timeframe, close) in &cases {
            store
                .write_history(
                    symbol.clone(),
                    *timeframe,
                    vec![candle(T0, *close)],
                    T0 + 3_600_000,
                    None,
                )
                .await
                .unwrap();
        }
        for (symbol, timeframe, close) in cases {
            assert_eq!(
                store.read_recent(symbol, timeframe, 10).await.unwrap(),
                vec![candle(T0, close)]
            );
        }
    }

    #[tokio::test]
    async fn upserts_replace_values_but_only_closed_provider_bars_confirm_history() {
        let database = TestDatabase::new();
        let store = CandleStore::open(database.path()).unwrap();
        store
            .write_updates(vec![update(candle(T0, 101.0))])
            .await
            .unwrap();
        assert!(
            store
                .read_older(btc(), Timeframe::M1, T0 + MINUTE, 10)
                .await
                .unwrap()
                .is_empty()
        );

        store
            .write_history(
                btc(),
                Timeframe::M1,
                vec![candle(T0, 102.0)],
                T0 + 500,
                None,
            )
            .await
            .unwrap();
        assert!(
            store
                .read_older(btc(), Timeframe::M1, T0 + MINUTE, 10)
                .await
                .unwrap()
                .is_empty()
        );
        store
            .write_history(
                btc(),
                Timeframe::M1,
                vec![candle(T0, 103.0)],
                T0 + MINUTE,
                None,
            )
            .await
            .unwrap();
        store
            .write_updates(vec![
                update(candle(T0, 104.0)),
                update(candle(T0 + MINUTE, 105.0)),
            ])
            .await
            .unwrap();
        assert_eq!(
            store
                .read_older(btc(), Timeframe::M1, T0 + MINUTE, 10)
                .await
                .unwrap(),
            vec![candle(T0, 104.0)]
        );
        assert!(
            store
                .read_older(btc(), Timeframe::M1, T0 + 2 * MINUTE, 10)
                .await
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            store
                .read_recent(btc(), Timeframe::M1, 10)
                .await
                .unwrap()
                .len(),
            2
        );
    }

    #[tokio::test]
    async fn failed_history_and_live_batches_roll_back_every_row() {
        let database = TestDatabase::new();
        let store = CandleStore::open(database.path()).unwrap();
        let original = candle(T0, 100.0);
        store
            .write_history(
                btc(),
                Timeframe::M1,
                vec![original.clone()],
                T0 + MINUTE,
                None,
            )
            .await
            .unwrap();
        let mut invalid = candle(T0 + MINUTE, 102.0);
        invalid.volume = -1.0; // SQLite constraint fails after the first row was updated.
        assert!(
            store
                .write_history(
                    btc(),
                    Timeframe::M1,
                    vec![candle(T0, 101.0), invalid.clone()],
                    T0 + 2 * MINUTE,
                    None
                )
                .await
                .is_err()
        );
        assert_eq!(
            store.read_recent(btc(), Timeframe::M1, 10).await.unwrap(),
            vec![original.clone()]
        );

        assert!(
            store
                .write_updates(vec![
                    update(candle(T0 + 2 * MINUTE, 103.0)),
                    update(invalid)
                ])
                .await
                .is_err()
        );
        assert_eq!(
            store.read_recent(btc(), Timeframe::M1, 10).await.unwrap(),
            vec![original]
        );
    }

    #[tokio::test]
    async fn cached_pagination_never_jumps_a_gap_or_uses_unconfirmed_bars() {
        let database = TestDatabase::new();
        let store = CandleStore::open(database.path()).unwrap();
        let history: Vec<_> = [0, 1, 3, 4]
            .into_iter()
            .map(|i| candle(T0 + i * MINUTE, 100.0))
            .collect();
        store
            .write_history(btc(), Timeframe::M1, history, T0 + 6 * MINUTE, None)
            .await
            .unwrap();
        assert_eq!(
            store
                .read_older(btc(), Timeframe::M1, T0 + 5 * MINUTE, 10)
                .await
                .unwrap(),
            vec![
                candle(T0 + 3 * MINUTE, 100.0),
                candle(T0 + 4 * MINUTE, 100.0)
            ]
        );
        assert!(
            store
                .read_older(btc(), Timeframe::M1, T0 + 3 * MINUTE, 10)
                .await
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            store
                .read_older(btc(), Timeframe::M1, T0 + 5 * MINUTE, 1)
                .await
                .unwrap(),
            vec![candle(T0 + 4 * MINUTE, 100.0)]
        );

        store
            .write_updates(vec![update(candle(T0 + 2 * MINUTE, 100.0))])
            .await
            .unwrap();
        assert!(
            store
                .read_older(btc(), Timeframe::M1, T0 + 3 * MINUTE, 10)
                .await
                .unwrap()
                .is_empty()
        );
        store
            .write_history(
                btc(),
                Timeframe::M1,
                vec![candle(T0 + 2 * MINUTE, 100.0)],
                T0 + 6 * MINUTE,
                None,
            )
            .await
            .unwrap();
        assert_eq!(
            store
                .read_older(btc(), Timeframe::M1, T0 + 5 * MINUTE, 10)
                .await
                .unwrap()
                .len(),
            5
        );
    }

    #[tokio::test]
    async fn covered_ranges_page_across_market_closures_without_refetching() {
        let database = TestDatabase::new();
        let store = CandleStore::open(database.path()).unwrap();
        // Bars 0-1, a closure (2-4 missing), bars 5-6; the provider was asked for 0..7.
        let history: Vec<_> = [0, 1, 5, 6]
            .into_iter()
            .map(|i| candle(T0 + i * MINUTE, 100.0))
            .collect();
        store
            .write_history(
                btc(),
                Timeframe::M1,
                history,
                T0 + 10 * MINUTE,
                Some((T0, T0 + 7 * MINUTE)),
            )
            .await
            .unwrap();
        let page = store
            .read_older(btc(), Timeframe::M1, T0 + 7 * MINUTE, 10)
            .await
            .unwrap();
        assert_eq!(
            page.iter()
                .map(|c| (c.time - T0) / MINUTE)
                .collect::<Vec<_>>(),
            [0, 1, 5, 6]
        );
        // Limit takes the newest bars before `before`.
        let page = store
            .read_older(btc(), Timeframe::M1, T0 + 7 * MINUTE, 3)
            .await
            .unwrap();
        assert_eq!(
            page.iter()
                .map(|c| (c.time - T0) / MINUTE)
                .collect::<Vec<_>>(),
            [1, 5, 6]
        );
        // Before the covered range there is nothing cached: ask the provider.
        assert!(
            store
                .read_older(btc(), Timeframe::M1, T0, 10)
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn coverage_merges_touching_ranges_and_ignores_the_open_bar() {
        let database = TestDatabase::new();
        let store = CandleStore::open(database.path()).unwrap();
        let now = T0 + 10 * MINUTE + 5_000; // bar 10 is still open
        let bars = |r: std::ops::Range<i64>| {
            r.map(|i| candle(T0 + i * MINUTE, 100.0))
                .collect::<Vec<_>>()
        };
        store
            .write_history(
                btc(),
                Timeframe::M1,
                bars(5..11),
                now,
                Some((T0 + 5 * MINUTE, T0 + 11 * MINUTE)),
            )
            .await
            .unwrap();
        store
            .write_history(
                btc(),
                Timeframe::M1,
                bars(0..5),
                now,
                Some((T0, T0 + 5 * MINUTE)),
            )
            .await
            .unwrap();
        let ranges: Vec<(i64, i64)> = {
            let c = store.connection.lock().unwrap();
            let mut st = c.prepare("SELECT start, end FROM coverage").unwrap();
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        assert_eq!(
            ranges,
            vec![(T0, T0 + 10 * MINUTE)],
            "merged, and the open bar 10 is not covered"
        );
        let page = store
            .read_older(btc(), Timeframe::M1, T0 + 10 * MINUTE, 100)
            .await
            .unwrap();
        assert_eq!(page.len(), 10);
    }

    #[test]
    fn refresh_plans() {
        let now = T0 + 100 * MINUTE + 5_000;
        assert_eq!(
            plan_refresh(None, now, Timeframe::M1, 300, false),
            Refresh::Latest
        );
        assert_eq!(
            plan_refresh(Some(T0), now, Timeframe::M1, 300, true),
            Refresh::Latest,
            "free providers"
        );
        // IG, last stored bar 100 minutes ago: fetch just those 101 bars.
        assert_eq!(
            plan_refresh(Some(T0), now, Timeframe::M1, 300, false),
            Refresh::Since(T0)
        );
        // Stored up to the current bar: only that bar is re-fetched.
        assert_eq!(
            plan_refresh(Some(T0 + 100 * MINUTE), now, Timeframe::M1, 300, false),
            Refresh::Since(T0 + 100 * MINUTE)
        );
        // Gap bigger than a page: the latest page is cheaper.
        assert_eq!(
            plan_refresh(Some(T0), now, Timeframe::M1, 50, false),
            Refresh::Latest
        );
    }
}
