//! Indicator maths for alerts, matching `src/chart/indicators.ts` (same formulas and seeding,
//! so an alert sees the values the chart draws). Every series is aligned with the candles and
//! `None` where there is not enough history yet.

use super::model::Candle;
use std::collections::HashMap;

pub type Series = Vec<Option<f64>>;

pub fn sma(values: &[f64], n: usize) -> Series {
    let mut out = vec![None; values.len()];
    if n == 0 {
        return out;
    }
    let mut sum = 0.0;
    for i in 0..values.len() {
        sum += values[i];
        if i >= n {
            sum -= values[i - n];
        }
        if i + 1 >= n {
            out[i] = Some(sum / n as f64);
        }
    }
    out
}

/// EMA seeded with the SMA of the first n values (TradingView's convention).
pub fn ema(values: &[f64], n: usize) -> Series {
    let mut out = vec![None; values.len()];
    if n == 0 || values.len() < n {
        return out;
    }
    let k = 2.0 / (n as f64 + 1.0);
    let mut prev = values[..n].iter().sum::<f64>() / n as f64;
    out[n - 1] = Some(prev);
    for i in n..values.len() {
        prev = values[i] * k + prev * (1.0 - k);
        out[i] = Some(prev);
    }
    out
}

fn ema_of_series(s: &Series, n: usize) -> Series {
    let mut out = vec![None; s.len()];
    let Some(first) = s.iter().position(Option::is_some) else {
        return out;
    };
    let part: Vec<f64> = s[first..].iter().map(|v| v.unwrap_or(0.0)).collect();
    for (i, v) in ema(&part, n).into_iter().enumerate() {
        out[first + i] = v;
    }
    out
}

/// Wilder's smoothing (RMA), seeded with the SMA of the first n values.
fn rma(values: &[f64], n: usize) -> Series {
    let mut out = vec![None; values.len()];
    if n == 0 || values.len() < n {
        return out;
    }
    let mut prev = values[..n].iter().sum::<f64>() / n as f64;
    out[n - 1] = Some(prev);
    for i in n..values.len() {
        prev = (prev * (n as f64 - 1.0) + values[i]) / n as f64;
        out[i] = Some(prev);
    }
    out
}

pub fn rsi(closes: &[f64], n: usize) -> Series {
    let mut out = vec![None; closes.len()];
    if closes.len() <= n {
        return out;
    }
    let gains: Vec<f64> = closes.windows(2).map(|w| (w[1] - w[0]).max(0.0)).collect();
    let losses: Vec<f64> = closes.windows(2).map(|w| (w[0] - w[1]).max(0.0)).collect();
    let (g, l) = (rma(&gains, n), rma(&losses, n));
    for i in 0..gains.len() {
        if let (Some(ag), Some(al)) = (g[i], l[i]) {
            out[i + 1] = Some(if al == 0.0 {
                if ag == 0.0 { 50.0 } else { 100.0 }
            } else {
                100.0 - 100.0 / (1.0 + ag / al)
            });
        }
    }
    out
}

fn atr(c: &[Candle], n: usize) -> Series {
    let tr: Vec<f64> = c
        .iter()
        .enumerate()
        .map(|(i, x)| {
            if i == 0 {
                x.high - x.low
            } else {
                let pc = c[i - 1].close;
                (x.high - x.low).max((x.high - pc).abs()).max((x.low - pc).abs())
            }
        })
        .collect();
    rma(&tr, n)
}

fn vwap(c: &[Candle]) -> Series {
    let (mut day, mut pv, mut vol) = (i64::MIN, 0.0, 0.0);
    c.iter()
        .map(|x| {
            let d = x.time.div_euclid(86_400_000);
            if d != day {
                (day, pv, vol) = (d, 0.0, 0.0);
            }
            let tp = (x.high + x.low + x.close) / 3.0;
            pv += tp * x.volume;
            vol += x.volume;
            Some(if vol > 0.0 { pv / vol } else { tp })
        })
        .collect()
}

