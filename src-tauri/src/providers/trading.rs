//! Trading types shared by all brokers (IG, Capital.com): what the order ticket, account panel
//! and chart trade lines exchange with the backend. All prices are real prices.

use serde::{Deserialize, Serialize};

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
    /// Margin as a percentage of the position's value (e.g. 3.33), if the broker gives one.
    pub margin_pct: Option<f64>,
    /// Sizes must be a multiple of this (IG 0.01; Capital.com per market, e.g. EUR/USD 100 units).
    pub size_step: f64,
    /// Smallest guaranteed-stop distance in pips, where the broker offers guaranteed stops.
    pub min_guaranteed_stop_pips: Option<f64>,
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
    /// Guaranteed stop (Capital.com; some accounts require it). Needs a stop level.
    #[serde(default)]
    pub guaranteed_stop: bool,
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
