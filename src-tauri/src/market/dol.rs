//! Draw on Liquidity, for alerts. A line-by-line port of `src/chart/dol.ts` (the chart draws
//! from the TypeScript version); `dol_fixture.json` holds candles and the TypeScript results, and
//! the tests here check this port gives the same answers. Change both together. Low volume nodes
//! are chart-only and not ported.

use std::collections::HashMap;

use serde::Serialize;

use super::model::Candle;

const H: i64 = 3_600_000;
const D: i64 = 86_400_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Bias {
    Bull,
    Bear,
    Neutral,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Kind {
    #[serde(rename = "BSL")]
    Bsl,
    #[serde(rename = "SSL")]
    Ssl,
    #[serde(rename = "FVG")]
    Fvg,
    #[serde(rename = "PDH")]
    Pdh,
    #[serde(rename = "PDL")]
    Pdl,
    #[serde(rename = "OB")]
    Ob,
    #[serde(rename = "BRK")]
    Brk,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Kind::Bsl => "buy-side liquidity",
            Kind::Ssl => "sell-side liquidity",
            Kind::Fvg => "fair value gap",
            Kind::Pdh => "previous day high",
            Kind::Pdl => "previous day low",
            Kind::Ob => "order block",
            Kind::Brk => "breaker",
        }
    }
    fn is_zone(self) -> bool {
        matches!(self, Kind::Fvg | Kind::Ob | Kind::Brk)
    }
}

#[derive(Clone, Debug)]
pub struct Level {
    id: u32,
    pub kind: Kind,
    pub top: f64,
    pub bottom: f64,
    pub above: bool,
    pub born: usize,
    equal: u32,
    touches: u32,
    coil: f64,
    pub swept: Option<usize>,
    pub score: i64,
}

impl Level {
    /// The price it is drawn to: its near edge.
    pub fn edge(&self) -> f64 {
        if self.above { self.bottom } else { self.top }
    }
    fn reached(&self, high: f64, low: f64) -> bool {
        if self.kind.is_zone() {
            if self.above { high >= self.bottom } else { low <= self.top }
        } else if self.above {
            high > self.top
        } else {
            low < self.bottom
        }
    }
}

// Every field mirrors dol.ts; alerts use some, the parity test checks all.
#[allow(dead_code)]
#[derive(Clone, Debug)]
pub struct Ghost {
    pub level: Level,
    pub end: usize,
    pub swept: bool,
}

// Every field mirrors dol.ts; alerts use some, the parity test checks all.
#[allow(dead_code)]
#[derive(Clone, Debug)]
pub struct Zone {
    pub start: usize,
    pub flip: Option<usize>,
    pub top: f64,
    pub bottom: f64,
    pub bull: bool,
}

