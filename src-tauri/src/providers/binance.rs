//! Binance spot: live trades and 24h tickers over WebSocket, candle history over REST.
//! Public market data only; no API key needed.
//! Docs: https://developers.binance.com/docs/binance-spot-api-docs

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::mpsc::UnboundedSender;
use tokio_tungstenite::{connect_async, tungstenite::Message};

use super::FeedEvent;
use crate::market::model::{
    Candle, Exchange, FeedState, FeedStatus, SymbolId, Ticker, Timeframe, Trade,
};

const WS_BASE: &str = "wss://stream.binance.com:9443/stream?streams=";
const REST_BASE: &str = "https://api.binance.com";
/// Binance allows up to 1000 klines per request.
pub const MAX_KLINES: u32 = 1000;

fn status(state: FeedState) -> FeedEvent {
    FeedEvent::Status(FeedStatus {
        exchange: Exchange::Binance,
        state,
    })
}

/// Stream trades and tickers for `symbols` forever, reconnecting with backoff.
/// Returns only when the receiver side is dropped (app shutting down).
pub async fn run(symbols: Vec<String>, tx: UnboundedSender<FeedEvent>) {
    let streams: Vec<String> = symbols
        .iter()
        .flat_map(|s| {
            let s = s.to_ascii_lowercase();
            [format!("{s}@trade"), format!("{s}@miniTicker")]
        })
        .collect();
    let url = format!("{WS_BASE}{}", streams.join("/"));
    let mut backoff = Duration::from_secs(1);

    loop {
        if tx.send(status(FeedState::Connecting)).is_err() {
            return;
        }
        let reason = match stream_once(&url, &tx, &mut backoff).await {
            Ok(()) => "connection closed by server".to_string(),
            Err(e) => e,
        };
        if tx.is_closed() {
            return;
        }
        log::warn!("binance feed dropped: {reason}; retrying in {backoff:?}");
        let _ = tx.send(status(FeedState::Reconnecting {
            reason,
            retry_in_secs: backoff.as_secs(),
        }));
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(30));
    }
}

/// One connection's lifetime. Binance closes every connection after 24h, so
/// normal operation also ends here and `run` reconnects.
async fn stream_once(
    url: &str,
    tx: &UnboundedSender<FeedEvent>,
    backoff: &mut Duration,
) -> Result<(), String> {
    let (mut ws, _) = connect_async(url).await.map_err(|e| e.to_string())?;
    let _ = tx.send(status(FeedState::Live));
    *backoff = Duration::from_secs(1);

    // Binance pings every 20s; if nothing at all arrives for this long, the
    // connection is dead even if the socket hasn't noticed yet.
    const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
    loop {
        let msg = match tokio::time::timeout(IDLE_TIMEOUT, ws.next()).await {
            Err(_) => return Err("no data for 60s".into()),
            Ok(None) => return Ok(()),
            Ok(Some(Err(e))) => return Err(e.to_string()),
            Ok(Some(Ok(m))) => m,
        };
        match msg {
            Message::Text(text) => {
                if let Some(ev) = parse_message(&text)
                    && tx.send(ev).is_err()
                {
                    return Ok(());
                }
            }
            Message::Ping(p) => ws.send(Message::Pong(p)).await.map_err(|e| e.to_string())?,
            Message::Close(_) => return Ok(()),
            _ => {}
        }
    }
}

#[derive(Deserialize)]
struct Envelope<'a> {
    #[serde(borrow)]
    stream: &'a str,
    data: serde_json::Value,
}

#[derive(Deserialize)]
struct WsTrade {
    s: String,
    p: String,
    q: String,
    #[serde(rename = "T")]
    time: i64,
}

#[derive(Deserialize)]
struct WsMiniTicker {
    #[serde(rename = "E")]
    time: i64,
    s: String,
    c: String,
    o: String,
    h: String,
    l: String,
    v: String,
    q: String,
}

fn num(s: &str) -> Option<f64> {
    s.parse().ok()
}

/// Parse one combined-stream message. Unknown or malformed messages are skipped.
fn parse_message(text: &str) -> Option<FeedEvent> {
    let env: Envelope = serde_json::from_str(text).ok()?;
    if env.stream.ends_with("@trade") {
        let t: WsTrade = serde_json::from_value(env.data).ok()?;
        let trade = Trade {
            price: num(&t.p)?,
            qty: num(&t.q)?,
            time: t.time,
        };
        Some(FeedEvent::Trade(
            SymbolId::new(Exchange::Binance, &t.s),
            trade,
        ))
    } else if env.stream.ends_with("@miniTicker") {
        let t: WsMiniTicker = serde_json::from_value(env.data).ok()?;
        let (last, open) = (num(&t.c)?, num(&t.o)?);
        let ticker = Ticker {
            exchange: Exchange::Binance,
            symbol: t.s.clone(),
            last,
            open,
            high: num(&t.h)?,
            low: num(&t.l)?,
            change_pct: if open != 0.0 {
                (last - open) / open * 100.0
            } else {
                0.0
            },
            volume: num(&t.v)?,
            quote_volume: num(&t.q)?,
            time: t.time,
        };
        Some(FeedEvent::Ticker(
            SymbolId::new(Exchange::Binance, &t.s),
            ticker,
        ))
    } else {
        None
    }
}

fn interval(tf: Timeframe) -> &'static str {
    match tf {
        Timeframe::S1 => "1s",
        Timeframe::M1 => "1m",
        Timeframe::M3 => "3m",
        Timeframe::M5 => "5m",
        Timeframe::M15 => "15m",
        Timeframe::M30 => "30m",
        Timeframe::H1 => "1h",
        Timeframe::H2 => "2h",
        Timeframe::H4 => "4h",
        Timeframe::H6 => "6h",
        Timeframe::H12 => "12h",
        Timeframe::D1 => "1d",
        Timeframe::W1 => "1w",
    }
}

