//! Capital.com: CFDs on forex, indices, commodities, shares and crypto.
//!
//! - REST (`/api/v1`): login, market search, price history.
//! - WebSocket (`wss://api-streaming-capital.backend-capital.com/connect`): live bid/offer quotes.
//!
//! Credentials come from `.env` (`CAPITAL_*`, see `.env.example`). Sessions expire 10 minutes
//! after their last use, so the client logs in again when needed and the stream pings.
//! Reference: https://open-api.capital.com/ (read 2026-12-01).

use std::collections::HashMap;
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::watch;
use tokio_tungstenite::{connect_async, tungstenite::Message};

use super::FeedEvent;
use super::ig::{format_ig_time, now_ms, parse_ig_time};
use crate::market::model::{
    Candle, Exchange, FeedState, FeedStatus, SymbolId, Ticker, Timeframe, Trade,
};

const DEMO_URL: &str = "https://demo-api-capital.backend-capital.com/api/v1";
const LIVE_URL: &str = "https://api-capital.backend-capital.com/api/v1";
const WS_URL: &str = "wss://api-streaming-capital.backend-capital.com/connect";
/// Capital.com allows at most 40 instruments per streaming connection.
pub const MAX_STREAMED: usize = 40;
/// Candles per history request (Capital.com allows up to 1000).
pub const HISTORY_PAGE: u32 = 1000;
/// Sessions expire 10 minutes after last use; refresh a bit earlier.
const SESSION_TTL: Duration = Duration::from_secs(9 * 60);

#[derive(Clone, Debug)]
pub struct CapitalConfig {
    api_key: String,
    identifier: String,
    password: String,
    base_url: &'static str,
    /// Orders on a live account need `CAPITAL_ALLOW_LIVE_TRADING=true` as well (phase 2).
    #[allow(dead_code)]
    allow_live_trading: bool,
}

impl CapitalConfig {
    pub fn from_env() -> Result<Self, String> {
        let get = |k: &str| {
            std::env::var(k)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let missing: Vec<&str> = ["CAPITAL_API_KEY", "CAPITAL_IDENTIFIER", "CAPITAL_PASSWORD"]
            .into_iter()
            .filter(|k| get(k).is_none())
            .collect();
        if !missing.is_empty() {
            return Err(format!("add {} to .env", missing.join(", ")));
        }
        Ok(Self {
            api_key: get("CAPITAL_API_KEY").unwrap(),
            identifier: get("CAPITAL_IDENTIFIER").unwrap(),
            password: get("CAPITAL_PASSWORD").unwrap(),
            base_url: if get("CAPITAL_ENV").is_some_and(|v| v.eq_ignore_ascii_case("live")) {
                LIVE_URL
            } else {
                DEMO_URL
            },
            allow_live_trading: get("CAPITAL_ALLOW_LIVE_TRADING")
                .is_some_and(|v| v.eq_ignore_ascii_case("true")),
        })
    }
}

#[derive(Clone, Debug)]
struct Session {
    cst: String,
    xst: String,
    /// Used by trading (phase 2) and shown in logs.
    #[allow(dead_code)]
    account_id: String,
    last_used: Instant,
}

/// Capital.com error with its `errorCode` (e.g. `error.invalid.details`).
#[derive(Debug, Clone)]
pub struct CapitalError {
    pub code: String,
    pub status: Option<StatusCode>,
}

impl CapitalError {
    fn new(code: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            status: None,
        }
    }

    /// Login problems retrying won't fix (wrong key, wrong password, blocked).
    pub fn is_fatal_login(&self) -> bool {
        let c = self.code.as_str();
        c.contains("invalid.details")
            || c.contains("api-key")
            || c.contains("apikey")
            || c.contains("password")
            || c.contains("2fa")
            || c.contains("blocked")
            || c.contains("disabled")
    }
}

impl std::fmt::Display for CapitalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.status {
            Some(s) => write!(f, "Capital.com: {} (HTTP {})", self.code, s.as_u16()),
            None => write!(f, "Capital.com: {}", self.code),
        }
    }
}

