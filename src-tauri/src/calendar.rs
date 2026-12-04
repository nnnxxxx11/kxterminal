//! Economic calendar (CPI, NFP, FOMC, …) from the free ForexFactory JSON feeds.
//!
//! Only public data is downloaded; nothing about the user is sent. The feed is refreshed at
//! most once an hour (it rate-limits) and kept in `calendar.json` so the app works offline.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

const FEEDS: [&str; 2] = [
    "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
    "https://nfs.faireconomy.media/ff_calendar_nextweek.json",
];
const REFRESH_MS: i64 = 60 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    /// UTC ms.
    pub time: i64,
    pub title: String,
    /// "USD", "EUR", … or "All".
    pub currency: String,
    /// "high", "medium", "low" or "holiday".
    pub impact: String,
    pub forecast: String,
    pub previous: String,
}

#[derive(Deserialize)]
struct FfEvent {
    title: String,
    country: String,
    date: String,
    impact: String,
    #[serde(default)]
    forecast: String,
    #[serde(default)]
    previous: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarView {
    pub events: Vec<Event>,
    /// When the events were downloaded (ms), 0 if never.
    pub fetched_at: i64,
    /// Last download problem, if the shown events are older than wanted.
    #[serde(default)]
    pub error: Option<String>,
}

pub struct Calendar {
    path: PathBuf,
    state: Mutex<CalendarView>,
}

/// "2026-11-29T05:15:00-05:00" → UTC ms.
pub fn parse_time(s: &str) -> Option<i64> {
    let (date, rest) = s.split_once('T')?;
    let mut d = date.split('-').map(|x| x.parse::<i64>());
    let (y, mo, da) = (d.next()?.ok()?, d.next()?.ok()?, d.next()?.ok()?);
    let (time, sign, off) = match rest.rfind(['+', '-']) {
        Some(i) if i >= 5 => (&rest[..i], if &rest[i..i + 1] == "-" { -1 } else { 1 }, &rest[i + 1..]),
        _ => (rest.trim_end_matches('Z'), 1, "00:00"),
    };
    let mut t = time.split(':').map(|x| x.parse::<i64>());
    let (h, mi, se) = (t.next()?.ok()?, t.next()?.ok()?, t.next().and_then(|x| x.ok()).unwrap_or(0));
    let mut o = off.split(':').map(|x| x.parse::<i64>());
    let (oh, om) = (o.next()?.ok()?, o.next().and_then(|x| x.ok()).unwrap_or(0));
    // Days since 1970-01-01 (Howard Hinnant's algorithm).
    let yy = if mo <= 2 { y - 1 } else { y };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + da - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let local = ((days * 24 + h) * 60 + mi) * 60 + se;
    Some((local - sign * (oh * 3600 + om * 60)) * 1000)
}

fn convert(raw: Vec<FfEvent>) -> Vec<Event> {
    raw.into_iter()
        .filter_map(|e| {
            Some(Event {
                time: parse_time(&e.date)?,
                title: e.title,
                currency: e.country,
                impact: e.impact.to_lowercase(),
                forecast: e.forecast,
                previous: e.previous,
            })
        })
        .collect()
}

impl Calendar {
    pub fn open(path: PathBuf) -> Self {
        let state = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<CalendarView>(&s).ok())
            .unwrap_or_default();
        Self { path, state: Mutex::new(state) }
    }

    fn snapshot(&self) -> CalendarView {
        let s = self.state.lock().unwrap();
        CalendarView { events: s.events.clone(), fetched_at: s.fetched_at, error: s.error.clone() }
    }

    /// Events, downloading again when the copy is older than an hour (or `force`).
    pub async fn events(&self, http: &reqwest::Client, now: i64, force: bool) -> CalendarView {
        let fetched_at = self.state.lock().unwrap().fetched_at;
        if !force && now - fetched_at < REFRESH_MS {
            return self.snapshot();
        }
        let mut events = Vec::new();
        let mut error = None;
        for (i, url) in FEEDS.iter().enumerate() {
            let res = http.get(*url).header("User-Agent", "kxterminal").send().await;
            match res {
                Ok(r) if r.status().is_success() => match r.json::<Vec<FfEvent>>().await {
                    Ok(raw) => events.extend(convert(raw)),
                    Err(e) => error = Some(format!("calendar data unreadable: {e}")),
                },
                // Next week's feed only exists late in the week; that is not an error.
                Ok(r) if i > 0 && r.status().as_u16() == 404 => {}
                Ok(r) => error = Some(format!("calendar download failed: HTTP {}", r.status())),
                Err(e) => error = Some(format!("calendar download failed: {e}")),
            }
        }
        let mut s = self.state.lock().unwrap();
        if events.is_empty() {
            // Keep showing the last good copy; try again after a few minutes, not every call.
            s.error = error.or_else(|| Some("no calendar data".into()));
            s.fetched_at = now - REFRESH_MS + 5 * 60 * 1000;
        } else {
            events.sort_by_key(|e| e.time);
            events.dedup_by(|a, b| a.time == b.time && a.title == b.title && a.currency == b.currency);
            *s = CalendarView { events, fetched_at: now, error };
            if let Ok(json) = serde_json::to_string(&*s) {
                let tmp = self.path.with_extension("json.tmp");
                if std::fs::write(&tmp, json).and_then(|_| std::fs::rename(&tmp, &self.path)).is_err() {
                    log::warn!("saving calendar failed");
                }
            }
        }
        CalendarView { events: s.events.clone(), fetched_at: s.fetched_at, error: s.error.clone() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_feed_times_to_utc() {
        // 05:15 at UTC−5 = 10:15 UTC.
        assert_eq!(parse_time("2026-11-29T05:15:00-05:00"), Some(1_795_947_300_000));
        assert_eq!(parse_time("2026-11-29T10:15:00+00:00"), Some(1_795_947_300_000));
        assert_eq!(parse_time("2026-11-29T11:15:00+01:00"), Some(1_795_947_300_000));
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_time("nonsense"), None);
    }

    #[test]
    fn converts_feed_rows() {
        let raw: Vec<FfEvent> = serde_json::from_str(
            r#"[{"title":"CPI m/m","country":"USD","date":"2026-12-10T08:30:00-05:00","impact":"High","forecast":"0.3%","previous":"0.2%"},
                {"title":"bad","country":"USD","date":"oops","impact":"Low"}]"#,
        )
        .unwrap();
        let ev = convert(raw);
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].impact, "high");
        assert_eq!(ev[0].currency, "USD");
        assert_eq!(ev[0].forecast, "0.3%");
    }
}
