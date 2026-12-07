//! Exchange-independent market data: the common model, candle building, and the engine
//! that holds live state. Providers (see `crate::providers`) feed into this; the UI only
//! ever sees these types, never exchange-specific payloads.

pub mod candles;
pub mod engine;
pub mod indicators;
pub mod model;
pub mod storage;
pub mod watchlist;

pub mod depth;
pub mod dol;

pub mod footprint;