/// A Capital.com market found by search or epic lookup.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapitalHit {
    pub epic: String,
    pub name: String,
    /// CURRENCIES, INDICES, SHARES, COMMODITIES, CRYPTOCURRENCIES
    pub instrument_type: String,
}

/// Today's reference prices for one market.
#[derive(Debug, Clone, PartialEq)]
struct MarketRef {
    epic: String,
    last: f64,
    open: f64,
    high: f64,
    low: f64,
}

pub struct CapitalClient {
    http: reqwest::Client,
    cfg: CapitalConfig,
    session: Mutex<Option<Session>>,
    /// Throttle logins: Capital.com allows one session request per second per key.
    last_login: StdMutex<Option<Instant>>,
}

impl CapitalClient {
    pub fn new(http: reqwest::Client, cfg: CapitalConfig) -> Self {
        Self {
            http,
            cfg,
            session: Mutex::new(None),
            last_login: StdMutex::new(None),
        }
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        self.http
            .request(method, format!("{}{}", self.cfg.base_url, path))
            .header("X-CAP-API-KEY", &self.cfg.api_key)
            .header("Accept", "application/json")
    }

    async fn error_from(resp: reqwest::Response) -> CapitalError {
        let status = resp.status();
        let body: Value = resp.json().await.unwrap_or(Value::Null);
        let code = body
            .get("errorCode")
            .and_then(Value::as_str)
            .unwrap_or("unknown error")
            .to_string();
        CapitalError {
            code,
            status: Some(status),
        }
    }

