use super::model::{Candle, Timeframe, Trade};

/// Upper bound on candles kept in memory per series. Older candles will move to
/// local storage once that exists (Milestone 1, storage item).
pub const MAX_CANDLES: usize = 50_000;

/// A time-ordered candle series for one symbol and timeframe, built from trades
/// and/or merged with history fetched from an exchange.
#[derive(Debug, Clone)]
pub struct CandleSeries {
    timeframe: Timeframe,
    candles: Vec<Candle>,
}

impl CandleSeries {
    pub fn new(timeframe: Timeframe) -> Self {
        Self {
            timeframe,
            candles: Vec::new(),
        }
    }

    pub fn candles(&self) -> &[Candle] {
        &self.candles
    }

    /// Fold one trade into the series. Returns the retained candle it landed in,
    /// or None when an older trade falls outside a full series' retention window.
    pub fn apply_trade(&mut self, trade: &Trade) -> Option<&Candle> {
        let start = self.timeframe.bucket_start(trade.time);
        let idx = match self.candles.last().map(|c| c.time) {
            Some(last) if last == start => self.candles.len() - 1,
            Some(last) if last > start => {
                // Late trade for an older candle: update it if we have it,
                // otherwise insert a new candle in the right place.
                match self.candles.binary_search_by_key(&start, |c| c.time) {
                    Ok(i) => i,
                    Err(i) => {
                        if i == 0 && self.candles.len() == MAX_CANDLES {
                            return None;
                        }
                        self.candles.insert(i, Self::open_with(start, trade));
                        let excess = self.candles.len().saturating_sub(MAX_CANDLES);
                        self.trim();
                        return Some(&self.candles[i - excess]);
                    }
                }
            }
            _ => {
                self.candles.push(Self::open_with(start, trade));
                self.trim();
                return self.candles.last();
            }
        };
        let is_newest = idx == self.candles.len() - 1;
        let c = &mut self.candles[idx];
        c.high = c.high.max(trade.price);
        c.low = c.low.min(trade.price);
        // Only the newest trade sets the close; a late trade must not overwrite it.
        if is_newest {
            c.close = trade.price;
        }
        c.volume += trade.qty;
        Some(&self.candles[idx])
    }

    /// Merge exchange history (sorted by time) into the series.
    ///
    /// History is authoritative for every candle except the newest one we built
    /// live: for that candle we keep the wider high/low, the larger volume and our
    /// live close, because live trades may be newer than the history snapshot.
    pub fn merge_history(&mut self, history: Vec<Candle>) {
        if history.is_empty() {
            return;
        }
        let live = std::mem::take(&mut self.candles);
        let live_newest = live.last().map(|c| c.time);
        let mut merged = Vec::with_capacity(history.len() + live.len());
        let (mut h, mut l) = (history.into_iter().peekable(), live.into_iter().peekable());
        loop {
            match (h.peek(), l.peek()) {
                (Some(hc), Some(lc)) if hc.time < lc.time => merged.push(h.next().unwrap()),
                (Some(hc), Some(lc)) if hc.time > lc.time => merged.push(l.next().unwrap()),
                (Some(_), Some(_)) => {
                    let mut hc = h.next().unwrap();
                    let lc = l.next().unwrap();
                    if Some(lc.time) == live_newest {
                        hc.high = hc.high.max(lc.high);
                        hc.low = hc.low.min(lc.low);
                        hc.close = lc.close;
                        hc.volume = hc.volume.max(lc.volume);
                    }
                    merged.push(hc);
                }
                (Some(_), None) => merged.push(h.next().unwrap()),
                (None, Some(_)) => merged.push(l.next().unwrap()),
                (None, None) => break,
            }
        }
        self.candles = merged;
        self.trim();
    }

    fn open_with(start: i64, t: &Trade) -> Candle {
        Candle {
            time: start,
            open: t.price,
            high: t.price,
            low: t.price,
            close: t.price,
            volume: t.qty,
        }
    }

