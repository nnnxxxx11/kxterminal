//! Full top-20 partial-book snapshots, not diff-depth updates. Public, read-only data.
//! https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams
use crate::market::{
    depth::{DepthLevel, DepthSnapshot, DepthStatus},
    model::Exchange,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::{connect_async, tungstenite::Message};

pub enum DepthEvent {
    Snapshot(DepthSnapshot),
    Status(DepthStatus),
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

pub async fn run(mut target: watch::Receiver<Option<String>>, tx: mpsc::Sender<DepthEvent>) {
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
            let url = format!(
                "wss://stream.binance.com:9443/ws/{}@depth20",
                symbol.to_ascii_lowercase()
            );
            let (mut socket, _) = tokio::time::timeout(Duration::from_secs(15), connect_async(url))
                .await
                .map_err(|_| "depth connection timed out".to_string())?
                .map_err(|e| e.to_string())?;
            let mut live = false;
            loop {
                let message = tokio::time::timeout(Duration::from_secs(30), socket.next())
                    .await
                    .map_err(|_| "depth feed timed out".to_string())?
                    .ok_or("depth connection closed")?
                    .map_err(|e| e.to_string())?;
                match message {
                    Message::Text(text) => {
                        let snapshot = parse(&symbol, &text, now())?;
                        if !live {
                            status(&tx, &symbol, "live", "Recording top-20 depth · 1s samples")
                                .await;
                            live = true;
                        }
                        tx.send(DepthEvent::Snapshot(snapshot))
                            .await
                            .map_err(|e| e.to_string())?;
                    }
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
    #[tokio::test]
    #[ignore = "public Binance depth network check; no account or trading"]
    async fn binance_live_depth_snapshot() {
        let (mut socket, _) = tokio::time::timeout(
            Duration::from_secs(10),
            connect_async("wss://stream.binance.com:9443/ws/btcusdt@depth20"),
        )
        .await
        .unwrap()
        .unwrap();
        let book = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                match socket.next().await.unwrap().unwrap() {
                    Message::Text(text) => break parse("BTCUSDT", &text, now()).unwrap(),
                    Message::Ping(data) => socket.send(Message::Pong(data)).await.unwrap(),
                    _ => {}
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(book.bids.len(), 20);
        assert_eq!(book.asks.len(), 20);
        assert!(book.bids[0].price < book.asks[0].price);
    }
}
