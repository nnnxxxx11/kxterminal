//! IG Group: forex, metals and oil CFDs.
//!
//! - REST (`/gateway/deal`): login, market search, price history.
//! - Streaming: Lightstreamer over WebSocket (see `lightstreamer.rs`), live bid/offer ticks.
//!
//! Credentials come from `.env` (see `.env.example`). IG locks accounts after repeated
//! failed logins, so a rejected login stops the feed instead of retrying.
//! IG limits price history to about 10,000 points per week, so history requests are
//! kept small and the remaining allowance is tracked.

pub mod lightstreamer;

use std::sync::Mutex as StdMutex;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;
use tokio::sync::mpsc::UnboundedSender;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::{connect_async, tungstenite::Message};

use super::FeedEvent;
use crate::market::model::{
    Candle, Exchange, FeedState, FeedStatus, SymbolId, Ticker, Timeframe, Trade,
};
use lightstreamer::{ItemStates, Mode, Notification};

const DEMO_URL: &str = "https://demo-api.ig.com/gateway/deal";
const LIVE_URL: &str = "https://api.ig.com/gateway/deal";

/// Candles fetched per history request. Small on purpose: IG's weekly allowance is ~10k points.
pub const HISTORY_PAGE: u32 = 300;

/// A watchlist instrument on IG, found by searching its name after login.
#[derive(Clone, Debug)]
pub struct MarketSpec {
    pub group: &'static str,
    pub label: &'static str,
    pub search: &'static str,
}

/// Default IG instruments. Epics differ by country/account, so they are looked up, not hardcoded.
pub const DEFAULT_MARKETS: &[MarketSpec] = &[
    MarketSpec {
        group: "Forex",
        label: "EUR/USD",
        search: "EUR/USD",
    },
    MarketSpec {
        group: "Forex",
        label: "GBP/USD",
        search: "GBP/USD",
    },
    MarketSpec {
        group: "Forex",
        label: "USD/JPY",
        search: "USD/JPY",
    },
    MarketSpec {
        group: "Metals",
        label: "Gold",
        search: "Spot Gold",
    },
    MarketSpec {
        group: "Metals",
        label: "Silver",
        search: "Spot Silver",
    },
    MarketSpec {
        group: "Oil",
        label: "WTI",
        search: "US Crude",
    },
    MarketSpec {
        group: "Oil",
        label: "Brent",
        search: "Brent Crude",
    },
];

#[derive(Clone, Debug)]
pub struct IgConfig {
    api_key: String,
    username: String,
    password: String,
    base_url: &'static str,
    account_id: Option<String>,
}

impl IgConfig {
    /// Read IG settings from the environment (after `.env` has been loaded).
    pub fn from_env() -> Result<Self, String> {
        let get = |k: &str| {
            std::env::var(k)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let missing: Vec<&str> = ["IG_API_KEY", "IG_USERNAME", "IG_PASSWORD"]
            .into_iter()
            .filter(|k| get(k).is_none())
            .collect();
        if !missing.is_empty() {
            return Err(format!("add {} to .env", missing.join(", ")));
        }
        let base_url = match get("IG_ENV")
            .as_deref()
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("live") => LIVE_URL,
            _ => DEMO_URL,
        };
        Ok(Self {
            api_key: get("IG_API_KEY").unwrap(),
            username: get("IG_USERNAME").unwrap(),
            password: get("IG_PASSWORD").unwrap(),
            base_url,
            account_id: get("IG_ACCOUNT_ID"),
        })
    }
}

#[derive(Clone, Debug)]
struct Session {
    cst: String,
    xst: String,
    account_id: String,
    lightstreamer_endpoint: String,
}

/// IG error with its `errorCode` (e.g. `error.security.invalid-details`).
#[derive(Debug, Clone)]
pub struct IgError {
    pub code: String,
    pub status: Option<StatusCode>,
}

impl IgError {
    fn new(code: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            status: None,
        }
    }

    /// Login problems that retrying will not fix (and could lock the account).
    pub fn is_fatal_login(&self) -> bool {
        // e.g. error.security.invalid-details, error.security.api-key-invalid,
        // error.security.account-suspended. Expired session tokens are not fatal.
        self.code.starts_with("error.security.") && !self.code.contains("token")
    }
}

