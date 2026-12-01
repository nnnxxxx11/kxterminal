//! Market data providers. Each provider turns one exchange's API into the common
//! model in `crate::market::model` and reports it as `FeedEvent`s.
//! To add an exchange, add a module here that sends the same events.

pub mod binance;
pub mod ig;

use crate::market::model::{FeedStatus, SymbolId, Ticker, Trade};

#[derive(Debug, Clone)]
pub enum FeedEvent {
    Trade(SymbolId, Trade),
    Ticker(SymbolId, Ticker),
    Status(FeedStatus),
    /// A watchlist label was matched to a provider symbol (IG epic lookup).
    Resolved {
        label: String,
        symbol: String,
    },
}
