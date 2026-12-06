import { MagnifyingGlass } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatPct,
  formatPrice,
  instrumentKey,
  isTauri,
  searchMarkets,
  symbolKey,
  type Instrument,
  type SearchResult,
  type Ticker,
  type Timeframe,
  type WatchItem,
} from "./lib/market";
import { PREVIEW_SEARCH } from "./watchlist/Watchlist";

/** Timeframes the switcher offers (every provider supports these, 1s Binance only). */
export const SWITCH_TIMEFRAMES: Timeframe[] = ["1s", "1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];
const TF_NAMES: Record<string, string> = { s: "second", m: "minute", h: "hour", d: "day", w: "week" };

/**
 * "15" → 15m, "4h" → 4h, "d" / "1D" → 1d, "w" → 1w, "60" → 1h (TradingView: digits are minutes).
 * Returns null when the text is not a timeframe.
 */
export function parseTimeframe(text: string): Timeframe | null {
  const t = text.trim().toLowerCase();
  if (t === "d") return "1d";
  if (t === "w") return "1w";
  const m = /^(\d+)\s*([smhdw]?)$/.exec(t);
  if (!m) return null;
  let n = Number(m[1]);
  let unit = m[2] || "m";
  if (unit === "m" && n >= 60 && n % 60 === 0) {
    n /= 60;
    unit = "h";
  }
  if (unit === "h" && n === 24) return "1d";
  const tf = `${n}${unit}` as Timeframe;
  return SWITCH_TIMEFRAMES.includes(tf) ? tf : null;
}

const tfLabel = (tf: Timeframe) => {
  const n = parseInt(tf, 10);
  const u = TF_NAMES[tf.slice(-1)];
  return `${n} ${u}${n === 1 ? "" : "s"}`;
};

/** An option or action the switcher can run (chart toggles, indicators, settings). */
export type Command = {
  id: string;
  /** Shown left, e.g. "Chart" or "Sessions". */
  group: string;
  label: string;
  /** On / off state for toggles; undefined for plain actions. */
  checked?: boolean;
  /** Extra words to match ("hide", "show"). */
  keywords?: string;
  run: () => void;
};

/** Commands whose group, label or keywords contain every word of the query. */
export function matchCommands(commands: Command[], query: string, limit = 16): Command[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hay = (c: Command) => `${c.group} ${c.label} ${c.keywords ?? ""}`.toLowerCase();
  return commands
    .filter((c) => words.every((w) => hay(c).includes(w)))
    // Label starting with the query first.
    .sort((a, b) => Number(!a.label.toLowerCase().startsWith(words[0])) - Number(!b.label.toLowerCase().startsWith(words[0])))
    .slice(0, limit);
}

type Item =
  | { kind: "tf"; tf: Timeframe }
  | { kind: "cmd"; cmd: Command }
  | { kind: "local"; inst: Instrument }
  | { kind: "remote"; r: SearchResult };

type Props = {
  initial: string;
  instruments: Instrument[];
  tickers: Record<string, Ticker>;
  activeKey: string | null;
  timeframe: Timeframe;
  onSymbol: (key: string) => void;
  /** A market that is not in any watchlist yet: add it (to the shown list) and open it. */
  onAdd: (item: WatchItem) => void;
  onTimeframe: (tf: Timeframe) => void;
  commands?: Command[];
  onClose: () => void;
};

/** TradingView-style quick switcher: start typing anywhere to change market or timeframe. */
export function QuickSwitcher({ initial, instruments, tickers, activeKey, timeframe, onSymbol, onAdd, onTimeframe, commands = [], onClose }: Props) {
  const [query, setQuery] = useState(initial);
  const [remote, setRemote] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  // Provider search (debounced: IG counts searches against a per-minute limit).
  useEffect(() => {
    const q = query.trim();
    setRemote([]);
    if (q.length < 2 || parseTimeframe(q)) return;
    const t = setTimeout(() => {
      if (!isTauri()) {
        setRemote(PREVIEW_SEARCH.filter((r) => `${r.label} ${r.detail}`.toLowerCase().includes(q.toLowerCase())));
        return;
      }
      setBusy(true);
      searchMarkets(q).then(setRemote).catch(() => setRemote([])).finally(() => setBusy(false));
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  const items = useMemo<Item[]>(() => {
    const q = query.trim().toLowerCase();
    const out: Item[] = [];
    const exact = parseTimeframe(q);
    if (exact) out.push({ kind: "tf", tf: exact });
    // Digits: also list the other timeframes that start with them ("1" → 1m, 1h, 1d …).
    if (/^\d/.test(q)) for (const tf of SWITCH_TIMEFRAMES) if (tf !== exact && tf.startsWith(q.replace(/\s/g, ""))) out.push({ kind: "tf", tf });
    const local = instruments
      .filter((i) => !q || `${i.label} ${i.symbol ?? ""}`.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.label.toLowerCase().startsWith(q)) - Number(!b.label.toLowerCase().startsWith(q)))
      .slice(0, 8);
    for (const inst of local) out.push({ kind: "local", inst });
    if (!exact) for (const cmd of matchCommands(commands, q)) out.push({ kind: "cmd", cmd });
    const have = new Set(instruments.map(instrumentKey));
    for (const r of remote) if (!have.has(instrumentKey(r))) out.push({ kind: "remote", r });
    return out.slice(0, 30);
  }, [query, instruments, remote, commands]);

  useEffect(() => setSel(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const pick = (it: Item | undefined) => {
    if (!it) return;
    if (it.kind === "tf") onTimeframe(it.tf);
    else if (it.kind === "cmd") it.cmd.run();
    else if (it.kind === "local") onSymbol(instrumentKey(it.inst));
    else {
      const { detail: _detail, ...item } = it.r;
      onAdd(item);
    }
    onClose();
  };

  let lastKind = "";
  return (
    <div className="switcher-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="switcher" role="dialog" aria-label="Symbol and timeframe search">
        <label className="switcher-search">
        <MagnifyingGlass aria-hidden />
        <input
          className="switcher-input"
          autoFocus
          value={query}
          placeholder="Search markets, timeframes and options"
          onChange={(e) => setQuery(e.target.value)}
          onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              onClose();
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(items.length - 1, s + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              pick(items[sel]);
            }
          }}
        />
        <kbd className="kbd">Esc</kbd>
        </label>
        <div className="switcher-list" ref={listRef} role="listbox">
          {items.map((it, i) => {
            const head =
              it.kind !== lastKind ? (it.kind === "tf" ? "Timeframe" : it.kind === "local" ? "Your markets" : it.kind === "cmd" ? "Options" : "Add from Binance, IG, Capital.com") : null;
            lastKind = it.kind;
            const t = it.kind === "local" && it.inst.symbol ? tickers[symbolKey(it.inst.exchange, it.inst.symbol)] : undefined;
            return (
              <div key={it.kind === "tf" ? `tf-${it.tf}` : it.kind === "cmd" ? `c-${it.cmd.id}` : it.kind === "local" ? instrumentKey(it.inst) : `r-${instrumentKey(it.r)}`}>
                {head && <div className="switcher-head">{head}</div>}
                <button
                  data-i={i}
                  role="option"
                  aria-selected={i === sel}
                  className={i === sel ? "switcher-item on" : "switcher-item"}
                  onMouseMove={() => setSel(i)}
                  onClick={() => pick(it)}
                >
                  {it.kind === "tf" ? (
                    <>
                      <span className="switcher-main">{it.tf}</span>
                      <span className="muted">{tfLabel(it.tf)}{it.tf === timeframe ? " · current" : ""}</span>
                    </>
                  ) : it.kind === "cmd" ? (
                    <>
                      <span className="switcher-main">{it.cmd.label}</span>
                      <span className="muted">{it.cmd.group}</span>
                      {it.cmd.checked !== undefined && (
                        <span className={it.cmd.checked ? "switcher-quote switcher-on" : "switcher-quote muted"}>{it.cmd.checked ? "On" : "Off"}</span>
                      )}
                    </>
                  ) : it.kind === "local" ? (
                    <>
                      <span className="switcher-main">{it.inst.label}{instrumentKey(it.inst) === activeKey ? <span className="muted"> · open</span> : null}</span>
                      <span className="muted">{it.inst.group}</span>
                      {t && (
                        <span className="switcher-quote">
                          {formatPrice(t.last)} <span className={t.changePct >= 0 ? "up" : "down"}>{formatPct(t.changePct)}</span>
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="switcher-main">{it.r.label}</span>
                      <span className="muted">{it.r.detail}</span>
                      <span className="switcher-quote muted">+ add</span>
                    </>
                  )}
                </button>
              </div>
            );
          })}
          {busy && <div className="switcher-note muted">Searching…</div>}
          {!busy && !items.length && <div className="switcher-note muted">Nothing found for “{query}”</div>}
        </div>
        <div className="switcher-foot muted"><kbd className="kbd">↑↓</kbd> Navigate <kbd className="kbd">↵</kbd> Open <kbd className="kbd">Esc</kbd> Close</div>
      </div>
    </div>
  );
}
