//! Price alerts: stored locally (`alerts.json`), checked in Rust on every live price.
//!
//! An alert watches one market for a condition on a level, a sloped line (trend line / ray) or a
//! price band (rectangle / price range). Checks run in the feed loop, so they work for every
//! market the app streams (the watchlist), whichever chart is open.

use crate::market::{dol, indicators};
use crate::market::model::{Candle, Exchange, SymbolId, Timeframe};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Mutex;

/// Fired alerts kept for the log.
const LOG_LEN: usize = 200;
/// "Every time" alerts fire at most once per this many ms.
pub const REPEAT_MS: i64 = 60_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Op {
    Crossing,
    CrossingUp,
    CrossingDown,
    Above,
    Below,
    /// Range only.
    Entering,
    Exiting,
    Inside,
    Outside,
}

/// What the alert compares the price with.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Target {
    Level {
        price: f64,
    },
    /// Straight line through two points (ms, price); only checked within its time span unless
    /// extended. Time-linear, which matches the chart for the future part of a line.
    #[serde(rename_all = "camelCase")]
    Line {
        t1: i64,
        p1: f64,
        t2: i64,
        p2: f64,
        #[serde(default)]
        extend_left: bool,
        #[serde(default)]
        extend_right: bool,
    },
    Range {
        low: f64,
        high: f64,
    },
    /// Indicator (or price) against a value, the price or another indicator, on candles of
    /// `timeframe`. Checked once a second by `on_bars`, by default only on closed bars.
    #[serde(rename_all = "camelCase")]
    Indicator {
        timeframe: Timeframe,
        left: Box<Source>,
        right: Box<Source>,
        #[serde(default = "yes")]
        bar_close: bool,
    },
    /// Draw on Liquidity events on candles of `timeframe` (params as the UI's DOL indicator):
    /// a new target, the target being reached, a new inversion FVG.
    #[serde(rename_all = "camelCase")]
    Dol {
        timeframe: Timeframe,
        #[serde(default)]
        params: HashMap<String, f64>,
        #[serde(default = "yes")]
        on_target: bool,
        #[serde(default = "yes")]
        on_sweep: bool,
        #[serde(default)]
        on_ifvg: bool,
    },
}

/// Candles a DOL alert looks at.
const DOL_BARS: usize = 1000;

/// One side of an indicator condition.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Source {
    /// Candle close.
    Price,
    Value { value: f64 },
    /// `indicator` / `params` as the UI's IndicatorConfig (type "rsi", params {length: 14}).
    Indicator {
        indicator: String,
        #[serde(default)]
        params: HashMap<String, f64>,
        output: String,
        /// Display name, e.g. "RSI 14".
        #[serde(default)]
        name: String,
    },
}

impl Source {
    fn series(&self, candles: &[Candle]) -> Option<indicators::Series> {
        match self {
            Source::Price => Some(candles.iter().map(|c| Some(c.close)).collect()),
            Source::Value { value } => Some(vec![Some(*value); candles.len()]),
            Source::Indicator { indicator, params, output, .. } => indicators::output(indicator, params, output, candles),
        }
    }

    fn warmup(&self) -> usize {
        match self {
            Source::Indicator { params, .. } => indicators::warmup(params),
            _ => 2,
        }
    }

    fn name(&self) -> String {
        match self {
            Source::Price => "price".into(),
            Source::Value { value } => fmt_price(*value),
            Source::Indicator { name, indicator, output, .. } => {
                if name.is_empty() { format!("{} {output}", indicator.to_uppercase()) } else { name.clone() }
            }
        }
    }
}

/// Condition on the difference left − right moving from `prev` to `cur` (like price vs level).
fn diff_met(op: Op, prev: Option<f64>, cur: f64) -> bool {
    let up = prev.is_some_and(|p| p < 0.0) && cur >= 0.0;
    let down = prev.is_some_and(|p| p > 0.0) && cur <= 0.0;
    match op {
        Op::Crossing => up || down,
        Op::CrossingUp => up,
        Op::CrossingDown => down,
        Op::Above => cur > 0.0,
        Op::Below => cur < 0.0,
        Op::Entering | Op::Exiting | Op::Inside | Op::Outside => false,
    }
}

/// Per indicator alert: last checked bar, and the last live difference (intrabar mode).
#[derive(Default, Clone, Copy)]
struct BarState {
    bar: i64,
    diff: Option<f64>,
}

