import { useEffect, useRef, useState } from "react";
import {
  ImportRow,
  Instrument,
  SearchResult,
  Ticker,
  WatchItem,
  formatPct,
  formatPrice,
  importTradingView,
  instrumentKey,
  isTauri,
  searchMarkets,
  symbolKey,
  toWatchItems,
} from "../lib/market";

type Props = {
  instruments: Instrument[];
  tickers: Record<string, Ticker>;
  activeKey: string | null;
  onSelect: (key: string) => void;
  /** Save a new watchlist (backend saves + streams it; preview just keeps it in memory). */
  onChange: (items: WatchItem[]) => Promise<void>;
};

/** Markets offered by search in the browser preview (no backend). */
const PREVIEW_SEARCH: SearchResult[] = [
  { exchange: "binance", symbol: "XRPUSDT", label: "XRPUSDT", group: "Crypto", detail: "XRP / USDT · Binance" },
  { exchange: "binance", symbol: "BNBUSDT", label: "BNBUSDT", group: "Crypto", detail: "BNB / USDT · Binance" },
  { exchange: "ig", symbol: "AUD/USD", label: "AUD/USD", group: "Forex", detail: "AUD/USD · IG" },
  { exchange: "ig", symbol: "US 500", label: "US 500", group: "Indices", detail: "US 500 Cash ($250) · IG" },
  { exchange: "ig", symbol: "Germany 40", label: "Germany 40", group: "Indices", detail: "Germany 40 Cash (E25) · IG" },
];

/** Remembers the previous value so prices can flash up/down on change. */
function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);
  useEffect(() => {
    ref.current = value;
  });
  return ref.current;
}

function PriceCell({ ticker }: { ticker?: Ticker }) {
  const prev = usePrevious(ticker?.last);
  if (!ticker) return <span className="muted">—</span>;
  const tick = prev === undefined || prev === ticker.last ? "" : ticker.last > prev ? "tick-up" : "tick-down";
  return (
    <span className="quote">
      <span key={ticker.last} className={`price ${tick}`}>{formatPrice(ticker.last)}</span>
      <span className={ticker.changePct >= 0 ? "chg up" : "chg down"}>{formatPct(ticker.changePct)}</span>
    </span>
  );
}