impl std::fmt::Display for IgError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.status {
            Some(s) => write!(f, "IG: {} (HTTP {})", self.code, s.as_u16()),
            None => write!(f, "IG: {}", self.code),
        }
    }
}

/// Remaining IG price-history allowance, from the last history response.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Allowance {
    pub remaining: u64,
    pub total: u64,
    /// Seconds until the allowance resets.
    pub resets_in_secs: u64,
}

pub struct IgClient {
    http: reqwest::Client,
    cfg: IgConfig,
    session: Mutex<Option<Session>>,
    allowance: StdMutex<Option<Allowance>>,
}

impl IgClient {
    pub fn new(http: reqwest::Client, cfg: IgConfig) -> Self {
        Self {
            http,
            cfg,
            session: Mutex::new(None),
            allowance: StdMutex::new(None),
        }
    }

    pub fn allowance(&self) -> Option<Allowance> {
        self.allowance.lock().unwrap().clone()
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.cfg.base_url, path)
    }

    fn base_request(&self, method: Method, path: &str, version: u8) -> reqwest::RequestBuilder {
        self.http
            .request(method, self.url(path))
            .header("X-IG-API-KEY", &self.cfg.api_key)
            .header("Accept", "application/json; charset=UTF-8")
            .header("Content-Type", "application/json; charset=UTF-8")
            .header("Version", version.to_string())
    }

    async fn error_from(resp: reqwest::Response) -> IgError {
        let status = resp.status();
        let body: Value = resp.json().await.unwrap_or(Value::Null);
        let code = body
            .get("errorCode")
            .and_then(Value::as_str)
            .unwrap_or("unknown error")
            .to_string();
        IgError {
            code,
            status: Some(status),
        }
    }

    async fn login(&self) -> Result<Session, IgError> {
        let resp = self
            .base_request(Method::POST, "/session", 2)
            .json(&serde_json::json!({ "identifier": self.cfg.username, "password": self.cfg.password }))
            .send()
            .await
            .map_err(|e| IgError::new(format!("login request failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(Self::error_from(resp).await);
        }
        let header = |name: &str| {
            resp.headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        };
        let (cst, xst) = match (header("CST"), header("X-SECURITY-TOKEN")) {
            (Some(c), Some(x)) => (c, x),
            _ => return Err(IgError::new("login response had no session tokens")),
        };
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct LoginBody {
            current_account_id: String,
            lightstreamer_endpoint: String,
        }
        let body: LoginBody = resp
            .json()
            .await
            .map_err(|e| IgError::new(format!("login response unreadable: {e}")))?;
        let mut session = Session {
            cst,
            xst,
            account_id: body.current_account_id,
            lightstreamer_endpoint: body.lightstreamer_endpoint,
        };

        if let Some(wanted) = self
            .cfg
            .account_id
            .clone()
            .filter(|a| *a != session.account_id)
        {
            let resp = self
                .base_request(Method::PUT, "/session", 1)
                .header("CST", &session.cst)
                .header("X-SECURITY-TOKEN", &session.xst)
                .json(&serde_json::json!({ "accountId": wanted, "defaultAccount": false }))
                .send()
                .await
                .map_err(|e| IgError::new(format!("account switch failed: {e}")))?;
            if !resp.status().is_success() {
                let mut err = Self::error_from(resp).await;
                err.code = format!("could not switch to account {wanted}: {}", err.code);
                return Err(err);
            }
            if let Some(x) = resp
                .headers()
                .get("X-SECURITY-TOKEN")
                .and_then(|v| v.to_str().ok())
            {
                session.xst = x.to_string();
            }
            session.account_id = wanted;
        }
        log::info!("IG login ok, account {}", session.account_id);
        Ok(session)
    }

    /// Current session, logging in if needed. `fresh` forces a new login.
    async fn session(&self, fresh: bool) -> Result<Session, IgError> {
        let mut guard = self.session.lock().await;
        if !fresh && let Some(s) = guard.as_ref() {
            return Ok(s.clone());
        }
        let s = self.login().await?;
        *guard = Some(s.clone());
        Ok(s)
    }

    /// Authenticated GET; logs in again once if the session expired.
    async fn get(
        &self,
        path: &str,
        version: u8,
        query: &[(&str, String)],
    ) -> Result<Value, IgError> {
        for attempt in 0..2 {
            let s = self.session(attempt > 0).await?;
            let resp = self
                .base_request(Method::GET, path, version)
                .header("CST", &s.cst)
                .header("X-SECURITY-TOKEN", &s.xst)
                .query(query)
                .send()
                .await
                .map_err(|e| IgError::new(format!("request failed: {e}")))?;
            if resp.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
                continue;
            }
            if !resp.status().is_success() {
                return Err(Self::error_from(resp).await);
            }
            return resp
                .json()
                .await
                .map_err(|e| IgError::new(format!("response unreadable: {e}")));
        }
        Err(IgError::new("session expired"))
    }

    /// Find the epic for a watchlist instrument.
    pub async fn resolve(&self, spec: &MarketSpec) -> Result<Option<String>, IgError> {
        let v = self
            .get("/markets", 1, &[("searchTerm", spec.search.to_string())])
            .await?;
        let hits: Vec<MarketHit> =
            serde_json::from_value(v.get("markets").cloned().unwrap_or(Value::Null))
                .map_err(|e| IgError::new(format!("search response unreadable: {e}")))?;
        Ok(pick_market(&hits, spec).map(|h| h.epic.clone()))
    }

    /// Up to `count` candles (mid prices), oldest first. With `before` (ms), returns
    /// candles that opened before it; otherwise the most recent ones.
    pub async fn fetch_prices(
        &self,
        epic: &str,
        tf: Timeframe,
        count: u32,
        before: Option<i64>,
    ) -> Result<Vec<Candle>, String> {
        let resolution = resolution(tf).ok_or_else(|| format!("IG has no {tf:?} candles"))?;
        let path = format!("/prices/{epic}");
        let mut query = vec![
            ("resolution", resolution.to_string()),
            ("pageSize", "0".to_string()),
        ];
        let Some(before) = before else {
            query.push(("max", count.to_string()));
            return self.price_page(&path, &query).await;
        };
        // Older pages: ask for a time window. Markets close (weekends, nights), so a
        // window can be empty; widen it a few times before concluding there is no data.
        let mut window = tf.millis() * count as i64;
        for _ in 0..4 {
            let mut q = query.clone();
            q.push(("from", format_ig_time(before - window)));
            q.push(("to", format_ig_time(before - 1_000)));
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
        let v = self.get(path, 3, query).await.map_err(|e| e.to_string())?;
        if let Some(a) = v.pointer("/metadata/allowance") {
            let n = |k: &str| a.get(k).and_then(Value::as_u64).unwrap_or(0);
            *self.allowance.lock().unwrap() = Some(Allowance {
                remaining: n("remainingAllowance"),
                total: n("totalAllowance"),
                resets_in_secs: n("allowanceExpiry"),
            });
        }
        let prices = v
            .get("prices")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut out: Vec<Candle> = prices.iter().filter_map(parse_price).collect();
        out.sort_by_key(|c| c.time);
        Ok(out)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MarketHit {
    epic: String,
    instrument_name: String,
    #[serde(default)]
    expiry: String,
    #[serde(default)]
    streaming_prices_available: bool,
}

/// Choose the spot / undated market among search hits, preferring CFDs.
fn pick_market<'a>(hits: &'a [MarketHit], spec: &MarketSpec) -> Option<&'a MarketHit> {
    let wanted = spec.search.to_ascii_lowercase();
    let score = |h: &MarketHit| {
        let name = h.instrument_name.to_ascii_lowercase();
        let mut s = 0;
        if h.expiry == "-" || h.expiry.eq_ignore_ascii_case("dfb") {
            s += 100; // undated / spot, not a future or option
        }
        if h.streaming_prices_available {
            s += 50;
        }
        if name.contains(&wanted) {
            s += 20;
        }
        if name.contains("mini") || h.epic.contains("MINI") {
            s -= 5;
        }
        if h.epic.contains(".CFD.") || h.epic.contains(".UNC.") || h.epic.contains(".TODAY.") {
            s += 10;
        }
        s
    };
    hits.iter()
        .filter(|h| !h.epic.is_empty())
        .max_by_key(|h| score(h))
        .filter(|h| score(h) >= 100)
}

fn resolution(tf: Timeframe) -> Option<&'static str> {
    Some(match tf {
        Timeframe::S1 => "SECOND",
        Timeframe::M1 => "MINUTE",
        Timeframe::M3 => "MINUTE_3",
        Timeframe::M5 => "MINUTE_5",
        Timeframe::M15 => "MINUTE_15",
        Timeframe::M30 => "MINUTE_30",
        Timeframe::H1 => "HOUR",
        Timeframe::H2 => "HOUR_2",
        Timeframe::H4 => "HOUR_4",
        Timeframe::D1 => "DAY",
        Timeframe::W1 => "WEEK",
        Timeframe::H6 | Timeframe::H12 => return None,
    })
}

