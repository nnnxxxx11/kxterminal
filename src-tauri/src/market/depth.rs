//! Locally observed order-book snapshots; no reconstruction from OHLCV candles.
use super::footprint::ExecutedTrade;
use super::model::{Exchange, SymbolId};
use rusqlite::{Connection, OptionalExtension, params};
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

/// A book is drawn until the next one arrives, but never across a recording gap longer than this.
pub const STALE_MS: i64 = 3000;
pub const MAX_HEATMAP_COLUMNS: usize = 2000;
pub const MAX_HEATMAP_ROWS: usize = 1000;
const MAX_TRADE_MARKS: usize = 4000;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeatmapRequest {
    pub start: i64,
    pub end: i64,
    /// `high <= low` asks for an automatic range around the recorded book.
    pub low: f64,
    pub high: f64,
    pub columns: usize,
    pub rows: usize,
    /// Brightness multiplier: values above 1 make thinner liquidity visible.
    pub contrast: f64,
}
impl HeatmapRequest {
    fn validate(&self) -> Result<(), String> {
        if self.end <= self.start || self.end - self.start > 604_800_000 {
            return Err("invalid heatmap time range".into());
        }
        if self.columns == 0
            || self.columns > MAX_HEATMAP_COLUMNS
            || self.rows == 0
            || self.rows > MAX_HEATMAP_ROWS
        {
            return Err("invalid heatmap size".into());
        }
        if !self.low.is_finite()
            || !self.high.is_finite()
            || !self.contrast.is_finite()
            || self.contrast <= 0.0
        {
            return Err("invalid heatmap price range".into());
        }
        Ok(())
    }
    fn column_ms(&self) -> f64 {
        (self.end - self.start) as f64 / self.columns as f64
    }
}
/// Aggressive buy/sell volume in one heatmap cell, drawn as a trade bubble.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct HeatmapTrade {
    pub time: i64,
    pub price: f64,
    pub buy: f64,
    pub sell: f64,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Heatmap {
    pub start: i64,
    pub end: i64,
    pub low: f64,
    pub high: f64,
    pub columns: usize,
    pub rows: usize,
    /// Row-major, top (high price) row first; 0 = nothing resting, 255 = at/above reference.
    pub cells: Vec<u8>,
    /// Resting size that maps to full brightness (95th percentile / contrast).
    pub reference: f64,
    pub max_quantity: f64,
    pub best_bid: Vec<Option<f64>>,
    pub best_ask: Vec<Option<f64>>,
    pub trades: Vec<HeatmapTrade>,
    /// Resting size per row (same order as `cells`) in the newest book of the window.
    pub profile: Vec<f64>,
    /// Price bucket of the recorded band (0 for exact top-20 books).
    pub bucket: f64,
    pub samples: usize,
    pub first_recorded: Option<i64>,
    pub last_recorded: Option<i64>,
}

/// Full-book liquidity around the price, aggregated into fixed price buckets. Each level's
/// price is its bucket's lower edge; quantities are summed resting size inside the bucket.
#[derive(Clone, Debug, PartialEq)]
pub struct DepthBand {
    pub exchange: Exchange,
    pub symbol: String,
    /// Local receipt time.
    pub time: i64,
    pub bucket: f64,
    pub best_bid: f64,
    pub best_ask: f64,
    pub bids: Vec<DepthLevel>,
    pub asks: Vec<DepthLevel>,
}
/// Compact on-disk levels: (price f64, quantity f32) little-endian, bids stored negative.
pub fn encode_levels(band: &DepthBand) -> Vec<u8> {
    let mut out = Vec::with_capacity((band.bids.len() + band.asks.len()) * 12);
    for (side, levels) in [(-1f32, &band.bids), (1f32, &band.asks)] {
        for l in levels {
            out.extend_from_slice(&l.price.to_le_bytes());
            out.extend_from_slice(&(side * l.quantity as f32).to_le_bytes());
        }
    }
    out
}
pub fn decode_levels(blob: &[u8]) -> Result<Vec<(f64, f64)>, String> {
    if !blob.len().is_multiple_of(12) {
        return Err("corrupt depth band".into());
    }
    Ok(blob
        .chunks_exact(12)
        .map(|c| {
            let price = f64::from_le_bytes(c[..8].try_into().unwrap_or_default());
            let quantity = f32::from_le_bytes(c[8..].try_into().unwrap_or_default());
            (price, quantity.abs() as f64)
        })
        .collect())
}