    async fn login(&self) -> Result<Session, CapitalError> {
        let wait = self
            .last_login
            .lock()
            .unwrap()
            .map(|t| Duration::from_millis(1100).saturating_sub(t.elapsed()));
        if let Some(w) = wait.filter(|w| !w.is_zero()) {
            tokio::time::sleep(w).await;
        }
        *self.last_login.lock().unwrap() = Some(Instant::now());
        let resp = self
            .request(Method::POST, "/session")
            .json(&serde_json::json!({
                "identifier": self.cfg.identifier,
                "password": self.cfg.password,
                "encryptedPassword": false,
            }))
            .send()
            .await
            .map_err(|e| CapitalError::new(format!("login request failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(Self::error_from(resp).await);
        }
        let header = |n: &str| {
            resp.headers()
                .get(n)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        };
        let (Some(cst), Some(xst)) = (header("CST"), header("X-SECURITY-TOKEN")) else {
            return Err(CapitalError::new("login response had no session tokens"));
        };
        let body: Value = resp.json().await.unwrap_or(Value::Null);
        let account_id = body
            .get("currentAccountId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        log::info!("Capital.com login ok, account {account_id}");
        Ok(Session {
            cst,
            xst,
            account_id,
            last_used: Instant::now(),
        })
    }

    /// Current session (logging in if it is missing or about to expire).
    async fn session(&self, fresh: bool) -> Result<Session, CapitalError> {
        let mut guard = self.session.lock().await;
        if !fresh
            && let Some(s) = guard.as_mut()
            && s.last_used.elapsed() < SESSION_TTL
        {
            s.last_used = Instant::now();
            return Ok(s.clone());
        }
        let s = self.login().await?;
        *guard = Some(s.clone());
        Ok(s)
    }

    /// Authenticated GET; logs in again once if the session expired.
    async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Value, CapitalError> {
        for attempt in 0..2 {
            let s = self.session(attempt > 0).await?;
            let resp = self
                .request(Method::GET, path)
                .header("CST", &s.cst)
                .header("X-SECURITY-TOKEN", &s.xst)
                .query(query)
                .send()
                .await
                .map_err(|e| CapitalError::new(format!("request failed: {e}")))?;
            if resp.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
                continue;
            }
            if !resp.status().is_success() {
                return Err(Self::error_from(resp).await);
            }
            return resp
                .json()
                .await
                .map_err(|e| CapitalError::new(format!("response unreadable: {e}")));
        }
        Err(CapitalError::new("session expired"))
    }

    pub async fn search(&self, term: &str) -> Result<Vec<CapitalHit>, CapitalError> {
        let v = self
            .get("/markets", &[("searchTerm", term.to_string())])
            .await?;
        Ok(hits_from(&v))
    }

    /// Which of these epics exist, with name and type (up to 50 per request).
    pub async fn lookup_epics(&self, epics: &[String]) -> Result<Vec<CapitalHit>, CapitalError> {
        let mut out = Vec::new();
        for chunk in epics.chunks(50) {
            match self.get("/markets", &[("epics", chunk.join(","))]).await {
                Ok(v) => out.extend(hits_from(&v)),
                // One unknown epic can fail the whole batch; fall back to one by one.
                Err(e)
                    if e.status == Some(StatusCode::NOT_FOUND)
                        || e.status == Some(StatusCode::BAD_REQUEST) =>
                {
                    for epic in chunk {
                        if let Ok(v) = self.get("/markets", &[("epics", epic.clone())]).await {
                            out.extend(hits_from(&v));
                        }
                    }
                }
                Err(e) => return Err(e),
            }
        }
        Ok(out)
    }

    async fn market_refs(&self, epics: &[String]) -> Result<Vec<MarketRef>, CapitalError> {
        let mut out = Vec::new();
        for chunk in epics.chunks(50) {
            let v = self.get("/markets", &[("epics", chunk.join(","))]).await?;
            for m in &markets_of(&v) {
                let f = |k: &str| m.get(k).and_then(Value::as_f64);
                let (Some(epic), Some(bid), Some(offer)) =
                    (m.get("epic").and_then(Value::as_str), f("bid"), f("offer"))
                else {
                    continue;
                };
                let last = (bid + offer) / 2.0;
                out.push(MarketRef {
                    epic: epic.to_string(),
                    last,
                    open: last - f("netChange").unwrap_or(0.0),
                    high: f("high").unwrap_or(last),
                    low: f("low").unwrap_or(last),
                });
            }
        }
        Ok(out)
    }

    /// Up to `count` candles (mid prices), oldest first; before `before` (ms) if given.
    pub async fn fetch_prices(
        &self,
        epic: &str,
        tf: Timeframe,
        count: u32,
        before: Option<i64>,
    ) -> Result<Vec<Candle>, String> {
        let resolution =
            resolution(tf).ok_or_else(|| format!("Capital.com has no {tf:?} candles"))?;
        let path = format!("/prices/{epic}");
        let count = count.min(HISTORY_PAGE);
        let Some(before) = before else {
            return self
                .price_page(
                    &path,
                    &[
                        ("resolution", resolution.into()),
                        ("max", count.to_string()),
                    ],
                )
                .await;
        };
        // Older pages: a time window; widen it a few times across market closures.
        let mut window = tf.millis() * count as i64;
        for _ in 0..4 {
            let q = [
                ("resolution", resolution.to_string()),
                ("max", count.to_string()),
                ("from", format_ig_time(before - window)),
                ("to", format_ig_time(before - 1_000)),
            ];
            let page = self.price_page(&path, &q).await?;
            if !page.is_empty() {
                let skip = page.len().saturating_sub(count as usize);
                return Ok(page.into_iter().skip(skip).collect());
            }
            window *= 3;
        }
        Ok(Vec::new())
    }

    async fn price_page(
        &self,
        path: &str,
        query: &[(&str, String)],
    ) -> Result<Vec<Candle>, String> {
        let v = self.get(path, query).await.map_err(|e| e.to_string())?;
        let mut out: Vec<Candle> = v
            .get("prices")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(parse_price)
            .collect();
        out.sort_by_key(|c| c.time);
        Ok(out)
    }
}

/// One market from either response shape, flattened to the search layout:
/// search returns `markets[]` (flat), `?epics=` returns `marketDetails[]` with
/// `instrument` + `snapshot` (verified on the demo API, 2026-12-01).
fn markets_of(v: &Value) -> Vec<Value> {
    if let Some(list) = v.get("markets").and_then(Value::as_array) {
        return list.clone();
    }
    v.get("marketDetails")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|d| {
            let mut m = d
                .get("snapshot")
                .cloned()
                .unwrap_or_else(|| serde_json::json!({}));
            let i = &d["instrument"];
            m["epic"] = i["epic"].clone();
            m["instrumentName"] = i["name"].clone();
            m["instrumentType"] = i["type"].clone();
            m
        })
        .collect()
}

fn hits_from(v: &Value) -> Vec<CapitalHit> {
    markets_of(v)
        .iter()
        .filter_map(|m| {
            Some(CapitalHit {
                epic: m.get("epic")?.as_str()?.to_string(),
                name: m
                    .get("instrumentName")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                instrument_type: m
                    .get("instrumentType")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            })
        })
        .collect()
}

fn resolution(tf: Timeframe) -> Option<&'static str> {
    Some(match tf {
        Timeframe::M1 => "MINUTE",
        Timeframe::M5 => "MINUTE_5",
        Timeframe::M15 => "MINUTE_15",
        Timeframe::M30 => "MINUTE_30",
        Timeframe::H1 => "HOUR",
        Timeframe::H4 => "HOUR_4",
        Timeframe::D1 => "DAY",
        Timeframe::W1 => "WEEK",
        Timeframe::S1 | Timeframe::M3 | Timeframe::H2 | Timeframe::H6 | Timeframe::H12 => {
            return None;
        }
    })
}