/// One output of an indicator (`kind` and `params` as in the UI's IndicatorConfig).
pub fn output(kind: &str, params: &HashMap<String, f64>, out: &str, candles: &[Candle]) -> Option<Series> {
    let closes: Vec<f64> = candles.iter().map(|c| c.close).collect();
    let p = |k: &str, d: f64| params.get(k).copied().filter(|v| v.is_finite()).unwrap_or(d).round().max(1.0) as usize;
    match (kind, out) {
        ("sma", "value") => Some(sma(&closes, p("length", 20.0))),
        ("ema", "value") => Some(ema(&closes, p("length", 20.0))),
        ("vwap", "value") => Some(vwap(candles)),
        ("rsi", "value") => Some(rsi(&closes, p("length", 14.0))),
        ("atr", "value") => Some(atr(candles, p("length", 14.0))),
        ("bb", "basis" | "upper" | "lower") => {
            let n = p("length", 20.0);
            let mult = params.get("mult").copied().filter(|v| v.is_finite()).unwrap_or(2.0);
            let basis = sma(&closes, n);
            if out == "basis" {
                return Some(basis);
            }
            let sign = if out == "upper" { 1.0 } else { -1.0 };
            Some(
                basis
                    .iter()
                    .enumerate()
                    .map(|(i, m)| {
                        let m = (*m)?;
                        let var = closes[i + 1 - n..=i].iter().map(|c| (c - m).powi(2)).sum::<f64>() / n as f64;
                        Some(m + sign * mult * var.sqrt())
                    })
                    .collect(),
            )
        }
        ("macd", "macd" | "signal" | "hist") => {
            let f = ema(&closes, p("fast", 12.0));
            let s = ema(&closes, p("slow", 26.0));
            let line: Series = f.iter().zip(&s).map(|(a, b)| Some((*a)? - (*b)?)).collect();
            if out == "macd" {
                return Some(line);
            }
            let sig = ema_of_series(&line, p("signal", 9.0));
            if out == "signal" {
                return Some(sig);
            }
            Some(line.iter().zip(&sig).map(|(a, b)| Some((*a)? - (*b)?)).collect())
        }
        _ => None,
    }
}

/// Bars of history an indicator needs before its values settle (EMA/RSI seeding).
pub fn warmup(params: &HashMap<String, f64>) -> usize {
    let longest = params.values().filter(|v| v.is_finite()).fold(0.0_f64, |a, b| a.max(*b)) as usize;
    (longest * 10).clamp(300, 5_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(v: &[f64]) -> Vec<Candle> {
        v.iter()
            .enumerate()
            .map(|(i, c)| Candle { time: i as i64 * 60_000, open: *c, high: *c + 1.0, low: *c - 1.0, close: *c, volume: 1.0 })
            .collect()
    }

    #[test]
    fn sma_and_ema_match_the_ui() {
        assert_eq!(sma(&[1.0, 2.0, 3.0, 4.0], 2), vec![None, Some(1.5), Some(2.5), Some(3.5)]);
        // Seed = SMA(1,2,3) = 2, then 4*0.5 + 2*0.5 = 3.
        assert_eq!(ema(&[1.0, 2.0, 3.0, 4.0], 3), vec![None, None, Some(2.0), Some(3.0)]);
    }

    #[test]
    fn rsi_extremes_and_output_lookup() {
        let up: Vec<f64> = (0..20).map(|i| i as f64).collect();
        assert_eq!(rsi(&up, 14)[19], Some(100.0));
        let flat = vec![5.0; 20];
        assert_eq!(rsi(&flat, 14)[19], Some(50.0));
        let params = HashMap::from([("length".to_string(), 14.0)]);
        assert_eq!(output("rsi", &params, "value", &close(&up)).unwrap()[19], Some(100.0));
        assert!(output("rsi", &params, "nope", &close(&up)).is_none());
    }

    #[test]
    fn macd_hist_is_line_minus_signal() {
        let v: Vec<f64> = (0..80).map(|i| (i as f64 / 5.0).sin() * 10.0 + 100.0).collect();
        let c = close(&v);
        let p = HashMap::new();
        let (l, s, h) = (
            output("macd", &p, "macd", &c).unwrap(),
            output("macd", &p, "signal", &c).unwrap(),
            output("macd", &p, "hist", &c).unwrap(),
        );
        assert!((h[79].unwrap() - (l[79].unwrap() - s[79].unwrap())).abs() < 1e-9);
        assert!(s[30].is_none() && s[33].is_some()); // slow 26 + signal 9 - 2
    }
}