// Every field mirrors dol.ts; alerts use some, the parity test checks all.
#[allow(dead_code)]
#[derive(Clone, Debug, Default)]
pub struct DolResult {
    pub target: Option<Level>,
    pub pot: Option<f64>,
    pub swept_live: bool,
    pub candidates: Vec<Level>,
    pub ghosts: Vec<Ghost>,
    pub ifvgs: Vec<Zone>,
    pub blocks: Vec<Zone>,
    pub bias: Vec<(String, Bias)>,
    pub atr: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Options {
    pub mode: f64,
    pub strength: f64,
    pub max_atr: f64,
    pub half_life: f64,
    pub pool: f64,
    pub candidates: f64,
    pub horizon: f64,
    pub ifvg_closes: f64,
    pub ifvg_max: f64,
    pub ob_max: f64,
    pub ghosts: f64,
}

impl Default for Options {
    fn default() -> Self {
        Self { mode: 1.0, strength: 5.0, max_atr: 6.0, half_life: 120.0, pool: 40.0, candidates: 4.0, horizon: 50.0, ifvg_closes: 3.0, ifvg_max: 5.0, ob_max: 5.0, ghosts: 5.0 }
    }
}

impl Options {
    /// From the UI's indicator params (same keys as `DOL_DEFAULTS` in dol.ts).
    pub fn from_params(p: &HashMap<String, f64>) -> Self {
        let d = Self::default();
        let g = |k: &str, v: f64| p.get(k).copied().filter(|x| x.is_finite()).unwrap_or(v);
        Self {
            mode: g("mode", d.mode),
            strength: g("strength", d.strength),
            max_atr: g("maxAtr", d.max_atr),
            half_life: g("halfLife", d.half_life),
            pool: g("pool", d.pool),
            candidates: g("candidates", d.candidates),
            horizon: g("horizon", d.horizon),
            ifvg_closes: g("ifvgCloses", d.ifvg_closes),
            ifvg_max: g("ifvgMax", d.ifvg_max),
            ob_max: g("obMax", d.ob_max),
            ghosts: g("ghosts", d.ghosts),
        }
    }
}

fn modes(mode: f64) -> [(&'static str, i64); 3] {
    match mode.round().clamp(0.0, 2.0) as i64 {
        0 => [("4h", 4 * H), ("1h", H), ("5m", 5 * 60_000)],
        2 => [("1W", 7 * D), ("1D", D), ("4h", 4 * H)],
        _ => [("1D", D), ("4h", 4 * H), ("15m", 15 * 60_000)],
    }
}

pub fn atr_series(c: &[Candle], n: usize) -> Vec<f64> {
    let mut out = Vec::with_capacity(c.len());
    let mut a = 0.0;
    for i in 0..c.len() {
        let tr = if i == 0 {
            c[i].high - c[i].low
        } else {
            (c[i].high - c[i].low).max((c[i].high - c[i - 1].close).abs()).max((c[i].low - c[i - 1].close).abs())
        };
        a = if i < n { (a * i as f64 + tr) / (i as f64 + 1.0) } else { (a * (n as f64 - 1.0) + tr) / n as f64 };
        out.push(a);
    }
    out
}

pub fn resample(c: &[Candle], tf: i64) -> Vec<Candle> {
    let mut out: Vec<Candle> = Vec::new();
    let week_shift = 4 * D;
    for b in c {
        let t = if tf == 7 * D { (b.time - week_shift).div_euclid(tf) * tf + week_shift } else { b.time.div_euclid(tf) * tf };
        match out.last_mut() {
            Some(last) if last.time == t => {
                last.high = last.high.max(b.high);
                last.low = last.low.min(b.low);
                last.close = b.close;
                last.volume += b.volume;
            }
            _ => out.push(Candle { time: t, ..b.clone() }),
        }
    }
    out
}

pub fn structure_bias(c: &[Candle], strength: usize) -> Vec<Bias> {
    let mut out = Vec::with_capacity(c.len());
    let mut bias = Bias::Neutral;
    let (mut swing_high, mut swing_low): (Option<f64>, Option<f64>) = (None, None);
    for i in 0..c.len() {
        if i >= 2 * strength {
            let j = i - strength;
            let (mut hi, mut lo) = (true, true);
            for k in j - strength..=j + strength {
                if k == j {
                    continue;
                }
                if c[k].high >= c[j].high {
                    hi = false;
                }
                if c[k].low <= c[j].low {
                    lo = false;
                }
            }
            if hi {
                swing_high = Some(c[j].high);
            }
            if lo {
                swing_low = Some(c[j].low);
            }
        }
        if swing_high.is_some_and(|h| c[i].close > h) {
            bias = Bias::Bull;
            swing_high = None;
        } else if swing_low.is_some_and(|l| c[i].close < l) {
            bias = Bias::Bear;
            swing_low = None;
        }
        out.push(bias);
    }
    out
}

fn htf_bias_per_bar(c: &[Candle], tf: i64, chart_tf: i64) -> (Vec<Bias>, Bias) {
    if tf <= chart_tf {
        let b = structure_bias(c, 2);
        let mut per = vec![*b.first().unwrap_or(&Bias::Neutral)];
        per.extend_from_slice(&b[..b.len().saturating_sub(1)]);
        per.truncate(c.len());
        return (per, *b.last().unwrap_or(&Bias::Neutral));
    }
    let buckets = resample(c, tf);
    let states = structure_bias(&buckets, 2);
    let mut per = Vec::with_capacity(c.len());
    let mut k = 0;
    for bar in c {
        while k + 1 < buckets.len() && buckets[k + 1].time <= bar.time {
            k += 1;
        }
        per.push(if k > 0 { states[k - 1] } else { Bias::Neutral });
    }
    let now = if states.len() > 1 { states[states.len() - 2] } else { Bias::Neutral };
    (per, now)
}

fn phi(x: f64) -> f64 {
    let t = 1.0 / (1.0 + 0.3275911 * x.abs() / std::f64::consts::SQRT_2);
    let y = 1.0 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * (-(x * x) / 2.0).exp();
    if x >= 0.0 { (1.0 + y) / 2.0 } else { (1.0 - y) / 2.0 }
}

pub fn probability_of_touch(dist: f64, sigma: f64, bars: f64) -> f64 {
    if sigma.is_nan() || sigma <= 0.0 || bars <= 0.0 {
        return 0.0;
    }
    if dist <= 0.0 {
        return 0.95;
    }
    (2.0 * (1.0 - phi(dist / (sigma * bars.sqrt())))).min(0.95)
}

fn zone_dist(p: f64, top: f64, bottom: f64) -> f64 {
    if p > top {
        p - top
    } else if p < bottom {
        bottom - p
    } else {
        0.0
    }
}

/// Whether the live bar reached the target, and the probability of touch from its close.
pub fn live_target(target: &Level, live: &Candle, atr: f64, horizon: f64) -> (bool, f64) {
    (target.reached(live.high, live.low), probability_of_touch(zone_dist(live.close, target.top, target.bottom), atr, horizon))
}

struct Gap {
    start: usize,
    top: f64,
    bottom: f64,
    bull: bool,
    flip: Option<usize>,
    inside: u32,
    end: Option<usize>,
}

struct Block {
    start: usize,
    flip: Option<usize>,
    end: Option<usize>,
    top: f64,
    bottom: f64,
    bull: bool,
}

pub fn draw_on_liquidity(all: &[Candle], tf_ms: i64, o: &Options) -> DolResult {
    let Some((live, c)) = all.split_last() else { return DolResult::default() };
    let n = c.len();
    let s = o.strength.round().max(1.0) as usize;
    if n < 2 * s + 3 {
        return DolResult::default();
    }
    let atr = atr_series(c, 14);
    let tfs: Vec<(String, Vec<Bias>, Bias)> = modes(o.mode)
        .iter()
        .map(|&(label, ms)| {
            let (per, now) = htf_bias_per_bar(c, ms, tf_ms);
            (if ms < tf_ms { format!("{label} (chart)") } else { label.to_string() }, per, now)
        })
        .collect();
    let htf = &tfs[0].1;
    let pool_max = o.pool.max(0.0) as usize;

    let mut next_id = 1u32;
    let mut pool: Vec<Level> = Vec::new();
    let mut ghosts: Vec<Ghost> = Vec::new();
    let mut gaps: Vec<Gap> = Vec::new();
    let mut blocks: Vec<Block> = Vec::new();
    // Last confirmed swing high / low: (price, bar).
    let mut last_high: Option<(f64, usize)> = None;
    let mut last_low: Option<(f64, usize)> = None;
    let (mut day, mut day_open, mut day_high, mut day_low, mut pdh, mut pdl) = (i64::MIN, f64::NAN, f64::NEG_INFINITY, f64::INFINITY, f64::NAN, f64::NAN);
    let mut target: Option<Level> = None;

    let add = |pool: &mut Vec<Level>, next_id: &mut u32, kind: Kind, top: f64, bottom: f64, above: bool, born: usize, i: usize| {
        let (mut tight, mut seen) = (0u32, 0u32);
        for bar in &c[born.saturating_sub(20)..born] {
            if bar.high - bar.low < 0.7 * atr[i] {
                tight += 1;
            }
            seen += 1;
        }
        pool.push(Level { id: *next_id, kind, top, bottom, above, born, equal: 0, touches: 0, coil: if seen > 0 { tight as f64 / seen as f64 } else { 0.0 }, swept: None, score: 0 });
        *next_id += 1;
        if pool.len() > pool_max {
            let cut = pool.len() - pool_max;
            pool.drain(..cut);
        }
    };

    for i in 0..n {
        let b = &c[i];
        let a = if atr[i] != 0.0 { atr[i] } else { 1.0 };

        let d_idx = b.time.div_euclid(D);
        if d_idx != day {
            if day != i64::MIN {
                pdh = day_high;
                pdl = day_low;
                if b.open < pdh {
                    add(&mut pool, &mut next_id, Kind::Pdh, pdh, pdh, true, i, i);
                }
                if b.open > pdl {
                    add(&mut pool, &mut next_id, Kind::Pdl, pdl, pdl, false, i, i);
                }
            }
            day = d_idx;
            day_open = b.open;
            day_high = f64::NEG_INFINITY;
            day_low = f64::INFINITY;
        }
        day_high = day_high.max(b.high);
        day_low = day_low.min(b.low);

        for l in pool.iter_mut() {
            if l.swept.is_some() || l.born >= i {
                continue;
            }
            if l.reached(b.high, b.low) {
                l.swept = Some(i);
            } else if !l.kind.is_zone() && (if l.above { l.bottom - b.high } else { b.low - l.top }) <= 0.15 * a {
                l.touches += 1;
            }
        }

        if i >= 2 * s {
            let j = i - s;
            let (mut hi, mut lo) = (true, true);
            for k in j - s..=j + s {
                if k == j {
                    continue;
                }
                if c[k].high >= c[j].high {
                    hi = false;
                }
                if c[k].low <= c[j].low {
                    lo = false;
                }
            }
            if hi {
                last_high = Some((c[j].high, j));
            }
            if lo {
                last_low = Some((c[j].low, j));
            }
            if hi && !(j + 1..=i).any(|k| c[k].high > c[j].high) {
                if let Some(eq) = pool.iter_mut().find(|l| l.swept.is_none() && l.kind == Kind::Bsl && (l.top - c[j].high).abs() <= 0.1 * a) {
                    eq.equal += 1;
                    eq.top = eq.top.max(c[j].high);
                    eq.bottom = eq.bottom.min(c[j].high);
                } else {
                    add(&mut pool, &mut next_id, Kind::Bsl, c[j].high, c[j].high, true, j, i);
                }
            }
            if lo && !(j + 1..=i).any(|k| c[k].low < c[j].low) {
                if let Some(eq) = pool.iter_mut().find(|l| l.swept.is_none() && l.kind == Kind::Ssl && (l.bottom - c[j].low).abs() <= 0.1 * a) {
                    eq.equal += 1;
                    eq.top = eq.top.max(c[j].low);
                    eq.bottom = eq.bottom.min(c[j].low);
                } else {
                    add(&mut pool, &mut next_id, Kind::Ssl, c[j].low, c[j].low, false, j, i);
                }
            }
        }

        // Break of structure → order block.
        let back = |other: Option<(f64, usize)>| other.map_or(i as i64 - 30, |(_, idx)| idx as i64).max(i as i64 - 30).max(0);
        if last_high.is_some_and(|(h, _)| b.close > h) {
            let stop = back(last_low);
            let mut k = i as i64 - 1;
            while k >= stop {
                let ku = k as usize;
                if c[ku].close < c[ku].open {
                    blocks.push(Block { start: ku, flip: None, end: None, top: c[ku].high, bottom: c[ku].low, bull: true });
                    add(&mut pool, &mut next_id, Kind::Ob, c[ku].high, c[ku].low, false, ku, i);
                    break;
                }
                k -= 1;
            }
            last_high = None;
        } else if last_low.is_some_and(|(l, _)| b.close < l) {
            let stop = back(last_high);
            let mut k = i as i64 - 1;
            while k >= stop {
                let ku = k as usize;
                if c[ku].close > c[ku].open {
                    blocks.push(Block { start: ku, flip: None, end: None, top: c[ku].high, bottom: c[ku].low, bull: false });
                    add(&mut pool, &mut next_id, Kind::Ob, c[ku].high, c[ku].low, true, ku, i);
                    break;
                }
                k -= 1;
            }
            last_low = None;
        }
        let mut breakers = Vec::new();
        for ob in blocks.iter_mut() {
            if ob.end.is_some() || ob.start >= i {
                continue;
            }
            let through = if ob.bull { b.close < ob.bottom } else { b.close > ob.top };
            if !through {
                continue;
            }
            if ob.flip.is_none() {
                ob.flip = Some(i);
                ob.bull = !ob.bull;
                breakers.push((ob.top, ob.bottom, !ob.bull));
            } else {
                ob.end = Some(i);
            }
        }
        for (top, bottom, above) in breakers {
            add(&mut pool, &mut next_id, Kind::Brk, top, bottom, above, i, i);
        }

        if i >= 2 {
            let x = &c[i - 2];
            if b.low > x.high && b.low - x.high >= 0.15 * a {
                gaps.push(Gap { start: i - 1, top: b.low, bottom: x.high, bull: true, flip: None, inside: 0, end: None });
                add(&mut pool, &mut next_id, Kind::Fvg, b.low, x.high, false, i - 1, i);
            } else if b.high < x.low && x.low - b.high >= 0.15 * a {
                gaps.push(Gap { start: i - 1, top: x.low, bottom: b.high, bull: false, flip: None, inside: 0, end: None });
                add(&mut pool, &mut next_id, Kind::Fvg, x.low, b.high, true, i - 1, i);
            }
        }
        for g in gaps.iter_mut() {
            if g.end.is_some() || g.start + 1 >= i {
                continue;
            }
            match g.flip {
                None => {
                    if if g.bull { b.close < g.bottom } else { b.close > g.top } {
                        g.flip = Some(i);
                        g.bull = !g.bull;
                    }
                }
                Some(f) => {
                    if b.close <= g.top && b.close >= g.bottom && i > f {
                        g.inside += 1;
                        if g.inside as f64 >= o.ifvg_closes {
                            g.end = Some(i);
                        }
                    }
                }
            }
        }

        // Score.
        let bias_now = htf[i];
        for l in pool.iter_mut().filter(|l| l.swept.is_none()) {
            let d = zone_dist(b.close, l.top, l.bottom) / a;
            let proximity = if d > o.max_atr { 0.0 } else { 1.0 - d / o.max_atr };
            let freshness = 0.5f64.powf((i - l.born) as f64 / o.half_life.max(1.0));
            let near = |p: f64| p.is_finite() && zone_dist(p, l.top, l.bottom) <= 0.25 * a;
            let mut confluence: f64 = 0.0;
            if l.kind != Kind::Pdh && l.kind != Kind::Pdl && (near(pdh) || near(pdl)) {
                confluence += 0.3;
            }
            if near(day_open) {
                confluence += 0.15;
            }
            if near((pdh + pdl) / 2.0) {
                confluence += 0.15;
            }
            if (bias_now == Bias::Bull && l.above) || (bias_now == Bias::Bear && !l.above) {
                confluence += 0.4;
            }
            let confluence = confluence.min(1.0);
            let density = (0.4 * l.equal as f64 + 0.15 * l.touches as f64 + 0.5 * l.coil).min(1.0);
            l.score = if proximity > 0.0 { (100.0 * (0.35 * proximity + 0.25 * freshness + 0.2 * confluence + 0.2 * density)).round() as i64 } else { 0 };
        }
        let mut ranked: Vec<&Level> = pool.iter().filter(|l| l.swept.is_none() && l.score > 0).collect();
        ranked.sort_by_key(|l| std::cmp::Reverse(l.score));
        let mut best = ranked.first().map(|l| (*l).clone());
        // Hysteresis: keep the current target while it is live unless another beats it by 10 points.
        let current = target.as_ref().and_then(|t| pool.iter().find(|l| l.id == t.id)).filter(|l| l.swept.is_none() && l.score > 0);
        if let Some(cur) = current.filter(|cur| best.as_ref().is_some_and(|b| b.id != cur.id && b.score < cur.score + 10)) {
            best = Some(cur.clone());
        }
        if let Some(t) = target.as_ref().filter(|t| best.as_ref().map(|b| b.id) != Some(t.id)) {
            // The target as it is now (swept / rescored this bar).
            let now = pool.iter().find(|l| l.id == t.id).cloned().unwrap_or_else(|| t.clone());
            if let Some(e) = now.swept {
                ghosts.push(Ghost { level: now, end: e, swept: true });
            } else if now.score == 0 {
                ghosts.push(Ghost { level: now, end: i, swept: false });
            }
        }
        target = best;
        pool.retain(|l| l.swept.is_none());
    }

    let (mut swept_live, mut pot) = (false, None);
    if let Some(t) = &target {
        let (sw, p) = live_target(t, live, atr[n - 1], o.horizon);
        swept_live = sw;
        pot = Some(p);
    }
    let mut candidates: Vec<Level> = pool.iter().filter(|l| l.score > 0 && Some(l.id) != target.as_ref().map(|t| t.id)).cloned().collect();
    candidates.sort_by_key(|l| std::cmp::Reverse(l.score));
    candidates.truncate(o.candidates.round().max(0.0) as usize);
    let tail = |len: usize, k: f64| len.saturating_sub(k.round().max(0.0) as usize);
    let gl = ghosts.len();
    let ghosts = ghosts.split_off(tail(gl, o.ghosts));
    let open_gaps: Vec<Zone> = gaps
        .iter()
        .filter(|g| g.flip.is_some() && g.end.is_none())
        .map(|g| Zone { start: g.start, flip: g.flip, top: g.top, bottom: g.bottom, bull: g.bull })
        .collect();
    let ifvgs = open_gaps[tail(open_gaps.len(), o.ifvg_max)..].to_vec();
    let open_blocks: Vec<Zone> = blocks
        .iter()
        .filter(|b| b.end.is_none())
        .map(|b| Zone { start: b.start, flip: b.flip, top: b.top, bottom: b.bottom, bull: b.bull })
        .collect();
    let blocks = open_blocks[tail(open_blocks.len(), o.ob_max)..].to_vec();
    DolResult {
        target,
        pot,
        swept_live,
        candidates,
        ghosts,
        ifvgs,
        blocks,
        bias: tfs.into_iter().map(|(l, _, now)| (l, now)).collect(),
        atr: atr[n - 1],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn close(a: f64, b: &Value) -> bool {
        b.as_f64().is_some_and(|b| (a - b).abs() <= 1e-9 * a.abs().max(1.0))
    }

    fn same_level(l: &Level, e: &Value) -> bool {
        serde_json::to_value(l.kind).unwrap() == e["kind"]
            && e["born"].as_u64() == Some(l.born as u64)
            && close(l.top, &e["top"])
            && close(l.bottom, &e["bottom"])
            && e["above"].as_bool() == Some(l.above)
            && e["score"].as_i64() == Some(l.score)
    }

    fn same_zone(z: &Zone, e: &Value) -> bool {
        e["start"].as_u64() == Some(z.start as u64)
            && e["flip"].as_u64().map(|f| f as usize) == z.flip
            && close(z.top, &e["top"])
            && close(z.bottom, &e["bottom"])
            && e["bull"].as_bool() == Some(z.bull)
    }

    /// Same answers as the TypeScript version (src/chart/dolParity.test.ts writes the fixture).
    #[test]
    fn matches_the_typescript_fixture() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("dol_fixture.json")).unwrap();
        assert!(!cases.is_empty());
        for case in &cases {
            let name = case["name"].as_str().unwrap();
            let params: HashMap<String, f64> = case["options"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_f64().unwrap())).collect();
            let candles: Vec<Candle> = case["candles"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| Candle {
                    time: c["time"].as_i64().unwrap(),
                    open: c["open"].as_f64().unwrap(),
                    high: c["high"].as_f64().unwrap(),
                    low: c["low"].as_f64().unwrap(),
                    close: c["close"].as_f64().unwrap(),
                    volume: c["volume"].as_f64().unwrap(),
                })
                .collect();
            let r = draw_on_liquidity(&candles, 15 * 60_000, &Options::from_params(&params));
            let e = &case["expected"];
            match (&r.target, e["target"].is_null()) {
                (Some(t), false) => assert!(same_level(t, &e["target"]), "{name}: target {t:?} vs {}", e["target"]),
                (None, true) => {}
                (t, _) => panic!("{name}: target {t:?} vs {}", e["target"]),
            }
            assert_eq!(e["sweptLive"].as_bool(), Some(r.swept_live), "{name}: swept live");
            if let Some(p) = r.pot {
                assert!(close(p, &e["pot"]), "{name}: pot {p} vs {}", e["pot"]);
            }
            let list = |k: &str| e[k].as_array().unwrap().clone();
            let cands = list("candidates");
            assert_eq!(cands.len(), r.candidates.len(), "{name}: candidates");
            for (l, x) in r.candidates.iter().zip(&cands) {
                assert!(same_level(l, x), "{name}: candidate {l:?} vs {x}");
            }
            let ghosts = list("ghosts");
            assert_eq!(ghosts.len(), r.ghosts.len(), "{name}: ghosts");
            for (g, x) in r.ghosts.iter().zip(&ghosts) {
                assert!(same_level(&g.level, x) && x["end"].as_u64() == Some(g.end as u64), "{name}: ghost {g:?} vs {x}");
                assert_eq!(x["why"].as_str(), Some(if g.swept { "swept" } else { "ejected" }));
            }
            for (k, zones) in [("ifvgs", &r.ifvgs), ("blocks", &r.blocks)] {
                let exp = list(k);
                assert_eq!(exp.len(), zones.len(), "{name}: {k}");
                for (z, x) in zones.iter().zip(&exp) {
                    assert!(same_zone(z, x), "{name}: {k} {z:?} vs {x}");
                }
            }
            let bias: Vec<Value> = r.bias.iter().map(|(l, b)| serde_json::json!([l, b])).collect();
            assert_eq!(Value::Array(bias), e["bias"], "{name}: bias");
        }
    }
}