fn mid(v: &Value) -> Option<f64> {
    let bid = v.get("bid").and_then(Value::as_f64);
    let ask = v.get("ask").and_then(Value::as_f64);
    match (bid, ask) {
        (Some(b), Some(a)) => Some((b + a) / 2.0),
        (Some(x), None) | (None, Some(x)) => Some(x),
        _ => None,
    }
}

fn parse_price(p: &Value) -> Option<Candle> {
    Some(Candle {
        time: parse_ig_time(p.get("snapshotTimeUTC")?.as_str()?)?,
        open: mid(p.get("openPrice")?)?,
        high: mid(p.get("highPrice")?)?,
        low: mid(p.get("lowPrice")?)?,
        close: mid(p.get("closePrice")?)?,
        volume: p
            .get("lastTradedVolume")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
    })
}

// ---- Streaming ------------------------------------------------------------------

fn status(state: FeedState) -> FeedEvent {
    FeedEvent::Status(FeedStatus {
        exchange: Exchange::Capital,
        state,
    })
}

/// Keep the session and the socket alive (both expire after 10 minutes idle).
const PING_EVERY: Duration = Duration::from_secs(4 * 60);

#[derive(Deserialize)]
struct WsMessage {
    #[serde(default)]
    destination: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    payload: Value,
}

/// Stream quotes for the Capital.com markets in `epics` forever, reconnecting with backoff.
/// Watchlist changes are applied with subscribe/unsubscribe messages on the open socket.
pub async fn run(
    client: std::sync::Arc<CapitalClient>,
    mut epics: watch::Receiver<Vec<String>>,
    tx: UnboundedSender<FeedEvent>,
) {
    let mut backoff = Duration::from_secs(2);
    let mut fresh = false;
    loop {
        while epics.borrow().is_empty() {
            if epics.changed().await.is_err() {
                return;
            }
        }
        if tx.send(status(FeedState::Connecting)).is_err() {
            return;
        }
        let result = stream_once(&client, &mut epics, &tx, &mut backoff, fresh).await;
        if tx.is_closed() {
            return;
        }
        let err = result
            .err()
            .unwrap_or_else(|| CapitalError::new("stream closed"));
        if err.is_fatal_login() {
            log::error!("Capital.com login rejected: {err}");
            let _ = tx.send(status(FeedState::Failed {
                reason: format!("{err}. Check .env, then restart the app"),
            }));
            return;
        }
        log::warn!("Capital.com feed dropped: {err}; retrying in {backoff:?}");
        let _ = tx.send(status(FeedState::Reconnecting {
            reason: err.to_string(),
            retry_in_secs: backoff.as_secs(),
        }));
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(60));
        fresh = true;
    }
}

