//! Trade journal: every broker trade (and manual ones), with the trader's notes and AI reviews.
//! Stored locally in `<app data>/journal.sqlite3`, one JSON document per trade so fields can be
//! added without migrations.
//!
//! Auto-logging: the UI passes each account refresh's open positions to `track`. New positions
//! become open entries; positions that disappear are matched against the broker's closed-trade
//! history (`apply_history`) to get the exit price and realised P&L.

use crate::market::model::{Candle, Timeframe};
use crate::providers::trading::ClosedTrade;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;

/// How long a vanished position may wait for its closed trade to show up in the history.
const CLOSE_MATCH_GIVE_UP_MS: i64 = 60 * 60_000;
/// Minimum time between history requests for pending closes (IG rate limits).
const HISTORY_RETRY_MS: i64 = 2 * 60_000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Entry {
    /// "ig:DEALID", "capital:DEALID" or "manual:…".
    pub id: String,
    /// "ig", "capital" or "manual".
    pub broker: String,
    pub epic: String,
    pub name: String,
    /// "buy" or "sell".
    pub side: String,
    pub size: f64,
    pub entry: f64,
    pub exit: Option<f64>,
    /// Stop when the trade was first seen (risk for the R multiple).
    pub initial_stop: Option<f64>,
    pub stop: Option<f64>,
    pub target: Option<f64>,
    pub opened_at: i64,
    pub closed_at: Option<i64>,
    /// Realised P&L in account currency.
    pub pnl: Option<f64>,
    pub currency: String,
    /// "open" or "closed".
    pub status: String,
    /// Set when the position disappeared and its closed trade is not matched yet.
    pub close_pending_since: Option<i64>,
    /// Broker reference of the matched closed trade.
    pub close_ref: Option<String>,

    // The trader's own notes.
    pub setup: String,
    pub tags: Vec<String>,
    pub mistakes: Vec<String>,
    pub emotion: String,
    /// 1–5.
    pub rating: Option<u8>,
    pub notes: String,

    // AI review.
    pub ai_review: Option<String>,
    pub ai_model: Option<String>,
    pub ai_reviewed_at: Option<i64>,
    /// Best / worst move while the trade was open, in R (or price if no stop).
    pub mfe: Option<f64>,
    pub mae: Option<f64>,

    pub updated_at: i64,
}

impl Entry {
    pub fn direction(&self) -> f64 {
        if self.side == "sell" {
            -1.0
        } else {
            1.0
        }
    }

    pub fn risk(&self) -> Option<f64> {
        let stop = self.initial_stop.or(self.stop)?;
        let r = (self.entry - stop).abs();
        (r > 0.0).then_some(r)
    }

    /// Result in multiples of the initial risk.
    pub fn r_multiple(&self) -> Option<f64> {
        Some((self.exit? - self.entry) * self.direction() / self.risk()?)
    }

    pub fn is_win(&self) -> Option<bool> {
        match (self.pnl, self.r_multiple()) {
            (Some(p), _) => Some(p > 0.0),
            (None, Some(r)) => Some(r > 0.0),
            _ => None,
        }
    }
}

/// An open position as the account panel sees it (subset of `OpenPosition`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tracked {
    pub deal_id: String,
    pub epic: String,
    pub name: String,
    pub side: String,
    pub size: f64,
    pub level: f64,
    pub stop: Option<f64>,
    pub limit: Option<f64>,
    pub created_utc: Option<i64>,
}

pub struct JournalStore {
    db: Mutex<Connection>,
    last_history: Mutex<HashMap<String, i64>>,
}

