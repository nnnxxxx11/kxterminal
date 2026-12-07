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

use std::sync::OnceLock;
use std::time::Duration;

use tokio::sync::Notify;

use crate::market::model::{Exchange, FeedStatus, SymbolId, Ticker, Trade};

fn retry_signal(exchange: Exchange) -> &'static Notify {
    static SIGNALS: OnceLock<[Notify; 3]> = OnceLock::new();
    let s = SIGNALS.get_or_init(|| [Notify::new(), Notify::new(), Notify::new()]);
    &s[match exchange {
        Exchange::Binance => 0,
        Exchange::Ig => 1,
        Exchange::Capital => 2,
    }]
}

/// Wait out a reconnect backoff, or return early when the user asks to retry now.
/// Returns true when woken early.
pub async fn backoff_sleep(exchange: Exchange, d: Duration) -> bool {
    tokio::select! {
        _ = tokio::time::sleep(d) => false,
        _ = retry_signal(exchange).notified() => true,
    }
}

/// Wake a feed that is waiting to reconnect. Does nothing when the feed is not waiting
/// (no permit is stored, so a later backoff is not skipped).
pub fn retry_now(exchange: Exchange) {
    retry_signal(exchange).notify_waiters();
}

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
