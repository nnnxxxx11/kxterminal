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

// ---- Extended set (mirrors src/chart/indicatorMath.ts) ---------------------------

fn rolling(v: &[f64], n: usize, max: bool) -> Series {
    let mut out = vec![None; v.len()];
    if n == 0 {
        return out;
    }
    for i in n.saturating_sub(1)..v.len() {
        let w = &v[i + 1 - n..=i];
        out[i] = Some(if max { w.iter().cloned().fold(f64::MIN, f64::max) } else { w.iter().cloned().fold(f64::MAX, f64::min) });
    }
    out
}

/// SMA over a series with gaps (restarts after a `None`).
fn sma_s(s: &Series, n: usize) -> Series {
    let mut out = vec![None; s.len()];
    let (mut sum, mut count) = (0.0, 0usize);
    for i in 0..s.len() {
        let Some(v) = s[i] else {
            (sum, count) = (0.0, 0);
            continue;
        };
        sum += v;
        count += 1;
        if count > n {
            sum -= s[i - n].unwrap_or(0.0);
        }
        if count >= n {
            out[i] = Some(sum / n as f64);
        }
    }
    out
}

/// RMA over a series with leading `None`s.
fn rma_s(s: &Series, n: usize) -> Series {
    let mut out = vec![None; s.len()];
    let Some(first) = s.iter().position(Option::is_some) else { return out };
    if n == 0 || s.len() - first < n {
        return out;
    }
    let mut prev = s[first..first + n].iter().map(|v| v.unwrap_or(0.0)).sum::<f64>() / n as f64;
    out[first + n - 1] = Some(prev);
    for i in first + n..s.len() {
        prev = (prev * (n as f64 - 1.0) + s[i].unwrap_or(0.0)) / n as f64;
        out[i] = Some(prev);
    }
    out
}

fn wma(v: &Series, n: usize) -> Series {
    let mut out = vec![None; v.len()];
    if n == 0 {
        return out;
    }
    let denom = (n * (n + 1)) as f64 / 2.0;
    for i in n - 1..v.len() {
        let mut sum = 0.0;
        let mut ok = true;
        for k in 0..n {
            match v[i - k] {
                Some(x) => sum += x * (n - k) as f64,
                None => {
                    ok = false;
                    break;
                }
            }
        }
        if ok {
            out[i] = Some(sum / denom);
        }
    }
    out
}

fn hma(closes: &[f64], n: usize) -> Series {
    let c: Series = closes.iter().map(|v| Some(*v)).collect();
    let half = wma(&c, (n / 2).max(1));
    let full = wma(&c, n);
    let diff: Series = half.iter().zip(&full).map(|(h, f)| Some(2.0 * (*h)? - (*f)?)).collect();
    wma(&diff, ((n as f64).sqrt().round() as usize).max(1))
}

fn true_range(c: &[Candle]) -> Vec<f64> {
    c.iter()
        .enumerate()
        .map(|(i, x)| {
            if i == 0 {
                x.high - x.low
            } else {
                let pc = c[i - 1].close;
                (x.high - x.low).max((x.high - pc).abs()).max((x.low - pc).abs())
            }
        })
        .collect()
}

fn hl(c: &[Candle]) -> (Vec<f64>, Vec<f64>) {
    (c.iter().map(|x| x.high).collect(), c.iter().map(|x| x.low).collect())
}

fn stochastic(c: &[Candle], k_len: usize, smooth: usize, d_len: usize) -> (Series, Series) {
    let (h, l) = hl(c);
    let (hh, ll) = (rolling(&h, k_len, true), rolling(&l, k_len, false));
    let raw: Series = c
        .iter()
        .enumerate()
        .map(|(i, x)| {
            let (hi, lo) = (hh[i]?, ll[i]?);
            Some(if hi == lo { 50.0 } else { 100.0 * (x.close - lo) / (hi - lo) })
        })
        .collect();
    let k = sma_s(&raw, smooth);
    let d = sma_s(&k, d_len);
    (k, d)
}

fn stoch_rsi(r: &Series, len: usize, ks: usize, ds: usize) -> (Series, Series) {
    let mut raw = vec![None; r.len()];
    for i in len.saturating_sub(1)..r.len() {
        let w: Option<Vec<f64>> = r[i + 1 - len..=i].iter().cloned().collect();
        let Some(w) = w else { continue };
        let hi = w.iter().cloned().fold(f64::MIN, f64::max);
        let lo = w.iter().cloned().fold(f64::MAX, f64::min);
        raw[i] = Some(if hi == lo { 50.0 } else { 100.0 * (r[i].unwrap_or(0.0) - lo) / (hi - lo) });
    }
    let k = sma_s(&raw, ks);
    let d = sma_s(&k, ds);
    (k, d)
}

