//! Market data providers. Each provider turns one exchange's API into the common
//! model in `crate::market::model` and reports it as `FeedEvent`s.
//! To add an exchange, add a module here that sends the same events.

pub mod binance;
pub mod binance_book;
pub mod binance_depth;
pub mod binance_footprint;
pub mod capital;
pub mod ig;
pub mod trading;

use crate::market::model::{FeedStatus, SymbolId, Ticker, Trade};

#[derive(Debug, Clone)]
pub enum FeedEvent {
    Trade(SymbolId, Trade),
    Ticker(SymbolId, Ticker),
    Status(FeedStatus),
    /// Live account balance numbers (IG account stream).
    Account(ig::AccountLive),
    /// A deal confirmation / position / order change on the account (IG trade stream).
    AccountTrade(ig::TradeEvent),
}
