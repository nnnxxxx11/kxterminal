import { CaretDown, Check, DownloadSimple, ListBullets, Plus, X } from "@phosphor-icons/react";
import { useNow } from "../pro/live";
import { useEffect, useRef, useState } from "react";
import { FLAG_COLORS, insertByGroup, moveKey, newList, unusedKeys, type SortBy, type WatchList, type WatchLists } from "./lists";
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
  /** Save the streamed market list (backend saves + streams it; preview keeps it in memory). */
  onChange: (items: WatchItem[]) => Promise<void>;
  /** Named lists on top of the streamed markets. */
  lists: WatchLists;
  onLists: (w: WatchLists) => void;
};

/** Markets offered by search in the browser preview (no backend). */
export const PREVIEW_SEARCH: SearchResult[] = [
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
  if (!ticker) return <span className="skel" aria-label="Waiting for price" />;
  const tick = prev === undefined || prev === ticker.last ? "" : ticker.last > prev ? "tick-up" : "tick-down";
  return <span key={ticker.last} className={`price ${tick}`}>{formatPrice(ticker.last)}</span>;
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
            <X aria-hidden />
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
                        <span className="muted">-</span>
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

/** Touch screens: no drag-to-reorder (a long press would start a drag instead of scrolling). */
const LIVE = typeof window !== "undefined" && isTauri();
const STALE_MS = 5 * 60_000;
const TOUCH = typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;

export function Watchlist({ instruments, tickers, activeKey, onSelect, onChange, lists, onLists }: Props) {
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const now = useNow(10_000);
  // Menus are fixed-position (the sidebar is narrow and scrolls): x/y are viewport coordinates.
  const [menu, setMenu] = useState<null | { lists: true; x: number; y: number } | { key: string; x: number; y: number }>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropKey, setDropKey] = useState<string | null | undefined>(undefined);
  const current = toWatchItems(instruments);
  const byKey = new Map(instruments.map((i) => [instrumentKey(i), i]));
  const list = lists.lists.find((l) => l.id === lists.active) ?? lists.lists[0];
  const inList = new Set(list.keys);

  const save = (items: WatchItem[]) =>
    onChange(items).catch((e) => {
      setError(String(e));
      setTimeout(() => setError(null), 6000);
      throw e;
    });
  const setList = (patch: Partial<WatchList>) =>
    onLists({ ...lists, lists: lists.lists.map((l) => (l.id === list.id ? { ...l, ...patch } : l)) });

  /** Remove from this list; stop streaming it when no list uses it any more. */
  const remove = (key: string) => {
    const next = { ...lists, lists: lists.lists.map((l) => (l.id === list.id ? { ...l, keys: l.keys.filter((k) => k !== key) } : l)) };
    onLists(next);
    if (unusedKeys(next, [key]).length) save(current.filter((c) => instrumentKey(c) !== key)).catch(() => {});
  };

  // Rows: this list's markets, filtered and sorted.
  const q = filter.trim().toLowerCase();
  const tick = (i: Instrument) => (i.symbol ? tickers[symbolKey(i.exchange, i.symbol)] : undefined);
  let rows = list.keys.map((k) => byKey.get(k)).filter((i): i is Instrument => !!i);
  if (q) rows = rows.filter((i) => `${i.label} ${i.symbol ?? ""} ${i.group}`.toLowerCase().includes(q));
  if (list.sort !== "manual") {
    const val = (i: Instrument): number | string =>
      list.sort === "name" ? i.label.toLowerCase() : list.sort === "change" ? (tick(i)?.changePct ?? -Infinity) : (tick(i)?.quoteVolume ?? -Infinity);
    rows = rows.slice().sort((a, b) => {
      const x = val(a), y = val(b);
      const c = typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number);
      return list.desc ? -c : c;
    });
  }
  const manual = list.sort === "manual" && !q;
  const groupCount = new Map<string, number>();
  for (const r of rows) groupCount.set(r.group, (groupCount.get(r.group) ?? 0) + 1);
  const cols = lists.columns;
  const sortBy = (s: SortBy) => setList(list.sort === s ? (list.desc ? { sort: "manual", desc: false } : { desc: true }) : { sort: s, desc: s !== "name" });
  const arrow = (s: SortBy) => (list.sort === s ? (list.desc ? " ↓" : " ↑") : "");

  return (
    <aside className="watchlist">
      <div className="watchlist-head">
        <div className="list-tabs" role="tablist" aria-label="Watch lists">
          {lists.lists.map((l) => (
            <button key={l.id} role="tab" aria-selected={l.id === list.id} className="list-tab"
              onClick={() => onLists({ ...lists, active: l.id })}>{l.name}</button>
          ))}
        </div>
        <button className="mini-button" title="Manage lists and columns" aria-label="Manage lists" aria-haspopup="menu"
          aria-expanded={!!menu && "lists" in menu} onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu(menu && "lists" in menu ? null : { lists: true, x: r.left, y: r.bottom + 4 });
          }}>
          <CaretDown size={12} aria-hidden />
        </button>
        <button className="mini-button" title="Import from TradingView" aria-label="Import from TradingView" onClick={() => setImporting(true)}>
          <DownloadSimple aria-hidden />
        </button>
        <button
          className={adding ? "mini-button on" : "mini-button"}
          title="Add market (or just start typing anywhere)"
          aria-label="Add market"
          onClick={() => setAdding(!adding)}
        >
          <Plus aria-hidden />
        </button>
      </div>
      {menu && "lists" in menu && (
        <ListsMenu
          x={menu.x}
          y={menu.y}
          lists={lists}
          onClose={() => setMenu(null)}
          onChange={(next, removedKeys) => {
            onLists(next);
            const drop = unusedKeys(next, removedKeys);
            if (drop.length) save(current.filter((c) => !drop.includes(instrumentKey(c)))).catch(() => {});
          }}
        />
      )}
      {error && <div className="ticket-error watch-error">{error}</div>}
      {adding && (
        <AddMarket
          existing={inList}
          onClose={() => setAdding(false)}
          onAdd={(r) => {
            const { detail: _detail, ...item } = r;
            const key = instrumentKey(item);
            setList({ keys: insertByGroup(list.keys, key, item.group, (k) => byKey.get(k)?.group) });
            (byKey.has(key) ? Promise.resolve() : save([...current, item])).then(() => onSelect(key)).catch(() => {});
          }}
        />
      )}
      <input className="watch-filter" placeholder={`Filter ${list.name}`} value={filter} onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setFilter("")} aria-label="Filter watchlist" />
      <div className="watch-cols">
        <button onClick={() => sortBy("name")}>Symbol{arrow("name")}</button>
        <span className="spacer" />
        <span>Last</span>
        {cols.change && <button onClick={() => sortBy("change")}>Chg%{arrow("change")}</button>}
        {cols.changeAbs && <span className="wcol">Chg</span>}
        {cols.volume && <button onClick={() => sortBy("volume")}>Vol{arrow("volume")}</button>}
      </div>
      {rows.map((i, idx) => {
        const key = instrumentKey(i);
        const t = tick(i);
        // No price for 5 minutes in the app: the market is closed or paused (design "Market closed").
        const closed = LIVE && !!t && now - t.time > STALE_MS;
        // Section headers by market group while the list is in its own order.
        const header = manual && (idx === 0 || rows[idx - 1].group !== i.group) ? i.group : null;
        return (
          <div key={key}>
            {header && <div className="group">{header}<span className="group-count">{groupCount.get(header) ?? 0}</span></div>}
            <div
              className={`row${key === activeKey ? " active" : ""}${closed ? " closed" : ""}${dropKey === key && dragKey !== key ? " drop-before" : ""}`}
              draggable={manual && !TOUCH}
              onDragStart={(e) => {
                setDragKey(key);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (!dragKey) return;
                e.preventDefault();
                setDropKey(key);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragKey && dragKey !== key) setList({ keys: moveKey(list.keys, dragKey, key) });
                setDragKey(null);
                setDropKey(undefined);
              }}
              onDragEnd={() => {
                setDragKey(null);
                setDropKey(undefined);
              }}
              onClick={() => onSelect(key)}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ key, x: e.clientX, y: e.clientY });
              }}
            >
              {list.flags[key] && <span className="row-flag" style={{ background: list.flags[key] }} />}
              <span className="row-label">{i.label}</span>
              <span className="quote">
                <PriceCell ticker={t} />
                {cols.change && (closed ? <span className="chg muted">Closed</span>
                  : <span className={!t ? "chg muted" : t.changePct >= 0 ? "chg up" : "chg down"}>{t ? formatPct(t.changePct) : <span className="skel short" />}</span>)}
                {cols.changeAbs && (
                  <span className={!t ? "wcol muted" : t.last - t.open >= 0 ? "wcol up" : "wcol down"}>
                    {t ? `${t.last - t.open >= 0 ? "+" : "−"}${formatPrice(Math.abs(t.last - t.open))}` : "-"}
                  </span>
                )}
                {cols.volume && <span className="wcol muted">{t ? compact(t.quoteVolume || t.volume) : "-"}</span>}
              </span>
              <button
                className="row-remove"
                title={`Remove ${i.label} from ${list.name}`}
                aria-label={`Remove ${i.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  remove(key);
                }}
              >
                <X aria-hidden />
              </button>
            </div>
          </div>
        );
      })}
      {dragKey && manual && (
        <div className={dropKey === null ? "row-dropzone over" : "row-dropzone"}
          onDragOver={(e) => { e.preventDefault(); setDropKey(null); }}
          onDrop={(e) => { e.preventDefault(); setList({ keys: moveKey(list.keys, dragKey, null) }); setDragKey(null); setDropKey(undefined); }} />
      )}
      {list.keys.length === 0 && !adding && (
        <div className="watch-empty">
          <ListBullets aria-hidden />
          <b>This list is empty</b>
          <span>Add markets to follow them here, or just start typing a symbol.</span>
          <button className="tk-btn" onClick={() => setAdding(true)}><Plus aria-hidden /> Add market</button>
        </div>
      )}
      {list.keys.length > 0 && rows.length === 0 && <div className="panel-empty">No match for “{filter}”</div>}
      {menu && "key" in menu && (
        <RowMenu
          x={menu.x}
          y={menu.y}
          flag={list.flags[menu.key]}
          otherLists={lists.lists.filter((l) => l.id !== list.id)}
          onFlag={(c) => {
            const flags = { ...list.flags };
            if (c) flags[menu.key] = c;
            else delete flags[menu.key];
            setList({ flags });
          }}
          onCopyTo={(id) => onLists({ ...lists, lists: lists.lists.map((l) => (l.id === id && !l.keys.includes(menu.key) ? { ...l, keys: [...l.keys, menu.key] } : l)) })}
          onRemove={() => remove(menu.key)}
          onClose={() => setMenu(null)}
        />
      )}
      {importing && (
        <ImportDialog
          current={current}
          onImport={async (items) => {
            await save([...current, ...items.filter((i) => !byKey.has(instrumentKey(i)))]);
            setList({ keys: [...list.keys, ...items.map(instrumentKey).filter((k) => !inList.has(k))] });
          }}
          onClose={() => setImporting(false)}
        />
      )}
    </aside>
  );
}

const compact = (v: number) => v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** Closes on outside click / Esc. */
function useDismiss(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const t = setTimeout(() => window.addEventListener("pointerdown", down, true), 0);
    window.addEventListener("keydown", key);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);
  return ref;
}

/** Switch, create, rename, delete lists; choose columns. */
function ListsMenu({ x, y, lists, onChange, onClose }: { x: number; y: number; lists: WatchLists; onChange: (w: WatchLists, removedKeys: string[]) => void; onClose: () => void }) {
  const ref = useDismiss(onClose);
  const active = lists.lists.find((l) => l.id === lists.active) ?? lists.lists[0];
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const create = () => {
    const l = newList(`List ${lists.lists.length + 1}`);
    onChange({ ...lists, lists: [...lists.lists, l], active: l.id }, []);
    setRenaming(l.id);
    setName(l.name);
  };
  const commit = () => {
    if (renaming && name.trim()) onChange({ ...lists, lists: lists.lists.map((l) => (l.id === renaming ? { ...l, name: name.trim().slice(0, 40) } : l)) }, []);
    setRenaming(null);
  };
  return (
    <div className="watch-menu" ref={ref} role="menu" style={{ left: x, top: y }}>
      {lists.lists.map((l) =>
        renaming === l.id ? (
          <input key={l.id} className="watch-rename" autoFocus value={name} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setName(e.target.value)} onBlur={commit}
            onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") { e.stopPropagation(); setRenaming(null); } }} />
        ) : (
          <button key={l.id} role="menuitemradio" aria-checked={l.id === active.id}
            onClick={() => { onChange({ ...lists, active: l.id }, []); onClose(); }}
            onDoubleClick={() => { setRenaming(l.id); setName(l.name); }}>
            <span className="context-check">{l.id === active.id ? <Check aria-hidden /> : null}</span>
            <span className="context-label">{l.name}</span>
            <span className="context-hint">{l.keys.length}</span>
          </button>
        ),
      )}
      <div className="context-sep" />
      <button onClick={create}><span className="context-check" />New list</button>
      <button onClick={() => { setRenaming(active.id); setName(active.name); }}><span className="context-check" />Rename “{active.name}”</button>
      <button disabled={lists.lists.length < 2} onClick={() => {
        if (!window.confirm(`Delete the list “${active.name}”?`)) return;
        const rest = lists.lists.filter((l) => l.id !== active.id);
        onChange({ ...lists, lists: rest, active: rest[0].id }, active.keys);
        onClose();
      }}><span className="context-check" />Delete “{active.name}”</button>
      <div className="context-sep" />
      <span className="layout-head">Columns</span>
      {([["change", "Change %"], ["changeAbs", "Change"], ["volume", "Volume (24h)"]] as const).map(([k, label]) => (
        <button key={k} role="menuitemcheckbox" aria-checked={lists.columns[k]}
          onClick={() => onChange({ ...lists, columns: { ...lists.columns, [k]: !lists.columns[k] } }, [])}>
          <span className="context-check">{lists.columns[k] ? <Check aria-hidden /> : null}</span>{label}
        </button>
      ))}
    </div>
  );
}

/** Right-click on a market: flag colour, copy to another list, remove. */
function RowMenu({ x, y, flag, otherLists, onFlag, onCopyTo, onRemove, onClose }: {
  x: number; y: number; flag?: string; otherLists: WatchList[];
  onFlag: (c: string | null) => void; onCopyTo: (id: string) => void; onRemove: () => void; onClose: () => void;
}) {
  const ref = useDismiss(onClose);
  return (
    <div className="watch-menu" ref={ref} role="menu" style={{ left: Math.min(x, window.innerWidth - 240), top: Math.min(y, window.innerHeight - 260) }}>
      <span className="layout-head">Flag</span>
      <div className="flag-row">
        {FLAG_COLORS.map((c) => (
          <button key={c} aria-label={`Flag ${c}`} aria-pressed={flag === c} style={{ background: c }} onClick={() => { onFlag(flag === c ? null : c); onClose(); }} />
        ))}
        <button aria-label="No flag" className="flag-none" onClick={() => { onFlag(null); onClose(); }}><X size={12} aria-hidden /></button>
      </div>
      {otherLists.length > 0 && <div className="context-sep" />}
      {otherLists.map((l) => (
        <button key={l.id} onClick={() => { onCopyTo(l.id); onClose(); }}><span className="context-check" />Add to “{l.name}”</button>
      ))}
      <div className="context-sep" />
      <button onClick={() => { onRemove(); onClose(); }}><span className="context-check" />Remove from list</button>
    </div>
  );
}
