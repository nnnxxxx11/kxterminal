//! Full top-20 partial-book snapshots, not diff-depth updates, plus the live aggregate-trade
//! stream on the same combined connection. Public, read-only data.
//! https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams
use super::binance_book::{self, DiffUpdate, LocalBook, Sync};
use crate::market::{
    depth::{DepthBand, DepthLevel, DepthSnapshot, DepthStatus},
    footprint::ExecutedTrade,
    model::Exchange,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::{connect_async, tungstenite::Message};

pub enum DepthEvent {
    Snapshot(DepthSnapshot),
    /// Executed trades received since the previous batch, for one symbol.
    Trades(String, Vec<ExecutedTrade>),
    /// Bucketed full-book band around the price, from the local order book.
    Band(DepthBand),
    Status(DepthStatus),
}

/// One message from the combined `depth20` + `aggTrade` stream.
#[derive(Debug, PartialEq)]
pub enum StreamMessage {
    Book(DepthSnapshot),
    Trade(ExecutedTrade),
    Diff(DiffUpdate),
}

/// Combined streams wrap each payload as `{"stream": "...", "data": {...}}`.
pub fn parse_stream(symbol: &str, text: &str, time: i64) -> Result<StreamMessage, String> {
    #[derive(Deserialize)]
    struct Envelope {
        stream: String,
        data: serde_json::Value,
    }
    let envelope: Envelope = serde_json::from_str(text).map_err(|e| e.to_string())?;
    if envelope.stream.ends_with("@aggTrade") {
        let mut trades =
            super::binance_footprint::parse_page(serde_json::Value::Array(vec![envelope.data]))?;
        return trades
            .pop()
            .map(StreamMessage::Trade)
            .ok_or_else(|| "empty trade message".into());
    }
    if envelope.stream.contains("@depth20") {
        return parse(symbol, &envelope.data.to_string(), time).map(StreamMessage::Book);
    }
    if envelope.stream.contains("@depth@") {
        return serde_json::from_value(envelope.data)
            .map(StreamMessage::Diff)
            .map_err(|e| e.to_string());
    }
    Err(format!("unexpected stream {}", envelope.stream))
}

pub fn parse(symbol: &str, text: &str, time: i64) -> Result<DepthSnapshot, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Book {
        last_update_id: u64,
        bids: Vec<[String; 2]>,
        asks: Vec<[String; 2]>,
    }
    let book: Book = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let _sequence = book.last_update_id;
    let levels = |rows: Vec<[String; 2]>, bid: bool| -> Result<Vec<DepthLevel>, String> {
        if rows.is_empty() || rows.len() > 20 {
            return Err("invalid partial-book size".into());
        }
        let mut out = rows
            .into_iter()
            .map(|[p, q]| {
                let price = p.parse::<f64>().map_err(|e| e.to_string())?;
                let quantity = q.parse::<f64>().map_err(|e| e.to_string())?;
                if !price.is_finite() || price <= 0.0 || !quantity.is_finite() || quantity <= 0.0 {
                    return Err("invalid depth level".into());
                }
                Ok(DepthLevel { price, quantity })
            })
            .collect::<Result<Vec<_>, String>>()?;
        out.sort_by(|a, b| {
            if bid {
                b.price.total_cmp(&a.price)
            } else {
                a.price.total_cmp(&b.price)
            }
        });
        if out.windows(2).any(|w| w[0].price == w[1].price) {
            return Err("duplicate depth price".into());
        }
        Ok(out)
    };
    let bids = levels(book.bids, true)?;
    let asks = levels(book.asks, false)?;
    if bids[0].price >= asks[0].price {
        return Err("crossed order book".into());
    }
    Ok(DepthSnapshot {
        exchange: Exchange::Binance,
        symbol: symbol.to_string(),
        time,
        bids,
        asks,
    })
}
type SnapshotFetch = std::pin::Pin<
    Box<dyn std::future::Future<Output = Result<binance_book::RestBook, String>> + Send>,
>;
pub const LIVE_MESSAGE: &str = "Recording order book (1s) + trades";
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
async fn status(tx: &mpsc::Sender<DepthEvent>, symbol: &str, state: &str, message: &str) {
    let _ = tx
        .send(DepthEvent::Status(DepthStatus {
            symbol: symbol.into(),
            state: state.into(),
            message: message.into(),
        }))
        .await;
}

