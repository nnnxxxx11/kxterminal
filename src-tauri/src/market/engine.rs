use std::collections::{BTreeSet, HashMap};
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
    /// Changed candle timestamps since the last `take_dirty`. Repeated trades in
    /// one candle coalesce; timestamps outside the retained series are discarded.
    dirty: Mutex<HashMap<SeriesKey, BTreeSet<i64>>>,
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
            let Some(changed) = s.apply_trade(trade) else {
                continue;
            };
            let times = dirty.entry(key.clone()).or_default();
            times.insert(changed.time);
            // A long pause between UI batches must not accumulate more pending
            // timestamps than the candles we still hold in memory.
            if let Some(first) = s.candles().first() {
                while times.first().is_some_and(|time| *time < first.time) {
                    times.pop_first();
                }
            }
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

    /// The newest `n` candles of a loaded series (cheap enough to call every second).
    pub fn tail(&self, symbol: &SymbolId, tf: Timeframe, n: usize) -> Option<Vec<Candle>> {
        let series = self.series.lock().unwrap();
        let c = series.get(&(symbol.clone(), tf))?.candles();
        Some(c[c.len().saturating_sub(n)..].to_vec())
    }

    /// Number of candles held for a series (0 when it is not loaded).
    pub fn candles_len(&self, symbol: &SymbolId, tf: Timeframe) -> usize {
        self.series.lock().unwrap().get(&(symbol.clone(), tf)).map_or(0, |s| s.candles().len())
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

    /// Every retained candle changed since the last call, oldest first within
    /// each series. This includes late corrections and newly inserted past bars.
    pub fn take_dirty(&self) -> Vec<CandleUpdate> {
        // Match on_trade's lock order so a batch snapshots its pending timestamps
        // and candle values together, without losing concurrent trade updates.
        let series = self.series.lock().unwrap();
        let dirty = std::mem::take(&mut *self.dirty.lock().unwrap());
        let mut updates = Vec::new();
        for ((sym, tf), times) in dirty {
            let Some(s) = series.get(&(sym.clone(), tf)) else {
                continue;
            };
            let candles = s.candles();
            for time in times {
                // History merges can trim pending candles before this batch.
                if let Ok(index) = candles.binary_search_by_key(&time, |c| c.time) {
                    updates.push(CandleUpdate {
                        exchange: sym.exchange,
                        symbol: sym.symbol.clone(),
                        timeframe: tf,
                        candle: candles[index].clone(),
                    });
                }
            }
        }
        updates
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::market::candles::MAX_CANDLES;

    const T0: i64 = 1_767_225_600_000;

    fn candle(time: i64) -> Candle {
        Candle {
            time,
            open: 100.0,
            high: 100.0,
            low: 100.0,
            close: 100.0,
            volume: 1.0,
        }
    }

    fn trade(time: i64, price: f64) -> Trade {
        Trade {
            time,
            price,
            qty: 1.0,
        }
    }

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

    #[test]
    fn late_correction_emits_the_changed_bar_instead_of_the_latest() {
        let e = Engine::default();
        let btc = SymbolId::new(Exchange::Binance, "BTCUSDT");
        e.load_history(&btc, Timeframe::M1, vec![candle(T0), candle(T0 + 60_000)]);

        e.on_trade(&btc, &trade(T0 + 30_000, 120.0));
        let updates = e.take_dirty();

        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].candle.time, T0);
        assert_eq!(updates[0].candle.high, 120.0);
        assert_eq!(updates[0].candle.close, 100.0);
        assert_eq!(updates[0].candle.volume, 2.0);
        assert!(e.take_dirty().is_empty());
    }

    #[test]
    fn batch_coalesces_corrections_and_orders_new_past_and_current_bars() {
        let e = Engine::default();
        let btc = SymbolId::new(Exchange::Binance, "BTCUSDT");
        e.load_history(&btc, Timeframe::M1, vec![candle(T0), candle(T0 + 120_000)]);

        e.on_trade(&btc, &trade(T0 + 125_000, 105.0));
        e.on_trade(&btc, &trade(T0 + 30_000, 120.0));
        e.on_trade(&btc, &trade(T0 + 75_000, 110.0)); // previously missing bar
        e.on_trade(&btc, &trade(T0 - 30_000, 90.0)); // older than the first bar
        e.on_trade(&btc, &trade(T0 + 40_000, 80.0));
        e.on_trade(&btc, &trade(T0 + 180_000, 106.0)); // new current bar
        let updates = e.take_dirty();

        assert_eq!(
            updates.iter().map(|u| u.candle.time).collect::<Vec<_>>(),
            [T0 - 60_000, T0, T0 + 60_000, T0 + 120_000, T0 + 180_000]
        );
        assert_eq!(updates[1].candle.high, 120.0);
        assert_eq!(updates[1].candle.low, 80.0);
        assert_eq!(updates[1].candle.volume, 3.0);
        assert_eq!(updates[2].candle.open, 110.0);
        assert_eq!(updates[3].candle.close, 105.0);
        assert!(e.take_dirty().is_empty());
    }

    #[test]
    fn a_delayed_batch_stays_bounded_to_retained_candles() {
        let e = Engine::default();
        let btc = SymbolId::new(Exchange::Binance, "BTCUSDT");
        e.load_history(&btc, Timeframe::S1, vec![]);
        for i in 0..MAX_CANDLES + 10 {
            e.on_trade(&btc, &trade(T0 + i as i64 * 1_000, 100.0));
        }
        // Old replays cannot regrow either the candle series or its pending batch.
        for i in 0..10 {
            e.on_trade(&btc, &trade(T0 + i * 1_000, 120.0));
        }
        assert_eq!(
            e.dirty
                .lock()
                .unwrap()
                .values()
                .map(BTreeSet::len)
                .sum::<usize>(),
            MAX_CANDLES
        );
        let updates = e.take_dirty();
        assert_eq!(updates.len(), MAX_CANDLES);
        assert_eq!(updates.first().unwrap().candle.time, T0 + 10_000);
        assert_eq!(
            updates.last().unwrap().candle.time,
            T0 + (MAX_CANDLES as i64 + 9) * 1_000
        );
        assert_eq!(e.candles(&btc, Timeframe::S1).unwrap().len(), MAX_CANDLES);
    }

    #[test]
    fn a_history_merge_can_evict_a_pending_correction_before_batching() {
        let e = Engine::default();
        let btc = SymbolId::new(Exchange::Binance, "BTCUSDT");
        e.load_history(&btc, Timeframe::S1, vec![candle(T0)]);
        e.on_trade(&btc, &trade(T0 + 500, 120.0));
        let history = (1..=MAX_CANDLES)
            .map(|i| candle(T0 + i as i64 * 1_000))
            .collect();
        e.load_history(&btc, Timeframe::S1, history);

        assert!(
            e.take_dirty().is_empty(),
            "evicted pending bars must not be sent"
        );
        e.on_trade(&btc, &trade(T0 + MAX_CANDLES as i64 * 1_000, 110.0));
        let updates = e.take_dirty();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].candle.close, 110.0);
    }
}
