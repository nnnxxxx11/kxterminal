use serde::{Deserialize, Serialize};
use std::fmt;

/// Where a market's data comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Exchange {
    Binance,
    /// IG Group (forex, metals, oil CFDs). Symbols are IG "epics", e.g. `CS.D.EURUSD.CFD.IP`.
    Ig,
    /// Capital.com CFDs. Symbols are Capital.com epics, e.g. `EURUSD`, `GOLD`, `US500`.
    Capital,
}

/// A tradable instrument on a specific exchange, e.g. Binance `BTCUSDT`.
/// `symbol` is the exchange's own uppercase spelling.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SymbolId {
    pub exchange: Exchange,
    pub symbol: String,
}

impl SymbolId {
    pub fn new(exchange: Exchange, symbol: &str) -> Self {
        Self {
            exchange,
            symbol: symbol.to_ascii_uppercase(),
        }
    }
}

impl fmt::Display for SymbolId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}:{}", self.exchange, self.symbol)
    }
}

/// Candle duration. Serialized as the usual short form ("1m", "4h", "1d").
/// Month candles are not supported yet because months have no fixed length.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Timeframe {
    #[serde(rename = "1s")]
    S1,
    #[serde(rename = "1m")]
    M1,
    #[serde(rename = "3m")]
    M3,
    #[serde(rename = "5m")]
    M5,
    #[serde(rename = "15m")]
    M15,
    #[serde(rename = "30m")]
    M30,
    #[serde(rename = "1h")]
    H1,
    #[serde(rename = "2h")]
    H2,
    #[serde(rename = "4h")]
    H4,
    #[serde(rename = "6h")]
    H6,
    #[serde(rename = "12h")]
    H12,
    #[serde(rename = "1d")]
    D1,
    #[serde(rename = "1w")]
    W1,
}

impl Timeframe {
    pub const fn millis(self) -> i64 {
        const S: i64 = 1_000;
        const M: i64 = 60 * S;
        const H: i64 = 60 * M;
        const D: i64 = 24 * H;
        match self {
            Self::S1 => S,
            Self::M1 => M,
            Self::M3 => 3 * M,
            Self::M5 => 5 * M,
            Self::M15 => 15 * M,
            Self::M30 => 30 * M,
            Self::H1 => H,
            Self::H2 => 2 * H,
            Self::H4 => 4 * H,
            Self::H6 => 6 * H,
            Self::H12 => 12 * H,
            Self::D1 => D,
            Self::W1 => 7 * D,
        }
    }

    /// Start time (ms since epoch, UTC) of the candle that contains `ts`.
    pub fn bucket_start(self, ts: i64) -> i64 {
        match self {
            // Unix time 0 was a Thursday; weekly candles open on Monday 00:00 UTC
            // (the convention Binance and most charting tools use).
            Self::W1 => {
                const MONDAY_OFFSET: i64 = 4 * 24 * 60 * 60 * 1_000;
                ts - (ts - MONDAY_OFFSET).rem_euclid(self.millis())
            }
            _ => ts - ts.rem_euclid(self.millis()),
        }
    }
}

/// A single executed trade.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Trade {
    pub price: f64,
    pub qty: f64,
    /// Execution time, ms since epoch (UTC).
    pub time: i64,
}

/// OHLCV candle. `time` is the candle's open time in ms since epoch (UTC).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Candle {
    pub time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

/// Rolling 24h summary used by the watchlist.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticker {
    pub exchange: Exchange,
    pub symbol: String,
    pub last: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub change_pct: f64,
    /// Base-asset volume over 24h.
    pub volume: f64,
    /// Quote-asset volume over 24h (e.g. USDT traded).
    pub quote_volume: f64,
    pub time: i64,
}

/// Connection state of one provider, shown in the status bar.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum FeedState {
    Connecting,
    Live,
    Reconnecting {
        reason: String,
        retry_in_secs: u64,
    },
    /// Credentials missing; the user needs to fill in `.env`.
    NotConfigured {
        reason: String,
    },
    /// Stopped and will not retry by itself (e.g. rejected login, to avoid account lockout).
    Failed {
        reason: String,
    },
}

/// One watchlist entry. `symbol` is `None` until the provider has resolved it
/// (IG epics are looked up by search after login).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Instrument {
    pub group: String,
    pub label: String,
    pub exchange: Exchange,
    pub symbol: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FeedStatus {
    pub exchange: Exchange,
    #[serde(flatten)]
    pub state: FeedState,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bucket_start_rounds_down() {
        // 2026-01-01 00:00:00 UTC is a Thursday
        let t = 1_767_225_600_000;
        assert_eq!(Timeframe::M1.bucket_start(t + 59_999), t);
        assert_eq!(Timeframe::M1.bucket_start(t + 60_000), t + 60_000);
        assert_eq!(Timeframe::H4.bucket_start(t + 3 * 3_600_000), t);
    }

    #[test]
    fn weekly_candles_open_on_monday() {
        // Monday 2025-12-29 00:00 UTC
        let monday = 1_766_966_400_000;
        let thursday = 1_767_225_600_000;
        assert_eq!(Timeframe::W1.bucket_start(thursday), monday);
        assert_eq!(Timeframe::W1.bucket_start(monday), monday);
    }

    #[test]
    fn timeframe_serializes_short_form() {
        assert_eq!(serde_json::to_string(&Timeframe::H4).unwrap(), "\"4h\"");
        let tf: Timeframe = serde_json::from_str("\"15m\"").unwrap();
        assert_eq!(tf, Timeframe::M15);
    }
}