async fn stream_once(
    client: &CapitalClient,
    epics_rx: &mut watch::Receiver<Vec<String>>,
    tx: &UnboundedSender<FeedEvent>,
    backoff: &mut Duration,
    fresh: bool,
) -> Result<(), CapitalError> {
    let session = client.session(fresh).await?;
    let (mut ws, _) = connect_async(WS_URL)
        .await
        .map_err(|e| CapitalError::new(format!("streaming connect failed: {e}")))?;
    let mut correlation = 0u64;
    let mut msg = |destination: &str, payload: Value| {
        correlation += 1;
        Message::text(
            serde_json::json!({
                "destination": destination,
                "correlationId": correlation.to_string(),
                "cst": session.cst,
                "securityToken": session.xst,
                "payload": payload,
            })
            .to_string(),
        )
    };

    let mut refs: HashMap<String, MarketRef> = HashMap::new();
    let mut want = epics_rx.borrow_and_update().clone();
    want.truncate(MAX_STREAMED);
    for r in client.market_refs(&want).await? {
        let _ = tx.send(ticker_event(&r));
        refs.insert(r.epic.clone(), r);
    }
    ws.send(msg(
        "marketData.subscribe",
        serde_json::json!({ "epics": want }),
    ))
    .await
    .map_err(|e| CapitalError::new(e.to_string()))?;
    let mut current = want;

    let mut ping = tokio::time::interval(PING_EVERY);
    ping.tick().await;
    let idle = Duration::from_secs(PING_EVERY.as_secs() + 60);
    loop {
        let next = tokio::select! {
            changed = epics_rx.changed() => {
                if changed.is_err() {
                    return Ok(());
                }
                let mut want = epics_rx.borrow_and_update().clone();
                want.truncate(MAX_STREAMED);
                let add: Vec<String> = want.iter().filter(|e| !current.contains(e)).cloned().collect();
                let remove: Vec<String> = current.iter().filter(|e| !want.contains(e)).cloned().collect();
                if !remove.is_empty() {
                    ws.send(msg("marketData.unsubscribe", serde_json::json!({ "epics": remove })))
                        .await
                        .map_err(|e| CapitalError::new(e.to_string()))?;
                }
                if !add.is_empty() {
                    for r in client.market_refs(&add).await? {
                        let _ = tx.send(ticker_event(&r));
                        refs.insert(r.epic.clone(), r);
                    }
                    ws.send(msg("marketData.subscribe", serde_json::json!({ "epics": add })))
                        .await
                        .map_err(|e| CapitalError::new(e.to_string()))?;
                }
                current = want;
                continue;
            }
            _ = ping.tick() => {
                ws.send(msg("ping", serde_json::json!({}))).await.map_err(|e| CapitalError::new(e.to_string()))?;
                // REST use keeps the session tokens alive too.
                let _ = client.get("/ping", &[]).await;
                continue;
            }
            m = tokio::time::timeout(idle, ws.next()) => m,
        };
        let text = match next {
            Err(_) => return Err(CapitalError::new("no data from Capital.com stream")),
            Ok(None) => return Ok(()),
            Ok(Some(Err(e))) => return Err(CapitalError::new(e.to_string())),
            Ok(Some(Ok(Message::Text(t)))) => t,
            Ok(Some(Ok(Message::Ping(p)))) => {
                ws.send(Message::Pong(p))
                    .await
                    .map_err(|e| CapitalError::new(e.to_string()))?;
                continue;
            }
            Ok(Some(Ok(Message::Close(_)))) => return Ok(()),
            Ok(Some(Ok(_))) => continue,
        };
        let Ok(m) = serde_json::from_str::<WsMessage>(&text) else {
            continue;
        };
        match m.destination.as_str() {
            "quote" => {
                let Some((epic, price, time)) = parse_quote(&m.payload) else {
                    continue;
                };
                if tx
                    .send(FeedEvent::Trade(
                        SymbolId::new(Exchange::Capital, &epic),
                        Trade {
                            price,
                            qty: 1.0,
                            time,
                        },
                    ))
                    .is_err()
                {
                    return Ok(());
                }
                if let Some(r) = refs.get_mut(&epic) {
                    r.last = price;
                    r.high = r.high.max(price);
                    r.low = r.low.min(price);
                    let _ = tx.send(ticker_event(r));
                }
            }
            "marketData.subscribe" => {
                if m.status != "OK" {
                    return Err(CapitalError::new(format!(
                        "subscribe refused: {}",
                        m.payload
                    )));
                }
                let _ = tx.send(status(FeedState::Live));
                *backoff = Duration::from_secs(2);
            }
            _ => {}
        }
    }
}