    fn trim(&mut self) {
        if self.candles.len() > MAX_CANDLES {
            let excess = self.candles.len() - MAX_CANDLES;
            self.candles.drain(..excess);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_767_225_600_000; // a minute boundary

    fn trade(price: f64, qty: f64, time: i64) -> Trade {
        Trade { price, qty, time }
    }

    fn candle(time: i64, o: f64, h: f64, l: f64, c: f64, v: f64) -> Candle {
        Candle {
            time,
            open: o,
            high: h,
            low: l,
            close: c,
            volume: v,
        }
    }

    #[test]
    fn builds_ohlcv_from_trades() {
        let mut s = CandleSeries::new(Timeframe::M1);
        s.apply_trade(&trade(100.0, 1.0, T0 + 1_000));
        s.apply_trade(&trade(105.0, 2.0, T0 + 2_000));
        s.apply_trade(&trade(98.0, 0.5, T0 + 3_000));
        s.apply_trade(&trade(101.0, 1.5, T0 + 59_999));
        assert_eq!(s.candles(), &[candle(T0, 100.0, 105.0, 98.0, 101.0, 5.0)]);
    }

    #[test]
    fn starts_new_candle_at_boundary() {
        let mut s = CandleSeries::new(Timeframe::M1);
        s.apply_trade(&trade(100.0, 1.0, T0));
        s.apply_trade(&trade(110.0, 1.0, T0 + 60_000));
        assert_eq!(s.candles().len(), 2);
        assert_eq!(
            s.candles()[1],
            candle(T0 + 60_000, 110.0, 110.0, 110.0, 110.0, 1.0)
        );
    }

    #[test]
    fn late_trade_updates_older_candle_without_touching_close() {
        let mut s = CandleSeries::new(Timeframe::M1);
        s.apply_trade(&trade(100.0, 1.0, T0));
        s.apply_trade(&trade(100.0, 1.0, T0 + 60_000));
        s.apply_trade(&trade(120.0, 1.0, T0 + 30_000)); // late, belongs to first candle
        assert_eq!(s.candles()[0], candle(T0, 100.0, 120.0, 100.0, 100.0, 2.0));
        assert_eq!(s.candles()[1].volume, 1.0);
    }

    #[test]
    fn merge_history_keeps_live_tail() {
        let mut s = CandleSeries::new(Timeframe::M1);
        // live: we saw part of the current minute only
        s.apply_trade(&trade(103.0, 0.2, T0 + 120_000 + 10_000));
        s.apply_trade(&trade(99.0, 0.1, T0 + 120_000 + 20_000));
        s.merge_history(vec![
            candle(T0, 100.0, 101.0, 99.0, 100.5, 10.0),
            candle(T0 + 60_000, 100.5, 102.0, 100.0, 101.0, 8.0),
            candle(T0 + 120_000, 101.0, 102.5, 100.5, 102.0, 3.0), // snapshot of current minute
        ]);
        let c = s.candles();
        assert_eq!(c.len(), 3);
        assert_eq!(c[0], candle(T0, 100.0, 101.0, 99.0, 100.5, 10.0));
        // current minute: history open, widened high/low, live close, larger volume
        assert_eq!(c[2], candle(T0 + 120_000, 101.0, 103.0, 99.0, 99.0, 3.0));
    }

    #[test]
    fn merge_history_into_empty_series() {
        let mut s = CandleSeries::new(Timeframe::H1);
        let h = vec![candle(T0, 1.0, 2.0, 0.5, 1.5, 4.0)];
        s.merge_history(h.clone());
        assert_eq!(s.candles(), &h[..]);
    }

    #[test]
    fn trims_to_max_candles() {
        let mut s = CandleSeries::new(Timeframe::S1);
        for i in 0..(MAX_CANDLES as i64 + 10) {
            s.apply_trade(&trade(1.0, 1.0, T0 + i * 1_000));
        }
        assert_eq!(s.candles().len(), MAX_CANDLES);
        assert_eq!(s.candles()[0].time, T0 + 10_000);
    }

    #[test]
    fn late_insertions_respect_retention_and_return_the_retained_bar() {
        let mut s = CandleSeries::new(Timeframe::S1);
        s.merge_history(
            (0..MAX_CANDLES)
                .map(|i| candle(T0 + i as i64 * 2_000, 100.0, 100.0, 100.0, 100.0, 1.0))
                .collect(),
        );

        assert!(s.apply_trade(&trade(90.0, 1.0, T0 - 1_000)).is_none());
        let inserted = s.apply_trade(&trade(110.0, 1.0, T0 + 1_000)).unwrap();
        assert_eq!(inserted.time, T0 + 1_000);
        assert_eq!(inserted.open, 110.0);
        assert_eq!(s.candles().len(), MAX_CANDLES);
        assert_eq!(s.candles()[0].time, T0 + 1_000);
        assert!(s.apply_trade(&trade(90.0, 1.0, T0)).is_none());
        assert_eq!(s.candles().len(), MAX_CANDLES);
    }
}