/// Fetch up to `limit` candles (max 1000), oldest first. With `end_time` (ms),
/// returns the candles that opened at or before it; otherwise the most recent ones.
pub async fn fetch_klines(
    client: &reqwest::Client,
    symbol: &str,
    tf: Timeframe,
    limit: u32,
    end_time: Option<i64>,
) -> Result<Vec<Candle>, String> {
    let url = format!("{REST_BASE}/api/v3/klines");
    let mut query = vec![
        ("symbol", symbol.to_ascii_uppercase()),
        ("interval", interval(tf).to_string()),
        ("limit", limit.min(MAX_KLINES).to_string()),
    ];
    if let Some(end) = end_time {
        query.push(("endTime", end.to_string()));
    }
    let rows: Vec<Vec<serde_json::Value>> = client
        .get(url)
        .query(&query)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("binance klines request failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("binance klines response unreadable: {e}"))?;
    rows.iter()
        .map(|r| parse_kline(r).ok_or_else(|| "malformed kline row".to_string()))
        .collect()
}

/// Row format: [openTime, "open", "high", "low", "close", "volume", closeTime, ...]
fn parse_kline(row: &[serde_json::Value]) -> Option<Candle> {
    let f = |i: usize| row.get(i)?.as_str()?.parse::<f64>().ok();
    Some(Candle {
        time: row.first()?.as_i64()?,
        open: f(1)?,
        high: f(2)?,
        low: f(3)?,
        close: f(4)?,
        volume: f(5)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_trade() {
        let msg = r#"{"stream":"btcusdt@trade","data":{"e":"trade","E":1,"s":"BTCUSDT","t":12,"p":"61301.77","q":"0.015","T":1796122200123,"m":true,"M":true}}"#;
        match parse_message(msg) {
            Some(FeedEvent::Trade(sym, t)) => {
                assert_eq!(sym.symbol, "BTCUSDT");
                assert_eq!(
                    t,
                    Trade {
                        price: 61301.77,
                        qty: 0.015,
                        time: 1796122200123
                    }
                );
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn parses_mini_ticker_and_computes_change() {
        let msg = r#"{"stream":"ethusdt@miniTicker","data":{"e":"24hrMiniTicker","E":5,"s":"ETHUSDT","c":"110.0","o":"100.0","h":"120.0","l":"90.0","v":"1000","q":"105000"}}"#;
        match parse_message(msg) {
            Some(FeedEvent::Ticker(_, t)) => {
                assert_eq!(t.last, 110.0);
                assert!((t.change_pct - 10.0).abs() < 1e-9);
                assert_eq!(t.quote_volume, 105000.0);
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn ignores_garbage() {
        assert!(parse_message("not json").is_none());
        assert!(parse_message(r#"{"result":null,"id":1}"#).is_none());
    }

    #[test]
    fn parses_kline_row() {
        let row: Vec<serde_json::Value> = serde_json::from_str(
            r#"[1796122200000,"61301.77","61301.77","61269.57","61269.57","2.48995",1796122259999,"152587.6",2017,"0.6","40193.4","0"]"#,
        )
        .unwrap();
        let c = parse_kline(&row).unwrap();
        assert_eq!(c.time, 1796122200000);
        assert_eq!(c.low, 61269.57);
        assert_eq!(c.volume, 2.48995);
    }
}

/// Live checks against the real Binance API. Not run by default (need network):
/// `cargo test -- --ignored binance_live`
#[cfg(test)]
mod live_tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    #[ignore]
    async fn binance_live_stream_delivers_trades_and_tickers() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let task = tokio::spawn(run(vec!["BTCUSDT".into()], tx));
        let (mut live, mut trades, mut tickers) = (false, 0, 0);
        let _ = tokio::time::timeout(Duration::from_secs(8), async {
            while let Some(ev) = rx.recv().await {
                match ev {
                    FeedEvent::Status(s) if s.state == FeedState::Live => live = true,
                    FeedEvent::Trade(..) => trades += 1,
                    FeedEvent::Ticker(..) => tickers += 1,
                    _ => {}
                }
            }
        })
        .await;
        task.abort();
        println!("live={live} trades={trades} tickers={tickers}");
        assert!(live && trades > 0 && tickers > 0);
    }

    #[tokio::test]
    #[ignore]
    async fn binance_live_klines_paging_backwards() {
        let http = reqwest::Client::new();
        let latest = fetch_klines(&http, "BTCUSDT", Timeframe::M1, 500, None)
            .await
            .unwrap();
        let before = latest[0].time;
        let older = fetch_klines(&http, "BTCUSDT", Timeframe::M1, 500, Some(before - 1))
            .await
            .unwrap();
        println!(
            "older page: {} candles ending {}",
            older.len(),
            older.last().unwrap().time
        );
        assert_eq!(older.len(), 500);
        assert_eq!(older.last().unwrap().time, before - Timeframe::M1.millis());
    }

    #[tokio::test]
    #[ignore]
    async fn binance_live_klines() {
        let c = fetch_klines(
            &reqwest::Client::new(),
            "ETHUSDT",
            Timeframe::H1,
            1000,
            None,
        )
        .await
        .unwrap();
        println!(
            "got {} candles, last close {}",
            c.len(),
            c.last().unwrap().close
        );
        assert_eq!(c.len(), 1000);
        assert!(
            c.windows(2)
                .all(|w| w[1].time - w[0].time == Timeframe::H1.millis())
        );
    }
}