function AddMarket({ existing, onAdd, onClose }: { existing: Set<string>; onAdd: (r: SearchResult) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      return;
    }
    // Debounced: IG search counts against IG's per-minute request limit.
    const t = setTimeout(() => {
      if (!isTauri()) {
        setResults(PREVIEW_SEARCH.filter((r) => `${r.label} ${r.detail}`.toLowerCase().includes(q.toLowerCase())));
        return;
      }
      setBusy(true);
      searchMarkets(q)
        .then((r) => {
          setResults(r);
          setError(null);
        })
        .catch((e) => setError(String(e)))
        .finally(() => setBusy(false));
    }, 350);
    return () => clearTimeout(t);
  }, [query]);

  return (
    <div className="add-market">
      <input
        autoFocus
        placeholder="Search Binance and IG, e.g. BTC, AUD/USD, US 500, Apple"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
      />
      <div className="add-results">
        {busy && <div className="muted add-note">Searching…</div>}
        {error && <div className="ticket-error">{error}</div>}
        {!busy && query.trim().length >= 2 && results.length === 0 && !error && <div className="muted add-note">No markets found</div>}
        {results.map((r) => {
          const key = instrumentKey(r);
          const added = existing.has(key);
          return (
            <button key={key} className="add-result" disabled={added} onClick={() => onAdd(r)}>
              <span className="add-label">
                {r.label}
                <span className="muted">{r.detail}</span>
              </span>
              <span className="muted">{added ? "Added" : r.group}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ImportDialog({ current, onImport, onClose }: { current: WatchItem[]; onImport: (items: WatchItem[]) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const existing = new Set(current.map(instrumentKey));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const match = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = isTauri()
        ? await importTradingView(text)
        : text
            .split(/[,\n]/)
            .map((s) => s.trim())
            .filter((s) => s && !s.startsWith("###"))
            .map((s) => ({ source: s, item: null, note: "preview: matching needs the app" }));
      setRows(r);
      setPicked(new Set(r.flatMap((row, i) => (row.item && !existing.has(instrumentKey(row.item)) ? [i] : []))));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    if (!rows) return;
    const items = rows.flatMap((r, i) => (picked.has(i) && r.item ? [r.item] : []));
    setBusy(true);
    try {
      await onImport(items);
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  const matched = rows?.filter((r) => r.item).length ?? 0;

  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings import" role="dialog" aria-label="Import TradingView watchlist">
        <header className="settings-head">
          <span className="settings-title">Import from TradingView</span>
          <button className="ticket-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        {!rows ? (
          <>
            <p className="muted import-help">
              In TradingView open your watchlist menu (⋯ next to the list name) → <b>Export list</b>. Choose the downloaded
              .txt file, or paste its contents below.
            </p>
            <label className="file-pick">
              <input
                type="file"
                accept=".txt,text/plain"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) setText(await f.text());
                }}
              />
              <span>Choose .txt file…</span>
            </label>
            <textarea
              className="import-text"
              placeholder="###Crypto,BINANCE:BTCUSDT,###Forex,OANDA:EURUSD,TVC:GOLD"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            {error && <div className="ticket-error">{error}</div>}
            <footer className="settings-foot">
              <span className="muted">Forex, metals, oil, indices and shares match to IG; crypto to Binance.</span>
              <button className="position-order" disabled={!text.trim() || busy} onClick={match}>
                {busy ? "Matching…" : "Match symbols"}
              </button>
            </footer>
          </>
        ) : (
          <>
            <p className="muted import-help">
              {matched} of {rows.length} symbols matched. Choose which to add.
            </p>
            <div className="import-rows">
              {rows.map((r, i) => {
                const dup = r.item ? existing.has(instrumentKey(r.item)) : false;
                return (
                  <label key={i} className={r.item ? "import-row" : "import-row none"}>
                    <input
                      type="checkbox"
                      disabled={!r.item || dup}
                      checked={picked.has(i)}
                      onChange={(e) => {
                        const next = new Set(picked);
                        if (e.target.checked) next.add(i);
                        else next.delete(i);
                        setPicked(next);
                      }}
                    />
                    <span className="import-src">{r.source}</span>
                    <span className="import-arrow">→</span>
                    <span className="import-dst">
                      {r.item ? (
                        <>
                          {r.item.label} <span className="muted">· {r.item.group}</span>
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </span>
                    <span className="muted import-note">{dup ? "already in watchlist" : r.note}</span>
                  </label>
                );
              })}
            </div>
            {error && <div className="ticket-error">{error}</div>}
            <footer className="settings-foot">
              <button className="row-action" onClick={() => setRows(null)}>
                Back
              </button>
              <button className="position-order" disabled={picked.size === 0 || busy} onClick={add}>
                {busy ? "Adding…" : `Add ${picked.size} market${picked.size === 1 ? "" : "s"}`}
              </button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}

export function Watchlist({ instruments, tickers, activeKey, onSelect, onChange }: Props) {
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = [...new Set(instruments.map((i) => i.group))];
  const current = toWatchItems(instruments);
  const existing = new Set(instruments.map(instrumentKey));

  const save = (items: WatchItem[]) =>
    onChange(items).catch((e) => {
      setError(String(e));
      setTimeout(() => setError(null), 6000);
      throw e;
    });

  return (
    <aside className="watchlist">
      <div className="watchlist-head">
        <span className="panel-title">Watchlist</span>
        <span className="spacer" />
        <button className="mini-button" title="Import from TradingView" aria-label="Import from TradingView" onClick={() => setImporting(true)}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10" />
          </svg>
        </button>
        <button
          className={adding ? "mini-button on" : "mini-button"}
          title="Add market"
          aria-label="Add market"
          onClick={() => setAdding(!adding)}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
      </div>
      {error && <div className="ticket-error watch-error">{error}</div>}
      {adding && (
        <AddMarket
          existing={existing}
          onClose={() => setAdding(false)}
          onAdd={(r) => {
            const { detail: _detail, ...item } = r;
            save([...current, item]).then(() => onSelect(instrumentKey(item)));
          }}
        />
      )}
      {groups.map((g) => (
        <section key={g}>
          <div className="group">{g}</div>
          {instruments
            .filter((i) => i.group === g)
            .map((i) => {
              const key = instrumentKey(i);
              return (
                <div key={key} className={key === activeKey ? "row active" : "row"} onClick={() => onSelect(key)}>
                  <span className="row-label">{i.label}</span>
                  <PriceCell ticker={i.symbol ? tickers[symbolKey(i.exchange, i.symbol)] : undefined} />
                  <button
                    className="row-remove"
                    title={`Remove ${i.label}`}
                    aria-label={`Remove ${i.label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      save(current.filter((c) => instrumentKey(c) !== key)).catch(() => {});
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
        </section>
      ))}
      {instruments.length === 0 && <div className="panel-empty">Add markets with +</div>}
      {importing && <ImportDialog current={current} onImport={(items) => save([...current, ...items])} onClose={() => setImporting(false)} />}
    </aside>
  );
}
