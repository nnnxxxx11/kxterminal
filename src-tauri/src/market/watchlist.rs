//! The user's watchlist: saved to `<app data>/watchlist.json`, plus parsing and matching of
//! TradingView watchlist exports ("Export list…" in TradingView's watchlist menu).

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::model::{Exchange, Instrument};

/// One saved watchlist entry. `symbol` is the provider's own code (Binance pair or IG epic).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WatchItem {
    pub group: String,
    pub label: String,
    pub exchange: Exchange,
    pub symbol: String,
}

impl From<WatchItem> for Instrument {
    fn from(w: WatchItem) -> Self {
        Instrument {
            group: w.group,
            label: w.label,
            exchange: w.exchange,
            symbol: Some(w.symbol),
        }
    }
}

/// Saved watchlist, or `None` if there is none yet (first start) or it can't be read.
pub fn load(path: &Path) -> Option<Vec<WatchItem>> {
    let text = std::fs::read_to_string(path).ok()?;
    match serde_json::from_str::<Vec<WatchItem>>(&text) {
        Ok(items) => Some(items),
        Err(e) => {
            log::error!("watchlist file unreadable ({e}); starting with defaults");
            None
        }
    }
}

/// Save via a temp file so a crash never leaves half a file.
pub fn save(path: &Path, items: &[WatchItem]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    }
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| format!("cannot write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("cannot save {}: {e}", path.display()))
}

/// Drop duplicates (same exchange + symbol, first one wins) and empty entries.
pub fn dedupe(items: Vec<WatchItem>) -> Vec<WatchItem> {
    let mut seen = std::collections::HashSet::new();
    items
        .into_iter()
        .filter(|i| !i.symbol.trim().is_empty())
        .filter(|i| seen.insert((i.exchange, i.symbol.clone())))
        .collect()
}

/// Watchlist group for an IG market, from its instrument type and name.
pub fn ig_group(instrument_type: &str, name: &str) -> String {
    let n = name.to_ascii_lowercase();
    // IG files spot gold/silver under CURRENCIES, so the name decides first.
    if ["spot gold", "spot silver", "platinum", "palladium"]
        .iter()
        .any(|m| n.contains(m))
    {
        return "Metals".into();
    }
    if ["crude", "brent"].iter().any(|m| n.contains(m)) {
        return "Oil".into();
    }
    match instrument_type {
        "CURRENCIES" => "Forex",
        "INDICES" => "Indices",
        "SHARES" => "Stocks",
        "CRYPTOCURRENCIES" | "CRYPTOCURRENCY" => "Crypto",
        "COMMODITIES"
            if ["gold", "silver", "platinum", "palladium", "copper"]
                .iter()
                .any(|m| n.contains(m)) =>
        {
            "Metals"
        }
        "COMMODITIES"
            if ["oil", "crude", "brent", "gas", "gasoline"]
                .iter()
                .any(|m| n.contains(m)) =>
        {
            "Oil"
        }
        "COMMODITIES" => "Commodities",
        _ => "Other",
    }
    .to_string()
}

/// Short watchlist label from an IG instrument name: "US 500 Cash ($250)" → "US 500",
/// "Apple Inc (24 Hours)" → "Apple Inc", "Oil - US Crude ($10)" → "Oil - US Crude".
pub fn ig_label(name: &str) -> String {
    let mut s = name.trim();
    if let Some(i) = s.rfind(" (")
        && s.ends_with(')')
    {
        s = &s[..i];
    }
    s.strip_suffix(" Cash").unwrap_or(s).trim().to_string()
}

// ---- TradingView import --------------------------------------------------------

/// One entry of a TradingView watchlist export.
#[derive(Clone, Debug, PartialEq)]
pub struct TvSymbol {
    /// Section the symbol was under ("###Crypto" → "Crypto"), if any.
    pub section: Option<String>,
    /// TradingView exchange prefix, e.g. "OANDA" in "OANDA:EURUSD" (may be empty).
    pub exchange: String,
    pub ticker: String,
}

impl TvSymbol {
    pub fn full(&self) -> String {
        if self.exchange.is_empty() {
            self.ticker.clone()
        } else {
            format!("{}:{}", self.exchange, self.ticker)
        }
    }
}

/// Parse TradingView's export: comma- and/or newline-separated symbols, with optional
/// `###Section` headers, e.g. `###Crypto,BINANCE:BTCUSDT,###Forex,OANDA:EURUSD`.
pub fn parse_tradingview(text: &str) -> Vec<TvSymbol> {
    let mut section = None;
    let mut out = Vec::new();
    for raw in text.split([',', '\n', '\r']) {
        let item = raw.trim().trim_start_matches('\u{feff}');
        if item.is_empty() {
            continue;
        }
        if let Some(name) = item.strip_prefix("###") {
            let name = name.trim();
            section = (!name.is_empty()).then(|| name.to_string());
            continue;
        }
        let (exchange, ticker) = item.split_once(':').unwrap_or(("", item));
        let ticker = ticker.trim().to_ascii_uppercase();
        if ticker.is_empty() {
            continue;
        }
        out.push(TvSymbol {
            section: section.clone(),
            exchange: exchange.trim().to_ascii_uppercase(),
            ticker,
        });
    }
    out
}