/// (epic, mid price, time ms) from a `quote` payload.
fn parse_quote(p: &Value) -> Option<(String, f64, i64)> {
    let epic = p.get("epic")?.as_str()?.to_string();
    let bid = p.get("bid").and_then(Value::as_f64);
    let ofr = p.get("ofr").and_then(Value::as_f64);
    let price = match (bid, ofr) {
        (Some(b), Some(o)) => (b + o) / 2.0,
        (Some(x), None) | (None, Some(x)) => x,
        _ => return None,
    };
    let time = p
        .get("timestamp")
        .and_then(Value::as_i64)
        .unwrap_or_else(now_ms);
    Some((epic, price, time))
}

fn ticker_event(r: &MarketRef) -> FeedEvent {
    let ticker = Ticker {
        exchange: Exchange::Capital,
        symbol: r.epic.clone(),
        last: r.last,
        open: r.open,
        high: r.high,
        low: r.low,
        change_pct: if r.open != 0.0 {
            (r.last - r.open) / r.open * 100.0
        } else {
            0.0
        },
        volume: 0.0,
        quote_volume: 0.0,
        time: now_ms(),
    };
    FeedEvent::Ticker(SymbolId::new(Exchange::Capital, &r.epic), ticker)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_quote_as_mid() {
        // Shape from the Capital.com WebSocket docs.
        let p: Value = serde_json::from_str(
            r#"{"epic":"OIL_CRUDE","product":"CFD","bid":93.87,"bidQty":4976.0,"ofr":93.9,"ofrQty":5000.0,"timestamp":1660297190627}"#,
        )
        .unwrap();
        let (epic, price, time) = parse_quote(&p).unwrap();
        assert_eq!(epic, "OIL_CRUDE");
        assert!((price - 93.885).abs() < 1e-9);
        assert_eq!(time, 1660297190627);
    }

    #[test]
    fn parses_price_points() {
        let p: Value = serde_json::from_str(
            r#"{"snapshotTime":"2022-02-24T00:00:00","snapshotTimeUTC":"2022-02-23T23:00:00",
                "openPrice":{"bid":24.366,"ask":24.396},"closePrice":{"bid":24.4,"ask":24.43},
                "highPrice":{"bid":24.5,"ask":24.53},"lowPrice":{"bid":24.3,"ask":24.33},"lastTradedVolume":120}"#,
        )
        .unwrap();
        let c = parse_price(&p).unwrap();
        assert!((c.open - 24.381).abs() < 1e-9);
        assert_eq!(c.time, parse_ig_time("2022-02-23T23:00:00").unwrap());
        assert_eq!(c.volume, 120.0);
    }

    #[test]
    fn reads_both_market_response_shapes() {
        // `?epics=` shape from the demo API, 2026-12-01.
        let details: Value = serde_json::from_str(
            r#"{"marketDetails":[{"instrument":{"epic":"EURUSD","name":"EUR/USD","type":"CURRENCIES","currency":"USD"},
                "snapshot":{"bid":1.0873,"offer":1.08737,"high":1.09253,"low":1.08521,"netChange":-0.00784}}]}"#,
        )
        .unwrap();
        let hits = hits_from(&details);
        assert_eq!(
            (
                hits[0].epic.as_str(),
                hits[0].name.as_str(),
                hits[0].instrument_type.as_str()
            ),
            ("EURUSD", "EUR/USD", "CURRENCIES")
        );
        assert_eq!(markets_of(&details)[0]["offer"], 1.08737);
        let search: Value = serde_json::from_str(r#"{"markets":[{"epic":"GOLD","instrumentName":"Gold","instrumentType":"COMMODITIES"}]}"#).unwrap();
        assert_eq!(hits_from(&search)[0].epic, "GOLD");
    }

    #[test]
    fn resolutions_and_errors() {
        assert_eq!(resolution(Timeframe::H4), Some("HOUR_4"));
        assert_eq!(resolution(Timeframe::S1), None);
        assert!(CapitalError::new("error.invalid.details").is_fatal_login());
        assert!(!CapitalError::new("error.too-many.requests").is_fatal_login());
    }
}

