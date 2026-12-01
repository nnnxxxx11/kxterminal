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

use std::collections::HashMap;
use std::sync::Mutex as StdMutex;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::watch;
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
    /// IG quotes this market in cents when its scaling factor is 1, even if its
    /// "one pip means" text doesn't say so (seen with Brent: pip = "1").
    pub cents: bool,
}

/// Default IG instruments. Epics differ by country/account, so they are looked up, not hardcoded.
pub const DEFAULT_MARKETS: &[MarketSpec] = &[
    MarketSpec {
        group: "Forex",
        label: "EUR/USD",
        search: "EUR/USD",
        cents: false,
    },
    MarketSpec {
        group: "Forex",
        label: "GBP/USD",
        search: "GBP/USD",
        cents: false,
    },
    MarketSpec {
        group: "Forex",
        label: "USD/JPY",
        search: "USD/JPY",
        cents: false,
    },
    MarketSpec {
        group: "Metals",
        label: "Gold",
        search: "Spot Gold",
        cents: false,
    },
    MarketSpec {
        group: "Metals",
        label: "Silver",
        search: "Spot Silver",
        cents: false,
    },
    MarketSpec {
        group: "Oil",
        label: "WTI",
        search: "US Crude",
        cents: true,
    },
    MarketSpec {
        group: "Oil",
        label: "Brent",
        search: "Brent Crude",
        cents: true,
    },
];

#[derive(Clone, Debug)]
pub struct IgConfig {
    api_key: String,
    username: String,
    password: String,
    base_url: &'static str,
    account_id: Option<String>,
    /// Orders on a live account need `IG_ALLOW_LIVE_TRADING=true` in `.env` as well.
    allow_live_trading: bool,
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
            allow_live_trading: get("IG_ALLOW_LIVE_TRADING")
                .is_some_and(|v| v.eq_ignore_ascii_case("true")),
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
    /// IG price units → real price, per epic (see `price_multiplier`).
    multipliers: StdMutex<HashMap<String, f64>>,
    /// Pip size in real price units, per epic.
    pip_sizes: StdMutex<HashMap<String, f64>>,
    /// Account-currency value of a 1.0 real-price move for one contract, per epic.
    unit_values: StdMutex<HashMap<String, f64>>,
    /// Instrument name → epic (history rows only carry the name).
    epics_by_name: StdMutex<HashMap<String, String>>,
}