fn cci(c: &[Candle], n: usize) -> Series {
    let tp: Vec<f64> = c.iter().map(|x| (x.high + x.low + x.close) / 3.0).collect();
    let mut out = vec![None; c.len()];
    for i in n.saturating_sub(1)..c.len() {
        let w = &tp[i + 1 - n..=i];
        let mean = w.iter().sum::<f64>() / n as f64;
        let dev = w.iter().map(|v| (v - mean).abs()).sum::<f64>() / n as f64;
        out[i] = Some(if dev == 0.0 { 0.0 } else { (tp[i] - mean) / (0.015 * dev) });
    }
    out
}

fn adx(c: &[Candle], di: usize, adx_len: usize) -> (Series, Series, Series) {
    let n = c.len();
    let (mut tr, mut pdm, mut mdm) = (vec![None; n], vec![None; n], vec![None; n]);
    for i in 1..n {
        let up = c[i].high - c[i - 1].high;
        let down = c[i - 1].low - c[i].low;
        pdm[i] = Some(if up > down && up > 0.0 { up } else { 0.0 });
        mdm[i] = Some(if down > up && down > 0.0 { down } else { 0.0 });
        let pc = c[i - 1].close;
        tr[i] = Some((c[i].high - c[i].low).max((c[i].high - pc).abs()).max((c[i].low - pc).abs()));
    }
    let (atr, sp, sm) = (rma_s(&tr, di), rma_s(&pdm, di), rma_s(&mdm, di));
    let di_of = |s: &Series| -> Series {
        atr.iter().zip(s).map(|(a, x)| { let (a, x) = ((*a)?, (*x)?); Some(if a == 0.0 { 0.0 } else { 100.0 * x / a }) }).collect()
    };
    let (plus, minus) = (di_of(&sp), di_of(&sm));
    let dx: Series = plus
        .iter()
        .zip(&minus)
        .map(|(p, m)| {
            let (p, m) = ((*p)?, (*m)?);
            Some(if p + m == 0.0 { 0.0 } else { 100.0 * (p - m).abs() / (p + m) })
        })
        .collect();
    (rma_s(&dx, adx_len), plus, minus)
}

fn ichimoku(c: &[Candle], conv: usize, base: usize, span_b: usize, disp: usize, out: &str) -> Series {
    let n = c.len();
    let (h, l) = hl(c);
    let mid = |len: usize| -> Series {
        let (hh, ll) = (rolling(&h, len, true), rolling(&l, len, false));
        hh.iter().zip(&ll).map(|(a, b)| Some(((*a)? + (*b)?) / 2.0)).collect()
    };
    let shift = disp.saturating_sub(1);
    let mut res = vec![None; n + shift];
    match out {
        "tenkan" => res[..n].copy_from_slice(&mid(conv)),
        "kijun" => res[..n].copy_from_slice(&mid(base)),
        "spanA" => {
            let (t, k) = (mid(conv), mid(base));
            for i in 0..n {
                res[i + shift] = t[i].zip(k[i]).map(|(a, b)| (a + b) / 2.0);
            }
        }
        "spanB" => {
            let b = mid(span_b);
            res[shift..shift + n].copy_from_slice(&b);
        }
        "lagging" => {
            for i in shift..n {
                res[i - shift] = Some(c[i].close);
            }
        }
        _ => return vec![],
    }
    res
}

fn supertrend(c: &[Candle], atr_len: usize, factor: f64, up_side: bool) -> Series {
    let n = c.len();
    let tr: Series = true_range(c).into_iter().map(Some).collect();
    let atr = rma_s(&tr, atr_len);
    let mut out = vec![None; n];
    let (mut upper, mut lower, mut prev_st) = (f64::NAN, f64::NAN, f64::NAN);
    for i in 0..n {
        let Some(a) = atr[i] else { continue };
        let hl2 = (c[i].high + c[i].low) / 2.0;
        let (mut u, mut l) = (hl2 + factor * a, hl2 - factor * a);
        let prev_close = if i > 0 { c[i - 1].close } else { c[i].close };
        if !(lower.is_nan() || l > lower || prev_close < lower) {
            l = lower;
        }
        if !(upper.is_nan() || u < upper || prev_close > upper) {
            u = upper;
        }
        let dir = if prev_st.is_nan() {
            1
        } else if prev_st == upper {
            if c[i].close > u { -1 } else { 1 }
        } else if c[i].close < l {
            1
        } else {
            -1
        };
        let st = if dir == -1 { l } else { u };
        if (dir == -1) == up_side {
            out[i] = Some(st);
        }
        (upper, lower, prev_st) = (u, l, st);
    }
    out
}