/// Live checks against the Capital.com demo API (needs CAPITAL_* in ../.env).
/// `cargo test -- --ignored capital_live --nocapture`
#[cfg(test)]
mod live_tests {
    use super::*;

    fn client() -> std::sync::Arc<CapitalClient> {
        let _ = dotenvy::from_path(concat!(env!("CARGO_MANIFEST_DIR"), "/../.env"));
        let cfg = CapitalConfig::from_env().expect("CAPITAL_* settings missing in .env");
        std::sync::Arc::new(CapitalClient::new(reqwest::Client::new(), cfg))
    }

    #[tokio::test]
    #[ignore]
    async fn capital_live_login_search_history_stream() {
        let c = client();
        let s = c.session(false).await.expect("login");
        println!("logged in, account {}", s.account_id);
        for term in ["EUR/USD", "Gold", "US 500", "Bitcoin"] {
            let hits = c.search(term).await.expect("search");
            println!(
                "search {term}: {:?}",
                hits.iter()
                    .take(3)
                    .map(|h| (&h.epic, &h.name, &h.instrument_type))
                    .collect::<Vec<_>>()
            );
        }
        let found = c
            .lookup_epics(&[
                "EURUSD".into(),
                "GOLD".into(),
                "US500".into(),
                "NOTREAL".into(),
            ])
            .await
            .expect("lookup");
        println!(
            "lookup: {:?}",
            found.iter().map(|h| &h.epic).collect::<Vec<_>>()
        );
        let candles = c
            .fetch_prices("EURUSD", Timeframe::M1, 5, None)
            .await
            .expect("prices");
        println!("EURUSD 1m: {candles:?}");
        assert!(!candles.is_empty());
        let older = c
            .fetch_prices("EURUSD", Timeframe::H1, 50, Some(candles[0].time))
            .await
            .expect("older");
        println!("older H1 page: {} candles", older.len());

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (_etx, erx) = watch::channel(vec!["EURUSD".to_string(), "GOLD".to_string()]);
        let task = tokio::spawn(run(c.clone(), erx, tx));
        let (mut live, mut quotes, mut tickers) = (false, 0, 0);
        let _ = tokio::time::timeout(Duration::from_secs(15), async {
            while let Some(ev) = rx.recv().await {
                match ev {
                    FeedEvent::Status(st) => {
                        println!("status: {:?}", st.state);
                        live |= st.state == FeedState::Live;
                    }
                    FeedEvent::Trade(..) => quotes += 1,
                    FeedEvent::Ticker(_, t) => {
                        tickers += 1;
                        if tickers <= 2 {
                            println!(
                                "ticker: {} last {} change {:.2}%",
                                t.symbol, t.last, t.change_pct
                            );
                        }
                    }
                    _ => {}
                }
            }
        })
        .await;
        task.abort();
        println!("live={live} quotes={quotes} tickers={tickers}");
        assert!(live && quotes > 0 && tickers > 0);
    }
}
