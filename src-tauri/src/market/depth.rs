//! Locally observed order-book snapshots; no reconstruction from OHLCV candles.
use super::model::{Exchange, SymbolId};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct DepthLevel {
    pub price: f64,
    pub quantity: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DepthSnapshot {
    pub exchange: Exchange,
    pub symbol: String,
    /// Local receipt time, not an exchange execution timestamp.
    pub time: i64,
    pub bids: Vec<DepthLevel>,
    pub asks: Vec<DepthLevel>,
}
#[derive(Clone, Debug, Serialize)]
pub struct DepthStatus {
    pub symbol: String,
    pub state: String,
    pub message: String,
}
#[derive(Serialize)]
pub struct HeatColumn {
    pub time: i64,
    pub quantities: Vec<f64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DepthInspection {
    pub start: i64,
    pub end: i64,
    pub count: usize,
    pub low: f64,
    pub high: f64,
    pub max_quantity: f64,
    pub columns: Vec<HeatColumn>,
    pub book: Option<DepthSnapshot>,
}

/// Aggregate depth in Rust into 32 price bins. Empty periods remain empty.
pub fn inspection(
    start: i64,
    end: i64,
    count: usize,
    samples: Vec<DepthSnapshot>,
) -> DepthInspection {
    let prices = samples
        .iter()
        .flat_map(|s| s.bids.iter().chain(&s.asks))
        .map(|l| l.price);
    let low = prices.clone().fold(f64::INFINITY, f64::min);
    let high = prices.fold(f64::NEG_INFINITY, f64::max);
    if samples.is_empty() {
        return DepthInspection {
            start,
            end,
            count: 0,
            low: 0.0,
            high: 0.0,
            max_quantity: 0.0,
            columns: vec![],
            book: None,
        };
    }
    let step = (high - low).max(f64::EPSILON) / 32.0;
    let mut max_quantity = 0.0_f64;
    let columns = samples
        .iter()
        .map(|s| {
            let mut quantities = vec![0.0; 32];
            for l in s.bids.iter().chain(&s.asks) {
                let i = (((l.price - low) / step).floor() as usize).min(31);
                quantities[i] += l.quantity;
                max_quantity = max_quantity.max(quantities[i]);
            }
            HeatColumn {
                time: s.time,
                quantities,
            }
        })
        .collect();
    DepthInspection {
        start,
        end,
        count,
        low,
        high,
        max_quantity,
        columns,
        book: samples.last().cloned(),
    }
}

#[derive(Clone)]
pub struct DepthStore(Arc<Mutex<Connection>>);
impl DepthStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        if let Some(parent) = path.as_ref().parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let c = Connection::open(path).map_err(|e| e.to_string())?;
        c.busy_timeout(Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        c.execute_batch("PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS depth_snapshots (
                exchange TEXT NOT NULL, symbol TEXT NOT NULL, time INTEGER NOT NULL, payload TEXT NOT NULL,
                PRIMARY KEY(exchange,symbol,time)) WITHOUT ROWID;").map_err(|e| e.to_string())?;
        Ok(Self(Arc::new(Mutex::new(c))))
    }
    async fn with_connection<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let c = self.0.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let guard = c.lock().map_err(|e| e.to_string())?;
            f(&guard)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    pub async fn save(&self, snapshot: DepthSnapshot) -> Result<(), String> {
        self.with_connection(move |c| {
            let exchange = serde_json::to_string(&snapshot.exchange).map_err(|e| e.to_string())?;
            let payload = serde_json::to_string(&snapshot).map_err(|e| e.to_string())?;
            c.execute(
                "INSERT OR REPLACE INTO depth_snapshots VALUES (?1,?2,?3,?4)",
                params![exchange, snapshot.symbol, snapshot.time, payload],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .await
    }
    pub async fn read(
        &self,
        id: SymbolId,
        start: i64,
        end: i64,
    ) -> Result<DepthInspection, String> {
        if end <= start || end.saturating_sub(start) > 604_800_000 {
            return Err("invalid depth inspection range".into());
        }
        self.with_connection(move |c| {
            let exchange = serde_json::to_string(&id.exchange).map_err(|e| e.to_string())?;
            let count: i64 = c.query_row("SELECT count(*) FROM depth_snapshots WHERE exchange=?1 AND symbol=?2 AND time>=?3 AND time<?4",
                params![exchange,id.symbol,start,end], |r| r.get(0)).map_err(|e| e.to_string())?;
            // Return the last observed snapshot in each time bin, at most 240 columns.
            // Each column keeps its actual timestamp: sampling never fills recording gaps.
            let step = (end - start + 239) / 240;
            let mut statement = c.prepare("SELECT payload FROM depth_snapshots WHERE exchange=?1 AND symbol=?2 AND time IN (
                SELECT MAX(time) FROM depth_snapshots WHERE exchange=?1 AND symbol=?2 AND time>=?3 AND time<?4
                GROUP BY (time-?3)/?5) ORDER BY time").map_err(|e| e.to_string())?;
            let rows = statement.query_map(params![exchange,id.symbol,start,end,step], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
            let samples = rows.map(|row| row.map_err(|e| e.to_string()).and_then(|json| serde_json::from_str(&json).map_err(|e| e.to_string()))).collect::<Result<Vec<DepthSnapshot>,String>>()?;
            Ok(inspection(start,end,count as usize,samples))
        }).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    fn snapshot(symbol: &str, time: i64) -> DepthSnapshot {
        DepthSnapshot {
            exchange: Exchange::Binance,
            symbol: symbol.into(),
            time,
            bids: vec![DepthLevel {
                price: 99.0,
                quantity: 2.0,
            }],
            asks: vec![DepthLevel {
                price: 101.0,
                quantity: 3.0,
            }],
        }
    }
    fn path() -> std::path::PathBuf {
        static N: AtomicU64 = AtomicU64::new(0);
        std::env::temp_dir().join(format!(
            "kx-depth-{}-{}.sqlite3",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ))
    }
    fn remove(path: &Path) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }
    #[tokio::test]
    async fn persisted_books_are_isolated_and_never_leak_across_candle_boundaries() {
        let path = path();
        {
            let store = DepthStore::open(&path).unwrap();
            for t in [999, 1000, 1500, 1999, 2000] {
                store.save(snapshot("BTCUSDT", t)).await.unwrap();
            }
            store.save(snapshot("ETHUSDT", 1800)).await.unwrap();
            let mut other = snapshot("BTCUSDT", 1800);
            other.exchange = Exchange::Capital;
            store.save(other).await.unwrap();
        }
        let store = DepthStore::open(&path).unwrap();
        let result = store
            .read(SymbolId::new(Exchange::Binance, "BTCUSDT"), 1000, 2000)
            .await
            .unwrap();
        assert_eq!(result.count, 3);
        assert_eq!(result.book.as_ref().unwrap().time, 1999);
        assert!(
            result
                .columns
                .iter()
                .all(|c| c.time >= 1000 && c.time < 2000)
        );
        assert_eq!(result.columns[0].quantities.iter().sum::<f64>(), 5.0);
        assert!(
            store
                .read(SymbolId::new(Exchange::Binance, "BTCUSDT"), 2001, 3000)
                .await
                .unwrap()
                .book
                .is_none()
        );
        drop(store);
        remove(&path);
    }
    #[tokio::test]
    async fn long_candles_bound_output_preserve_latest_and_leave_time_gaps() {
        let path = path();
        let store = DepthStore::open(&path).unwrap();
        for t in 0..500 {
            store.save(snapshot("BTCUSDT", t * 1000)).await.unwrap();
        }
        store.save(snapshot("BTCUSDT", 3_599_999)).await.unwrap();
        let result = store
            .read(SymbolId::new(Exchange::Binance, "BTCUSDT"), 0, 3_600_000)
            .await
            .unwrap();
        assert_eq!(result.count, 501);
        assert!(result.columns.len() <= 240);
        assert_eq!(result.book.unwrap().time, 3_599_999);
        assert!(
            result
                .columns
                .windows(2)
                .any(|w| w[1].time - w[0].time > 3_000_000)
        );
        assert!(
            store
                .read(SymbolId::new(Exchange::Binance, "BTCUSDT"), 10, 10)
                .await
                .is_err()
        );
        drop(store);
        remove(&path);
    }
}
