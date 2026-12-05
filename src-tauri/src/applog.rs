//! Minimal logger: info and above to stderr and to `kxterminal.log` in the app data folder,
//! so problems can be read on any platform (the iOS app has no terminal).

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

struct AppLog {
    file: Mutex<Option<File>>,
}

impl log::Log for AppLog {
    fn enabled(&self, m: &log::Metadata) -> bool {
        m.level() <= log::Level::Info && m.target().starts_with("kxterminal")
    }

    fn log(&self, r: &log::Record) {
        if !self.enabled(r.metadata()) {
            return;
        }
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let line = format!("{secs} {} {}: {}\n", r.level(), r.target(), r.args());
        eprint!("{line}");
        if let Ok(mut guard) = self.file.lock()
            && let Some(f) = guard.as_mut()
        {
            let _ = f.write_all(line.as_bytes());
        }
    }

    fn flush(&self) {}
}

/// Start logging; the file is started fresh when it grows past 2 MB.
pub fn init(dir: &Path) {
    let path = dir.join("kxterminal.log");
    if std::fs::metadata(&path).map(|m| m.len() > 2_000_000).unwrap_or(false) {
        let _ = std::fs::remove_file(&path);
    }
    let file = std::fs::create_dir_all(dir).ok().and_then(|_| OpenOptions::new().create(true).append(true).open(&path).ok());
    let logger = Box::leak(Box::new(AppLog { file: Mutex::new(file) }));
    if log::set_logger(logger).is_ok() {
        log::set_max_level(log::LevelFilter::Info);
    }
}

/// An error with all its causes, e.g. "error sending request: connect: dns error: …".
pub fn chain(e: &dyn std::error::Error) -> String {
    let mut s = e.to_string();
    let mut src = e.source();
    while let Some(x) = src {
        let t = x.to_string();
        if !s.contains(&t) {
            s.push_str(": ");
            s.push_str(&t);
        }
        src = x.source();
    }
    s
}