fn psar(c: &[Candle], start: f64, inc: f64, max: f64) -> Series {
    let n = c.len();
    let mut out = vec![None; n];
    if n < 2 {
        return out;
    }
    let mut long = c[1].close >= c[0].close;
    let mut af = start;
    let mut ep = if long { c[0].high.max(c[1].high) } else { c[0].low.min(c[1].low) };
    let mut sar = if long { c[0].low.min(c[1].low) } else { c[0].high.max(c[1].high) };
    out[1] = Some(sar);
    for i in 2..n {
        sar += af * (ep - sar);
        if long {
            sar = sar.min(c[i - 1].low).min(c[i - 2].low);
            if c[i].low < sar {
                (long, sar, ep, af) = (false, ep, c[i].low, start);
            } else if c[i].high > ep {
                ep = c[i].high;
                af = (af + inc).min(max);
            }
        } else {
            sar = sar.max(c[i - 1].high).max(c[i - 2].high);
            if c[i].high > sar {
                (long, sar, ep, af) = (true, ep, c[i].high, start);
            } else if c[i].low < ep {
                ep = c[i].low;
                af = (af + inc).min(max);
            }
        }
        out[i] = Some(sar);
    }
    out
}

fn obv(c: &[Candle]) -> Series {
    let mut v = 0.0;
    c.iter()
        .enumerate()
        .map(|(i, x)| {
            if i > 0 {
                let pc = c[i - 1].close;
                v += if x.close > pc { x.volume } else if x.close < pc { -x.volume } else { 0.0 };
            }
            Some(v)
        })
        .collect()
}

fn mfi(c: &[Candle], n: usize) -> Series {
    let tp: Vec<f64> = c.iter().map(|x| (x.high + x.low + x.close) / 3.0).collect();
    let mut out = vec![None; c.len()];
    for (i, slot) in out.iter_mut().enumerate().skip(n) {
        let (mut pos, mut neg) = (0.0, 0.0);
        for j in i + 1 - n..=i {
            let flow = tp[j] * c[j].volume;
            if tp[j] > tp[j - 1] {
                pos += flow;
            } else if tp[j] < tp[j - 1] {
                neg += flow;
            }
        }
        *slot = Some(if neg == 0.0 { if pos == 0.0 { 50.0 } else { 100.0 } } else { 100.0 - 100.0 / (1.0 + pos / neg) });
    }
    out
}

fn pivots(c: &[Candle], out: &str) -> Series {
    const DAY: i64 = 86_400_000;
    let step = c.windows(2).take(49).map(|w| w[1].time - w[0].time).min().unwrap_or(i64::MAX);
    let period = |t: i64| -> i64 {
        if step < DAY {
            t.div_euclid(DAY)
        } else if step < 7 * DAY {
            (t.div_euclid(DAY) + 3).div_euclid(7)
        } else {
            // UTC month index (days → civil date, Howard Hinnant's algorithm).
            let z = t.div_euclid(DAY) + 719_468;
            let era = z.div_euclid(146_097);
            let doe = z - era * 146_097;
            let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
            let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
            let mp = (5 * doy + 2) / 153;
            let m = if mp < 10 { mp + 3 } else { mp - 9 };
            let y = yoe + era * 400 + i64::from(m <= 2);
            y * 12 + m - 1
        }
    };
    let mut res = vec![None; c.len()];
    let (mut cur, mut h, mut l, mut close) = (None::<i64>, f64::MIN, f64::MAX, f64::NAN);
    let mut level: Option<f64> = None;
    for (i, x) in c.iter().enumerate() {
        let k = period(x.time);
        if cur != Some(k) {
            if cur.is_some() {
                let p = (h + l + close) / 3.0;
                level = Some(match out {
                    "p" => p,
                    "r1" => 2.0 * p - l,
                    "s1" => 2.0 * p - h,
                    "r2" => p + (h - l),
                    "s2" => p - (h - l),
                    "r3" => h + 2.0 * (p - l),
                    "s3" => l - 2.0 * (h - p),
                    _ => return vec![],
                });
            }
            (cur, h, l) = (Some(k), f64::MIN, f64::MAX);
        }
        h = h.max(x.high);
        l = l.min(x.low);
        close = x.close;
        res[i] = level;
    }
    if !["p", "r1", "s1", "r2", "s2", "r3", "s3"].contains(&out) {
        return vec![];
    }
    res
}

