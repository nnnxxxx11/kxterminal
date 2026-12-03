//! A local full order book for one Binance spot symbol: REST snapshot (5000 levels) kept current
//! with the `@depth@100ms` diff stream, following Binance's documented synchronisation steps.
//! https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams
//! ("How to manage a local order book correctly"). Public, read-only data.
use crate::market::{
    depth::{DepthBand, DepthLevel},
    model::Exchange,
};
use serde::Deserialize;
use std::collections::BTreeMap;

/// Prices are kept as integer units of 1e-8 so map keys are exact.
const SCALE: f64 = 1e8;
/// Share of the price recorded on each side of the mid.
pub const BAND_FRACTION: f64 = 0.01;

#[derive(Debug, Deserialize, PartialEq)]
pub struct DiffUpdate {
    #[serde(rename = "U")]
    pub first: u64,
    #[serde(rename = "u")]
    pub last: u64,
    #[serde(rename = "b")]
    pub bids: Vec<[String; 2]>,
    #[serde(rename = "a")]
    pub asks: Vec<[String; 2]>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestBook {
    pub last_update_id: u64,
    pub bids: Vec<[String; 2]>,
    pub asks: Vec<[String; 2]>,
}

fn level(row: &[String; 2]) -> Result<(i64, f64), String> {
    let price = row[0].parse::<f64>().map_err(|e| e.to_string())?;
    let quantity = row[1].parse::<f64>().map_err(|e| e.to_string())?;
    if !price.is_finite() || price <= 0.0 || !quantity.is_finite() || quantity < 0.0 {
        return Err("invalid book level".into());
    }
    Ok(((price * SCALE).round() as i64, quantity))
}

/// What the caller has to do after feeding the book.
#[derive(Debug, PartialEq)]
pub enum Sync {
    /// Book is current.
    Ready,
    /// Not (or no longer) in sync: fetch a REST snapshot, then call `load`.
    NeedSnapshot,
}

#[derive(Default)]
pub struct LocalBook {
    bids: BTreeMap<i64, f64>,
    asks: BTreeMap<i64, f64>,
    last: Option<u64>,
    buffer: Vec<DiffUpdate>,
    /// Range the REST snapshot covered. Outside it the book only knows levels that changed since,
    /// so bands never extend past it.
    floor: i64,
    ceiling: i64,
}
impl LocalBook {
    pub fn synced(&self) -> bool {
        self.last.is_some()
    }
    fn apply(&mut self, update: &DiffUpdate) -> Result<(), String> {
        for (rows, side) in [
            (&update.bids, &mut self.bids),
            (&update.asks, &mut self.asks),
        ] {
            for row in rows {
                let (price, quantity) = level(row)?;
                if quantity == 0.0 {
                    side.remove(&price);
                } else {
                    side.insert(price, quantity);
                }
            }
        }
        self.last = Some(update.last);
        Ok(())
    }
    fn reset(&mut self) {
        self.bids.clear();
        self.asks.clear();
        self.last = None;
        self.buffer.clear();
    }
    /// Feed one stream event. Before sync, events are buffered until the snapshot arrives.
    pub fn push(&mut self, update: DiffUpdate) -> Result<Sync, String> {
        let Some(last) = self.last else {
            self.buffer.push(update);
            // Bounded: if the snapshot never comes, keep only the newest events.
            if self.buffer.len() > 2000 {
                self.buffer.drain(..1000);
            }
            return Ok(Sync::NeedSnapshot);
        };
        if update.last <= last {
            return Ok(Sync::Ready);
        }
        if update.first > last + 1 {
            // A gap: something was missed, so the book can no longer be trusted.
            self.reset();
            self.buffer.push(update);
            return Ok(Sync::NeedSnapshot);
        }
        self.apply(&update)?;
        Ok(Sync::Ready)
    }
    /// Apply a REST snapshot plus the buffered events that follow it.
    pub fn load(&mut self, snapshot: RestBook) -> Result<Sync, String> {
        let buffered = std::mem::take(&mut self.buffer);
        self.bids.clear();
        self.asks.clear();
        for row in &snapshot.bids {
            let (p, q) = level(row)?;
            if q > 0.0 {
                self.bids.insert(p, q);
            }
        }
        for row in &snapshot.asks {
            let (p, q) = level(row)?;
            if q > 0.0 {
                self.asks.insert(p, q);
            }
        }
        self.floor = self.bids.keys().next().copied().unwrap_or(0);
        self.ceiling = self.asks.keys().next_back().copied().unwrap_or(i64::MAX);
        let id = snapshot.last_update_id;
        let mut pending = buffered.into_iter().filter(|u| u.last > id).peekable();
        if let Some(first) = pending.peek()
            && first.first > id + 1
        {
            // Snapshot is older than the stream we hold: fetch a newer one.
            self.reset();
            self.buffer.extend(pending);
            return Ok(Sync::NeedSnapshot);
        }
        self.last = Some(id);
        for update in pending {
            self.apply(&update)?;
        }
        Ok(Sync::Ready)
    }
    pub fn best(&self) -> Option<(f64, f64)> {
        let bid = *self.bids.keys().next_back()?;
        let ask = *self.asks.keys().next()?;
        (bid < ask).then(|| (bid as f64 / SCALE, ask as f64 / SCALE))
    }
    /// Resting size within ±BAND_FRACTION of the mid, summed into `bucket`-wide price buckets.
    pub fn band(&self, symbol: &str, time: i64, bucket: f64) -> Option<DepthBand> {
        let (best_bid, best_ask) = self.best()?;
        if !self.synced() || bucket <= 0.0 {
            return None;
        }
        let mid = (best_bid + best_ask) / 2.0;
        let lo = ((mid * (1.0 - BAND_FRACTION) * SCALE) as i64).max(self.floor);
        let hi = ((mid * (1.0 + BAND_FRACTION) * SCALE) as i64).min(self.ceiling);
        let collect = |levels: &mut dyn Iterator<Item = (&i64, &f64)>| {
            let mut out: Vec<DepthLevel> = Vec::new();
            for (&price, &quantity) in levels {
                let edge = (price as f64 / SCALE / bucket).floor() * bucket;
                match out.last_mut() {
                    Some(last) if (last.price - edge).abs() < bucket * 1e-6 => {
                        last.quantity += quantity
                    }
                    _ => out.push(DepthLevel {
                        price: edge,
                        quantity,
                    }),
                }
            }
            out
        };
        Some(DepthBand {
            exchange: Exchange::Binance,
            symbol: symbol.to_string(),
            time,
            bucket,
            best_bid,
            best_ask,
            bids: collect(&mut self.bids.range(lo..).rev()),
            asks: collect(&mut self.asks.range(..=hi)),
        })
    }
}

/// Bucket size for a symbol at this price: about 0.005% of the price, rounded to 1/2/5×10ⁿ.
pub fn bucket_for(price: f64) -> f64 {
    let raw = price * 5e-5;
    let magnitude = 10f64.powf(raw.log10().floor());
    let n = raw / magnitude;
    magnitude
        * if n < 1.5 {
            1.0
        } else if n < 3.5 {
            2.0
        } else if n < 7.5 {
            5.0
        } else {
            10.0
        }
}

pub async fn fetch_snapshot(http: &reqwest::Client, symbol: &str) -> Result<RestBook, String> {
    let response = http
        .get("https://api.binance.com/api/v3/depth")
        .query(&[("symbol", symbol), ("limit", "5000")])
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "Binance depth snapshot: HTTP {}",
            response.status()
        ));
    }
    response.json().await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rows(levels: &[(&str, &str)]) -> Vec<[String; 2]> {
        levels
            .iter()
            .map(|(p, q)| [p.to_string(), q.to_string()])
            .collect()
    }
    fn diff(first: u64, last: u64, bids: &[(&str, &str)], asks: &[(&str, &str)]) -> DiffUpdate {
        DiffUpdate {
            first,
            last,
            bids: rows(bids),
            asks: rows(asks),
        }
    }
    fn snapshot(id: u64) -> RestBook {
        RestBook {
            last_update_id: id,
            bids: rows(&[("100.00", "1"), ("99.50", "2"), ("90.00", "3")]),
            asks: rows(&[("100.50", "1"), ("101.00", "4"), ("110.00", "5")]),
        }
    }
    #[test]
    fn syncs_from_snapshot_and_buffered_events_like_binance_documents() {
        let mut book = LocalBook::default();
        assert_eq!(
            book.push(diff(5, 8, &[("100.00", "9")], &[])).unwrap(),
            Sync::NeedSnapshot
        ); // dropped: u <= 10
        assert_eq!(
            book.push(diff(9, 12, &[("100.20", "1")], &[("100.50", "0")]))
                .unwrap(),
            Sync::NeedSnapshot
        );
        assert_eq!(book.load(snapshot(10)).unwrap(), Sync::Ready);
        assert_eq!(book.best(), Some((100.2, 101.0)));
        assert_eq!(book.bids[&10_000_000_000], 1.0); // the stale event was not applied
        // Old events are ignored, the next one applies, a gap forces a new snapshot.
        assert_eq!(
            book.push(diff(11, 12, &[("100.20", "7")], &[])).unwrap(),
            Sync::Ready
        );
        assert_eq!(book.bids[&10_020_000_000], 1.0);
        assert_eq!(
            book.push(diff(13, 14, &[("100.20", "0")], &[])).unwrap(),
            Sync::Ready
        );
        assert_eq!(book.best(), Some((100.0, 101.0)));
        assert_eq!(
            book.push(diff(20, 21, &[], &[])).unwrap(),
            Sync::NeedSnapshot
        );
        assert!(!book.synced());
    }
    #[test]
    fn stale_snapshot_asks_for_another() {
        let mut book = LocalBook::default();
        book.push(diff(50, 55, &[], &[])).unwrap();
        assert_eq!(book.load(snapshot(10)).unwrap(), Sync::NeedSnapshot);
        assert!(!book.synced());
        assert_eq!(book.load(snapshot(52)).unwrap(), Sync::Ready);
    }
    #[test]
    fn band_buckets_levels_around_mid_and_stays_inside_snapshot_range() {
        let mut book = LocalBook::default();
        book.load(snapshot(1)).unwrap();
        // A level that appears beyond the snapshot's deepest bid is not reported.
        book.push(diff(2, 2, &[("80.00", "100")], &[("100.60", "2")]))
            .unwrap();
        let band = book.band("BTCUSDT", 7, 1.0).unwrap();
        assert_eq!((band.best_bid, band.best_ask, band.time), (100.0, 100.5, 7));
        // ±1% of 100.25: bids 99.25.., asks ..101.25; buckets of 1.0.
        assert_eq!(
            band.bids,
            vec![
                DepthLevel {
                    price: 100.0,
                    quantity: 1.0
                },
                DepthLevel {
                    price: 99.0,
                    quantity: 2.0
                }
            ]
        );
        assert_eq!(
            band.asks,
            vec![
                DepthLevel {
                    price: 100.0,
                    quantity: 3.0
                },
                DepthLevel {
                    price: 101.0,
                    quantity: 4.0
                }
            ]
        );
        assert!(LocalBook::default().band("X", 0, 1.0).is_none());
    }
    #[test]
    fn bucket_sizes_are_round_numbers() {
        assert_eq!(bucket_for(100_000.0), 5.0);
        assert_eq!(bucket_for(4_000.0), 0.2);
        assert!((bucket_for(0.5) - 0.00002).abs() < 1e-12);
    }
}