/// Where to look for a TradingView symbol.
#[derive(Clone, Debug, PartialEq)]
pub enum Candidate {
    /// A Binance spot pair.
    Binance(String),
    /// IG epics to check, best first.
    IgEpics(Vec<String>),
    /// Search IG for this term.
    IgSearch(String),
    /// A Capital.com epic (TradingView's `CAPITALCOM:` tickers use Capital.com's own codes).
    CapitalEpic(String),
    /// Not something kxterminal can show (yet).
    Unsupported(&'static str),
}

const CRYPTO_EXCHANGES: &[&str] = &[
    "BINANCE",
    "BINANCEUS",
    "COINBASE",
    "BYBIT",
    "KRAKEN",
    "OKX",
    "BITSTAMP",
    "BITGET",
    "KUCOIN",
    "MEXC",
    "GEMINI",
    "BITFINEX",
    "GATEIO",
    "HTX",
    "HUOBI",
    "CRYPTO",
    "BITMEX",
    "DERIBIT",
    "PHEMEX",
    "POLONIEX",
];

const CURRENCIES: &[&str] = &[
    "USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD", "CAD", "SEK", "NOK", "DKK", "PLN", "HUF",
    "CZK", "TRY", "ZAR", "MXN", "SGD", "HKD", "CNH", "ILS",
];

/// Common TradingView tickers for metals, oil and indices → IG epic or search term.
fn alias(ticker: &str) -> Option<Candidate> {
    let epic = |e: &str| Some(Candidate::IgEpics(vec![e.to_string()]));
    let search = |s: &str| Some(Candidate::IgSearch(s.to_string()));
    match ticker {
        "XAUUSD" | "GOLD" | "GC1!" | "XAU" => epic("CS.D.CFDGOLD.CFDGC.IP"),
        "XAGUSD" | "SILVER" | "SI1!" | "XAG" => epic("CS.D.CFDSILVER.CFDSI.IP"),
        "USOIL" | "WTI" | "CL1!" | "WTICOUSD" | "USOUSD" | "XTIUSD" => epic("CC.D.CL.UNC.IP"),
        "UKOIL" | "BRENT" | "BZ1!" | "BCOUSD" | "UKOUSD" | "XBRUSD" => epic("CC.D.LCO.UNC.IP"),
        "SPX" | "SPX500" | "US500" | "SPXUSD" | "ES1!" | "SP500" => search("US 500"),
        "NDX" | "NAS100" | "US100" | "NSXUSD" | "NQ1!" | "USTEC" => search("US Tech 100"),
        "DJI" | "US30" | "YM1!" | "DJ30" | "WS30" => search("Wall Street"),
        "DAX" | "DE40" | "GER40" | "DEU40" | "GER30" | "DE30" | "FDAX1!" => search("Germany 40"),
        "UK100" | "FTSE" | "UKX" | "FTSE100" => search("FTSE 100"),
        "NI225" | "JP225" | "NKY" | "JPN225" | "NK1!" => search("Japan 225"),
        "FRA40" | "CAC40" | "PX1" | "FR40" => search("France 40"),
        "EU50" | "SX5E" | "EUSTX50" | "STOXX50E" => search("EU Stocks 50"),
        "VIX" => search("Volatility Index"),
        "DXY" => search("US Dollar Basket"),
        _ => None,
    }
}

/// Decide where a TradingView symbol most likely lives.
pub fn classify(s: &TvSymbol) -> Candidate {
    let t = s.ticker.as_str();
    if s.exchange == "CAPITALCOM" {
        return Candidate::CapitalEpic(t.to_string());
    }
    if s.exchange == "CRYPTOCAP" {
        return Candidate::Unsupported("market-cap indexes are not tradable");
    }
    if CRYPTO_EXCHANGES.contains(&s.exchange.as_str()) {
        // Perpetuals ("BTCUSDT.P", "BTCUSDTPERP") map to the spot pair.
        let mut pair = t
            .trim_end_matches(".P")
            .trim_end_matches("PERP")
            .to_string();
        // Fiat USD pairs (Coinbase/Kraken "BTCUSD") → the USDT pair on Binance.
        if pair.ends_with("USD") {
            pair.push('T');
        }
        return Candidate::Binance(pair);
    }
    if let Some(c) = alias(t) {
        return c;
    }
    if t.len() == 6 && t.chars().all(|c| c.is_ascii_alphabetic()) {
        let (a, b) = t.split_at(3);
        if CURRENCIES.contains(&a) && CURRENCIES.contains(&b) {
            return Candidate::IgEpics(vec![
                format!("CS.D.{t}.CFD.IP"),
                format!("CS.D.{t}.MINI.IP"),
            ]);
        }
    }
    if t.ends_with("1!") || t.ends_with("2!") {
        return Candidate::Unsupported("futures contracts are not supported yet");
    }
    Candidate::IgSearch(t.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sections_and_mixed_separators() {
        let list = parse_tradingview(
            "\u{feff}###Crypto,BINANCE:BTCUSDT,BINANCE:ETHUSDT\n###Forex,OANDA:EURUSD,\nTVC:GOLD,AAPL",
        );
        assert_eq!(list.len(), 5);
        assert_eq!(
            list[0],
            TvSymbol {
                section: Some("Crypto".into()),
                exchange: "BINANCE".into(),
                ticker: "BTCUSDT".into()
            }
        );
        assert_eq!(list[2].section.as_deref(), Some("Forex"));
        assert_eq!(list[3].full(), "TVC:GOLD");
        assert_eq!(
            list[4],
            TvSymbol {
                section: Some("Forex".into()),
                exchange: "".into(),
                ticker: "AAPL".into()
            }
        );
    }

    fn c(s: &str) -> Candidate {
        classify(&parse_tradingview(s)[0])
    }

    #[test]
    fn classifies_crypto_to_binance() {
        assert_eq!(c("BINANCE:BTCUSDT"), Candidate::Binance("BTCUSDT".into()));
        assert_eq!(c("BYBIT:ETHUSDT.P"), Candidate::Binance("ETHUSDT".into()));
        assert_eq!(c("COINBASE:SOLUSD"), Candidate::Binance("SOLUSDT".into()));
        assert!(matches!(c("CRYPTOCAP:TOTAL"), Candidate::Unsupported(_)));
        assert_eq!(
            c("CAPITALCOM:US500"),
            Candidate::CapitalEpic("US500".into())
        );
    }

    #[test]
    fn classifies_fx_metals_oil_and_indices_to_ig() {
        assert_eq!(
            c("OANDA:EURUSD"),
            Candidate::IgEpics(vec![
                "CS.D.EURUSD.CFD.IP".into(),
                "CS.D.EURUSD.MINI.IP".into()
            ])
        );
        assert_eq!(
            c("FX:AUDJPY"),
            Candidate::IgEpics(vec![
                "CS.D.AUDJPY.CFD.IP".into(),
                "CS.D.AUDJPY.MINI.IP".into()
            ])
        );
        assert_eq!(
            c("OANDA:XAUUSD"),
            Candidate::IgEpics(vec!["CS.D.CFDGOLD.CFDGC.IP".into()])
        );
        assert_eq!(
            c("TVC:UKOIL"),
            Candidate::IgEpics(vec!["CC.D.LCO.UNC.IP".into()])
        );
        assert_eq!(c("SP:SPX"), Candidate::IgSearch("US 500".into()));
        assert_eq!(c("XETR:DAX"), Candidate::IgSearch("Germany 40".into()));
        assert_eq!(c("NASDAQ:AAPL"), Candidate::IgSearch("AAPL".into()));
        assert!(matches!(c("CME_MINI:ES2!"), Candidate::Unsupported(_)));
        // Not a currency pair, just six letters.
        assert_eq!(c("NASDAQ:GOOGLX"), Candidate::IgSearch("GOOGLX".into()));
    }

    #[test]
    fn ig_labels_and_groups() {
        assert_eq!(ig_label("US 500 Cash ($250)"), "US 500");
        assert_eq!(ig_label("Apple Inc (24 Hours)"), "Apple Inc");
        assert_eq!(ig_label("EUR/USD"), "EUR/USD");
        assert_eq!(ig_group("COMMODITIES", "Spot Gold"), "Metals");
        assert_eq!(
            ig_group("CURRENCIES", "Spot Gold"),
            "Metals",
            "IG lists spot gold as a currency"
        );
        assert_eq!(ig_group("CURRENCIES", "EUR/USD"), "Forex");
        assert_eq!(ig_group("COMMODITIES", "Oil - Brent Crude ($10)"), "Oil");
        assert_eq!(ig_group("INDICES", "Germany 40 Cash"), "Indices");
        assert_eq!(ig_group("WHATEVER", "x"), "Other");
    }

    #[test]
    fn dedupe_keeps_first() {
        let item = |g: &str, s: &str| WatchItem {
            group: g.into(),
            label: s.into(),
            exchange: Exchange::Binance,
            symbol: s.into(),
        };
        let out = dedupe(vec![
            item("A", "BTCUSDT"),
            item("B", "BTCUSDT"),
            item("A", "ETHUSDT"),
            item("A", " "),
        ]);
        assert_eq!(
            out.iter()
                .map(|i| (i.group.as_str(), i.symbol.as_str()))
                .collect::<Vec<_>>(),
            [("A", "BTCUSDT"), ("A", "ETHUSDT")]
        );
    }

    #[test]
    fn save_and_load_round_trip() {
        let dir = std::env::temp_dir().join(format!("kx-watchlist-{}", std::process::id()));
        let path = dir.join("watchlist.json");
        let items = vec![WatchItem {
            group: "Forex".into(),
            label: "EUR/USD".into(),
            exchange: Exchange::Ig,
            symbol: "CS.D.EURUSD.CFD.IP".into(),
        }];
        save(&path, &items).unwrap();
        assert_eq!(load(&path), Some(items));
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(load(&path), None);
        let _ = std::fs::remove_dir_all(dir);
    }
}