/// One output of an indicator (`kind` and `params` as in the UI's IndicatorConfig).
pub fn output(kind: &str, params: &HashMap<String, f64>, out: &str, candles: &[Candle]) -> Option<Series> {
    let closes: Vec<f64> = candles.iter().map(|c| c.close).collect();
    let p = |k: &str, d: f64| params.get(k).copied().filter(|v| v.is_finite()).unwrap_or(d).round().max(1.0) as usize;
    let f = |k: &str, d: f64| params.get(k).copied().filter(|v| v.is_finite()).unwrap_or(d);
    let some = |s: Series| if s.is_empty() && !candles.is_empty() { None } else { Some(s) };
    match (kind, out) {
        ("wma", "value") => Some(wma(&closes.iter().map(|v| Some(*v)).collect::<Vec<_>>(), p("length", 20.0))),
        ("hma", "value") => Some(hma(&closes, p("length", 9.0))),
        ("ichimoku", "tenkan" | "kijun" | "spanA" | "spanB" | "lagging") => {
            some(ichimoku(candles, p("conv", 9.0), p("base", 26.0), p("spanB", 52.0), p("disp", 26.0), out))
        }
        ("supertrend", "up" | "down") => Some(supertrend(candles, p("atr", 10.0), f("factor", 3.0), out == "up")),
        ("psar", "value") => Some(psar(candles, f("start", 0.02), f("inc", 0.02), f("max", 0.2))),
        ("pivots", "p" | "r1" | "s1" | "r2" | "s2" | "r3" | "s3") => Some(pivots(candles, out)),
        ("keltner", "basis" | "upper" | "lower") => {
            let basis = ema(&closes, p("length", 20.0));
            if out == "basis" {
                return Some(basis);
            }
            let a = atr(candles, p("atr", 10.0));
            let m = f("mult", 2.0) * if out == "upper" { 1.0 } else { -1.0 };
            Some(basis.iter().zip(&a).map(|(b, a)| Some((*b)? + m * (*a)?)).collect())
        }
        ("donchian", "basis" | "upper" | "lower") => {
            let n = p("length", 20.0);
            let (h, l) = hl(candles);
            let (hh, ll) = (rolling(&h, n, true), rolling(&l, n, false));
            Some(match out {
                "upper" => hh,
                "lower" => ll,
                _ => hh.iter().zip(&ll).map(|(a, b)| Some(((*a)? + (*b)?) / 2.0)).collect(),
            })
        }
        ("stoch", "k" | "d") => {
            let (k, d) = stochastic(candles, p("k", 14.0), p("smooth", 1.0), p("d", 3.0));
            Some(if out == "k" { k } else { d })
        }
        ("stochrsi", "k" | "d") => {
            let r = rsi(&closes, p("rsi", 14.0));
            let (k, d) = stoch_rsi(&r, p("stoch", 14.0), p("k", 3.0), p("d", 3.0));
            Some(if out == "k" { k } else { d })
        }
        ("cci", "value") => Some(cci(candles, p("length", 20.0))),
        ("adx", "adx" | "plus" | "minus") => {
            let (a, pl, mi) = adx(candles, p("di", 14.0), p("adx", 14.0));
            Some(match out {
                "adx" => a,
                "plus" => pl,
                _ => mi,
            })
        }
        ("willr", "value") => {
            let n = p("length", 14.0);
            let (h, l) = hl(candles);
            let (hh, ll) = (rolling(&h, n, true), rolling(&l, n, false));
            Some(
                candles
                    .iter()
                    .enumerate()
                    .map(|(i, x)| {
                        let (hi, lo) = (hh[i]?, ll[i]?);
                        Some(if hi == lo { -50.0 } else { -100.0 * (hi - x.close) / (hi - lo) })
                    })
                    .collect(),
            )
        }
        ("roc", "value") => {
            let n = p("length", 9.0);
            Some(
                closes
                    .iter()
                    .enumerate()
                    .map(|(i, v)| if i < n || closes[i - n] == 0.0 { None } else { Some(100.0 * (v - closes[i - n]) / closes[i - n]) })
                    .collect(),
            )
        }
        ("mfi", "value") => Some(mfi(candles, p("length", 14.0))),
        ("obv", "value") => Some(obv(candles)),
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

    /// The same series as `WAVE` in src/chart/indicatorMath.test.ts.
    fn wave() -> Vec<Candle> {
        (0..120)
            .map(|i| {
                let f = i as f64;
                let c = 100.0 + (f / 6.0).sin() * 8.0 + f * 0.05;
                Candle {
                    time: i as i64 * 3_600_000,
                    open: c - (f / 3.0).cos(),
                    high: c + 1.5 + (i % 3) as f64 * 0.2,
                    low: c - 1.2 - (i % 4) as f64 * 0.1,
                    close: c,
                    volume: 100.0 + (i % 7) as f64 * 10.0,
                }
            })
            .collect()
    }

    /// Last-bar values computed by the UI's indicators.ts / indicatorMath.ts with default settings.
    /// Alerts must see the same numbers the chart draws.
    #[test]
    fn matches_the_ui_for_every_indicator() {
        let expected: &[(&str, &str, Option<f64>)] = &[
            ("sma", "value", Some(102.77579031847122_f64)),
            ("ema", "value", Some(105.62228411364511_f64)),
            ("wma", "value", Some(105.54726468481115_f64)),
            ("hma", "value", Some(113.00334997600164_f64)),
            ("vwap", "value", Some(102.6072789258435_f64)),
            ("ichimoku", "tenkan", Some(107.91045970178624_f64)),
            ("ichimoku", "kijun", Some(105.10548552326321_f64)),
            ("ichimoku", "lagging", None),
            ("ichimoku", "spanA", Some(106.71744935726689_f64)),
            ("ichimoku", "spanB", Some(103.97332315174359_f64)),
            ("supertrend", "up", Some(103.53043842433345_f64)),
            ("supertrend", "down", None),
            ("psar", "value", Some(108.2200121567225_f64)),
            ("pivots", "r3", Some(128.43416756995435_f64)),
            ("pivots", "r2", Some(121.2403677629236_f64)),
            ("pivots", "r1", Some(112.49501627005806_f64)),
            ("pivots", "p", Some(105.30121646302729_f64)),
            ("pivots", "s1", Some(96.55586497016175_f64)),
            ("pivots", "s2", Some(89.36206516313098_f64)),
            ("pivots", "s3", Some(80.61671367026544_f64)),
            ("bb", "basis", Some(102.77579031847122_f64)),
            ("bb", "upper", Some(113.39816419205366_f64)),
            ("bb", "lower", Some(92.15341644488879_f64)),
            ("rsi", "value", Some(79.79532776611143_f64)),
            ("macd", "hist", Some(1.4787248237813726_f64)),
            ("macd", "macd", Some(2.160173964230438_f64)),
            ("macd", "signal", Some(0.6814491404490653_f64)),
            ("atr", "value", Some(3.083437944657564_f64)),
            ("keltner", "basis", Some(105.62228411364511_f64)),
            ("keltner", "upper", Some(111.80916806497571_f64)),
            ("keltner", "lower", Some(99.43540016231451_f64)),
            ("donchian", "basis", Some(105.10548552326321_f64)),
            ("donchian", "upper", Some(114.51076435132937_f64)),
            ("donchian", "lower", Some(95.70020669519707_f64)),
            ("stoch", "k", Some(89.4540449405256_f64)),
            ("stoch", "d", Some(90.11717559488936_f64)),
            ("stochrsi", "k", Some(100_f64)),
            ("stochrsi", "d", Some(99.99999999999996_f64)),
            ("cci", "value", Some(139.09449771256163_f64)),
            ("adx", "adx", Some(39.48101057132113_f64)),
            ("adx", "plus", Some(25.994459363615462_f64)),
            ("adx", "minus", Some(6.542317178572311_f64)),
            ("willr", "value", Some(-10.545955059474391_f64)),
            ("roc", "value", Some(10.890615727132595_f64)),
            ("mfi", "value", Some(100_f64)),
            ("obv", "value", Some(1130_f64)),
        ];
        let c = wave();
        let none = HashMap::new();
        for (kind, out, want) in expected {
            let s = output(kind, &none, out, &c).unwrap_or_else(|| panic!("{kind}.{out} missing"));
            let got = s.get(119).copied().flatten();
            match (got, want) {
                (Some(g), Some(w)) => assert!((g - w).abs() <= 1e-9 * w.abs().max(1.0), "{kind}.{out}: {g} vs {w}"),
                (None, None) => {}
                _ => panic!("{kind}.{out}: {got:?} vs {want:?}"),
            }
        }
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
