use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use serde::Serialize;

use super::candles::CandleSeries;
use super::model::{Candle, Exchange, FeedStatus, Instrument, SymbolId, Ticker, Timeframe, Trade};

/// A changed candle to push to the UI.
#[derive(Clone, Debug, Serialize)]
pub struct CandleUpdate {
    pub exchange: Exchange,
    pub symbol: String,
    pub timeframe: Timeframe,
    pub candle: Candle,
}

type SeriesKey = (SymbolId, Timeframe);

/// In-memory market state shared by providers and Tauri commands.
///
/// Locks are held only for short, synchronous sections (never across `.await`).
#[derive(Default)]
pub struct Engine {
    series: Mutex<HashMap<SeriesKey, CandleSeries>>,
    /// Series touched since the last `take_dirty`, so the UI gets batched updates.
    dirty: Mutex<HashSet<SeriesKey>>,
    tickers: Mutex<HashMap<SymbolId, Ticker>>,
    status: Mutex<HashMap<Exchange, FeedStatus>>,
    instruments: Mutex<Vec<Instrument>>,
}

impl Engine {
    /// Fold a live trade into every loaded series for that symbol.
    /// Series are only built for symbol/timeframe pairs that were requested
    /// (see `load_history`), so idle timeframes cost nothing.
    pub fn on_trade(&self, symbol: &SymbolId, trade: &Trade) {
        let mut series = self.series.lock().unwrap();
        let mut dirty = self.dirty.lock().unwrap();
        for (key, s) in series.iter_mut().filter(|((sym, _), _)| sym == symbol) {
            s.apply_trade(trade);
            dirty.insert(key.clone());
        }
    }

    pub fn on_ticker(&self, symbol: SymbolId, ticker: Ticker) {
        self.tickers.lock().unwrap().insert(symbol, ticker);
    }

    pub fn set_instruments(&self, list: Vec<Instrument>) {
        *self.instruments.lock().unwrap() = list;
    }

    pub fn instruments(&self) -> Vec<Instrument> {
        self.instruments.lock().unwrap().clone()
    }

    /// Record the provider symbol for a watchlist label. Returns true if something changed.
    pub fn resolve_instrument(&self, exchange: Exchange, label: &str, symbol: &str) -> bool {
        let mut list = self.instruments.lock().unwrap();
        let mut changed = false;
        for i in list
            .iter_mut()
            .filter(|i| i.exchange == exchange && i.label == label)
        {
            changed |= i.symbol.as_deref() != Some(symbol);
            i.symbol = Some(symbol.to_string());
        }
        changed
    }

    pub fn set_status(&self, status: FeedStatus) {
        self.status.lock().unwrap().insert(status.exchange, status);
    }

    pub fn statuses(&self) -> Vec<FeedStatus> {
        self.status.lock().unwrap().values().cloned().collect()
    }

    pub fn tickers(&self) -> Vec<Ticker> {
        self.tickers.lock().unwrap().values().cloned().collect()
    }

    /// Candles for a series if it is already loaded.
    pub fn candles(&self, symbol: &SymbolId, tf: Timeframe) -> Option<Vec<Candle>> {
        let series = self.series.lock().unwrap();
        series
            .get(&(symbol.clone(), tf))
            .map(|s| s.candles().to_vec())
    }

    /// Merge fetched history into a series (creating it, which also starts live
    /// updates for it) and return the full series.
    pub fn load_history(
        &self,
        symbol: &SymbolId,
        tf: Timeframe,
        history: Vec<Candle>,
    ) -> Vec<Candle> {
        let mut series = self.series.lock().unwrap();
        let s = series
            .entry((symbol.clone(), tf))
            .or_insert_with(|| CandleSeries::new(tf));
        s.merge_history(history);
        s.candles().to_vec()
    }

    /// Latest candle of every series that changed since the last call.
    pub fn take_dirty(&self) -> Vec<CandleUpdate> {
        let keys: Vec<SeriesKey> = self.dirty.lock().unwrap().drain().collect();
        if keys.is_empty() {
            return Vec::new();
        }
        let series = self.series.lock().unwrap();
        keys.into_iter()
            .filter_map(|(sym, tf)| {
                let candle = series.get(&(sym.clone(), tf))?.last()?.clone();
                Some(CandleUpdate {
                    exchange: sym.exchange,
                    symbol: sym.symbol,
                    timeframe: tf,
                    candle,
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trades_only_build_requested_series_and_mark_dirty() {
        let e = Engine::default();
        let btc = SymbolId::new(Exchange::Binance, "btcusdt");
        let t = Trade {
            price: 100.0,
            qty: 1.0,
            time: 1_767_225_600_000,
        };

        e.on_trade(&btc, &t);
        assert!(e.candles(&btc, Timeframe::M1).is_none());
        assert!(e.take_dirty().is_empty());

        e.load_history(&btc, Timeframe::M1, vec![]);
        e.on_trade(&btc, &t);
        let updates = e.take_dirty();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].symbol, "BTCUSDT");
        assert_eq!(updates[0].candle.close, 100.0);
        assert!(e.take_dirty().is_empty(), "dirty set is drained");
    }
}