impl JournalStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let db = Connection::open(path).map_err(|e| e.to_string())?;
        Self::init(db)
    }

    #[cfg(test)]
    pub fn memory() -> Self {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn init(db: Connection) -> Result<Self, String> {
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS entries (
                 id TEXT PRIMARY KEY,
                 opened_at INTEGER NOT NULL,
                 data TEXT NOT NULL
             );",
        )
        .map_err(|e| e.to_string())?;
        Ok(Self {
            db: Mutex::new(db),
            last_history: Mutex::new(HashMap::new()),
        })
    }

    /// All entries, newest first.
    pub fn list(&self) -> Result<Vec<Entry>, String> {
        let db = self.db.lock().map_err(|e| e.to_string())?;
        let mut st = db
            .prepare("SELECT data FROM entries ORDER BY opened_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = st
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            match serde_json::from_str(&row.map_err(|e| e.to_string())?) {
                Ok(e) => out.push(e),
                Err(e) => log::warn!("skipping unreadable journal entry: {e}"),
            }
        }
        Ok(out)
    }

    pub fn get(&self, id: &str) -> Result<Option<Entry>, String> {
        Ok(self.list()?.into_iter().find(|e| e.id == id))
    }

    pub fn save(&self, entry: &Entry) -> Result<(), String> {
        let data = serde_json::to_string(entry).map_err(|e| e.to_string())?;
        self.db
            .lock()
            .map_err(|e| e.to_string())?
            .execute(
                "INSERT INTO entries (id, opened_at, data) VALUES (?1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET opened_at = excluded.opened_at, data = excluded.data",
                params![entry.id, entry.opened_at, data],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.db
            .lock()
            .map_err(|e| e.to_string())?
            .execute("DELETE FROM entries WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Record the broker's current open positions. Returns true when pending closes should be
    /// matched against the broker's history now.
    pub fn track(
        &self,
        broker: &str,
        positions: &[Tracked],
        currency: &str,
        now: i64,
    ) -> Result<bool, String> {
        let entries = self.list()?;
        let by_id: HashMap<&str, &Entry> = entries.iter().map(|e| (e.id.as_str(), e)).collect();
        let open_ids: HashSet<String> = positions
            .iter()
            .map(|p| format!("{broker}:{}", p.deal_id))
            .collect();

        for p in positions {
            let id = format!("{broker}:{}", p.deal_id);
            let next = match by_id.get(id.as_str()) {
                Some(e) => {
                    let mut e = (*e).clone();
                    if e.status != "open" {
                        continue;
                    }
                    e.stop = p.stop;
                    e.target = p.limit;
                    e.size = p.size;
                    e.close_pending_since = None;
                    if e.initial_stop.is_none() {
                        e.initial_stop = p.stop;
                    }
                    if e == **by_id.get(id.as_str()).unwrap() {
                        continue;
                    }
                    e
                }
                None => Entry {
                    id: id.clone(),
                    broker: broker.into(),
                    epic: p.epic.clone(),
                    name: p.name.clone(),
                    side: p.side.clone(),
                    size: p.size,
                    entry: p.level,
                    initial_stop: p.stop,
                    stop: p.stop,
                    target: p.limit,
                    opened_at: p.created_utc.unwrap_or(now),
                    currency: currency.into(),
                    status: "open".into(),
                    ..Entry::default()
                },
            };
            self.save(&Entry { updated_at: now, ..next })?;
        }

        let mut pending = false;
        for e in entries.iter().filter(|e| e.broker == broker && e.status == "open") {
            if open_ids.contains(&e.id) {
                continue;
            }
            pending = true;
            if e.close_pending_since.is_none() {
                self.save(&Entry {
                    close_pending_since: Some(now),
                    updated_at: now,
                    ..e.clone()
                })?;
            }
        }
        if !pending {
            return Ok(false);
        }
        let mut last = self.last_history.lock().map_err(|e| e.to_string())?;
        let due = last.get(broker).is_none_or(|t| now - t >= HISTORY_RETRY_MS);
        if due {
            last.insert(broker.into(), now);
        }
        Ok(due)
    }

    /// Earliest open time of entries waiting for their close (for the history request).
    pub fn pending_since(&self, broker: &str) -> Result<Option<i64>, String> {
        Ok(self
            .list()?
            .iter()
            .filter(|e| e.broker == broker && e.close_pending_since.is_some())
            .map(|e| e.opened_at)
            .min())
    }

    /// Match pending closes with the broker's closed trades. Returns the entries that closed.
    pub fn apply_history(
        &self,
        broker: &str,
        trades: &[ClosedTrade],
        now: i64,
    ) -> Result<Vec<Entry>, String> {
        let entries = self.list()?;
        let mut used: HashSet<String> = entries.iter().filter_map(|e| e.close_ref.clone()).collect();
        let mut closed = Vec::new();
        for e in entries
            .iter()
            .filter(|e| e.broker == broker && e.status == "open" && e.close_pending_since.is_some())
        {
            let found = trades
                .iter()
                .filter(|t| !used.contains(&trade_key(t)) && matches(e, t))
                .min_by_key(|t| (t.time - e.close_pending_since.unwrap_or(now)).abs());
            let next = match found {
                Some(t) => {
                    used.insert(trade_key(t));
                    Entry {
                        status: "closed".into(),
                        exit: t.close_level,
                        pnl: t.profit_loss,
                        closed_at: Some(t.time),
                        close_ref: Some(trade_key(t)),
                        close_pending_since: None,
                        currency: if t.currency.is_empty() { e.currency.clone() } else { t.currency.clone() },
                        updated_at: now,
                        ..e.clone()
                    }
                }
                // The broker never reported it: close without exit so it stops waiting.
                None if now - e.close_pending_since.unwrap_or(now) > CLOSE_MATCH_GIVE_UP_MS => Entry {
                    status: "closed".into(),
                    closed_at: e.close_pending_since,
                    close_pending_since: None,
                    updated_at: now,
                    ..e.clone()
                },
                None => continue,
            };
            self.save(&next)?;
            closed.push(next);
        }
        Ok(closed)
    }
}

fn trade_key(t: &ClosedTrade) -> String {
    format!("{}@{}", t.reference, t.time)
}

fn close_enough(a: f64, b: f64) -> bool {
    (a - b).abs() <= a.abs().max(b.abs()) * 2e-4
}

/// Does this closed trade belong to the entry? Same market, opened at the same level, closed
/// after it was opened.
fn matches(e: &Entry, t: &ClosedTrade) -> bool {
    let same_market = t.name.eq_ignore_ascii_case(&e.name) || t.name.eq_ignore_ascii_case(&e.epic);
    let same_open = t.open_level.is_none_or(|l| close_enough(l, e.entry));
    let same_size = t.size == 0.0 || close_enough(t.size.abs(), e.size.abs());
    same_market && same_open && same_size && t.time >= e.opened_at - 60_000
}

/// Candle size for reviewing a trade of this length: roughly 30–150 bars across it.
pub fn review_timeframe(duration_ms: i64) -> Timeframe {
    let min = duration_ms / 60_000;
    match min {
        ..=90 => Timeframe::M1,
        91..=480 => Timeframe::M5,
        481..=2880 => Timeframe::M15,
        2881..=14400 => Timeframe::H1,
        _ => Timeframe::H4,
    }
}

/// Maximum favourable / adverse excursion while the trade was open, in R when the risk is
/// known, else in price.
pub fn excursions(e: &Entry, candles: &[Candle], tf_ms: i64) -> Option<(f64, f64)> {
    let end = e.closed_at?;
    let inside: Vec<&Candle> = candles
        .iter()
        .filter(|c| c.time + tf_ms > e.opened_at && c.time <= end)
        .collect();
    if inside.is_empty() {
        return None;
    }
    let hi = inside.iter().map(|c| c.high).fold(f64::MIN, f64::max);
    let lo = inside.iter().map(|c| c.low).fold(f64::MAX, f64::min);
    let (fav, adv) = if e.direction() > 0.0 {
        (hi - e.entry, e.entry - lo)
    } else {
        (e.entry - lo, hi - e.entry)
    };
    let unit = e.risk().unwrap_or(1.0);
    Some((fav.max(0.0) / unit, adv.max(0.0) / unit))
}

fn fmt_time(ms: i64, tz_offset_min: i64) -> String {
    let secs = ms / 1000 + tz_offset_min * 60;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}", rem / 3600, rem % 3600 / 60)
}

/// Days since 1970-01-01 → (year, month, day). Howard Hinnant's algorithm.
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn opt(v: Option<f64>) -> String {
    v.map(|x| format!("{x}")).unwrap_or_else(|| "none".into())
}

const REVIEW_SYSTEM: &str = "You are a strict but supportive trading coach reviewing one trade \
from the trader's journal. Judge the decision process, not just the result: a losing trade can \
be a good trade. Use the price data to check entry location, stop placement, target realism and \
the exit. Check the trade against the trader's own rules when given. Be specific (prices, R, \
times); no generic advice; no investment advice about future trades. Answer in plain text with \
these headings, short bullet points under each:\n\
Grade: one letter A-F and one sentence why\n\
What went well\n\
What to improve\n\
Rule check (only if rules are given)\n\
Lesson: one sentence to remember";

/// Prompt for reviewing one trade.
pub fn review_prompt(
    e: &Entry,
    candles: &[Candle],
    tf: Timeframe,
    rules: &str,
    tz_offset_min: i64,
) -> (String, String) {
    let mut u = String::new();
    u.push_str(&format!(
        "Trade: {} {} ({}), size {}, broker {}\n",
        if e.side == "sell" { "SHORT" } else { "LONG" },
        e.name,
        e.epic,
        e.size,
        e.broker
    ));
    u.push_str(&format!(
        "Opened {} at {}; closed {} at {}\n",
        fmt_time(e.opened_at, tz_offset_min),
        e.entry,
        e.closed_at.map(|t| fmt_time(t, tz_offset_min)).unwrap_or_else(|| "still open".into()),
        opt(e.exit)
    ));
    u.push_str(&format!(
        "Initial stop {}, final stop {}, target {}\n",
        opt(e.initial_stop),
        opt(e.stop),
        opt(e.target)
    ));
    if let Some(r) = e.r_multiple() {
        u.push_str(&format!("Result: {r:.2} R\n"));
    }
    if let Some(p) = e.pnl {
        u.push_str(&format!("P&L: {p:.2} {}\n", e.currency));
    }
    if let (Some(f), Some(a)) = (e.mfe, e.mae) {
        let unit = if e.risk().is_some() { "R" } else { "price" };
        u.push_str(&format!("Best move while open {f:.2} {unit}, worst {a:.2} {unit}\n"));
    }
    let notes = [
        ("Setup", e.setup.clone()),
        ("Tags", e.tags.join(", ")),
        ("Mistakes the trader noted", e.mistakes.join(", ")),
        ("Emotion", e.emotion.clone()),
        ("Self rating (1-5)", e.rating.map(|r| r.to_string()).unwrap_or_default()),
        ("Trader's notes", e.notes.clone()),
    ];
    for (k, v) in notes {
        if !v.trim().is_empty() {
            u.push_str(&format!("{k}: {}\n", v.trim()));
        }
    }
    if !rules.trim().is_empty() {
        u.push_str(&format!("\nThe trader's rules:\n{}\n", rules.trim()));
    }
    if candles.is_empty() {
        u.push_str("\nNo price data is stored for this trade; review from the numbers above.\n");
    } else {
        u.push_str(&format!(
            "\n{} candles around the trade (time local, open, high, low, close):\n",
            serde_json::to_value(tf).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default()
        ));
        for c in candles {
            u.push_str(&format!(
                "{},{},{},{},{}\n",
                fmt_time(c.time, tz_offset_min),
                c.open,
                c.high,
                c.low,
                c.close
            ));
        }
    }
    (REVIEW_SYSTEM.into(), u)
}

const COACH_SYSTEM: &str = "You are a trading performance coach. You get the trader's journal: \
summary statistics and a list of trades with their notes. Find the patterns that cost or make \
money (setups, markets, times, mistakes, emotions, stop handling, holding times) and back each \
point with numbers from the data. If the sample is small, say so. Be direct and specific; plain \
text with short headings and bullet points; at most about 350 words. Do not give investment \
advice about future market direction.";

#[derive(Default)]
struct Bucket {
    n: usize,
    wins: usize,
    r_sum: f64,
    r_n: usize,
    pnl: f64,
}

impl Bucket {
    fn add(&mut self, e: &Entry) {
        self.n += 1;
        if e.is_win() == Some(true) {
            self.wins += 1;
        }
        if let Some(r) = e.r_multiple() {
            self.r_sum += r;
            self.r_n += 1;
        }
        self.pnl += e.pnl.unwrap_or(0.0);
    }

    fn line(&self, name: &str) -> String {
        let avg_r = if self.r_n > 0 {
            format!("{:.2}R", self.r_sum / self.r_n as f64)
        } else {
            "n/a".into()
        };
        format!(
            "{name}: {} trades, win rate {:.0}%, avg {avg_r}, P&L {:.2}\n",
            self.n,
            self.wins as f64 * 100.0 / self.n.max(1) as f64,
            self.pnl
        )
    }
}

const WEEKDAYS: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];