/// Mid price of a `{bid, ask, lastTraded}` object.
fn mid(v: &Value) -> Option<f64> {
    let bid = v.get("bid").and_then(Value::as_f64);
    let ask = v.get("ask").and_then(Value::as_f64);
    match (bid, ask) {
        (Some(b), Some(a)) => Some((b + a) / 2.0),
        (Some(x), None) | (None, Some(x)) => Some(x),
        _ => v.get("lastTraded").and_then(Value::as_f64),
    }
}

fn parse_price(p: &Value) -> Option<Candle> {
    let time = parse_ig_time(p.get("snapshotTimeUTC")?.as_str()?)?;
    Some(Candle {
        time,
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

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// Parse IG's UTC timestamps: `2026-12-01T11:00:00` (also accepts `/` and a space).
fn parse_ig_time(s: &str) -> Option<i64> {
    let s = s.trim();
    let n = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (
        n(0, 4)?,
        n(5, 7)?,
        n(8, 10)?,
        n(11, 13)?,
        n(14, 16)?,
        n(17, 19)?,
    );
    Some(((days_from_civil(y, mo, d) * 24 + h) * 60 + mi) * 60_000 + se * 1_000)
}

/// Format ms since epoch (UTC) the way the prices endpoint expects: `2026-12-01T11:00:00`.
fn format_ig_time(ms: i64) -> String {
    let secs = ms.div_euclid(1_000);
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let t = secs.rem_euclid(86_400);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}",
        t / 3600,
        t % 3600 / 60,
        t % 60
    )
}

// ---- Streaming --------------------------------------------------------------

fn status(state: FeedState) -> FeedEvent {
    FeedEvent::Status(FeedStatus {
        exchange: Exchange::Ig,
        state,
    })
}

const MARKET_FIELDS: &[&str] = &["BID", "OFFER", "HIGH", "LOW", "CHANGE_PCT", "MARKET_STATE"];
const TICK_FIELDS: &[&str] = &["BID", "OFR", "UTM"];
const SUB_MARKET: u32 = 1;
const SUB_TICK: u32 = 2;

/// Resolve the watchlist, then stream prices forever, reconnecting with backoff.
pub async fn run(
    client: std::sync::Arc<IgClient>,
    specs: Vec<MarketSpec>,
    tx: UnboundedSender<FeedEvent>,
) {
    let mut backoff = Duration::from_secs(2);
    let mut epics: Vec<String> = Vec::new();
    let mut fresh_login = false;

    loop {
        if tx.send(status(FeedState::Connecting)).is_err() {
            return;
        }
        let result: Result<(), IgError> = async {
            let session = client.session(fresh_login).await?;
            if epics.is_empty() {
                for spec in &specs {
                    match client.resolve(spec).await {
                        Ok(Some(epic)) => {
                            log::info!("IG {} -> {epic}", spec.label);
                            let _ = tx.send(FeedEvent::Resolved {
                                label: spec.label.to_string(),
                                symbol: epic.clone(),
                            });
                            epics.push(epic);
                        }
                        Ok(None) => log::warn!("IG: no market found for {}", spec.label),
                        Err(e) => log::warn!("IG: search for {} failed: {e}", spec.label),
                    }
                }
                if epics.is_empty() {
                    return Err(IgError::new("no IG markets found for the watchlist"));
                }
            }
            stream_once(&session, &epics, &tx, &mut backoff).await
        }
        .await;

        if tx.is_closed() {
            return;
        }
        let err = result
            .err()
            .unwrap_or_else(|| IgError::new("stream closed"));
        if err.is_fatal_login() {
            log::error!("IG login rejected: {err}");
            let _ = tx.send(status(FeedState::Failed {
                reason: format!("{err}. Check .env, then restart the app"),
            }));
            return;
        }
        log::warn!("IG feed dropped: {err}; retrying in {backoff:?}");
        let _ = tx.send(status(FeedState::Reconnecting {
            reason: err.to_string(),
            retry_in_secs: backoff.as_secs(),
        }));
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(60));
        fresh_login = true;
    }
}