/// One recorded book, whichever recorder produced it.
#[derive(Clone, Debug)]
pub struct BookSample {
    pub time: i64,
    pub best_bid: Option<f64>,
    pub best_ask: Option<f64>,
    /// Price span of each level (bucket size); 0 for exact price levels.
    pub width: f64,
    pub levels: Vec<(f64, f64)>,
}
impl From<&DepthSnapshot> for BookSample {
    fn from(s: &DepthSnapshot) -> Self {
        Self {
            time: s.time,
            best_bid: s.bids.first().map(|l| l.price),
            best_ask: s.asks.first().map(|l| l.price),
            width: 0.0,
            levels: s
                .bids
                .iter()
                .chain(&s.asks)
                .map(|l| (l.price, l.quantity))
                .collect(),
        }
    }
}

/// Automatic range: a band of ±0.25% around the newest price, or every level of exact
/// top-20 books (which are much narrower), plus a small margin.
pub fn auto_range(samples: &[BookSample]) -> Option<(f64, f64)> {
    let last = samples.last()?;
    if last.width > 0.0
        && let (Some(bid), Some(ask)) = (last.best_bid, last.best_ask)
    {
        let mid = (bid + ask) / 2.0;
        return Some((mid * 0.9975, mid * 1.0025));
    }
    let (lo, hi) = samples
        .iter()
        .flat_map(|s| s.levels.iter())
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), l| {
            (lo.min(l.0), hi.max(l.0))
        });
    if !lo.is_finite() || !hi.is_finite() {
        return None;
    }
    let pad = ((hi - lo) * 0.08).max(hi.abs() * 1e-5);
    Some((lo - pad, hi + pad))
}

/// Add a level's quantity to the rows it covers. Bucketed levels are spread over their span
/// so zooming in on a coarse band looks continuous instead of striped.
fn spread(target: &mut [f64], low: f64, row_step: f64, price: f64, width: f64, quantity: f64) {
    let rows = target.len();
    if width <= row_step {
        let r = (price - low) / row_step;
        if r >= 0.0 && (r as usize) < rows {
            target[r as usize] += quantity;
        }
        return;
    }
    let first = ((price - low) / row_step).floor().max(0.0) as usize;
    let last = (((price + width - low) / row_step).ceil().max(0.0) as usize).min(rows);
    for (r, cell) in target.iter_mut().enumerate().take(last).skip(first) {
        let a = (low + r as f64 * row_step).max(price);
        let b = (low + (r + 1) as f64 * row_step).min(price + width);
        if b > a {
            *cell += quantity * (b - a) / width;
        }
    }
}

