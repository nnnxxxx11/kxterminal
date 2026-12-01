//! Minimal Lightstreamer TLCP 2.x client protocol (text over WebSocket), as used by IG.
//! Reference: Lightstreamer "TLCP Specifications" (TLCP-2.2.0), chapters 1, 3 and 4.
//! Only what we need: create a session, add subscriptions, decode updates.

use std::collections::HashMap;

/// Client id that the spec requires for all custom-developed clients.
pub const CLIENT_ID: &str = "mgQkwtwdysogQz2BJ4Ji%20kOj2Bg";
/// WebSocket subprotocols we can speak, best first.
pub const SUBPROTOCOLS: &str = "TLCP-2.2.0.lightstreamer.com, TLCP-2.1.0.lightstreamer.com";

/// Percent-encode the characters TLCP reserves in parameter values.
pub fn encode_value(v: &str) -> String {
    let mut out = String::with_capacity(v.len());
    for ch in v.chars() {
        match ch {
            '\r' | '\n' | '&' | '=' | '%' | '+' => out.push_str(&format!("%{:02X}", ch as u32)),
            _ => out.push(ch),
        }
    }
    out
}

/// Decode `%XX` sequences (UTF-8). Invalid sequences are kept as-is.
pub fn decode_value(v: &str) -> String {
    if !v.contains('%') {
        return v.to_string();
    }
    let bytes = v.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Some(b) = std::str::from_utf8(&bytes[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(b);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn create_session(user: &str, password: &str) -> String {
    format!(
        "create_session\r\nLS_cid={CLIENT_ID}&LS_user={}&LS_password={}&LS_send_sync=false",
        encode_value(user),
        encode_value(password)
    )
}

/// Rebind the current session on the same WebSocket (after a LOOP).
pub fn bind_session(session_id: &str) -> String {
    format!(
        "bind_session\r\nLS_session={}&LS_send_sync=false",
        encode_value(session_id)
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// One update per item event, none dropped (used for ticks and trade events).
    Distinct,
    /// Latest value per field, with a snapshot on subscribe (used for account balances).
    Merge,
}

pub fn subscribe(
    sub_id: u32,
    items: &[String],
    fields: &[&str],
    mode: Mode,
    snapshot: bool,
) -> String {
    let mode = match mode {
        Mode::Distinct => "DISTINCT",
        Mode::Merge => "MERGE",
    };
    format!(
        "control\r\nLS_reqId={sub_id}&LS_op=add&LS_subId={sub_id}&LS_group={}&LS_schema={}&LS_mode={mode}&LS_snapshot={snapshot}",
        encode_value(&items.join(" ")),
        encode_value(&fields.join(" ")),
    )
}

/// A server notification we care about. Everything else is `Other`.
#[derive(Debug, PartialEq)]
pub enum Notification {
    ConOk {
        session_id: String,
        keepalive_ms: u64,
    },
    ConErr {
        code: String,
        message: String,
    },
    /// Raw update: subscription id, 1-based item index, encoded field list.
    Update {
        sub_id: u32,
        item: u32,
        values: String,
    },
    ReqErr {
        code: String,
        message: String,
    },
    SubOk {
        sub_id: u32,
    },
    Loop,
    End {
        code: String,
        message: String,
    },
    Error {
        code: String,
        message: String,
    },
    Probe,
    Other,
}

/// Parse one CR-LF-free line.
pub fn parse_line(line: &str) -> Notification {
    let (tag, rest) = line.split_once(',').unwrap_or((line, ""));
    let mut args = rest.splitn(4, ',');
    let mut next = || args.next().unwrap_or("").to_string();
    match tag {
        "CONOK" => {
            let session_id = next();
            let _request_limit = next();
            let keepalive_ms = next().parse().unwrap_or(5_000);
            Notification::ConOk {
                session_id,
                keepalive_ms,
            }
        }
        "CONERR" => {
            let code = next();
            Notification::ConErr {
                code,
                message: decode_value(&next()),
            }
        }
        "U" => {
            let mut it = rest.splitn(3, ',');
            let sub_id = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
            let item = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
            Notification::Update {
                sub_id,
                item,
                values: it.next().unwrap_or("").to_string(),
            }
        }
        "REQERR" => {
            let _req = next();
            let code = next();
            Notification::ReqErr {
                code,
                message: decode_value(&next()),
            }
        }
        "SUBOK" => Notification::SubOk {
            sub_id: next().parse().unwrap_or(0),
        },
        "LOOP" => Notification::Loop,
        "END" => {
            let code = next();
            Notification::End {
                code,
                message: decode_value(&next()),
            }
        }
        "ERROR" => {
            let code = next();
            Notification::Error {
                code,
                message: decode_value(&next()),
            }
        }
        "PROBE" => Notification::Probe,
        _ => Notification::Other,
    }
}

/// Field state per (subscription, item), applying TLCP's delta encoding:
/// empty = unchanged, `#` = null, `$` = empty, `^N` = N unchanged fields.
#[derive(Default)]
pub struct ItemStates {
    states: HashMap<(u32, u32), Vec<Option<String>>>,
}

impl ItemStates {
    /// Apply an update and return the item's full current field values.
    pub fn apply(
        &mut self,
        sub_id: u32,
        item: u32,
        n_fields: usize,
        encoded: &str,
    ) -> &[Option<String>] {
        let fields = self
            .states
            .entry((sub_id, item))
            .or_insert_with(|| vec![None; n_fields]);
        let mut pos = 0;
        for raw in encoded.split('|') {
            if pos >= fields.len() {
                break;
            }
            if raw.is_empty() {
                pos += 1;
            } else if raw == "#" {
                fields[pos] = None;
                pos += 1;
            } else if raw == "$" {
                fields[pos] = Some(String::new());
                pos += 1;
            } else if let Some(n) = raw.strip_prefix('^').and_then(|n| n.parse::<usize>().ok()) {
                pos += n;
            } else {
                fields[pos] = Some(decode_value(raw));
                pos += 1;
            }
        }
        fields
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_reserved_characters() {
        assert_eq!(encode_value("CST-a+b|XST-c=d&e"), "CST-a%2Bb|XST-c%3Dd%26e");
    }

    #[test]
    fn decodes_percent_sequences() {
        assert_eq!(decode_value("a%7Cb%20c"), "a|b c");
        assert_eq!(decode_value("100%"), "100%");
        assert_eq!(decode_value("plain"), "plain");
    }

    #[test]
    fn builds_subscription_request() {
        let r = subscribe(
            2,
            &["CHART:A:TICK".into(), "CHART:B:TICK".into()],
            &["BID", "OFR"],
            Mode::Distinct,
            false,
        );
        assert_eq!(
            r,
            "control\r\nLS_reqId=2&LS_op=add&LS_subId=2&LS_group=CHART:A:TICK CHART:B:TICK&LS_schema=BID OFR&LS_mode=DISTINCT&LS_snapshot=false"
        );
    }

    #[test]
    fn parses_notifications() {
        assert_eq!(
            parse_line("CONOK,S1aa6c792585db57aT1726545,50000,5000,*"),
            Notification::ConOk {
                session_id: "S1aa6c792585db57aT1726545".into(),
                keepalive_ms: 5000
            }
        );
        assert_eq!(
            parse_line("CONERR,1,User/password check failed"),
            Notification::ConErr {
                code: "1".into(),
                message: "User/password check failed".into()
            }
        );
        assert_eq!(
            parse_line("U,3,1,20:00:33|3.04|0.0"),
            Notification::Update {
                sub_id: 3,
                item: 1,
                values: "20:00:33|3.04|0.0".into()
            }
        );
        assert_eq!(parse_line("PROBE"), Notification::Probe);
        assert_eq!(parse_line("LOOP,0"), Notification::Loop);
        assert_eq!(parse_line("SUBOK,1,2,4"), Notification::SubOk { sub_id: 1 });
    }

    #[test]
    fn applies_delta_encoding_from_spec_example() {
        // From the TLCP spec: U,3,1,20:00:33|3.04|0.0|2.41|3.67|3.03|3.04|#|#|$
        let mut s = ItemStates::default();
        let v = s
            .apply(3, 1, 10, "20:00:33|3.04|0.0|2.41|3.67|3.03|3.04|#|#|$")
            .to_vec();
        assert_eq!(v[0].as_deref(), Some("20:00:33"));
        assert_eq!(v[7], None);
        assert_eq!(v[9].as_deref(), Some(""));
        // U,3,1,20:00:54|3.07|0.98|||3.06|3.07|||Suspended
        let v = s
            .apply(3, 1, 10, "20:00:54|3.07|0.98|||3.06|3.07|||Suspended")
            .to_vec();
        assert_eq!(v[1].as_deref(), Some("3.07"));
        assert_eq!(v[3].as_deref(), Some("2.41"), "empty keeps old value");
        assert_eq!(v[9].as_deref(), Some("Suspended"));
        // caret skips
        let v = s.apply(3, 1, 10, "20:01:00|^8|Open").to_vec();
        assert_eq!(v[0].as_deref(), Some("20:01:00"));
        assert_eq!(v[1].as_deref(), Some("3.07"));
        assert_eq!(v[9].as_deref(), Some("Open"));
    }
}