pub async fn run(
    mut target: watch::Receiver<Option<String>>,
    tx: mpsc::Sender<DepthEvent>,
    http: reqwest::Client,
) {
    loop {
        let wanted = target.borrow_and_update().clone();
        let Some(symbol) = wanted else {
            if target.changed().await.is_err() {
                return;
            }
            continue;
        };
        status(&tx, &symbol, "connecting", "Connecting to Binance depth…").await;
        let session = async {
            let lower = symbol.to_ascii_lowercase();
            let url = format!(
                "wss://stream.binance.com:9443/stream?streams={lower}@depth20/{lower}@depth@100ms/{lower}@aggTrade"
            );
            let (mut socket, _) = tokio::time::timeout(Duration::from_secs(15), connect_async(url))
                .await
                .map_err(|_| "depth connection timed out".to_string())?
                .map_err(|e| e.to_string())?;
            let mut live = false;
            let mut trades: Vec<ExecutedTrade> = Vec::new();
            let mut book = LocalBook::default();
            let mut bucket: Option<f64> = None;
            // One REST snapshot request at a time, and never more often than every 3 seconds
            // (weight 250 each), so resyncs cannot exhaust the public rate limit.
            let mut fetch: Option<SnapshotFetch> = None;
            let mut next_fetch = tokio::time::Instant::now();
            let mut failures = 0;
            loop {
                let message = tokio::select! {
                    snapshot = async { fetch.as_mut().expect("guarded").await }, if fetch.is_some() => {
                        fetch = None;
                        if book.load(snapshot?)? == Sync::Ready {
                            failures = 0;
                        } else {
                            failures += 1;
                            if failures > 5 {
                                return Err("order book could not be synchronised".into());
                            }
                        }
                        continue;
                    }
                    message = tokio::time::timeout(Duration::from_secs(30), socket.next()) => message
                        .map_err(|_| "depth feed timed out".to_string())?
                        .ok_or("depth connection closed")?
                        .map_err(|e| e.to_string())?,
                };
                match message {
                    Message::Text(text) => match parse_stream(&symbol, &text, now())? {
                        StreamMessage::Diff(update) => {
                            if book.push(update)? == Sync::NeedSnapshot
                                && fetch.is_none()
                                && tokio::time::Instant::now() >= next_fetch
                            {
                                next_fetch = tokio::time::Instant::now() + Duration::from_secs(3);
                                let (http, symbol) = (http.clone(), symbol.clone());
                                fetch = Some(Box::pin(async move {
                                    binance_book::fetch_snapshot(&http, &symbol).await
                                }));
                            }
                        }
                        StreamMessage::Trade(trade) => {
                            trades.push(trade);
                            // Batched so storage sees one write per second, not one per print.
                            if trades.len() >= 2000 {
                                tx.send(DepthEvent::Trades(
                                    symbol.clone(),
                                    std::mem::take(&mut trades),
                                ))
                                .await
                                .map_err(|e| e.to_string())?;
                            }
                        }
                        StreamMessage::Book(snapshot) => {
                            if !live {
                                status(&tx, &symbol, "live", LIVE_MESSAGE).await;
                                live = true;
                            }
                            if !trades.is_empty() {
                                tx.send(DepthEvent::Trades(
                                    symbol.clone(),
                                    std::mem::take(&mut trades),
                                ))
                                .await
                                .map_err(|e| e.to_string())?;
                            }
                            let time = snapshot.time;
                            tx.send(DepthEvent::Snapshot(snapshot))
                                .await
                                .map_err(|e| e.to_string())?;
                            // The full-book band is sampled on the same 1s clock as the top-20 book.
                            if let Some((bid, ask)) = book.best().filter(|_| book.synced()) {
                                let size = *bucket.get_or_insert_with(|| {
                                    binance_book::bucket_for((bid + ask) / 2.0)
                                });
                                if let Some(band) = book.band(&symbol, time, size) {
                                    tx.send(DepthEvent::Band(band))
                                        .await
                                        .map_err(|e| e.to_string())?;
                                }
                            }
                        }
                    },
                    Message::Ping(data) => socket
                        .send(Message::Pong(data))
                        .await
                        .map_err(|e| e.to_string())?,
                    Message::Close(_) => {
                        return Err::<(), String>("depth connection closed".to_string());
                    }
                    _ => {}
                }
            }
        };
        tokio::select! {
            changed = target.changed() => { if changed.is_err() { return; } continue; }
            result = session => {
                if tx.is_closed() { return; }
                status(&tx,&symbol,"reconnecting", &format!("{}; retrying in 5s",result.err().unwrap_or_default())).await;
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
            changed = target.changed() => { if changed.is_err() { return; } }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_partial_books_replace_instead_of_merging_and_sort_sides() {
        let first = parse("BTCUSDT", r#"{"lastUpdateId":10,"bids":[["99","2"],["100","3"]],"asks":[["102","4"],["101","5"]]}"#, 1000).unwrap();
        assert_eq!(first.bids[0].price, 100.0);
        assert_eq!(first.asks[0].price, 101.0);
        let next = parse(
            "BTCUSDT",
            r#"{"lastUpdateId":11,"bids":[["98","1"]],"asks":[["103","2"]]}"#,
            2000,
        )
        .unwrap();
        assert_eq!(next.bids.len(), 1);
        assert_eq!(next.bids[0].price, 98.0);
        assert_eq!(next.time, 2000);
    }
    #[test]
    fn rejects_invalid_empty_crossed_and_diff_payloads() {
        for text in [
            r#"{"lastUpdateId":1,"bids":[],"asks":[["101","1"]]}"#,
            r#"{"lastUpdateId":1,"bids":[["102","1"]],"asks":[["101","1"]]}"#,
            r#"{"lastUpdateId":1,"bids":[["NaN","1"]],"asks":[["101","1"]]}"#,
            r#"{"lastUpdateId":1,"bids":[["100","0"]],"asks":[["101","1"]]}"#,
            r#"{"e":"depthUpdate","b":[["100","1"]],"a":[["101","1"]]}"#,
        ] {
            assert!(parse("BTCUSDT", text, 1000).is_err());
        }
    }
    #[test]
    fn combined_stream_routes_books_and_trades() {
        let book = parse_stream(
            "BTCUSDT",
            r#"{"stream":"btcusdt@depth20","data":{"lastUpdateId":5,"bids":[["99","1"]],"asks":[["101","2"]]}}"#,
            7,
        )
        .unwrap();
        assert!(
            matches!(book, StreamMessage::Book(ref b) if b.time == 7 && b.asks[0].price == 101.0)
        );
        let trade = parse_stream(
            "BTCUSDT",
            r#"{"stream":"btcusdt@aggTrade","data":{"e":"aggTrade","E":9,"s":"BTCUSDT","a":42,"p":"100.5","q":"0.25","f":1,"l":2,"T":8,"m":true,"M":true}}"#,
            7,
        )
        .unwrap();
        assert_eq!(
            trade,
            StreamMessage::Trade(ExecutedTrade {
                id: 42,
                time: 8,
                price: 100.5,
                quantity: 0.25,
                sell: true
            })
        );
        assert!(parse_stream("BTCUSDT", r#"{"stream":"btcusdt@kline_1m","data":{}}"#, 7).is_err());
        assert!(
            parse_stream(
                "BTCUSDT",
                r#"{"stream":"btcusdt@aggTrade","data":{"a":1,"p":"-1","q":"1","T":1,"m":false}}"#,
                7
            )
            .is_err()
        );
    }
    #[tokio::test]
    #[ignore = "public Binance depth network check; no account or trading"]
    async fn binance_live_depth_snapshot() {
        let (mut socket, _) = tokio::time::timeout(
            Duration::from_secs(10),
            connect_async(
                "wss://stream.binance.com:9443/stream?streams=btcusdt@depth20/btcusdt@aggTrade",
            ),
        )
        .await
        .unwrap()
        .unwrap();
        let (book, trade) = tokio::time::timeout(Duration::from_secs(20), async {
            let (mut book, mut trade) = (None, None);
            while book.is_none() || trade.is_none() {
                match socket.next().await.unwrap().unwrap() {
                    Message::Text(text) => match parse_stream("BTCUSDT", &text, now()).unwrap() {
                        StreamMessage::Book(b) => book = Some(b),
                        StreamMessage::Trade(t) => trade = Some(t),
                        StreamMessage::Diff(_) => {}
                    },
                    Message::Ping(data) => socket.send(Message::Pong(data)).await.unwrap(),
                    _ => {}
                }
            }
            (book.unwrap(), trade.unwrap())
        })
        .await
        .unwrap();
        assert_eq!(book.bids.len(), 20);
        assert_eq!(book.asks.len(), 20);
        assert!(book.bids[0].price < book.asks[0].price);
        assert!(trade.price > 0.0 && trade.quantity > 0.0);
        assert!((trade.time - now()).abs() < 60_000);
    }
    #[tokio::test]
    #[ignore = "public Binance order-book sync check; no account or trading"]
    async fn binance_live_full_book_band() {
        let (target, rx) = watch::channel(Some("BTCUSDT".to_string()));
        let (tx, mut events) = mpsc::channel(64);
        let task = tokio::spawn(run(rx, tx, reqwest::Client::new()));
        let (band, top) = tokio::time::timeout(Duration::from_secs(30), async {
            let mut top = None;
            loop {
                match events.recv().await.unwrap() {
                    DepthEvent::Snapshot(s) => top = Some(s),
                    DepthEvent::Band(b) => break (b, top.unwrap()),
                    _ => {}
                }
            }
        })
        .await
        .unwrap();
        drop(target);
        task.abort();
        assert!(band.best_bid < band.best_ask);
        // The local book agrees with Binance's own top-20 book within a couple of ticks.
        assert!((band.best_bid - top.bids[0].price).abs() / top.bids[0].price < 0.001);
        // Far deeper than 20 levels: the band covers most of ±1% around the price.
        let low = band.bids.last().unwrap().price;
        let high = band.asks.last().unwrap().price;
        assert!(high - low > band.best_bid * 0.005, "band {low}..{high}");
        assert!(band.bids.len() + band.asks.len() > 40);
    }
    #[tokio::test]
    #[ignore = "public Binance recorder → storage → heatmap check; no account or trading"]
    async fn binance_live_recording_feeds_the_heatmap() {
        use crate::market::depth::{DepthStore, HeatmapRequest};
        use crate::market::model::SymbolId;
        let path =
            std::env::temp_dir().join(format!("kx-live-heatmap-{}.sqlite3", std::process::id()));
        let store = DepthStore::open(&path).unwrap();
        let (target, rx) = watch::channel(Some("BTCUSDT".to_string()));
        let (tx, mut events) = mpsc::channel(64);
        let task = tokio::spawn(run(rx, tx, reqwest::Client::new()));
        let start = now();
        let (mut bands, mut trades) = (0, 0);
        tokio::time::timeout(Duration::from_secs(40), async {
            while bands < 4 || trades == 0 {
                match events.recv().await.unwrap() {
                    DepthEvent::Snapshot(s) => store.save(s).await.unwrap(),
                    DepthEvent::Band(b) => {
                        store.save_band(b).await.unwrap();
                        bands += 1;
                    }
                    DepthEvent::Trades(symbol, batch) => {
                        trades += batch.len();
                        store
                            .save_trades(Exchange::Binance, symbol, batch)
                            .await
                            .unwrap();
                    }
                    DepthEvent::Status(_) => {}
                }
            }
        })
        .await
        .unwrap();
        drop(target);
        task.abort();
        let request = HeatmapRequest {
            start: start - 1000,
            end: now() + 1000,
            low: 0.0,
            high: 0.0,
            columns: 200,
            rows: 300,
            contrast: 1.0,
        };
        let map = store
            .heatmap(SymbolId::new(Exchange::Binance, "BTCUSDT"), request)
            .await
            .unwrap();
        assert!(map.bucket > 0.0, "full-book bands are used");
        assert!(map.samples >= 4);
        assert!(map.high > map.low);
        assert!(map.cells.iter().filter(|c| **c > 0).count() > 200);
        assert!(map.best_bid.iter().flatten().count() > 0);
        assert!(map.profile.iter().filter(|q| **q > 0.0).count() > 20);
        assert!(!map.trades.is_empty());
        eprintln!(
            "heatmap: {} books, bucket {}, range {:.2}..{:.2}, {} trade marks, white = {:.4}",
            map.samples,
            map.bucket,
            map.low,
            map.high,
            map.trades.len(),
            map.reference
        );
        drop(store);
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }
}