/// Bin time-ordered book samples into a columns × rows intensity grid. All math is here so the
/// UI only blits bytes. Samples must be sorted by time.
pub fn build_heatmap(request: &HeatmapRequest, samples: &[BookSample]) -> Heatmap {
    let (columns, rows) = (request.columns, request.rows);
    let (low, high) = if request.high > request.low {
        (request.low, request.high)
    } else {
        auto_range(samples).unwrap_or((0.0, 0.0))
    };
    let mut values = vec![0f64; columns * rows];
    let mut best_bid = vec![None; columns];
    let mut best_ask = vec![None; columns];
    let width = request.column_ms();
    let row_step = (high - low) / rows as f64;
    let mut next = 0usize;
    let mut current: Option<&BookSample> = None;
    let mut column = vec![0f64; rows];
    for c in 0..columns {
        let column_start = request.start as f64 + c as f64 * width;
        let column_end = column_start + width;
        while next < samples.len() && (samples[next].time as f64) < column_end {
            current = Some(&samples[next]);
            next += 1;
        }
        // The latest book before this column ends, unless it is older than the gap limit.
        let Some(book) = current.filter(|b| b.time as f64 >= column_start - STALE_MS as f64) else {
            continue;
        };
        best_bid[c] = book.best_bid;
        best_ask[c] = book.best_ask;
        if row_step <= 0.0 {
            continue;
        }
        column.fill(0.0);
        for &(price, quantity) in &book.levels {
            spread(&mut column, low, row_step, price, book.width, quantity);
        }
        for (r, v) in column.iter().enumerate() {
            values[(rows - 1 - r) * columns + c] = *v;
        }
    }
    let mut profile = vec![0f64; rows];
    if let Some(book) = samples.iter().rev().find(|s| s.time < request.end)
        && row_step > 0.0
    {
        for &(price, quantity) in &book.levels {
            spread(&mut profile, low, row_step, price, book.width, quantity);
        }
        profile.reverse();
    }
    let mut nonzero: Vec<f64> = values.iter().copied().filter(|v| *v > 0.0).collect();
    let max_quantity = nonzero.iter().copied().fold(0f64, f64::max);
    let reference = if nonzero.is_empty() {
        0.0
    } else {
        // A percentile, not the maximum: one huge wall must not turn the rest of the map black.
        let k = ((nonzero.len() - 1) as f64 * 0.95).round() as usize;
        let (_, value, _) = nonzero.select_nth_unstable_by(k, |a, b| a.total_cmp(b));
        (*value / request.contrast).max(f64::MIN_POSITIVE)
    };
    let cells = values
        .iter()
        .map(|&v| {
            if v <= 0.0 {
                0
            } else {
                // Square root keeps small resting orders visible next to large walls.
                ((v / reference).min(1.0).sqrt() * 255.0).round().max(1.0) as u8
            }
        })
        .collect();
    Heatmap {
        start: request.start,
        end: request.end,
        low,
        high,
        columns,
        rows,
        cells,
        reference,
        max_quantity,
        best_bid,
        best_ask,
        trades: vec![],
        profile,
        bucket: samples.last().map(|s| s.width).unwrap_or(0.0),
        samples: samples.len(),
        first_recorded: None,
        last_recorded: None,
    }
}

/// Turn per-cell (column, row, buy, sell) sums into bubbles at cell centres, keeping the largest
/// marks when a very long window would otherwise send thousands of tiny ones.
pub fn trade_marks(
    request: &HeatmapRequest,
    low: f64,
    high: f64,
    cells: Vec<(i64, i64, f64, f64)>,
) -> Vec<HeatmapTrade> {
    let width = request.column_ms();
    let row_step = (high - low) / request.rows as f64;
    let mut out: Vec<HeatmapTrade> = cells
        .into_iter()
        .map(|(col, row, buy, sell)| {
            let col = (col.max(0) as usize).min(request.columns - 1);
            let row = (row.max(0) as usize).min(request.rows - 1);
            HeatmapTrade {
                time: request.start + ((col as f64 + 0.5) * width) as i64,
                price: low + (row as f64 + 0.5) * row_step,
                buy,
                sell,
            }
        })
        .collect();
    if out.len() > MAX_TRADE_MARKS {
        out.sort_by(|a, b| (b.buy + b.sell).total_cmp(&(a.buy + a.sell)));
        out.truncate(MAX_TRADE_MARKS);
    }
    out.sort_by(|a, b| a.time.cmp(&b.time).then(a.price.total_cmp(&b.price)));
    out
}