impl IgClient {
    pub fn new(http: reqwest::Client, cfg: IgConfig) -> Self {
        Self {
            http,
            cfg,
            session: Mutex::new(None),
            allowance: StdMutex::new(None),
            multipliers: StdMutex::new(HashMap::new()),
            pip_sizes: StdMutex::new(HashMap::new()),
            unit_values: StdMutex::new(HashMap::new()),
            epics_by_name: StdMutex::new(HashMap::new()),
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

    /// Authenticated POST with a JSON body; logs in again once if the session expired.
    async fn post(&self, path: &str, version: u8, body: &Value) -> Result<Value, IgError> {
        self.post_as(path, version, body, None).await
    }

    /// POST, optionally as another method via IG's `_method` header (IG's DELETE takes a body).
    async fn post_as(
        &self,
        path: &str,
        version: u8,
        body: &Value,
        method: Option<&str>,
    ) -> Result<Value, IgError> {
        for attempt in 0..2 {
            let s = self.session(attempt > 0).await?;
            let mut builder = self.base_request(Method::POST, path, version);
            if let Some(m) = method {
                builder = builder.header("_method", m);
            }
            let resp = builder
                .header("CST", &s.cst)
                .header("X-SECURITY-TOKEN", &s.xst)
                .json(body)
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

    pub fn is_demo(&self) -> bool {
        self.cfg.base_url == DEMO_URL
    }

    /// What the order ticket needs: balance, contract specs and dealing rules.
    pub async fn dealing_info(&self, epic: &str) -> Result<DealingInfo, IgError> {
        let session = self.session(false).await?;
        let accounts = self.get("/accounts", 1, &[]).await?;
        let acc = accounts
            .get("accounts")
            .and_then(Value::as_array)
            .and_then(|list| {
                list.iter()
                    .find(|a| a["accountId"].as_str() == Some(session.account_id.as_str()))
            })
            .ok_or_else(|| IgError::new("account not found"))?;
        let m = self.get(&format!("/markets/{epic}"), 3, &[]).await?;
        let inst = &m["instrument"];
        let rules = &m["dealingRules"];
        let currency = inst["currencies"]
            .as_array()
            .and_then(|c| {
                c.iter()
                    .find(|x| x["isDefault"].as_bool() == Some(true))
                    .or_else(|| c.first())
            })
            .cloned()
            .unwrap_or(Value::Null);
        let pip_size = self.pip_size_for(epic)?;
        let points = |v: &Value| match v["unit"].as_str() {
            Some("POINTS") => v["value"].as_f64(),
            _ => None,
        };
        Ok(DealingInfo {
            account_id: session.account_id.clone(),
            account_currency: acc["currency"].as_str().unwrap_or("").to_string(),
            balance: acc["balance"]["balance"].as_f64().unwrap_or(0.0),
            available: acc["balance"]["available"].as_f64().unwrap_or(0.0),
            demo: self.is_demo(),
            trading_allowed: self.is_demo() || self.cfg.allow_live_trading,
            currency: currency["code"].as_str().unwrap_or("").to_string(),
            // baseExchangeRate = units of instrument currency per 1 account-currency unit.
            to_account_rate: currency["baseExchangeRate"]
                .as_f64()
                .filter(|r| *r > 0.0)
                .map_or(1.0, |r| 1.0 / r),
            pip_size,
            pip_value: inst["valueOfOnePip"]
                .as_str()
                .and_then(|v| v.parse().ok())
                .unwrap_or(1.0),
            min_size: points(&rules["minDealSize"]).unwrap_or(0.01),
            min_stop_pips: points(&rules["minNormalStopOrLimitDistance"]).unwrap_or(0.0),
            margin_pct: match inst["marginFactorUnit"].as_str() {
                Some("PERCENTAGE") => inst["marginFactor"]
                    .as_f64()
                    .or_else(|| inst["marginFactor"].as_str()?.parse().ok()),
                _ => None,
            },
            name: inst["name"].as_str().unwrap_or(epic).to_string(),
        })
    }

    /// Place an order and wait for IG's deal confirmation. Prices are real prices.
    pub async fn place_order(&self, req: &OrderRequest) -> Result<DealResult, IgError> {
        if !self.is_demo() && !self.cfg.allow_live_trading {
            return Err(IgError::new(
                "live trading is off: set IG_ALLOW_LIVE_TRADING=true in .env to allow orders on a live account",
            ));
        }
        let currency = self.dealing_info(&req.epic).await?.currency;
        let mult = self.multiplier(&req.epic);
        let pip = self.pip_size_for(&req.epic)?;
        let (path, body) = order_body(req, &currency, mult, pip)?;
        let resp = self.post(path, 2, &body).await?;
        self.confirm(&resp, mult).await
    }

    /// Wait for IG's confirmation of the deal a dealing request returned.
    async fn confirm(&self, resp: &Value, mult: f64) -> Result<DealResult, IgError> {
        let reference = resp["dealReference"]
            .as_str()
            .ok_or_else(|| IgError::new("no deal reference"))?
            .to_string();
        // The confirmation can lag the request slightly.
        for attempt in 0..6 {
            match self.get(&format!("/confirms/{reference}"), 1, &[]).await {
                Ok(c) => {
                    return Ok(DealResult {
                        deal_reference: reference,
                        status: c["dealStatus"].as_str().unwrap_or("UNKNOWN").to_string(),
                        reason: c["reason"].as_str().unwrap_or("").to_string(),
                        deal_id: c["dealId"].as_str().unwrap_or("").to_string(),
                        level: c["level"].as_f64().map(|l| l * mult),
                    });
                }
                Err(e) if attempt < 5 && e.status == Some(StatusCode::NOT_FOUND) => {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
                Err(e) => return Err(e),
            }
        }
        Err(IgError::new(format!(
            "no confirmation for deal {reference}"
        )))
    }

    /// Authenticated PUT with a JSON body; logs in again once if the session expired.
    async fn put(&self, path: &str, version: u8, body: &Value) -> Result<Value, IgError> {
        for attempt in 0..2 {
            let s = self.session(attempt > 0).await?;
            let resp = self
                .base_request(Method::PUT, path, version)
                .header("CST", &s.cst)
                .header("X-SECURITY-TOKEN", &s.xst)
                .json(body)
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

    /// Change an open position's stop and/or take profit (real prices; `None` removes it).
    /// IG replaces both levels, so callers pass the current value for the one they keep.
    pub async fn amend_position(
        &self,
        deal_id: &str,
        epic: &str,
        stop: Option<f64>,
        limit: Option<f64>,
    ) -> Result<DealResult, IgError> {
        let mult = self.multiplier(epic);
        let body = amend_position_body(stop, limit, mult);
        let resp = self
            .put(&format!("/positions/otc/{deal_id}"), 2, &body)
            .await?;
        self.confirm(&resp, mult).await
    }

    /// Change a pending order's level, stop and take profit (real prices; `None` removes stop/limit).
    pub async fn amend_order(&self, a: &OrderAmend) -> Result<DealResult, IgError> {
        let mult = self.multiplier(&a.epic);
        let pip = self.pip_size_for(&a.epic)?;
        let body = amend_order_body(a.side, a.order_type, a.level, a.stop, a.limit, mult, pip)?;
        let resp = self
            .put(&format!("/workingorders/otc/{}", a.deal_id), 2, &body)
            .await?;
        self.confirm(&resp, mult).await
    }

    /// Make sure price units are known for these epics (positions can be in any market).
    async fn ensure_specs(&self, epics: &[String]) -> Result<(), IgError> {
        let mut missing: Vec<(String, bool)> = {
            let known = self.unit_values.lock().unwrap();
            epics
                .iter()
                .filter(|e| !known.contains_key(*e))
                .map(|e| (e.clone(), false))
                .collect()
        };
        missing.sort();
        missing.dedup();
        if !missing.is_empty() {
            self.market_refs(&missing).await?;
        }
        Ok(())
    }

    /// Balance, open positions and pending orders. Prices are real prices.
    pub async fn account_snapshot(&self) -> Result<AccountSnapshot, IgError> {
        let session = self.session(false).await?;
        let accounts = self.get("/accounts", 1, &[]).await?;
        let acc = accounts
            .get("accounts")
            .and_then(Value::as_array)
            .and_then(|l| {
                l.iter()
                    .find(|a| a["accountId"].as_str() == Some(session.account_id.as_str()))
            })
            .cloned()
            .ok_or_else(|| IgError::new("account not found"))?;
        let pos = self.get("/positions", 2, &[]).await?;
        let ord = self.get("/workingorders", 2, &[]).await?;
        let pos_list = pos["positions"].as_array().cloned().unwrap_or_default();
        let ord_list = ord["workingOrders"].as_array().cloned().unwrap_or_default();
        let mut epics: Vec<String> = pos_list
            .iter()
            .filter_map(|p| p["market"]["epic"].as_str().map(String::from))
            .collect();
        epics.extend(
            ord_list
                .iter()
                .filter_map(|o| o["workingOrderData"]["epic"].as_str().map(String::from)),
        );
        self.ensure_specs(&epics).await?;

        let positions = pos_list
            .iter()
            .filter_map(|p| self.parse_position(p))
            .collect();
        let orders = ord_list
            .iter()
            .filter_map(|o| self.parse_working_order(o))
            .collect();
        let b = &acc["balance"];
        Ok(AccountSnapshot {
            account_id: session.account_id,
            currency: acc["currency"].as_str().unwrap_or("").to_string(),
            balance: b["balance"].as_f64().unwrap_or(0.0),
            available: b["available"].as_f64().unwrap_or(0.0),
            profit_loss: b["profitLoss"].as_f64().unwrap_or(0.0),
            demo: self.is_demo(),
            positions,
            orders,
        })
    }

    fn parse_position(&self, p: &Value) -> Option<OpenPosition> {
        let m = &p["market"];
        let pos = &p["position"];
        let epic = m["epic"].as_str()?.to_string();
        let mult = self.multiplier(&epic);
        let real = |v: &Value| v.as_f64().map(|x| x * mult);
        let size = pos["size"].as_f64()?;
        Some(OpenPosition {
            deal_id: pos["dealId"].as_str()?.to_string(),
            name: m["instrumentName"].as_str().unwrap_or(&epic).to_string(),
            side: side_of(pos["direction"].as_str()?),
            size,
            level: real(&pos["level"])?,
            stop: real(&pos["stopLevel"]),
            limit: real(&pos["limitLevel"]),
            bid: real(&m["bid"]),
            offer: real(&m["offer"]),
            created_utc: pos["createdDateUTC"].as_str().and_then(parse_ig_time),
            value_per_unit: self
                .unit_values
                .lock()
                .unwrap()
                .get(&epic)
                .copied()
                .unwrap_or(0.0)
                * size,
            epic,
        })
    }

    fn parse_working_order(&self, o: &Value) -> Option<PendingOrder> {
        let w = &o["workingOrderData"];
        let m = &o["marketData"];
        let epic = w["epic"].as_str()?.to_string();
        let mult = self.multiplier(&epic);
        let pip = self
            .pip_sizes
            .lock()
            .unwrap()
            .get(&epic)
            .copied()
            .unwrap_or(mult);
        let level = w["orderLevel"].as_f64()? * mult;
        let side = side_of(w["direction"].as_str()?);
        let dir = if side == "buy" { 1.0 } else { -1.0 };
        Some(PendingOrder {
            deal_id: w["dealId"].as_str()?.to_string(),
            name: m["instrumentName"].as_str().unwrap_or(&epic).to_string(),
            size: w["orderSize"].as_f64()?,
            order_type: w["orderType"].as_str().unwrap_or("").to_ascii_lowercase(),
            level,
            stop: w["stopDistance"].as_f64().map(|d| level - dir * d * pip),
            limit: w["limitDistance"].as_f64().map(|d| level + dir * d * pip),
            bid: m["bid"].as_f64().map(|x| x * mult),
            offer: m["offer"].as_f64().map(|x| x * mult),
            created_utc: w["createdDateUTC"].as_str().and_then(parse_ig_time),
            good_till: w["goodTillDateISO"].as_str().map(String::from),
            side,
            epic,
        })
    }

    /// Closed trades and the activity log (orders, fills, amendments, rejections) since `from_ms`.
    pub async fn history(&self, from_ms: i64) -> Result<AccountHistory, IgError> {
        let from = format_ig_time(from_ms);
        let tx = self
            .get(
                "/history/transactions",
                2,
                &[
                    ("type", "ALL_DEAL".into()),
                    ("from", from.clone()),
                    ("pageSize", "200".into()),
                ],
            )
            .await?;
        let act = self
            .get(
                "/history/activity",
                3,
                &[
                    ("from", from),
                    ("detailed", "true".into()),
                    ("pageSize", "200".into()),
                ],
            )
            .await?;
        // Activity rows carry epics; loading their specs also fills the name → epic map
        // used for transactions (which only carry the instrument name).
        let act_epics: Vec<String> = act["activities"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|a| {
                a["epic"]
                    .as_str()
                    .filter(|e| !e.is_empty())
                    .map(String::from)
            })
            .collect();
        self.ensure_specs(&act_epics).await?;
        let names = self.epics_by_name.lock().unwrap().clone();
        let trades = tx["transactions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| {
                let name = instrument_name(t["instrumentName"].as_str().unwrap_or(""));
                let mult = names.get(&name).map_or(1.0, |e| self.multiplier(e));
                let lvl = |k: &str| {
                    t[k].as_str()
                        .and_then(|v| v.trim().parse::<f64>().ok())
                        .map(|v| v * mult)
                };
                Some(ClosedTrade {
                    time: t["dateUtc"]
                        .as_str()
                        .and_then(parse_ig_time)
                        .or_else(|| t["date"].as_str().and_then(parse_ig_time))?,
                    opened: t["openDateUtc"].as_str().and_then(parse_ig_time),
                    reference: t["reference"].as_str().unwrap_or("").to_string(),
                    size: t["size"]
                        .as_str()
                        .and_then(|v| v.trim().replace('+', "").parse().ok())
                        .unwrap_or(0.0),
                    open_level: lvl("openLevel"),
                    close_level: lvl("closeLevel"),
                    profit_loss: parse_money(t["profitAndLoss"].as_str().unwrap_or("")),
                    currency: t["currency"].as_str().unwrap_or("").to_string(),
                    name,
                })
            })
            .collect();
        let activity = act["activities"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|a| {
                let epic = a["epic"].as_str().unwrap_or("").to_string();
                let mult = self.multiplier(&epic);
                let d = &a["details"];
                Some(ActivityItem {
                    time: parse_ig_time(a["date"].as_str()?)?,
                    name: d["marketName"].as_str().unwrap_or(&epic).to_string(),
                    kind: a["type"].as_str().unwrap_or("").to_string(),
                    status: a["status"].as_str().unwrap_or("").to_string(),
                    description: a["description"].as_str().unwrap_or("").to_string(),
                    side: d["direction"].as_str().map(side_of),
                    size: d["size"].as_f64(),
                    level: d["level"].as_f64().map(|x| x * mult),
                    deal_id: a["dealId"].as_str().unwrap_or("").to_string(),
                    epic,
                })
            })
            .collect();
        Ok(AccountHistory { trades, activity })
    }

    /// Close an open position at market.
    pub async fn close_position(&self, deal_id: &str) -> Result<DealResult, IgError> {
        let snapshot = self.account_snapshot().await?;
        let p = snapshot
            .positions
            .iter()
            .find(|p| p.deal_id == deal_id)
            .ok_or_else(|| IgError::new("position not found (already closed?)"))?;
        let body = serde_json::json!({
            "dealId": deal_id,
            "direction": if p.side == "buy" { "SELL" } else { "BUY" },
            "size": p.size,
            "orderType": "MARKET",
        });
        let resp = self
            .post_as("/positions/otc", 1, &body, Some("DELETE"))
            .await?;
        self.confirm(&resp, self.multiplier(&p.epic)).await
    }

    /// Cancel a pending (working) order.
    pub async fn cancel_order(&self, deal_id: &str) -> Result<DealResult, IgError> {
        let path = format!("/workingorders/otc/{deal_id}");
        let resp = self
            .post_as(&path, 2, &serde_json::json!({}), Some("DELETE"))
            .await?;
        self.confirm(&resp, 1.0).await
    }

    /// Pip size recorded by `market_refs` (only watchlist markets can be traded for now).
    fn pip_size_for(&self, epic: &str) -> Result<f64, IgError> {
        self.pip_sizes
            .lock()
            .unwrap()
            .get(epic)
            .copied()
            .ok_or_else(|| IgError::new(format!("{epic} is not loaded yet")))
    }

    /// Markets matching a search term (IG's own search), undated/spot markets first.
    pub async fn search(&self, term: &str) -> Result<Vec<IgHit>, IgError> {
        let v = self
            .get("/markets", 1, &[("searchTerm", term.to_string())])
            .await?;
        let hits: Vec<MarketHit> =
            serde_json::from_value(v.get("markets").cloned().unwrap_or(Value::Null))
                .map_err(|e| IgError::new(format!("search response unreadable: {e}")))?;
        let mut out: Vec<IgHit> = hits
            .into_iter()
            .filter(|h| !h.epic.is_empty())
            .map(|h| IgHit {
                undated: h.expiry == "-" || h.expiry.eq_ignore_ascii_case("dfb"),
                epic: h.epic,
                name: h.instrument_name,
                instrument_type: h.instrument_type,
                expiry: h.expiry,
            })
            .collect();
        out.sort_by_key(|h| !h.undated); // stable: keeps IG's relevance order otherwise
        Ok(out)
    }

    /// Which of these epics exist on this account, with name and type. One request per 50
    /// epics; IG silently leaves out epics that don't exist.
    pub async fn lookup_epics(&self, epics: &[String]) -> Result<Vec<IgHit>, IgError> {
        let mut out = Vec::new();
        for chunk in epics.chunks(50) {
            let v = self
                .get("/markets", 2, &[("epics", chunk.join(","))])
                .await?;
            for d in v
                .get("marketDetails")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let i = &d["instrument"];
                let Some(epic) = i["epic"].as_str() else {
                    continue;
                };
                out.push(IgHit {
                    epic: epic.to_string(),
                    name: i["name"].as_str().unwrap_or(epic).to_string(),
                    instrument_type: i["type"].as_str().unwrap_or("").to_string(),
                    expiry: i["expiry"].as_str().unwrap_or("").to_string(),
                    undated: true,
                });
            }
        }
        Ok(out)
    }

    /// Find the epic for a watchlist instrument.
    pub async fn resolve(&self, spec: &MarketSpec) -> Result<Option<String>, IgError> {
        let v = self
            .get("/markets", 1, &[("searchTerm", spec.search.to_string())])
            .await?;
        let hits: Vec<MarketHit> =
            serde_json::from_value(v.get("markets").cloned().unwrap_or(Value::Null))
                .map_err(|e| IgError::new(format!("search response unreadable: {e}")))?;
        Ok(pick_market(&hits, spec.search).map(|h| h.epic.clone()))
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

    fn multiplier(&self, epic: &str) -> f64 {
        self.multipliers
            .lock()
            .unwrap()
            .get(epic)
            .copied()
            .unwrap_or(1.0)
    }

    /// Price units and today's reference prices for resolved markets
    /// (`GET /markets?epics=`, v2). Also records each epic's price multiplier.
    pub async fn market_refs(&self, markets: &[(String, bool)]) -> Result<Vec<MarketRef>, IgError> {
        let epics: Vec<&str> = markets.iter().map(|(e, _)| e.as_str()).collect();
        let v = self
            .get("/markets", 2, &[("epics", epics.join(","))])
            .await?;
        let mut out = Vec::new();
        for d in v
            .get("marketDetails")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(epic) = d.pointer("/instrument/epic").and_then(Value::as_str) else {
                continue;
            };
            // Oil is quoted in cents even when its pip text doesn't say so (Brent: "1").
            let name = d
                .pointer("/instrument/name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let cents = markets.iter().any(|(e, c)| e == epic && *c)
                || ["crude", "brent", "oil"].iter().any(|w| name.contains(w));
            let snap = &d["snapshot"];
            let f = |k: &str| snap.get(k).and_then(Value::as_f64);
            let pip_text = d
                .pointer("/instrument/onePipMeans")
                .and_then(Value::as_str)
                .unwrap_or("");
            let mult = price_multiplier(f("scalingFactor").unwrap_or(1.0), pip_text, cents);
            self.multipliers
                .lock()
                .unwrap()
                .insert(epic.to_string(), mult);
            let pip = pip_size(pip_text, cents);
            self.pip_sizes.lock().unwrap().insert(epic.to_string(), pip);
            let pip_value: f64 = d
                .pointer("/instrument/valueOfOnePip")
                .and_then(Value::as_str)
                .and_then(|v| v.parse().ok())
                .unwrap_or(0.0);
            let fx = d
                .pointer("/instrument/currencies/0/baseExchangeRate")
                .and_then(Value::as_f64)
                .filter(|r| *r > 0.0)
                .map_or(1.0, |r| 1.0 / r);
            if pip > 0.0 {
                self.unit_values
                    .lock()
                    .unwrap()
                    .insert(epic.to_string(), pip_value / pip * fx);
            }
            if let Some(name) = d.pointer("/instrument/name").and_then(Value::as_str) {
                self.epics_by_name
                    .lock()
                    .unwrap()
                    .insert(name.to_string(), epic.to_string());
            }
            let (Some(bid), Some(offer)) = (f("bid"), f("offer")) else {
                continue;
            };
            let last = (bid + offer) / 2.0 * mult;
            out.push(MarketRef {
                epic: epic.to_string(),
                last,
                open: last - f("netChange").unwrap_or(0.0) * mult,
                high: f("high").map_or(last, |h| h * mult),
                low: f("low").map_or(last, |l| l * mult),
                tradeable: snap.get("marketStatus").and_then(Value::as_str) == Some("TRADEABLE"),
            });
        }
        Ok(out)
    }

    /// Candles from `from` (ms, inclusive) up to now, oldest first. Used to fill the gap
    /// since the last stored candle, so only missing bars use IG's weekly allowance.
    pub async fn fetch_since(
        &self,
        epic: &str,
        tf: Timeframe,
        from: i64,
    ) -> Result<Vec<Candle>, String> {
        let resolution = resolution(tf).ok_or_else(|| format!("IG has no {tf:?} candles"))?;
        let path = format!("/prices/{epic}");
        let query = vec![
            ("resolution", resolution.to_string()),
            ("pageSize", "0".to_string()),
            ("from", format_ig_time(from)),
            ("to", format_ig_time(now_ms() + tf.millis())),
        ];
        self.price_page(&path, &query).await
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
        let mult = self.multiplier(path.trim_start_matches("/prices/"));
        let mut out: Vec<Candle> = prices
            .iter()
            .filter_map(parse_price)
            .map(|mut c| {
                c.open *= mult;
                c.high *= mult;
                c.low *= mult;
                c.close *= mult;
                c
            })
            .collect();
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
    instrument_type: String,
    #[serde(default)]
    expiry: String,
    #[serde(default)]
    streaming_prices_available: bool,
}

/// An IG market found by search or epic lookup.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IgHit {
    pub epic: String,
    pub name: String,
    /// CURRENCIES, INDICES, SHARES, COMMODITIES, ...
    pub instrument_type: String,
    pub expiry: String,
    /// Spot / undated (not a future or option).
    pub undated: bool,
}

/// Best market among search results for a term: same scoring as `pick_market`.
pub fn best_hit<'a>(hits: &'a [IgHit], search: &str) -> Option<&'a IgHit> {
    let raw: Vec<MarketHit> = hits
        .iter()
        .map(|h| MarketHit {
            epic: h.epic.clone(),
            instrument_name: h.name.clone(),
            instrument_type: h.instrument_type.clone(),
            expiry: h.expiry.clone(),
            streaming_prices_available: true,
        })
        .collect();
    let best = pick_market(&raw, search)?;
    hits.iter().find(|h| h.epic == best.epic)
}

/// Choose the spot / undated market among search hits, preferring CFDs.
fn pick_market<'a>(hits: &'a [MarketHit], search: &str) -> Option<&'a MarketHit> {
    let wanted = search.to_ascii_lowercase();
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
        // Weekend-only markets trade on a different price; never the default pick.
        if name.contains("weekend") {
            s -= 30;
        }
        // The plain market ("Spot Gold") beats its variants ("Spot Gold (£1 Contract)").
        if name == wanted {
            s += 15;
        }
        // Pound-denominated small contracts are for UK accounts.
        if name.contains('£') || name.contains("gbp1") {
            s -= 8;
        }
        if h.epic.contains(".CFD.") || h.epic.contains(".UNC.") || h.epic.contains(".TODAY.") {
            s += 10;
        }
        s
    };
    // On equal scores keep IG's own order (its first hit is the main contract).
    hits.iter()
        .filter(|h| !h.epic.is_empty())
        .fold(None::<&MarketHit>, |best, h| match best {
            Some(b) if score(b) >= score(h) => Some(b),
            _ => Some(h),
        })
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

/// Everything the order ticket needs to size and validate an order.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DealingInfo {
    pub account_id: String,
    pub account_currency: String,
    pub balance: f64,
    pub available: f64,
    pub demo: bool,
    /// False on a live account unless `IG_ALLOW_LIVE_TRADING=true`.
    pub trading_allowed: bool,
    pub name: String,
    /// Currency the instrument is priced in (P&L currency).
    pub currency: String,
    /// Multiply an amount in `currency` by this to get account currency.
    pub to_account_rate: f64,
    /// Price change of one pip, in real price units (EUR/USD 0.0001, WTI 0.01).
    pub pip_size: f64,
    /// Value of one pip for one contract, in `currency`.
    pub pip_value: f64,
    /// Smallest deal size in contracts.
    pub min_size: f64,
    /// Smallest stop/limit distance in pips.
    pub min_stop_pips: f64,
    /// Margin as a percentage of the position's value (e.g. 3.33), if IG gives one.
    pub margin_pct: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OrderType {
    Market,
    Limit,
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Buy,
    Sell,
}

/// An order from the ticket. All prices are real prices.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderRequest {
    pub epic: String,
    pub side: Side,
    pub order_type: OrderType,
    pub size: f64,
    /// Entry price for limit/stop orders.
    pub level: Option<f64>,
    pub stop: Option<f64>,
    pub take_profit: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DealResult {
    pub deal_reference: String,
    /// ACCEPTED or REJECTED.
    pub status: String,
    /// IG's reason code, e.g. SUCCESS, INSUFFICIENT_FUNDS, MARKET_CLOSED_WITH_EDITS.
    pub reason: String,
    pub deal_id: String,
    /// Fill / order level, real price.
    pub level: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSnapshot {
    pub account_id: String,
    pub currency: String,
    pub balance: f64,
    pub available: f64,
    /// Open P&L according to IG.
    pub profit_loss: f64,
    pub demo: bool,
    pub positions: Vec<OpenPosition>,
    pub orders: Vec<PendingOrder>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPosition {
    pub deal_id: String,
    pub epic: String,
    pub name: String,
    /// "buy" or "sell".
    pub side: String,
    pub size: f64,
    pub level: f64,
    pub stop: Option<f64>,
    pub limit: Option<f64>,
    pub bid: Option<f64>,
    pub offer: Option<f64>,
    pub created_utc: Option<i64>,
    /// Account-currency P&L per 1.0 real-price move for this position's size.
    pub value_per_unit: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingOrder {
    pub deal_id: String,
    pub epic: String,
    pub name: String,
    pub side: String,
    pub size: f64,
    /// "limit" or "stop".
    pub order_type: String,
    pub level: f64,
    pub stop: Option<f64>,
    pub limit: Option<f64>,
    pub bid: Option<f64>,
    pub offer: Option<f64>,
    pub created_utc: Option<i64>,
    pub good_till: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedTrade {
    pub time: i64,
    pub opened: Option<i64>,
    pub name: String,
    pub reference: String,
    pub size: f64,
    pub open_level: Option<f64>,
    pub close_level: Option<f64>,
    /// Realised P&L in account currency.
    pub profit_loss: Option<f64>,
    pub currency: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityItem {
    pub time: i64,
    pub epic: String,
    pub name: String,
    /// POSITION, WORKING_ORDER, AMEND_STOP_LIMIT, ...
    pub kind: String,
    /// ACCEPTED, REJECTED, ...
    pub status: String,
    pub description: String,
    pub side: Option<String>,
    pub size: Option<f64>,
    pub level: Option<f64>,
    pub deal_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountHistory {
    pub trades: Vec<ClosedTrade>,
    pub activity: Vec<ActivityItem>,
}

fn side_of(direction: &str) -> String {
    if direction.eq_ignore_ascii_case("SELL") {
        "sell"
    } else {
        "buy"
    }
    .to_string()
}

/// Transactions name the market like "EUR/USD converted at 0.9203553825"; keep just "EUR/USD".
fn instrument_name(raw: &str) -> String {
    raw.split(" converted at ")
        .next()
        .unwrap_or(raw)
        .trim()
        .to_string()
}

/// IG money strings like "E12.34", "E-5.10", "$1,234.50" → number.
fn parse_money(s: &str) -> Option<f64> {
    let cleaned: String = s
        .chars()
        .filter(|c| c.is_ascii_digit() || matches!(c, '.' | '-'))
        .collect();
    cleaned.parse().ok()
}

/// New level / stop / take profit for a pending order. Real prices.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderAmend {
    pub deal_id: String,
    pub epic: String,
    pub side: Side,
    pub order_type: OrderType,
    pub level: f64,
    pub stop: Option<f64>,
    pub limit: Option<f64>,
}

/// Body for `PUT /positions/otc/{dealId}` (v2). Levels in IG quote units.
fn amend_position_body(stop: Option<f64>, limit: Option<f64>, mult: f64) -> Value {
    let to_ig = |p: f64| (p / mult * 1e6).round() / 1e6;
    serde_json::json!({
        "stopLevel": stop.map(to_ig),
        "limitLevel": limit.map(to_ig),
        "trailingStop": false,
        "guaranteedStop": false,
    })
}

/// Body for `PUT /workingorders/otc/{dealId}` (v2): level in IG units, stop/limit as pip distances.
fn amend_order_body(
    side: Side,
    order_type: OrderType,
    level: f64,
    stop: Option<f64>,
    limit: Option<f64>,
    mult: f64,
    pip: f64,
) -> Result<Value, IgError> {
    let sign = if side == Side::Buy { 1.0 } else { -1.0 };
    if let Some(st) = stop
        && (st - level) * sign >= 0.0
    {
        return Err(IgError::new(
            "stop loss must be beyond the entry on the losing side",
        ));
    }
    if let Some(tp) = limit
        && (tp - level) * sign <= 0.0
    {
        return Err(IgError::new(
            "take profit must be beyond the entry on the winning side",
        ));
    }
    let kind = match order_type {
        OrderType::Limit => "LIMIT",
        OrderType::Stop => "STOP",
        OrderType::Market => return Err(IgError::new("market orders cannot be amended")),
    };
    let pips = |a: f64| ((a - level).abs() / pip * 10.0).round() / 10.0;
    Ok(serde_json::json!({
        "level": (level / mult * 1e6).round() / 1e6,
        "type": kind,
        "timeInForce": "GOOD_TILL_CANCELLED",
        "stopDistance": stop.map(pips),
        "limitDistance": limit.map(pips),
        "guaranteedStop": false,
    }))
}

/// Price change of one pip from IG's "one pip means" text, e.g. "0.0001 USD/EUR" → 0.0001,
/// "1 cent per barrel" → 0.01. `cents_hint` covers markets whose text is just "1" (Brent).
fn pip_size(one_pip_means: &str, cents_hint: bool) -> f64 {
    price_multiplier(1.0, one_pip_means, cents_hint)
}

/// Build the IG request (path + JSON body) for an order. Levels are converted from real
/// prices to IG's quote units with `mult`; working-order stops use distances in pips.
fn order_body(
    req: &OrderRequest,
    currency: &str,
    mult: f64,
    pip: f64,
) -> Result<(&'static str, Value), IgError> {
    if !req.size.is_finite() || req.size <= 0.0 {
        return Err(IgError::new("size must be positive"));
    }
    let direction = match req.side {
        Side::Buy => "BUY",
        Side::Sell => "SELL",
    };
    let to_ig = |p: f64| (p / mult * 1e6).round() / 1e6;
    let sign = if req.side == Side::Buy { 1.0 } else { -1.0 };
    let reference = match req.order_type {
        OrderType::Market => None,
        _ => Some(
            req.level
                .ok_or_else(|| IgError::new("limit/stop orders need a price"))?,
        ),
    };
    // Sanity: stop must be on the losing side, take profit on the winning side of the entry.
    if let Some(entry) = reference {
        if let Some(st) = req.stop
            && (st - entry) * sign >= 0.0
        {
            return Err(IgError::new(
                "stop loss must be beyond the entry on the losing side",
            ));
        }
        if let Some(tp) = req.take_profit
            && (tp - entry) * sign <= 0.0
        {
            return Err(IgError::new(
                "take profit must be beyond the entry on the winning side",
            ));
        }
    }
    let size = (req.size * 100.0).round() / 100.0;
    match req.order_type {
        OrderType::Market => {
            let mut body = serde_json::json!({
                "epic": req.epic,
                "expiry": "-",
                "direction": direction,
                "size": size,
                "orderType": "MARKET",
                "currencyCode": currency,
                "forceOpen": true,
                "guaranteedStop": false,
            });
            if let Some(st) = req.stop {
                body["stopLevel"] = serde_json::json!(to_ig(st));
            }
            if let Some(tp) = req.take_profit {
                body["limitLevel"] = serde_json::json!(to_ig(tp));
            }
            Ok(("/positions/otc", body))
        }
        OrderType::Limit | OrderType::Stop => {
            let level = reference.unwrap();
            let pips = |a: f64, b: f64| ((a - b).abs() / pip * 10.0).round() / 10.0;
            let mut body = serde_json::json!({
                "epic": req.epic,
                "expiry": "-",
                "direction": direction,
                "size": size,
                "level": to_ig(level),
                "type": if req.order_type == OrderType::Limit { "LIMIT" } else { "STOP" },
                "currencyCode": currency,
                "timeInForce": "GOOD_TILL_CANCELLED",
                "forceOpen": true,
                "guaranteedStop": false,
            });
            if let Some(st) = req.stop {
                body["stopDistance"] = serde_json::json!(pips(level, st));
            }
            if let Some(tp) = req.take_profit {
                body["limitDistance"] = serde_json::json!(pips(tp, level));
            }
            Ok(("/workingorders/otc", body))
        }
    }
}

/// Today's reference prices for one market, in real price units.
#[derive(Debug, Clone, PartialEq)]
pub struct MarketRef {
    pub epic: String,
    pub last: f64,
    /// Price at the start of IG's trading day (last − net change).
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub tradeable: bool,
}

/// Factor that turns IG's quoted numbers into real prices.
///
/// IG quotes some markets in "points": when `scalingFactor` is 1 the price is a count of
/// pips, e.g. EUR/USD 10918.3 with one pip = 0.0001 → 1.09183; US Crude 8315.2 with one
/// pip = 1 cent → 83.152. Markets with a larger scaling factor (GBP/USD, USD/JPY, silver)
/// are already quoted as real prices.
fn price_multiplier(scaling_factor: f64, one_pip_means: &str, cents_hint: bool) -> f64 {
    if scaling_factor > 1.0 {
        return 1.0;
    }
    let pip: f64 = one_pip_means
        .split_whitespace()
        .next()
        .and_then(|n| n.parse().ok())
        .filter(|n: &f64| *n > 0.0)
        .unwrap_or(1.0);
    if one_pip_means.to_ascii_lowercase().contains("cent") || cents_hint {
        pip * 0.01
    } else {
        pip
    }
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
pub(crate) fn parse_ig_time(s: &str) -> Option<i64> {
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
pub(crate) fn format_ig_time(ms: i64) -> String {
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

/// IG's streaming server rejects `MARKET:` items for these accounts ("Invalid group"),
/// so the watchlist is driven by the tick stream plus REST reference prices.
const TICK_FIELDS: &[&str] = &["BID", "OFR", "UTM"];
const SUB_TICK: u32 = 1;
/// Account balance (MERGE, with snapshot) and trade events (DISTINCT) for the logged-in account.
const SUB_ACCOUNT: u32 = 2;
const SUB_TRADE: u32 = 3;
const ACCOUNT_FIELDS: &[&str] = &["PNL", "FUNDS", "EQUITY", "AVAILABLE_TO_DEAL", "MARGIN"];
const TRADE_FIELDS: &[&str] = &["CONFIRMS", "OPU", "WOU"];
/// How often today's open/high/low are re-read over REST (day rollover, missed ticks).
const REF_REFRESH: Duration = Duration::from_secs(300);

/// Resolve the watchlist, then stream prices forever, reconnecting with backoff.
/// Stream prices for the IG markets in `epics` forever, reconnecting with backoff.
/// When the watchlist changes, the stream is re-subscribed with the new markets.
pub async fn run(
    client: std::sync::Arc<IgClient>,
    mut epics: watch::Receiver<Vec<String>>,
    tx: UnboundedSender<FeedEvent>,
) {
    let mut backoff = Duration::from_secs(2);
    let mut fresh_login = false;

    loop {
        // Nothing on the watchlist from IG yet: wait for some.
        while epics.borrow().is_empty() {
            if epics.changed().await.is_err() {
                return;
            }
        }
        if tx.send(status(FeedState::Connecting)).is_err() {
            return;
        }
        let markets: Vec<(String, bool)> = epics
            .borrow_and_update()
            .iter()
            .map(|e| (e.clone(), false))
            .collect();
        let result: Result<StreamEnd, IgError> = async {
            let session = client.session(fresh_login).await?;
            stream_once(&client, &session, &markets, &mut epics, &tx, &mut backoff).await
        }
        .await;

        if tx.is_closed() {
            return;
        }
        let err = match result {
            Ok(StreamEnd::WatchlistChanged) => {
                fresh_login = false;
                continue; // resubscribe right away with the new markets
            }
            Ok(StreamEnd::Closed) => IgError::new("stream closed"),
            Err(e) => e,
        };
        if err.is_fatal_login() {
            log::error!("IG login rejected: {err}");
            let _ = tx.send(status(FeedState::Failed {
                reason: format!("{err}. Check .env, then restart the app"),
            }));
            return;
        }
        if err.code.contains("exceeded") {
            backoff = backoff.max(Duration::from_secs(60));
        }
        log::warn!("IG feed dropped: {err}; retrying in {backoff:?}");
        let _ = tx.send(status(FeedState::Reconnecting {
            reason: err.to_string(),
            retry_in_secs: backoff.as_secs(),
        }));
        tokio::time::sleep(backoff).await;
        // Rate limits (error.public-api.exceeded-*) reset per minute: back off hard.
        backoff = if err.code.contains("exceeded") {
            Duration::from_secs(60)
        } else {
            (backoff * 2).min(Duration::from_secs(60))
        };
        // A new login is only needed if the session may have expired.
        fresh_login = !err.code.contains("exceeded");
    }
}

/// Why a stream connection ended without an error.
enum StreamEnd {
    Closed,
    WatchlistChanged,
}

async fn stream_once(
    client: &IgClient,
    session: &Session,
    markets: &[(String, bool)],
    epics_rx: &mut watch::Receiver<Vec<String>>,
    tx: &UnboundedSender<FeedEvent>,
    backoff: &mut Duration,
) -> Result<StreamEnd, IgError> {
    let epics: Vec<String> = markets.iter().map(|(e, _)| e.clone()).collect();
    let mut refs: HashMap<String, MarketRef> = HashMap::new();
    let emit_refs = |list: Vec<MarketRef>, refs: &mut HashMap<String, MarketRef>| {
        for r in list {
            let _ = tx.send(ticker_event(&r));
            refs.insert(r.epic.clone(), r);
        }
    };
    emit_refs(client.market_refs(markets).await?, &mut refs);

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

    let tick_items: Vec<String> = epics.iter().map(|e| format!("CHART:{e}:TICK")).collect();
    let multipliers: Vec<f64> = epics.iter().map(|e| client.multiplier(e)).collect();
    let mut states = ItemStates::default();
    let mut subscribed = false;
    let mut ls_session = String::new();
    let mut idle = Duration::from_secs(30);
    let mut refresh = tokio::time::interval(REF_REFRESH);
    refresh.tick().await; // first tick fires immediately; refs were just loaded

    loop {
        let next = tokio::select! {
            changed = epics_rx.changed() => {
                if changed.is_err() {
                    return Ok(StreamEnd::Closed);
                }
                return Ok(StreamEnd::WatchlistChanged);
            }
            m = tokio::time::timeout(idle, ws.next()) => m,
            _ = refresh.tick() => {
                match client.market_refs(markets).await {
                    Ok(list) => emit_refs(list, &mut refs),
                    Err(e) => log::warn!("IG reference refresh failed: {e}"),
                }
                continue;
            }
        };
        let msg = match next {
            Err(_) => return Err(IgError::new("no data from IG stream")),
            Ok(None) => return Ok(StreamEnd::Closed),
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
            Message::Close(_) => return Ok(StreamEnd::Closed),
            _ => continue,
        };
        for line in text.split("\r\n").filter(|l| !l.is_empty()) {
            match lightstreamer::parse_line(line) {
                Notification::ConOk {
                    session_id,
                    keepalive_ms,
                } => {
                    idle = Duration::from_millis(keepalive_ms.max(1_000) * 3);
                    // A CONOK also follows each rebind after LOOP; subscriptions survive that.
                    if !subscribed {
                        subscribed = true;
                        let sub = lightstreamer::subscribe(
                            SUB_TICK,
                            &tick_items,
                            TICK_FIELDS,
                            Mode::Distinct,
                            false,
                        );
                        let account = format!("ACCOUNT:{}", session.account_id);
                        let trade = format!("TRADE:{}", session.account_id);
                        for msg in [
                            sub,
                            lightstreamer::subscribe(
                                SUB_ACCOUNT,
                                &[account],
                                ACCOUNT_FIELDS,
                                Mode::Merge,
                                true,
                            ),
                            lightstreamer::subscribe(
                                SUB_TRADE,
                                &[trade],
                                TRADE_FIELDS,
                                Mode::Distinct,
                                false,
                            ),
                        ] {
                            ws.send(Message::text(msg))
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
                    sub_id: SUB_TICK,
                    item,
                    values,
                } => {
                    let idx = item.saturating_sub(1) as usize;
                    let Some(epic) = epics.get(idx) else { continue };
                    let fields = states
                        .apply(SUB_TICK, item, TICK_FIELDS.len(), &values)
                        .to_vec();
                    let Some((price, time)) = tick_price(&fields, multipliers[idx]) else {
                        continue;
                    };
                    let trade = FeedEvent::Trade(
                        SymbolId::new(Exchange::Ig, epic),
                        Trade {
                            price,
                            qty: 1.0,
                            time,
                        },
                    );
                    if tx.send(trade).is_err() {
                        return Ok(StreamEnd::Closed);
                    }
                    if let Some(r) = refs.get_mut(epic) {
                        r.last = price;
                        r.high = r.high.max(price);
                        r.low = r.low.min(price);
                        let _ = tx.send(ticker_event(r));
                    }
                }
                Notification::Update {
                    sub_id: SUB_ACCOUNT,
                    item,
                    values,
                } => {
                    let f = states
                        .apply(SUB_ACCOUNT, item, ACCOUNT_FIELDS.len(), &values)
                        .to_vec();
                    let n = |i: usize| f[i].as_deref().and_then(|v| v.parse::<f64>().ok());
                    let _ = tx.send(FeedEvent::Account(AccountLive {
                        pnl: n(0),
                        funds: n(1),
                        equity: n(2),
                        available: n(3),
                        margin: n(4),
                    }));
                }
                Notification::Update {
                    sub_id: SUB_TRADE,
                    item,
                    values,
                } => {
                    let f = states
                        .apply(SUB_TRADE, item, TRADE_FIELDS.len(), &values)
                        .to_vec();
                    // Each update carries one changed field; DISTINCT mode keeps earlier
                    // values in our state, so only act on the field that changed now.
                    for (i, kind) in ["confirm", "position", "order"].into_iter().enumerate() {
                        let raw = values.split('|').nth(i).unwrap_or("");
                        if raw.is_empty() || raw == "#" {
                            continue;
                        }
                        if let Some(json) = f[i].as_deref()
                            && let Some(ev) = trade_event(kind, json, |e| client.multiplier(e))
                        {
                            let _ = tx.send(FeedEvent::AccountTrade(ev));
                        }
                    }
                }
                Notification::Update { .. } => {}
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

/// Real mid price and time (ms) of a tick update with fields BID, OFR, UTM.
fn tick_price(f: &[Option<String>], multiplier: f64) -> Option<(f64, i64)> {
    let price = match (num(&f[0]), num(&f[1])) {
        (Some(b), Some(o)) => (b + o) / 2.0,
        (Some(x), None) | (None, Some(x)) => x,
        _ => return None,
    };
    let time = f[2]
        .as_deref()
        .and_then(|t| t.parse::<i64>().ok())
        .unwrap_or_else(now_ms);
    Some((price * multiplier, time))
}

/// Live account numbers from the stream (account currency).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AccountLive {
    pub pnl: Option<f64>,
    pub funds: Option<f64>,
    pub equity: Option<f64>,
    pub available: Option<f64>,
    pub margin: Option<f64>,
}

/// A deal confirmation, position change or working-order change, as pushed by IG.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TradeEvent {
    /// "confirm" (deal confirmation), "position" (OPU) or "order" (WOU).
    pub kind: String,
    /// OPEN / UPDATED / DELETED for positions and orders; AMENDED, DELETED... for confirms.
    pub status: String,
    /// ACCEPTED / REJECTED (confirms).
    pub deal_status: String,
    pub reason: String,
    pub epic: String,
    pub deal_id: String,
    pub side: Option<String>,
    pub size: Option<f64>,
    /// Real price.
    pub level: Option<f64>,
}

/// Parse a TRADE stream JSON payload into a `TradeEvent`.
fn trade_event(kind: &str, json: &str, multiplier: impl Fn(&str) -> f64) -> Option<TradeEvent> {
    let v: Value = serde_json::from_str(json).ok()?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let epic = s("epic");
    let mult = if epic.is_empty() {
        1.0
    } else {
        multiplier(&epic)
    };
    Some(TradeEvent {
        kind: kind.to_string(),
        status: s("status"),
        deal_status: s("dealStatus"),
        reason: s("reason"),
        deal_id: s("dealId"),
        side: v.get("direction").and_then(Value::as_str).map(side_of),
        size: v.get("size").and_then(Value::as_f64),
        level: v.get("level").and_then(Value::as_f64).map(|l| l * mult),
        epic,
    })
}

fn ticker_event(r: &MarketRef) -> FeedEvent {
    let ticker = Ticker {
        exchange: Exchange::Ig,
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
        // FX has no central volume; IG only offers tick counts.
        volume: 0.0,
        quote_volume: 0.0,
        time: now_ms(),
    };
    FeedEvent::Ticker(SymbolId::new(Exchange::Ig, &r.epic), ticker)
}

pub(crate) fn now_ms() -> i64 {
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
            instrument_type: String::new(),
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
            cents: false,
        };
        let hits = vec![
            hit("CS.D.EURUSD.MINI.IP", "EUR/USD Mini", "-"),
            hit("CS.D.EURUSD.CFD.IP", "EUR/USD", "-"),
            hit("CS.D.EURUSD.FWM2.IP", "EUR/USD Forward", "JUN-27"),
        ];
        assert_eq!(
            pick_market(&hits, spec.search).unwrap().epic,
            "CS.D.EURUSD.CFD.IP"
        );
    }

    #[test]
    fn ties_keep_igs_first_hit_and_skip_weekend_markets() {
        // Order as returned by IG search on the demo account, 2026-12-01.
        let hits = vec![
            hit("IX.D.DAX.IFD.IP", "Germany 40 Cash (E25)", "-"),
            hit("IX.D.DAX.IFM1.IP", "Germany 40 Cash (E5)", "-"),
            hit("IX.D.SUNDAX.IFS.IP", "Weekend Germany 40 Cash (GBP1)", "-"),
            hit("IX.D.DAX.FWS1.IP", "Germany 40 (E25)", "DEC-26"),
        ];
        assert_eq!(
            pick_market(&hits, "Germany 40").unwrap().epic,
            "IX.D.DAX.IFD.IP"
        );
    }

    #[test]
    fn prefers_the_plain_market_over_pound_contracts() {
        // Order as returned by IG search for "Spot Gold" on the demo account, 2026-12-01.
        let hits = vec![
            hit("CS.D.CFPGOLD.CFP.IP", "Spot Gold (£1 Contract)", "-"),
            hit("CS.D.CFDGOLD.CFDGC.IP", "Spot Gold", "-"),
            hit("CS.D.CFDGOLD.CFM.IP", "Spot Gold Mini (10oz)", "-"),
        ];
        assert_eq!(
            pick_market(&hits, "Spot Gold").unwrap().epic,
            "CS.D.CFDGOLD.CFDGC.IP"
        );
        let hits = vec![
            hit("IX.D.SPTRD.IFS.IP", "US 500 Cash (£1)", "-"),
            hit("IX.D.SPTRD.IFD.IP", "US 500 Cash ($250)", "-"),
        ];
        assert_eq!(
            pick_market(&hits, "US 500").unwrap().epic,
            "IX.D.SPTRD.IFD.IP"
        );
    }

    #[test]
    fn rejects_when_only_dated_markets() {
        let spec = MarketSpec {
            group: "Oil",
            label: "WTI",
            search: "US Crude",
            cents: true,
        };
        let hits = vec![hit("CC.D.CL.FWM1.IP", "Oil - US Crude Jan", "JAN-27")];
        assert!(pick_market(&hits, spec.search).is_none());
    }

    #[test]
    fn converts_ig_points_to_real_prices() {
        // Values seen on the IG demo API, 2026-12-01.
        let eur = price_multiplier(1.0, "0.0001 USD/EUR", false);
        assert!((10918.3 * eur - 1.09183).abs() < 1e-9);
        let wti = price_multiplier(1.0, "1 cent per barrel", true);
        assert!((8315.2 * wti - 83.152).abs() < 1e-9);
        let brent = price_multiplier(1.0, "1", true);
        assert!((9155.4 * brent - 91.554).abs() < 1e-9);
        assert_eq!(price_multiplier(1.0, "1 $/Troy Ounce", false), 1.0); // gold
        assert_eq!(price_multiplier(10000.0, "0.0001 USD/GBP", false), 1.0); // GBP/USD already real
        assert_eq!(price_multiplier(100.0, "0.01 JPY/USD", false), 1.0); // USD/JPY already real
        assert_eq!(price_multiplier(100.0, "1 Cents/Troy Ounce", false), 1.0); // silver already real
    }

    #[test]
    fn tick_price_scales_mid() {
        let f = vec![
            Some("10918".into()),
            Some("10918.9".into()),
            Some("1796124044197".into()),
        ];
        let (p, t) = tick_price(&f, 0.0001).unwrap();
        assert!((p - 1.091845).abs() < 1e-9);
        assert_eq!(t, 1796124044197);
    }

    fn order(
        order_type: OrderType,
        side: Side,
        level: Option<f64>,
        stop: Option<f64>,
        tp: Option<f64>,
    ) -> OrderRequest {
        OrderRequest {
            epic: "CS.D.EURUSD.CFD.IP".into(),
            side,
            order_type,
            size: 1.234,
            level,
            stop,
            take_profit: tp,
        }
    }

    #[test]
    fn market_order_converts_levels_to_ig_points() {
        let req = order(
            OrderType::Market,
            Side::Buy,
            None,
            Some(1.0900),
            Some(1.0950),
        );
        let (path, body) = order_body(&req, "USD", 0.0001, 0.0001).unwrap();
        assert_eq!(path, "/positions/otc");
        assert_eq!(body["direction"], "BUY");
        assert_eq!(body["orderType"], "MARKET");
        assert_eq!(body["size"], 1.23);
        assert_eq!(body["stopLevel"], 10900.0);
        assert_eq!(body["limitLevel"], 10950.0);
        assert_eq!(body["currencyCode"], "USD");
    }

    #[test]
    fn limit_order_uses_level_and_pip_distances() {
        // Sell limit on gold (real prices, pip = $1)
        let mut req = order(
            OrderType::Limit,
            Side::Sell,
            Some(3700.0),
            Some(3720.5),
            Some(3650.0),
        );
        req.epic = "CS.D.CFDGOLD.CFDGC.IP".into();
        let (path, body) = order_body(&req, "USD", 1.0, 1.0).unwrap();
        assert_eq!(path, "/workingorders/otc");
        assert_eq!(body["type"], "LIMIT");
        assert_eq!(body["level"], 3700.0);
        assert_eq!(body["stopDistance"], 20.5);
        assert_eq!(body["limitDistance"], 50.0);
        assert_eq!(body["timeInForce"], "GOOD_TILL_CANCELLED");
    }

    #[test]
    fn stop_order_on_oil_in_cents() {
        let req = order(
            OrderType::Stop,
            Side::Buy,
            Some(84.00),
            Some(83.50),
            Some(85.00),
        );
        let (_, body) = order_body(&req, "USD", 0.01, 0.01).unwrap();
        assert_eq!(body["type"], "STOP");
        assert_eq!(body["level"], 8400.0);
        assert_eq!(body["stopDistance"], 50.0);
        assert_eq!(body["limitDistance"], 100.0);
    }

    #[test]
    fn rejects_stops_on_the_wrong_side() {
        let req = order(OrderType::Limit, Side::Buy, Some(1.09), Some(1.10), None);
        assert!(order_body(&req, "USD", 0.0001, 0.0001).is_err());
        let req = order(OrderType::Limit, Side::Sell, Some(1.09), None, Some(1.10));
        assert!(order_body(&req, "USD", 0.0001, 0.0001).is_err());
        let req = order(OrderType::Limit, Side::Buy, None, None, None);
        assert!(order_body(&req, "USD", 0.0001, 0.0001).is_err());
    }

    #[test]
    fn pip_sizes() {
        assert_eq!(pip_size("0.0001 USD/EUR", false), 0.0001);
        assert_eq!(pip_size("0.01 JPY/USD", false), 0.01);
        assert_eq!(pip_size("1 cent per barrel", true), 0.01);
        assert_eq!(pip_size("1", true), 0.01);
        assert_eq!(pip_size("1 $/Troy Ounce", false), 1.0);
        assert_eq!(pip_size("1 Cents/Troy Ounce", false), 0.01);
    }

    #[test]
    fn amend_position_keeps_both_levels_in_ig_units() {
        let b = amend_position_body(Some(1.0915), Some(1.0958), 0.0001);
        assert_eq!(b["stopLevel"], 10915.0);
        assert_eq!(b["limitLevel"], 10958.0);
        let b = amend_position_body(None, Some(1.0958), 0.0001);
        assert!(b["stopLevel"].is_null());
    }

    #[test]
    fn amend_order_uses_distances_and_checks_sides() {
        let b = amend_order_body(
            Side::Buy,
            OrderType::Limit,
            1.09,
            Some(1.088),
            Some(1.094),
            0.0001,
            0.0001,
        )
        .unwrap();
        assert_eq!(b["level"], 10900.0);
        assert_eq!(b["type"], "LIMIT");
        assert_eq!(b["stopDistance"], 20.0);
        assert_eq!(b["limitDistance"], 40.0);
        assert!(
            amend_order_body(
                Side::Buy,
                OrderType::Limit,
                1.09,
                Some(1.091),
                None,
                0.0001,
                0.0001
            )
            .is_err()
        );
        assert!(
            amend_order_body(
                Side::Sell,
                OrderType::Stop,
                1.09,
                None,
                Some(1.091),
                0.0001,
                0.0001
            )
            .is_err()
        );
    }

    #[test]
    fn strips_conversion_note_from_names() {
        assert_eq!(
            instrument_name("EUR/USD converted at 0.9203553825"),
            "EUR/USD"
        );
        assert_eq!(instrument_name("Spot Gold"), "Spot Gold");
    }

    #[test]
    fn parses_trade_stream_payload() {
        // CONFIRMS payload as received from the demo account, 2026-12-01.
        let json = r#"{"date":"2026-12-01T12:32:31.569","limitDistance":2.2,"reason":"SUCCESS","level":10907,"dealId":"DIAAAAYYWEW8KBG","epic":"CS.D.EURUSD.CFD.IP","dealStatus":"ACCEPTED","size":2.28,"direction":"BUY","status":"DELETED"}"#;
        let e = trade_event("confirm", json, |_| 0.0001).unwrap();
        assert_eq!(e.status, "DELETED");
        assert_eq!(e.deal_status, "ACCEPTED");
        assert_eq!(e.side.as_deref(), Some("buy"));
        assert_eq!(e.size, Some(2.28));
        assert!((e.level.unwrap() - 1.0907).abs() < 1e-9);
        assert!(trade_event("position", "not json", |_| 1.0).is_none());
    }

    #[test]
    fn parses_ig_money() {
        assert_eq!(parse_money("E12.34"), Some(12.34));
        assert_eq!(parse_money("E-5.10"), Some(-5.10));
        assert_eq!(parse_money("$1,234.50"), Some(1234.5));
        assert_eq!(parse_money(""), None);
    }

    #[test]
    fn parses_position_into_real_prices() {
        let c = IgClient::new(
            reqwest::Client::new(),
            IgConfig {
                api_key: "k".into(),
                username: "u".into(),
                password: "p".into(),
                base_url: DEMO_URL,
                account_id: None,
                allow_live_trading: false,
            },
        );
        c.multipliers
            .lock()
            .unwrap()
            .insert("CS.D.EURUSD.CFD.IP".into(), 0.0001);
        c.unit_values
            .lock()
            .unwrap()
            .insert("CS.D.EURUSD.CFD.IP".into(), 100_000.0 * 0.9158);
        // Shape as returned by GET /positions (v2) on the demo account, 2026-12-01.
        let v: Value = serde_json::from_str(
            r#"{"market":{"bid":10919.8,"epic":"CS.D.EURUSD.CFD.IP","instrumentName":"EUR/USD","offer":10920.7},
                "position":{"createdDateUTC":"2026-12-01T12:05:10","dealId":"DIAAAAYYTKCW3BD","direction":"BUY",
                "level":10922.1,"limitLevel":10925.8,"size":2.65,"stopLevel":10917.9}}"#,
        )
        .unwrap();
        let p = c.parse_position(&v).unwrap();
        assert_eq!(p.side, "buy");
        assert!((p.level - 1.09221).abs() < 1e-9);
        assert!((p.stop.unwrap() - 1.09179).abs() < 1e-9);
        assert!((p.limit.unwrap() - 1.09258).abs() < 1e-9);
        // 2.65 contracts × €91,580 per 1.0 move
        assert!((p.value_per_unit - 2.65 * 91_580.0).abs() < 1e-6);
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

        let mut markets = Vec::new();
        for spec in DEFAULT_MARKETS {
            let epic = c
                .resolve(spec)
                .await
                .expect("search")
                .expect("market found");
            println!("{:8} -> {epic}", spec.label);
            markets.push((epic, spec.cents));
        }
        for r in c.market_refs(&markets).await.expect("market refs") {
            println!(
                "{:26} last {:>12.5}  open {:>12.5}  high {:>12.5}  low {:>12.5}  tradeable {}",
                r.epic, r.last, r.open, r.high, r.low, r.tradeable
            );
        }

        let eur = &markets[0].0;
        let candles = c
            .fetch_prices(eur, Timeframe::M1, 3, None)
            .await
            .expect("prices");
        println!("EUR/USD last 1m candles: {candles:?}");
        println!("allowance: {:?}", c.allowance());
        assert!(!candles.is_empty());
        assert!(
            candles[0].close > 0.5 && candles[0].close < 2.0,
            "EUR/USD must be a real price"
        );

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let mut epics = Vec::new();
        for spec in DEFAULT_MARKETS {
            epics.push(c.resolve(spec).await.unwrap().unwrap());
        }
        let (_epics_tx, epics_rx) = watch::channel(epics);
        let task = tokio::spawn(run(c.clone(), epics_rx, tx));
        let (mut live, mut ticks, mut tickers) = (false, 0, 0);
        let mut last: HashMap<String, f64> = HashMap::new();
        let _ = tokio::time::timeout(Duration::from_secs(15), async {
            while let Some(ev) = rx.recv().await {
                match ev {
                    FeedEvent::Status(st) => {
                        println!("status: {:?}", st.state);
                        live |= st.state == FeedState::Live;
                    }
                    FeedEvent::Trade(..) => ticks += 1,
                    FeedEvent::Ticker(_, t) => {
                        tickers += 1;
                        last.insert(t.symbol.clone(), t.change_pct);
                    }
                    FeedEvent::Account(a) => println!("account event: {a:?}"),
                    FeedEvent::AccountTrade(t) => println!("trade event: {t:?}"),
                }
            }
        })
        .await;
        task.abort();
        println!("live={live} ticks={ticks} tickers={tickers} change% by epic: {last:?}");
        assert!(live && ticks > 0 && tickers > 0);
    }

    #[tokio::test]
    #[ignore]
    async fn ig_live_dealing_info_read_only() {
        let c = client();
        let markets: Vec<(String, bool)> = vec![
            ("CS.D.EURUSD.CFD.IP".into(), false),
            ("CS.D.CFDGOLD.CFDGC.IP".into(), false),
            ("CC.D.CL.UNC.IP".into(), true),
        ];
        c.market_refs(&markets).await.expect("refs");
        for (epic, _) in &markets {
            let d = c.dealing_info(epic).await.expect("dealing info");
            println!("{epic}: {d:?}");
            assert!(d.pip_size > 0.0 && d.pip_value > 0.0 && d.min_size > 0.0);
        }
    }

    #[tokio::test]
    #[ignore]
    async fn ig_live_account_and_history_read_only() {
        let c = client();
        let a = c.account_snapshot().await.expect("account");
        println!(
            "account {} {} balance {} available {} pnl {}",
            a.account_id, a.currency, a.balance, a.available, a.profit_loss
        );
        for p in &a.positions {
            let close = if p.side == "buy" { p.bid } else { p.offer }.unwrap_or(p.level);
            let dir = if p.side == "buy" { 1.0 } else { -1.0 };
            println!(
                "position {p:?}\n  computed P&L {:.2}",
                (close - p.level) * dir * p.value_per_unit
            );
        }
        for o in &a.orders {
            println!("order {o:?}");
        }
        let h = c.history(now_ms() - 7 * 86_400_000).await.expect("history");
        println!("{} closed trades", h.trades.len());
        for t in h.trades.iter().take(3) {
            println!("trade {t:?}");
        }
        for a in h.activity.iter().take(6) {
            println!(
                "activity {} {} {} {:?} {:?} {}",
                a.kind, a.status, a.name, a.side, a.level, a.description
            );
        }
    }

    /// Restart scenario: with candles stored, only the missing bars are fetched.
    #[tokio::test]
    #[ignore]
    async fn ig_live_storage_fetches_only_the_gap() {
        use crate::market::storage::{CandleStore, Refresh, plan_refresh};
        let c = client();
        let eur = "CS.D.EURUSD.CFD.IP".to_string();
        c.market_refs(&[(eur.clone(), false)]).await.expect("refs");
        let dir = std::env::temp_dir().join(format!("kx-ig-store-{}", std::process::id()));
        let store = CandleStore::open(dir.join("candles.sqlite3")).unwrap();
        let id = SymbolId::new(Exchange::Ig, &eur);

        let now = now_ms();
        let first = c
            .fetch_prices(&eur, Timeframe::H1, 24, None)
            .await
            .expect("latest");
        let before = c.allowance().unwrap().remaining;
        store
            .write_history(
                id.clone(),
                Timeframe::H1,
                first.clone(),
                now,
                first.first().map(|c| (c.time, now)),
            )
            .await
            .unwrap();
        let stored = store
            .read_recent(id.clone(), Timeframe::H1, 2000)
            .await
            .unwrap();
        let plan = plan_refresh(
            stored.last().map(|c| c.time),
            now_ms(),
            Timeframe::H1,
            HISTORY_PAGE,
            false,
        );
        println!("stored {} bars, plan {plan:?}", stored.len());
        let Refresh::Since(from) = plan else {
            panic!("expected a gap fetch")
        };
        let gap = c.fetch_since(&eur, Timeframe::H1, from).await.expect("gap");
        let after = c.allowance().unwrap().remaining;
        println!(
            "gap fetch returned {} bars, allowance {before} -> {after} (used {})",
            gap.len(),
            before - after
        );
        let _ = std::fs::remove_dir_all(&dir);
        assert!(gap.len() <= 2, "only the current bar(s) should be fetched");
        assert!(before - after <= 2);
    }
}