impl Target {
    /// Price of the target at time `t`; `None` when a line is not defined there.
    fn value(&self, t: i64) -> Option<f64> {
        match *self {
            Target::Level { price } => Some(price),
            Target::Line { t1, p1, t2, p2, extend_left, extend_right } => {
                let (a, b) = if t1 <= t2 { ((t1, p1), (t2, p2)) } else { ((t2, p2), (t1, p1)) };
                if (t < a.0 && !extend_left) || (t > b.0 && !extend_right) {
                    return None;
                }
                if b.0 == a.0 {
                    return Some(b.1);
                }
                Some(a.1 + (b.1 - a.1) * (t - a.0) as f64 / (b.0 - a.0) as f64)
            }
            Target::Range { .. } | Target::Indicator { .. } | Target::Dol { .. } => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Trigger {
    #[default]
    Once,
    /// Every time the condition is met, at most once a minute.
    EveryTime,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Alert {
    #[serde(default)]
    pub id: String,
    pub exchange: Exchange,
    pub symbol: String,
    /// Market name for messages ("BTCUSDT", "Gold").
    pub label: String,
    pub target: Target,
    pub op: Op,
    #[serde(default)]
    pub trigger: Trigger,
    /// Shown in the notification; empty = generated.
    #[serde(default)]
    pub message: String,
    #[serde(default = "yes")]
    pub active: bool,
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub last_fired: Option<i64>,
    #[serde(default)]
    pub fired_count: u32,
    /// Drawing the alert follows (the UI keeps the target in sync when it moves).
    #[serde(default)]
    pub drawing_id: Option<String>,
    /// Set when an alert stopped because it expired.
    #[serde(default)]
    pub expired: bool,
}

fn yes() -> bool {
    true
}

impl Alert {
    fn sym(&self) -> SymbolId {
        SymbolId::new(self.exchange, &self.symbol)
    }

    /// Whether a move from `prev` to `price` at time `t` meets the condition.
    pub fn met(&self, prev: Option<f64>, price: f64, t: i64) -> bool {
        if let Target::Range { low, high } = self.target {
            let (lo, hi) = if low <= high { (low, high) } else { (high, low) };
            let inside = |p: f64| p >= lo && p <= hi;
            return match self.op {
                Op::Inside => inside(price),
                Op::Outside => !inside(price),
                Op::Entering => prev.is_some_and(|q| !inside(q)) && inside(price),
                Op::Exiting => prev.is_some_and(inside) && !inside(price),
                Op::Crossing | Op::CrossingUp | Op::CrossingDown | Op::Above | Op::Below => false,
            };
        }
        if matches!(self.target, Target::Indicator { .. } | Target::Dol { .. }) {
            return false; // checked on bars, see `on_bars`
        }
        let Some(v) = self.target.value(t) else {
            return false;
        };
        let up = prev.is_some_and(|q| q < v) && price >= v;
        let down = prev.is_some_and(|q| q > v) && price <= v;
        match self.op {
            Op::Crossing => up || down,
            Op::CrossingUp => up,
            Op::CrossingDown => down,
            Op::Above => price > v,
            Op::Below => price < v,
            Op::Entering | Op::Exiting | Op::Inside | Op::Outside => false,
        }
    }

    /// Generated text, e.g. "BTCUSDT crossing up 61,000".
    pub fn describe(&self, price: f64) -> String {
        if !self.message.trim().is_empty() {
            return self.message.trim().to_string();
        }
        let what = match self.op {
            Op::Crossing => "crossed",
            Op::CrossingUp => "crossed up",
            Op::CrossingDown => "crossed down",
            Op::Above => "is above",
            Op::Below => "is below",
            Op::Entering => "entered",
            Op::Exiting => "left",
            Op::Inside => "is inside",
            Op::Outside => "is outside",
        };
        let target = match &self.target {
            Target::Level { price } => fmt_price(*price),
            Target::Line { .. } => "the trend line".into(),
            Target::Range { low, high } => format!("{} - {}", fmt_price(low.min(*high)), fmt_price(low.max(*high))),
            Target::Indicator { timeframe, left, right, .. } => {
                let tf = serde_json::to_value(timeframe).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
                return format!("{} {} {what} {} ({tf}, price {})", self.label, left.name(), right.name(), fmt_price(price));
            }
            Target::Dol { .. } => format!("draw on liquidity ({})", fmt_price(price)),
        };
        format!("{} {what} {target} (at {})", self.label, fmt_price(price))
    }
}

fn fmt_price(p: f64) -> String {
    let a = p.abs();
    let d = if a >= 1000.0 { 2 } else if a >= 10.0 { 3 } else if a >= 1.0 { 4 } else { 6 };
    format!("{p:.d$}")
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fired {
    pub alert_id: String,
    pub exchange: Exchange,
    pub symbol: String,
    pub label: String,
    pub text: String,
    pub price: f64,
    pub time: i64,
}

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    alerts: Vec<Alert>,
    #[serde(default)]
    log: VecDeque<Fired>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertsView {
    pub alerts: Vec<Alert>,
    pub log: Vec<Fired>,
}

/// Result of feeding one price: alerts that fired and alerts whose state changed (expired).
#[derive(Default)]
pub struct Outcome {
    pub fired: Vec<Fired>,
    pub changed: bool,
}

pub struct AlertStore {
    path: Option<PathBuf>,
    state: Mutex<Saved>,
    /// Last price per market, for crossing checks.
    last: Mutex<HashMap<SymbolId, f64>>,
    /// Indicator alerts: per alert id.
    bars: Mutex<HashMap<String, BarState>>,
    /// Draw on Liquidity alerts: per alert id.
    dols: Mutex<HashMap<String, DolState>>,
}

/// What a DOL alert last saw, to fire only on changes.
#[derive(Default)]
struct DolState {
    /// Open time of the newest closed bar evaluated.
    bar: i64,
    /// Current target and its identity (kind, open time of the bar it formed at, price).
    target: Option<(dol::Level, (String, i64, i64))>,
    /// The target the sweep event already fired for.
    swept: Option<(String, i64, i64)>,
    /// Last target announced, and a new one waiting to hold for a second closed bar.
    announced: Option<(String, i64, i64)>,
    pending: Option<((String, i64, i64), u32)>,
    /// Newest inversion FVG already reported (bar time of the flip).
    ifvg: i64,
}

impl AlertStore {
    pub fn open(path: PathBuf) -> Self {
        let state = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<Saved>(&s).map_err(|e| log::warn!("alerts.json unreadable: {e}")).ok())
            .unwrap_or_default();
        Self { path: Some(path), state: Mutex::new(state), last: Mutex::new(HashMap::new()), bars: Mutex::new(HashMap::new()), dols: Mutex::new(HashMap::new()) }
    }

    #[cfg(test)]
    fn memory() -> Self {
        Self { path: None, state: Mutex::new(Saved::default()), last: Mutex::new(HashMap::new()), bars: Mutex::new(HashMap::new()), dols: Mutex::new(HashMap::new()) }
    }

    pub fn view(&self) -> AlertsView {
        let s = self.state.lock().unwrap();
        AlertsView { alerts: s.alerts.clone(), log: s.log.iter().cloned().collect() }
    }

    /// Insert or replace (by id). New alerts get an id and creation time.
    pub fn save(&self, mut alert: Alert, now: i64) -> Result<Alert, String> {
        if !alert.target_is_valid() {
            return Err("alert target has an invalid price".into());
        }
        let mut s = self.state.lock().unwrap();
        if alert.id.is_empty() {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or(0);
            alert.id = format!("a{now:x}{nanos:08x}{:x}", s.alerts.len());
            alert.created_at = now;
        }
        if alert.active {
            alert.expired = alert.expires_at.is_some_and(|e| e <= now);
            if alert.expired {
                alert.active = false;
            }
        }
        match s.alerts.iter_mut().find(|a| a.id == alert.id) {
            Some(a) => *a = alert.clone(),
            None => s.alerts.push(alert.clone()),
        }
        self.bars.lock().unwrap().remove(&alert.id);
        self.dols.lock().unwrap().remove(&alert.id);
        self.write(&s);
        Ok(alert)
    }

    pub fn delete(&self, id: &str) {
        let mut s = self.state.lock().unwrap();
        s.alerts.retain(|a| a.id != id);
        self.write(&s);
    }

    pub fn clear_log(&self) {
        let mut s = self.state.lock().unwrap();
        s.log.clear();
        self.write(&s);
    }

    /// Check every active alert on this market against a new price.
    pub fn on_price(&self, sym: &SymbolId, price: f64, now: i64) -> Outcome {
        let mut out = Outcome::default();
        if !price.is_finite() {
            return out;
        }
        let prev = self.last.lock().unwrap().insert(sym.clone(), price);
        let mut s = self.state.lock().unwrap();
        if !s.alerts.iter().any(|a| a.active && a.exchange == sym.exchange && a.symbol == sym.symbol) {
            return out;
        }
        let mut fired = Vec::new();
        for a in s.alerts.iter_mut().filter(|a| a.active && a.sym() == *sym) {
            if a.expires_at.is_some_and(|e| e <= now) {
                a.active = false;
                a.expired = true;
                out.changed = true;
                continue;
            }
            if a.trigger == Trigger::EveryTime && a.last_fired.is_some_and(|t| now - t < REPEAT_MS) {
                continue;
            }
            if !a.met(prev, price, now) {
                continue;
            }
            a.last_fired = Some(now);
            a.fired_count += 1;
            if a.trigger == Trigger::Once {
                a.active = false;
            }
            fired.push(Fired {
                alert_id: a.id.clone(),
                exchange: a.exchange,
                symbol: a.symbol.clone(),
                label: a.label.clone(),
                text: a.describe(price),
                price,
                time: now,
            });
        }
        if !fired.is_empty() || out.changed {
            for f in &fired {
                s.log.push_front(f.clone());
            }
            s.log.truncate(LOG_LEN);
            self.write(&s);
        }
        out.changed |= !fired.is_empty();
        out.fired = fired;
        out
    }

    /// Markets and timeframes (with the candles each needs) that active indicator alerts watch,
    /// so the caller can keep those candle series loaded.
    pub fn watched_series(&self) -> Vec<(SymbolId, Timeframe, usize)> {
        let s = self.state.lock().unwrap();
        s.alerts
            .iter()
            .filter(|a| a.active)
            .filter_map(|a| match &a.target {
                Target::Indicator { timeframe, left, right, .. } => {
                    Some((a.sym(), *timeframe, left.warmup().max(right.warmup())))
                }
                Target::Dol { timeframe, .. } => Some((a.sym(), *timeframe, DOL_BARS)),
                _ => None,
            })
            .collect()
    }

    /// Check indicator alerts against the latest candles (`candles` returns the newest `n` bars
    /// of a loaded series). Call about once a second.
    pub fn on_bars(&self, now: i64, candles: impl Fn(&SymbolId, Timeframe, usize) -> Option<Vec<Candle>>) -> Outcome {
        let mut out = Outcome::default();
        let mut s = self.state.lock().unwrap();
        let mut bars = self.bars.lock().unwrap();
        let mut fired = Vec::new();
        let mut dols = self.dols.lock().unwrap();
        for a in s.alerts.iter_mut().filter(|a| a.active) {
            if let Target::Dol { .. } = &a.target {
                if a.expires_at.is_some_and(|e| e <= now) {
                    a.active = false;
                    a.expired = true;
                    out.changed = true;
                    continue;
                }
                let st = dols.entry(a.id.clone()).or_default();
                for (text, price) in dol_events(a, st, now, &candles) {
                    a.last_fired = Some(now);
                    a.fired_count += 1;
                    fired.push(Fired { alert_id: a.id.clone(), exchange: a.exchange, symbol: a.symbol.clone(), label: a.label.clone(), text, price, time: now });
                    if a.trigger == Trigger::Once {
                        a.active = false;
                        break;
                    }
                }
                continue;
            }
            let Target::Indicator { timeframe, left, right, bar_close } = &a.target else { continue };
            if a.expires_at.is_some_and(|e| e <= now) {
                a.active = false;
                a.expired = true;
                out.changed = true;
                continue;
            }
            let need = left.warmup().max(right.warmup());
            let Some(c) = candles(&a.sym(), *timeframe, need) else { continue };
            let (Some(l), Some(r)) = (left.series(&c), right.series(&c)) else { continue };
            let diff = |i: usize| Some(l.get(i).copied()?? - r.get(i).copied()??);
            let tf = timeframe.millis();
            let st = bars.entry(a.id.clone()).or_default();
            let (bar_time, prev, cur, price) = if *bar_close {
                // Newest bar whose time is over (a quiet market may not have started the next one).
                let Some(i) = c.iter().rposition(|b| b.time + tf <= now) else { continue };
                if i == 0 || st.bar >= c[i].time {
                    continue;
                }
                st.bar = c[i].time;
                let Some(cur) = diff(i) else { continue };
                (c[i].time, diff(i - 1), cur, c[i].close)
            } else {
                let i = c.len() - 1;
                let Some(cur) = diff(i) else { continue };
                let prev = st.diff.replace(cur);
                (c[i].time, prev, cur, c[i].close)
            };
            if !diff_met(a.op, prev, cur) {
                continue;
            }
            // Every time: at most once per bar.
            if a.trigger == Trigger::EveryTime && a.last_fired.is_some_and(|t| t >= bar_time && !*bar_close) {
                continue;
            }
            a.last_fired = Some(now);
            a.fired_count += 1;
            if a.trigger == Trigger::Once {
                a.active = false;
            }
            fired.push(Fired {
                alert_id: a.id.clone(),
                exchange: a.exchange,
                symbol: a.symbol.clone(),
                label: a.label.clone(),
                text: a.describe(price),
                price,
                time: now,
            });
        }
        if !fired.is_empty() || out.changed {
            for f in &fired {
                s.log.push_front(f.clone());
            }
            s.log.truncate(LOG_LEN);
            self.write(&s);
        }
        out.changed |= !fired.is_empty();
        out.fired = fired;
        out
    }

    fn write(&self, s: &Saved) {
        let Some(path) = &self.path else { return };
        let tmp = path.with_extension("json.tmp");
        let result = serde_json::to_string_pretty(s)
            .map_err(|e| e.to_string())
            .and_then(|json| std::fs::write(&tmp, json).map_err(|e| e.to_string()))
            .and_then(|_| std::fs::rename(&tmp, path).map_err(|e| e.to_string()));
        if let Err(e) = result {
            log::warn!("saving alerts failed: {e}");
        }
    }
}

/// New Draw on Liquidity events for one alert: (text, price). Structure is recomputed when a
/// bar closes; the sweep is checked every call against the live bar. Nothing fires on the first
/// evaluation (that only records the current state).
fn dol_events(a: &Alert, st: &mut DolState, now: i64, candles: &impl Fn(&SymbolId, Timeframe, usize) -> Option<Vec<Candle>>) -> Vec<(String, f64)> {
    let Target::Dol { timeframe, params, on_target, on_sweep, on_ifvg } = &a.target else { return Vec::new() };
    let Some(c) = candles(&a.sym(), *timeframe, DOL_BARS) else { return Vec::new() };
    let Some(live) = c.last() else { return Vec::new() };
    let tf = timeframe.millis();
    let tf_name = serde_json::to_value(timeframe).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
    let prefix = if a.message.trim().is_empty() { format!("{} DOL ({tf_name})", a.label) } else { a.message.trim().to_string() };
    let kind_name = |l: &dol::Level| serde_json::to_value(l.kind).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
    let mut out = Vec::new();
    let sweep = |st: &mut DolState, bar: &Candle, out: &mut Vec<(String, f64)>| {
        let Some((level, id)) = &st.target else { return };
        if !*on_sweep || st.swept.as_ref() == Some(id) {
            return;
        }
        let (reached, _) = dol::live_target(level, bar, 0.0, 0.0);
        if reached {
            st.swept = Some(id.clone());
            out.push((format!("{prefix}: target {} {} reached", level.kind.label(), fmt_price(level.edge())), bar.close));
        }
    };

    // A new closed bar (the newest candle is still forming unless its time is over).
    let closed = if live.time + tf <= now { c.len() } else { c.len() - 1 };
    if closed >= 2 && c[closed - 1].time > st.bar {
        let first = st.bar == 0;
        if !first {
            // The bar that just closed may have reached the old target.
            sweep(st, &c[closed - 1], &mut out);
        }
        st.bar = c[closed - 1].time;
        let r = dol::draw_on_liquidity(&c[..(closed + 1).min(c.len())], tf, &dol::Options::from_params(params));
        let new_target = r.target.map(|t| {
            let id = (kind_name(&t), c[t.born].time, (t.edge() * 1e8).round() as i64);
            (t, id)
        });
        // Announce a new target once it has held for two closed bars (scores can trade places).
        let id_now = new_target.as_ref().map(|(_, id)| id.clone());
        if first {
            st.announced = id_now.clone();
        } else if id_now != st.announced {
            let held = match (&st.pending, &id_now) {
                (Some((p, k)), Some(id)) if p == id => k + 1,
                _ => 1,
            };
            st.pending = id_now.clone().map(|id| (id, held));
            if let (Some((t, id)), true) = (&new_target, held >= 2) {
                st.announced = Some(id.clone());
                st.pending = None;
                if *on_target {
                    let pot = r.pot.map(|p| format!(", {:.0}% chance of touch", p * 100.0)).unwrap_or_default();
                    let text = format!("new target {} {} (score {}{pot})", t.kind.label(), fmt_price(t.edge()), t.score);
                    // Follows a sweep: one notification instead of two.
                    match out.last_mut() {
                        Some((last, _)) if last.ends_with("reached") => *last = format!("{last}; {text}"),
                        _ => out.push((format!("{prefix}: {text}"), live.close)),
                    }
                }
            }
        } else {
            st.pending = None;
        }
        st.target = new_target;
        let newest_flip = r.ifvgs.iter().filter_map(|g| g.flip.map(|f| (f, g))).max_by_key(|(f, _)| *f);
        if let Some((f, g)) = newest_flip {
            let t = c[f].time;
            if t > st.ifvg && !first && *on_ifvg {
                let side = if g.bull { "bullish (support)" } else { "bearish (resistance)" };
                out.push((format!("{prefix}: new {side} inversion FVG {} - {}", fmt_price(g.bottom), fmt_price(g.top)), live.close));
            }
            st.ifvg = st.ifvg.max(t);
        }
        if first {
            return Vec::new();
        }
    }
    // Live bar reaching the target.
    if live.time + tf > now {
        sweep(st, live, &mut out);
    }
    out
}

impl Alert {
    fn target_is_valid(&self) -> bool {
        match &self.target {
            Target::Level { price } => price.is_finite(),
            Target::Line { p1, p2, .. } => p1.is_finite() && p2.is_finite(),
            Target::Range { low, high } => low.is_finite() && high.is_finite(),
            Target::Dol { params, .. } => params.values().all(|v| v.is_finite()),
            Target::Indicator { left, right, .. } => [left, right].iter().all(|s| match &***s {
                Source::Value { value } => value.is_finite(),
                Source::Indicator { indicator, params, output, .. } => {
                    params.values().all(|v| v.is_finite())
                        && indicators::output(indicator, params, output, &[Candle { time: 0, open: 1.0, high: 1.0, low: 1.0, close: 1.0, volume: 1.0 }])
                            .is_some_and(|s| !s.is_empty())
                }
                Source::Price => true,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn alert(target: Target, op: Op, trigger: Trigger) -> Alert {
        Alert {
            id: String::new(),
            exchange: Exchange::Binance,
            symbol: "BTCUSDT".into(),
            label: "BTCUSDT".into(),
            target,
            op,
            trigger,
            message: String::new(),
            active: true,
            expires_at: None,
            created_at: 0,
            last_fired: None,
            fired_count: 0,
            drawing_id: None,
            expired: false,
        }
    }

    fn btc() -> SymbolId {
        SymbolId::new(Exchange::Binance, "BTCUSDT")
    }

    /// Fixture candles (15m) from the DOL parity test.
    fn dol_candles() -> Vec<Candle> {
        let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!("market/dol_fixture.json")).unwrap();
        cases[0]["candles"]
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
            .collect()
    }

    #[test]
    fn dol_alert_fires_on_new_targets_sweeps_and_inversions() {
        let all = dol_candles();
        let store = AlertStore::memory();
        let target = Target::Dol { timeframe: Timeframe::M15, params: HashMap::new(), on_target: true, on_sweep: true, on_ifvg: true };
        let saved = store.save(alert(target, Op::Crossing, Trigger::EveryTime), 1).unwrap();
        assert!(store.watched_series().iter().any(|(_, tf, n)| *tf == Timeframe::M15 && *n == DOL_BARS));
        let tf = Timeframe::M15.millis();
        let mut texts = Vec::new();
        // Replay bar by bar: the newest candle is live (its period is not over yet).
        for k in 400..all.len() {
            let now = all[k - 1].time + tf / 2;
            let out = store.on_bars(now, |_, _, need| Some(all[k.saturating_sub(need)..k].to_vec()));
            if k == 400 {
                assert!(out.fired.is_empty(), "nothing fires on the first evaluation");
            }
            texts.extend(out.fired.into_iter().map(|f| f.text));
        }
        assert!(texts.iter().any(|t| t.contains("new target")), "{texts:?}");
        assert!(texts.iter().any(|t| t.contains("reached")), "{texts:?}");
        assert!(texts.iter().any(|t| t.contains("inversion FVG")), "{texts:?}");
        assert!(texts.iter().all(|t| t.starts_with("BTCUSDT DOL (15m): ")), "{texts:?}");
        // Once: stops after the first event.
        let once = Target::Dol { timeframe: Timeframe::M15, params: HashMap::new(), on_target: true, on_sweep: true, on_ifvg: true };
        let store2 = AlertStore::memory();
        let a = store2.save(alert(once, Op::Crossing, Trigger::Once), 1).unwrap();
        let mut fired = 0;
        for k in 400..all.len() {
            let now = all[k - 1].time + tf / 2;
            fired += store2.on_bars(now, |_, _, need| Some(all[k.saturating_sub(need)..k].to_vec())).fired.len();
        }
        assert_eq!(fired, 1);
        assert!(!store2.view().alerts.iter().find(|x| x.id == a.id).unwrap().active);
        let _ = saved;
    }

    #[test]
    fn crossing_fires_once_and_needs_a_previous_price() {
        let store = AlertStore::memory();
        store.save(alert(Target::Level { price: 100.0 }, Op::CrossingUp, Trigger::Once), 1).unwrap();
        // First price ever: no crossing yet, even above the level.
        assert!(store.on_price(&btc(), 101.0, 10).fired.is_empty());
        assert!(store.on_price(&btc(), 99.0, 20).fired.is_empty());
        let out = store.on_price(&btc(), 100.0, 30);
        assert_eq!(out.fired.len(), 1);
        assert!(out.fired[0].text.contains("crossed up 100"));
        // Once: now inactive.
        store.on_price(&btc(), 99.0, 40);
        assert!(store.on_price(&btc(), 101.0, 50).fired.is_empty());
        let v = store.view();
        assert!(!v.alerts[0].active);
        assert_eq!(v.alerts[0].fired_count, 1);
        assert_eq!(v.log.len(), 1);
    }

    #[test]
    fn every_time_repeats_at_most_once_a_minute() {
        let store = AlertStore::memory();
        store.save(alert(Target::Level { price: 100.0 }, Op::Above, Trigger::EveryTime), 0).unwrap();
        assert_eq!(store.on_price(&btc(), 101.0, 1_000).fired.len(), 1);
        assert!(store.on_price(&btc(), 102.0, 30_000).fired.is_empty());
        assert_eq!(store.on_price(&btc(), 102.0, 61_000).fired.len(), 1);
        assert!(store.view().alerts[0].active);
    }

    #[test]
    fn other_markets_do_not_trigger() {
        let store = AlertStore::memory();
        store.save(alert(Target::Level { price: 100.0 }, Op::Crossing, Trigger::Once), 0).unwrap();
        let eth = SymbolId::new(Exchange::Binance, "ETHUSDT");
        store.on_price(&eth, 99.0, 1);
        assert!(store.on_price(&eth, 101.0, 2).fired.is_empty());
    }

    #[test]
    fn trend_line_value_follows_time_and_respects_extension() {
        let line = Target::Line { t1: 0, p1: 100.0, t2: 100, p2: 200.0, extend_left: false, extend_right: true };
        assert_eq!(line.value(50), Some(150.0));
        assert_eq!(line.value(200), Some(300.0));
        assert_eq!(line.value(-1), None);
        let a = alert(line, Op::CrossingDown, Trigger::Once);
        // At t=200 the line is at 300: from 310 to 290 crosses it downwards.
        assert!(a.met(Some(310.0), 290.0, 200));
        assert!(!a.met(Some(310.0), 305.0, 200));
    }

    #[test]
    fn range_enter_exit_inside() {
        let r = Target::Range { low: 110.0, high: 100.0 };
        let enter = alert(r.clone(), Op::Entering, Trigger::Once);
        assert!(enter.met(Some(95.0), 105.0, 0));
        assert!(!enter.met(Some(101.0), 105.0, 0));
        let exit = alert(r.clone(), Op::Exiting, Trigger::Once);
        assert!(exit.met(Some(105.0), 111.0, 0));
        assert!(alert(r, Op::Inside, Trigger::Once).met(None, 100.0, 0));
    }

    #[test]
    fn expired_alerts_stop_without_firing() {
        let store = AlertStore::memory();
        let mut a = alert(Target::Level { price: 100.0 }, Op::Above, Trigger::Once);
        a.expires_at = Some(50);
        store.save(a, 0).unwrap();
        let out = store.on_price(&btc(), 101.0, 60);
        assert!(out.fired.is_empty());
        assert!(out.changed);
        let v = store.view();
        assert!(!v.alerts[0].active && v.alerts[0].expired);
    }

    fn bars(closes: &[f64]) -> Vec<Candle> {
        closes
            .iter()
            .enumerate()
            .map(|(i, c)| Candle { time: i as i64 * 60_000, open: *c, high: *c, low: *c, close: *c, volume: 1.0 })
            .collect()
    }

    fn ema_cross(bar_close: bool) -> Alert {
        // Price crossing up EMA 3 on 1m candles.
        let target = Target::Indicator {
            timeframe: Timeframe::M1,
            left: Box::new(Source::Price),
            right: Box::new(Source::Indicator {
                indicator: "ema".into(),
                params: HashMap::from([("length".into(), 3.0)]),
                output: "value".into(),
                name: "EMA 3".into(),
            }),
            bar_close,
        };
        alert(target, Op::CrossingUp, Trigger::Once)
    }

    #[test]
    fn indicator_alert_fires_on_the_closed_bar_once() {
        let store = AlertStore::memory();
        store.save(ema_cross(true), 0).unwrap();
        // Falling, then a jump: the last bar closes above the EMA.
        let closes = [10.0, 9.0, 8.0, 7.0, 6.0, 12.0, 12.0];
        let c = bars(&closes);
        // Bar 6 (12.0, opened at 6 min) is still open at 6.5 min: only bar 5 is closed.
        let out = store.on_bars(6 * 60_000 + 30_000, |_, _, n| Some(c[c.len().saturating_sub(n)..].to_vec()));
        assert_eq!(out.fired.len(), 1);
        assert!(out.fired[0].text.contains("price crossed up EMA 3 (1m"), "{}", out.fired[0].text);
        // Same bar again: no second check.
        let again = store.on_bars(6 * 60_000 + 40_000, |_, _, n| Some(c[c.len().saturating_sub(n)..].to_vec()));
        assert!(again.fired.is_empty());
        assert!(!store.view().alerts[0].active);
    }

    #[test]
    fn indicator_alert_waits_for_loaded_candles_and_ignores_price_ticks() {
        let store = AlertStore::memory();
        store.save(ema_cross(false), 0).unwrap();
        assert!(store.on_bars(1, |_, _, _| None).fired.is_empty());
        assert!(store.on_price(&btc(), 1.0, 1).fired.is_empty());
        assert!(store.on_price(&btc(), 100.0, 2).fired.is_empty());
        // Intrabar: first check only records the live difference, the next one can cross.
        let below = bars(&[10.0, 9.0, 8.0, 7.0, 6.0]);
        assert!(store.on_bars(10, |_, _, _| Some(below.clone())).fired.is_empty());
        let above = bars(&[10.0, 9.0, 8.0, 7.0, 12.0]);
        assert_eq!(store.on_bars(11, |_, _, _| Some(above.clone())).fired.len(), 1);
        assert_eq!(store.watched_series().len(), 0); // fired once → inactive
    }

    #[test]
    fn indicator_target_from_ui_json() {
        let json = r#"{"exchange":"binance","symbol":"BTCUSDT","label":"BTCUSDT","op":"crossingUp",
            "target":{"kind":"indicator","timeframe":"1h","barClose":true,
              "left":{"kind":"indicator","indicator":"rsi","params":{"length":14},"output":"value","name":"RSI 14"},
              "right":{"kind":"value","value":70}}}"#;
        let a: Alert = serde_json::from_str(json).unwrap();
        let store = AlertStore::memory();
        store.save(a, 0).unwrap();
        let w = store.watched_series();
        assert_eq!(w[0].1, Timeframe::H1);
        assert!(w[0].2 >= 140);
        let mut bad: Alert = serde_json::from_str(json).unwrap();
        if let Target::Indicator { left, .. } = &mut bad.target {
            **left = Source::Indicator { indicator: "nope".into(), params: HashMap::new(), output: "value".into(), name: String::new() };
        }
        assert!(store.save(bad, 0).is_err());
    }

    #[test]
    fn rejects_invalid_prices_and_round_trips_json() {
        let store = AlertStore::memory();
        assert!(store.save(alert(Target::Level { price: f64::NAN }, Op::Above, Trigger::Once), 0).is_err());
        let json = r#"{"exchange":"ig","symbol":"CS.D.EURUSD.CFD.IP","label":"EUR/USD",
            "target":{"kind":"line","t1":1,"p1":1.08,"t2":2,"p2":1.09,"extendRight":true},"op":"crossingUp"}"#;
        let a: Alert = serde_json::from_str(json).unwrap();
        assert!(a.active);
        assert_eq!(a.trigger, Trigger::Once);
        assert!(matches!(a.target, Target::Line { extend_right: true, extend_left: false, .. }));
    }
}