struct SampleSource {
    table: &'static str,
    columns: &'static str,
    read: fn(&rusqlite::Row) -> rusqlite::Result<Result<BookSample, String>>,
}
const SNAPSHOTS: SampleSource = SampleSource {
    table: "depth_snapshots",
    columns: "payload",
    read: |r| {
        let json: String = r.get(0)?;
        Ok(serde_json::from_str::<DepthSnapshot>(&json)
            .map(|s| BookSample::from(&s))
            .map_err(|e| e.to_string()))
    },
};
const BANDS: SampleSource = SampleSource {
    table: "depth_bands",
    columns: "time,bucket,best_bid,best_ask,levels",
    read: |r| {
        let blob: Vec<u8> = r.get(4)?;
        Ok(decode_levels(&blob).map(|levels| BookSample {
            time: r.get(0).unwrap_or_default(),
            width: r.get(1).unwrap_or_default(),
            best_bid: r.get(2).ok(),
            best_ask: r.get(3).ok(),
            levels,
        }))
    },
};
/// The book in force when the window opens (if recent enough), then at most one book per
/// column: the last one, so a column never shows a book from its future.
fn load_samples(
    c: &Connection,
    source: SampleSource,
    exchange: &str,
    symbol: &str,
    request: &HeatmapRequest,
) -> Result<Vec<BookSample>, String> {
    let SampleSource {
        table,
        columns,
        read,
    } = source;
    let mut out = Vec::new();
    let mut previous = c
        .prepare_cached(&format!("SELECT {columns} FROM {table} WHERE exchange=?1 AND symbol=?2 AND time<?3 AND time>=?4 ORDER BY time DESC LIMIT 1"))
        .map_err(|e| e.to_string())?;
    if let Some(sample) = previous
        .query_row(
            params![exchange, symbol, request.start, request.start - STALE_MS],
            read,
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        out.push(sample?);
    }
    let bin = (request.column_ms().floor() as i64).max(1);
    let mut statement = c
        .prepare_cached(&format!(
            "SELECT {columns} FROM {table} WHERE exchange=?1 AND symbol=?2 AND time IN (
            SELECT MAX(time) FROM {table} WHERE exchange=?1 AND symbol=?2 AND time>=?3 AND time<?4
            GROUP BY (time-?3)/?5) ORDER BY time"
        ))
        .map_err(|e| e.to_string())?;
    for sample in statement
        .query_map(
            params![exchange, symbol, request.start, request.end, bin],
            read,
        )
        .map_err(|e| e.to_string())?
    {
        out.push(sample.map_err(|e| e.to_string())??);
    }
    Ok(out)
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
                PRIMARY KEY(exchange,symbol,time)) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS depth_trades (
                exchange TEXT NOT NULL, symbol TEXT NOT NULL, id INTEGER NOT NULL, time INTEGER NOT NULL,
                price REAL NOT NULL, quantity REAL NOT NULL, sell INTEGER NOT NULL,
                PRIMARY KEY(exchange,symbol,id)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS depth_trades_time ON depth_trades(exchange,symbol,time);
            CREATE TABLE IF NOT EXISTS depth_bands (
                exchange TEXT NOT NULL, symbol TEXT NOT NULL, time INTEGER NOT NULL, bucket REAL NOT NULL,
                best_bid REAL NOT NULL, best_ask REAL NOT NULL, levels BLOB NOT NULL,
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
    pub async fn save_band(&self, band: DepthBand) -> Result<(), String> {
        self.with_connection(move |c| {
            let exchange = serde_json::to_string(&band.exchange).map_err(|e| e.to_string())?;
            c.prepare_cached("INSERT OR REPLACE INTO depth_bands VALUES (?1,?2,?3,?4,?5,?6,?7)")
                .and_then(|mut s| {
                    s.execute(params![
                        exchange,
                        band.symbol,
                        band.time,
                        band.bucket,
                        band.best_bid,
                        band.best_ask,
                        encode_levels(&band)
                    ])
                })
                .map_err(|e| e.to_string())?;
            Ok(())
        })
        .await
    }
    /// Live executed trades from the same stream; aggregate IDs make re-delivery idempotent.
    pub async fn save_trades(
        &self,
        exchange: Exchange,
        symbol: String,
        trades: Vec<ExecutedTrade>,
    ) -> Result<(), String> {
        if trades.is_empty() {
            return Ok(());
        }
        self.with_connection(move |c| {
            let exchange = serde_json::to_string(&exchange).map_err(|e| e.to_string())?;
            c.execute_batch("BEGIN").map_err(|e| e.to_string())?;
            let result = (|| {
                let mut statement = c
                    .prepare_cached(
                        "INSERT OR IGNORE INTO depth_trades VALUES (?1,?2,?3,?4,?5,?6,?7)",
                    )
                    .map_err(|e| e.to_string())?;
                for t in &trades {
                    statement
                        .execute(params![
                            exchange, symbol, t.id, t.time, t.price, t.quantity, t.sell
                        ])
                        .map_err(|e| e.to_string())?;
                }
                Ok::<(), String>(())
            })();
            c.execute_batch(if result.is_ok() { "COMMIT" } else { "ROLLBACK" })
                .map_err(|e| e.to_string())?;
            result
        })
        .await
    }
    /// Time × price liquidity grid with trades, aggregated here rather than in the UI.
    pub async fn heatmap(&self, id: SymbolId, request: HeatmapRequest) -> Result<Heatmap, String> {
        request.validate()?;
        self.with_connection(move |c| {
            let exchange = serde_json::to_string(&id.exchange).map_err(|e| e.to_string())?;
            let symbol = id.symbol;
            // Prefer full-book bands; windows recorded before bands existed fall back to top-20 books.
            let mut samples = load_samples(c, BANDS, &exchange, &symbol, &request)?;
            if samples.is_empty() {
                samples = load_samples(c, SNAPSHOTS, &exchange, &symbol, &request)?;
            }
            let mut map = build_heatmap(&request, &samples);
            if map.high > map.low {
                // Sum per cell in SQL so a long window never loads every print into memory.
                let width = request.column_ms();
                let row_step = (map.high - map.low) / request.rows as f64;
                let mut statement = c.prepare_cached("SELECT CAST((time-?3)/?5 AS INTEGER) AS col, CAST((price-?6)/?7 AS INTEGER) AS row,
                    sum(CASE WHEN sell=0 THEN quantity ELSE 0 END), sum(CASE WHEN sell=1 THEN quantity ELSE 0 END)
                    FROM depth_trades WHERE exchange=?1 AND symbol=?2 AND time>=?3 AND time<?4 AND price>=?6 AND price<?8
                    GROUP BY col,row").map_err(|e| e.to_string())?;
                let cells = statement
                    .query_map(params![exchange, symbol, request.start, request.end, width, map.low, row_step, map.high], |r| {
                        Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, f64>(2)?, r.get::<_, f64>(3)?))
                    })
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
                let trades = trade_marks(&request, map.low, map.high, cells);
                map.trades = trades;
            }
            for table in ["depth_bands", "depth_snapshots"] {
                let (first, last): (Option<i64>, Option<i64>) = c
                    .query_row(
                        &format!("SELECT min(time), max(time) FROM {table} WHERE exchange=?1 AND symbol=?2"),
                        params![exchange, symbol],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .map_err(|e| e.to_string())?;
                map.first_recorded = match (map.first_recorded, first) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (a, b) => a.or(b),
                };
                map.last_recorded = map.last_recorded.max(last);
            }
            Ok(map)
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

    fn request(
        start: i64,
        end: i64,
        low: f64,
        high: f64,
        columns: usize,
        rows: usize,
    ) -> HeatmapRequest {
        HeatmapRequest {
            start,
            end,
            low,
            high,
            columns,
            rows,
            contrast: 1.0,
        }
    }
    #[test]
    fn heatmap_holds_books_until_the_next_but_not_across_gaps() {
        // Books at 0s and 1s, then a 10s recording gap, then 12s.
        let samples: Vec<BookSample> = [0, 1000, 12_000]
            .map(|t| BookSample::from(&snapshot("BTCUSDT", t)))
            .into();
        let map = build_heatmap(&request(0, 16_000, 98.0, 102.0, 16, 4), &samples);
        assert_eq!(map.cells.len(), 64);
        let lit = |c: usize| (0..4).any(|r| map.cells[r * 16 + c] > 0);
        assert!(lit(0) && lit(1) && lit(3)); // held for STALE_MS after the 1s book
        assert!(!lit(6) && !lit(10)); // gap stays dark, nothing is invented
        assert!(lit(12) && lit(15));
        assert_eq!(map.best_bid[0], Some(99.0));
        assert_eq!(map.best_ask[12], Some(101.0));
        assert_eq!(map.best_bid[8], None);
    }
    #[test]
    fn heatmap_rows_are_top_down_and_sizes_scale_brightness() {
        let mut book = snapshot("BTCUSDT", 0);
        book.bids[0].quantity = 1.0; // 99 → row 1 from bottom
        book.asks[0].quantity = 100.0; // 101 → row 3 from bottom (top row)
        let book = BookSample::from(&book);
        let map = build_heatmap(&request(0, 1000, 98.0, 102.0, 1, 4), std::slice::from_ref(&book));
        assert_eq!(map.cells[0], 255); // top row = ask, at reference
        assert_eq!(map.cells[1], 0);
        assert_eq!(map.cells[3], 0);
        assert!(map.cells[2] > 0 && map.cells[2] < map.cells[0]);
        assert_eq!(map.max_quantity, 100.0);
        // More contrast lifts the small bid.
        let mut brighter = request(0, 1000, 98.0, 102.0, 1, 4);
        brighter.contrast = 50.0;
        assert!(build_heatmap(&brighter, &[book]).cells[2] > map.cells[2]);
        assert_eq!(map.profile, vec![100.0, 0.0, 1.0, 0.0]);
    }
    #[test]
    fn heatmap_auto_range_and_validation() {
        let map = build_heatmap(
            &request(0, 1000, 0.0, 0.0, 10, 10),
            &[BookSample::from(&snapshot("BTCUSDT", 0))],
        );
        assert!(map.low < 99.0 && map.high > 101.0);
        assert!(
            build_heatmap(&request(0, 1000, 0.0, 0.0, 3, 3), &[])
                .cells
                .iter()
                .all(|c| *c == 0)
        );
        for bad in [
            request(10, 10, 0.0, 1.0, 1, 1),
            request(0, 10, 0.0, 1.0, 0, 1),
            request(0, 10, 0.0, 1.0, 1, MAX_HEATMAP_ROWS + 1),
            request(0, 10, f64::NAN, 1.0, 1, 1),
        ] {
            assert!(bad.validate().is_err());
        }
    }
    #[tokio::test]
    async fn stored_heatmap_bins_books_and_trades_per_symbol() {
        let path = path();
        let store = DepthStore::open(&path).unwrap();
        for t in [500, 1500, 2500, 3500] {
            store.save(snapshot("BTCUSDT", t)).await.unwrap();
        }
        let trade = |id, time, price, quantity, sell| ExecutedTrade {
            id,
            time,
            price,
            quantity,
            sell,
        };
        let batch = vec![
            trade(1, 1200, 100.2, 1.0, false),
            trade(2, 1300, 100.3, 2.0, true),
            trade(3, 1400, 100.1, 0.5, false),
            trade(4, 9000, 100.0, 9.0, false), // outside the window
        ];
        store
            .save_trades(Exchange::Binance, "BTCUSDT".into(), batch.clone())
            .await
            .unwrap();
        store
            .save_trades(Exchange::Binance, "BTCUSDT".into(), batch)
            .await
            .unwrap(); // idempotent
        store
            .save_trades(
                Exchange::Binance,
                "ETHUSDT".into(),
                vec![trade(5, 1200, 100.2, 7.0, true)],
            )
            .await
            .unwrap();
        let map = store
            .heatmap(
                SymbolId::new(Exchange::Binance, "BTCUSDT"),
                request(1000, 4000, 98.0, 102.0, 3, 4),
            )
            .await
            .unwrap();
        assert_eq!(map.samples, 4); // the 500ms book still covers the first column
        assert_eq!(map.trades.len(), 1);
        let t = &map.trades[0];
        assert_eq!((t.time, t.price, t.buy, t.sell), (1500, 100.5, 1.5, 2.0));
        assert_eq!(map.first_recorded, Some(500));
        assert_eq!(map.last_recorded, Some(3500));
        assert_eq!(map.profile.iter().sum::<f64>(), 5.0);
        drop(store);
        remove(&path);
    }
    #[tokio::test]
    async fn bands_are_preferred_spread_over_rows_and_round_trip() {
        let path = path();
        let store = DepthStore::open(&path).unwrap();
        store.save(snapshot("BTCUSDT", 1000)).await.unwrap();
        let band = DepthBand {
            exchange: Exchange::Binance,
            symbol: "BTCUSDT".into(),
            time: 1000,
            bucket: 2.0,
            best_bid: 99.5,
            best_ask: 100.5,
            bids: vec![DepthLevel {
                price: 98.0,
                quantity: 4.0,
            }],
            asks: vec![DepthLevel {
                price: 100.0,
                quantity: 6.0,
            }],
        };
        assert_eq!(
            decode_levels(&encode_levels(&band)).unwrap(),
            vec![(98.0, 4.0), (100.0, 6.0)]
        );
        assert!(decode_levels(&[1, 2, 3]).is_err());
        store.save_band(band).await.unwrap();
        let map = store
            .heatmap(
                SymbolId::new(Exchange::Binance, "BTCUSDT"),
                request(1000, 2000, 98.0, 102.0, 1, 4),
            )
            .await
            .unwrap();
        assert_eq!(map.bucket, 2.0);
        assert_eq!(
            (map.best_bid[0], map.best_ask[0]),
            (Some(99.5), Some(100.5))
        );
        // Each 2-wide bucket covers two 1-wide rows (top row first): asks 100-102, bids 98-100.
        assert_eq!(map.profile, vec![3.0, 3.0, 2.0, 2.0]);
        drop(store);
        remove(&path);
    }
}