async fn stream_once(
    session: &Session,
    epics: &[String],
    tx: &UnboundedSender<FeedEvent>,
    backoff: &mut Duration,
) -> Result<(), IgError> {
    let host = session
        .lightstreamer_endpoint
        .trim_end_matches('/')
        .replacen("https://", "wss://", 1)
        .replacen("http://", "ws://", 1);
    let mut req = format!("{host}/lightstreamer")
        .into_client_request()
        .map_err(|e| IgError::new(format!("bad streaming endpoint: {e}")))?;
    req.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        HeaderValue::from_static(lightstreamer::SUBPROTOCOLS),
    );
    let (mut ws, _) = connect_async(req)
        .await
        .map_err(|e| IgError::new(format!("streaming connect failed: {e}")))?;

    let password = format!("CST-{}|XST-{}", session.cst, session.xst);
    ws.send(Message::text(lightstreamer::create_session(
        &session.account_id,
        &password,
    )))
    .await
    .map_err(|e| IgError::new(e.to_string()))?;

    let market_items: Vec<String> = epics.iter().map(|e| format!("MARKET:{e}")).collect();
    let tick_items: Vec<String> = epics.iter().map(|e| format!("CHART:{e}:TICK")).collect();
    let mut states = ItemStates::default();
    let mut subscribed = false;
    let mut ls_session = String::new();
    let mut idle = Duration::from_secs(30);

    loop {
        let msg = match tokio::time::timeout(idle, ws.next()).await {
            Err(_) => return Err(IgError::new("no data from IG stream")),
            Ok(None) => return Ok(()),
            Ok(Some(Err(e))) => return Err(IgError::new(e.to_string())),
            Ok(Some(Ok(m))) => m,
        };
        let text = match msg {
            Message::Text(t) => t,
            Message::Ping(p) => {
                ws.send(Message::Pong(p))
                    .await
                    .map_err(|e| IgError::new(e.to_string()))?;
                continue;
            }
            Message::Close(_) => return Ok(()),
            _ => continue,
        };
        for line in text.split("\r\n").filter(|l| !l.is_empty()) {
            match lightstreamer::parse_line(line) {
                Notification::ConOk {
                    session_id,
                    keepalive_ms,
                } => {
                    // Stream connection is up: subscribe (first time) and reset backoff.
                    idle = Duration::from_millis(keepalive_ms.max(1_000) * 3);
                    // A CONOK also follows each rebind after LOOP; subscriptions survive that.
                    if !subscribed {
                        subscribed = true;
                        let subs = [
                            lightstreamer::subscribe(
                                SUB_MARKET,
                                &market_items,
                                MARKET_FIELDS,
                                Mode::Merge,
                                true,
                            ),
                            lightstreamer::subscribe(
                                SUB_TICK,
                                &tick_items,
                                TICK_FIELDS,
                                Mode::Distinct,
                                false,
                            ),
                        ];
                        for s in subs {
                            ws.send(Message::text(s))
                                .await
                                .map_err(|e| IgError::new(e.to_string()))?;
                        }
                    }
                    log::info!("IG stream session {session_id}");
                    ls_session = session_id;
                    let _ = tx.send(status(FeedState::Live));
                    *backoff = Duration::from_secs(2);
                }
                Notification::Update {
                    sub_id,
                    item,
                    values,
                } => {
                    let Some(epic) = epics.get(item.saturating_sub(1) as usize) else {
                        continue;
                    };
                    let n = if sub_id == SUB_MARKET {
                        MARKET_FIELDS.len()
                    } else {
                        TICK_FIELDS.len()
                    };
                    let fields = states.apply(sub_id, item, n, &values).to_vec();
                    let ev = if sub_id == SUB_MARKET {
                        market_event(epic, &fields)
                    } else {
                        tick_event(epic, &fields)
                    };
                    if let Some(ev) = ev
                        && tx.send(ev).is_err()
                    {
                        return Ok(());
                    }
                }
                Notification::Loop => {
                    // Server asks to rebind; do it on the same socket, keeping subscriptions.
                    ws.send(Message::text(lightstreamer::bind_session(&ls_session)))
                        .await
                        .map_err(|e| IgError::new(e.to_string()))?;
                }
                Notification::ConErr { code, message } => {
                    return Err(IgError::new(format!(
                        "stream login refused ({code}): {message}"
                    )));
                }
                Notification::ReqErr { code, message } => {
                    log::warn!("IG subscription error {code}: {message}");
                }
                Notification::End { code, message } | Notification::Error { code, message } => {
                    return Err(IgError::new(format!("stream ended ({code}): {message}")));
                }
                Notification::SubOk { .. } | Notification::Probe | Notification::Other => {}
            }
        }
    }
}