/// Prompt for the coach: statistics plus the trades, and the trader's question if any.
pub fn coach_prompt(
    entries: &[Entry],
    question: &str,
    rules: &str,
    tz_offset_min: i64,
) -> (String, String) {
    let closed: Vec<&Entry> = entries.iter().filter(|e| e.status == "closed").collect();
    let mut u = String::new();
    let mut all = Bucket::default();
    let mut groups: BTreeMap<String, BTreeMap<String, Bucket>> = BTreeMap::new();
    for e in &closed {
        all.add(e);
        let local = e.opened_at / 1000 + tz_offset_min * 60;
        let keys = [
            ("Setup", if e.setup.is_empty() { "(no setup)".into() } else { e.setup.clone() }),
            ("Market", e.name.clone()),
            ("Side", e.side.clone()),
            ("Weekday", WEEKDAYS[local.div_euclid(86_400).rem_euclid(7) as usize].into()),
            ("Hour", format!("{:02}h", local.rem_euclid(86_400) / 3600)),
        ];
        for (g, k) in keys {
            groups.entry(g.into()).or_default().entry(k).or_default().add(e);
        }
        for m in &e.mistakes {
            groups.entry("Mistake".into()).or_default().entry(m.clone()).or_default().add(e);
        }
        if !e.emotion.is_empty() {
            groups.entry("Emotion".into()).or_default().entry(e.emotion.clone()).or_default().add(e);
        }
    }
    u.push_str(&all.line("All closed trades"));
    for (g, buckets) in &groups {
        u.push_str(&format!("\nBy {g}:\n"));
        for (k, b) in buckets {
            u.push_str(&b.line(k));
        }
    }
    u.push_str("\nTrades (newest first):\n");
    for e in closed.iter().take(80) {
        let note: String = e.notes.chars().take(160).collect();
        u.push_str(&format!(
            "{} {} {} R={} pnl={} setup={} mistakes={} emotion={} notes={}\n",
            fmt_time(e.opened_at, tz_offset_min),
            e.side,
            e.name,
            e.r_multiple().map(|r| format!("{r:.2}")).unwrap_or_else(|| "?".into()),
            opt(e.pnl),
            e.setup,
            e.mistakes.join("/"),
            e.emotion,
            note.replace('\n', " ")
        ));
    }
    if !rules.trim().is_empty() {
        u.push_str(&format!("\nThe trader's rules:\n{}\n", rules.trim()));
    }
    let q = question.trim();
    u.push_str(&if q.is_empty() {
        "\nWrite a performance report: biggest strengths, biggest leaks, and the 3 most important \
         changes for next week."
            .to_string()
    } else {
        format!("\nThe trader asks: {q}")
    });
    (COACH_SYSTEM.into(), u)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pos(deal: &str, level: f64, stop: Option<f64>) -> Tracked {
        Tracked {
            deal_id: deal.into(),
            epic: "CS.D.EURUSD".into(),
            name: "EUR/USD".into(),
            side: "buy".into(),
            size: 1.0,
            level,
            stop,
            limit: Some(1.12),
            created_utc: Some(1_000_000),
        }
    }

    fn closed(name: &str, open: f64, close: f64, pnl: f64, time: i64) -> ClosedTrade {
        ClosedTrade {
            time,
            opened: None,
            name: name.into(),
            reference: "R1".into(),
            size: 1.0,
            open_level: Some(open),
            close_level: Some(close),
            profit_loss: Some(pnl),
            currency: "EUR".into(),
        }
    }

    #[test]
    fn new_positions_become_open_entries_and_keep_the_first_stop() {
        let j = JournalStore::memory();
        assert!(!j.track("ig", &[pos("D1", 1.10, Some(1.09))], "EUR", 2_000_000).unwrap());
        assert!(!j.track("ig", &[pos("D1", 1.10, Some(1.095))], "EUR", 2_100_000).unwrap());
        let e = j.get("ig:D1").unwrap().unwrap();
        assert_eq!(e.status, "open");
        assert_eq!(e.initial_stop, Some(1.09));
        assert_eq!(e.stop, Some(1.095));
        assert_eq!(e.opened_at, 1_000_000);
    }

    #[test]
    fn vanished_positions_close_from_history() {
        let j = JournalStore::memory();
        j.track("ig", &[pos("D1", 1.10, Some(1.09))], "EUR", 2_000_000).unwrap();
        // Gone: history is due once, then rate-limited.
        assert!(j.track("ig", &[], "EUR", 3_000_000).unwrap());
        assert!(!j.track("ig", &[], "EUR", 3_010_000).unwrap());
        let other = closed("GBP/USD", 1.10, 1.2, 5.0, 2_900_000);
        let mine = closed("EUR/USD", 1.10, 1.12, 20.0, 2_950_000);
        let done = j.apply_history("ig", &[other, mine], 3_000_000).unwrap();
        assert_eq!(done.len(), 1);
        let e = &done[0];
        assert_eq!((e.status.as_str(), e.exit, e.pnl), ("closed", Some(1.12), Some(20.0)));
        assert!((e.r_multiple().unwrap() - 2.0).abs() < 1e-9);
        // The same closed trade is not used twice.
        j.track("ig", &[pos("D2", 1.10, Some(1.09))], "EUR", 3_100_000).unwrap();
        j.track("ig", &[], "EUR", 3_200_000).unwrap();
        let again = closed("EUR/USD", 1.10, 1.12, 20.0, 2_950_000);
        assert!(j.apply_history("ig", &[again], 3_300_000).unwrap().is_empty());
    }

    #[test]
    fn unmatched_closes_give_up_after_an_hour() {
        let j = JournalStore::memory();
        j.track("capital", &[pos("D1", 1.10, None)], "USD", 2_000_000).unwrap();
        j.track("capital", &[], "USD", 3_000_000).unwrap();
        assert!(j.apply_history("capital", &[], 3_000_000 + 10 * 60_000).unwrap().is_empty());
        let done = j.apply_history("capital", &[], 3_000_000 + 61 * 60_000).unwrap();
        assert_eq!(done[0].status, "closed");
        assert_eq!(done[0].exit, None);
    }

    #[test]
    fn user_notes_survive_tracking() {
        let j = JournalStore::memory();
        j.track("ig", &[pos("D1", 1.10, Some(1.09))], "EUR", 2_000_000).unwrap();
        let mut e = j.get("ig:D1").unwrap().unwrap();
        e.notes = "breakout retest".into();
        j.save(&e).unwrap();
        j.track("ig", &[pos("D1", 1.10, Some(1.10))], "EUR", 2_100_000).unwrap();
        let e = j.get("ig:D1").unwrap().unwrap();
        assert_eq!(e.notes, "breakout retest");
        assert_eq!(e.stop, Some(1.10));
    }

    #[test]
    fn excursions_in_r() {
        let e = Entry {
            side: "sell".into(),
            entry: 100.0,
            initial_stop: Some(102.0),
            opened_at: 0,
            closed_at: Some(180_000),
            ..Entry::default()
        };
        let c = |time: i64, high: f64, low: f64| Candle { time, open: 100.0, high, low, close: 100.0, volume: 1.0 };
        let (mfe, mae) = excursions(&e, &[c(0, 101.0, 97.0), c(60_000, 100.5, 96.0), c(600_000, 120.0, 50.0)], 60_000).unwrap();
        assert_eq!((mfe, mae), (2.0, 0.5));
    }

    #[test]
    fn prompts_carry_the_trade_and_stats() {
        let e = Entry {
            id: "ig:1".into(),
            status: "closed".into(),
            name: "Gold".into(),
            side: "buy".into(),
            entry: 2000.0,
            exit: Some(2010.0),
            initial_stop: Some(1995.0),
            pnl: Some(50.0),
            setup: "Breakout".into(),
            mistakes: vec!["Early exit".into()],
            opened_at: 1_733_000_000_000,
            closed_at: Some(1_733_000_600_000),
            ..Entry::default()
        };
        let (_, u) = review_prompt(&e, &[], Timeframe::M1, "Max 1% risk", 60);
        assert!(u.contains("LONG Gold") && u.contains("2.00 R") && u.contains("Max 1% risk"));
        let (_, c) = coach_prompt(&[e], "", "", 0);
        assert!(c.contains("Breakout: 1 trades, win rate 100%, avg 2.00R"));
        assert!(c.contains("Early exit"));
    }

    #[test]
    fn dates_format_in_local_time() {
        // 2024-12-01 00:30 UTC, viewed at UTC+1.
        assert_eq!(fmt_time(1_733_013_000_000, 60), "2024-12-01 01:30");
        assert_eq!(review_timeframe(30 * 60_000), Timeframe::M1);
        assert_eq!(review_timeframe(3 * 86_400_000), Timeframe::H1);
    }
}