fn num(v: &Option<String>) -> Option<f64> {
    v.as_deref()?.parse().ok()
}

fn market_event(epic: &str, f: &[Option<String>]) -> Option<FeedEvent> {
    let (bid, offer) = (num(&f[0]), num(&f[1]));
    let last = match (bid, offer) {
        (Some(b), Some(o)) => (b + o) / 2.0,
        (Some(x), None) | (None, Some(x)) => x,
        _ => return None,
    };
    let change_pct = num(&f[4]).unwrap_or(0.0);
    let ticker = Ticker {
        exchange: Exchange::Ig,
        symbol: epic.to_string(),
        last,
        open: last / (1.0 + change_pct / 100.0),
        high: num(&f[2]).unwrap_or(last),
        low: num(&f[3]).unwrap_or(last),
        change_pct,
        volume: 0.0,
        quote_volume: 0.0,
        time: now_ms(),
    };
    Some(FeedEvent::Ticker(SymbolId::new(Exchange::Ig, epic), ticker))
}

fn tick_event(epic: &str, f: &[Option<String>]) -> Option<FeedEvent> {
    let price = match (num(&f[0]), num(&f[1])) {
        (Some(b), Some(o)) => (b + o) / 2.0,
        (Some(x), None) | (None, Some(x)) => x,
        _ => return None,
    };
    let time = f[2]
        .as_deref()
        .and_then(|t| t.parse::<i64>().ok())
        .unwrap_or_else(now_ms);
    // FX has no central volume; each tick counts as 1 (tick volume), like IG's own charts.
    Some(FeedEvent::Trade(
        SymbolId::new(Exchange::Ig, epic),
        Trade {
            price,
            qty: 1.0,
            time,
        },
    ))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ig_time_round_trip() {
        let t = parse_ig_time("2026-12-01T11:05:09").unwrap();
        assert_eq!(t, 1_796_123_109_000);
        assert_eq!(format_ig_time(t), "2026-12-01T11:05:09");
        assert_eq!(parse_ig_time("2026/12/01 11:05:09"), Some(t));
        assert_eq!(format_ig_time(0), "1970-01-01T00:00:00");
    }

    #[test]
    fn parses_price_point_as_mid() {
        let p: Value = serde_json::from_str(
            r#"{"snapshotTime":"2026/12/01 12:00:00","snapshotTimeUTC":"2026-12-01T11:00:00",
                "openPrice":{"bid":1.1000,"ask":1.1002,"lastTraded":null},
                "closePrice":{"bid":1.1010,"ask":1.1012,"lastTraded":null},
                "highPrice":{"bid":1.1020,"ask":1.1022,"lastTraded":null},
                "lowPrice":{"bid":1.0990,"ask":1.0992,"lastTraded":null},
                "lastTradedVolume":42}"#,
        )
        .unwrap();
        let c = parse_price(&p).unwrap();
        assert_eq!(c.time, parse_ig_time("2026-12-01T11:00:00").unwrap());
        assert!((c.open - 1.1001).abs() < 1e-9);
        assert!((c.high - 1.1021).abs() < 1e-9);
        assert_eq!(c.volume, 42.0);
    }

    fn hit(epic: &str, name: &str, expiry: &str) -> MarketHit {
        MarketHit {
            epic: epic.into(),
            instrument_name: name.into(),
            expiry: expiry.into(),
            streaming_prices_available: true,
        }
    }

    #[test]
    fn picks_spot_cfd_over_futures_and_minis() {
        let spec = MarketSpec {
            group: "Forex",
            label: "EUR/USD",
            search: "EUR/USD",
        };
        let hits = vec![
            hit("CS.D.EURUSD.MINI.IP", "EUR/USD Mini", "-"),
            hit("CS.D.EURUSD.CFD.IP", "EUR/USD", "-"),
            hit("CS.D.EURUSD.FWM2.IP", "EUR/USD Forward", "JUN-27"),
        ];
        assert_eq!(
            pick_market(&hits, &spec).unwrap().epic,
            "CS.D.EURUSD.CFD.IP"
        );
    }

    #[test]
    fn rejects_when_only_dated_markets() {
        let spec = MarketSpec {
            group: "Oil",
            label: "WTI",
            search: "US Crude",
        };
        let hits = vec![hit("CC.D.CL.FWM1.IP", "Oil - US Crude Jan", "JAN-27")];
        assert!(pick_market(&hits, &spec).is_none());
    }

    #[test]
    fn fatal_login_errors() {
        assert!(IgError::new("error.security.invalid-details").is_fatal_login());
        assert!(IgError::new("error.security.api-key-invalid").is_fatal_login());
        assert!(!IgError::new("error.public-api.exceeded-api-key-allowance").is_fatal_login());
    }

    #[test]
    fn resolutions_cover_ui_timeframes() {
        for tf in [
            Timeframe::S1,
            Timeframe::M1,
            Timeframe::M5,
            Timeframe::M15,
            Timeframe::H1,
            Timeframe::H4,
            Timeframe::D1,
            Timeframe::W1,
        ] {
            assert!(resolution(tf).is_some(), "{tf:?}");
        }
    }
}

/// Live checks against the IG demo API using the credentials in `../.env`.
/// Not run by default: `cargo test -- --ignored ig_live --nocapture`
#[cfg(test)]
mod live_tests {
    use super::*;

    fn client() -> std::sync::Arc<IgClient> {
        let _ = dotenvy::from_path(concat!(env!("CARGO_MANIFEST_DIR"), "/../.env"));
        let cfg = IgConfig::from_env().expect("IG settings missing in .env");
        std::sync::Arc::new(IgClient::new(reqwest::Client::new(), cfg))
    }

    #[tokio::test]
    #[ignore]
    async fn ig_live_login_resolve_history_and_stream() {
        let c = client();
        let s = c.session(false).await.expect("login");
        println!(
            "logged in, account {}, streaming at {}",
            s.account_id, s.lightstreamer_endpoint
        );

        for spec in DEFAULT_MARKETS {
            println!(
                "{:8} -> {:?}",
                spec.label,
                c.resolve(spec).await.expect("search")
            );
        }

        let eur = c
            .resolve(&DEFAULT_MARKETS[0])
            .await
            .unwrap()
            .expect("EUR/USD epic");
        let candles = c
            .fetch_prices(&eur, Timeframe::M1, 5, None)
            .await
            .expect("prices");
        println!("last 1m candles: {candles:?}");
        println!("allowance: {:?}", c.allowance());
        assert!(!candles.is_empty());

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let task = tokio::spawn(run(c.clone(), DEFAULT_MARKETS[..1].to_vec(), tx));
        let (mut live, mut ticks, mut tickers) = (false, 0, 0);
        let _ = tokio::time::timeout(Duration::from_secs(20), async {
            while let Some(ev) = rx.recv().await {
                match ev {
                    FeedEvent::Status(st) => {
                        println!("status: {:?}", st.state);
                        live |= st.state == FeedState::Live;
                    }
                    FeedEvent::Trade(..) => ticks += 1,
                    FeedEvent::Ticker(_, t) => {
                        tickers += 1;
                        if tickers == 1 {
                            println!("first ticker: {t:?}");
                        }
                    }
                    FeedEvent::Resolved { .. } => {}
                }
            }
        })
        .await;
        task.abort();
        println!("live={live} ticks={ticks} tickers={tickers}");
        assert!(live && tickers > 0);
    }
}
