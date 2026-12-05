import { X } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { instrumentKey, isTauri, searchMarkets, type Exchange, type Instrument, type SearchResult, type WatchItem } from "../lib/market";
import { PREVIEW_SEARCH } from "../watchlist/Watchlist";

/** A market drawn over the chart. Saved per chart pane. */
export type CompareConfig = {
  exchange: Exchange;
  symbol: string;
  label: string;
  color: string;
  scale: "percent" | "fit";
  style: "line" | "candles";
};

/** User colours for compared markets: distinct hues that are not the price green / red. */
export const COMPARE_COLORS = ["#2962ff", "#ff9800", "#9c27b0", "#00bcd4", "#e91e63", "#ffeb3b"];

const key = (pane: string) => `kx.compare.${pane}`;

export function loadCompares(pane: string): CompareConfig[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key(pane)) ?? "[]");
    return Array.isArray(raw) ? raw.filter((c) => c && typeof c.symbol === "string" && typeof c.label === "string") : [];
  } catch {
    return [];
  }
}

export function saveCompares(pane: string, list: CompareConfig[]) {
  try {
    localStorage.setItem(key(pane), JSON.stringify(list));
  } catch {
    /* storage unavailable: kept for this session only */
  }
}

/** Next colour not used yet. */
export const nextColor = (list: CompareConfig[]) => COMPARE_COLORS.find((c) => !list.some((x) => x.color === c)) ?? COMPARE_COLORS[list.length % COMPARE_COLORS.length];

type Props = {
  markets: Instrument[];
  /** The chart's own market (not offered). */
  currentKey: string;
  list: CompareConfig[];
  onChange: (list: CompareConfig[]) => void;
  /** A searched market that is not in the watchlist yet: add it there so it streams live. */
  onAddMarket?: (item: WatchItem) => void;
  onClose: () => void;
};

/** Popover to overlay other markets on the chart. */
export function CompareMenu({ markets, currentKey, list, onChange, onAddMarket, onClose }: Props) {
  const [q, setQ] = useState("");
  const [remote, setRemote] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  // Provider search for markets not in the watchlist (debounced: IG limits searches per minute).
  useEffect(() => {
    const query = q.trim();
    setRemote([]);
    if (query.length < 2) return;
    const t = setTimeout(() => {
      if (!isTauri()) {
        setRemote(PREVIEW_SEARCH.filter((r) => `${r.label} ${r.detail}`.toLowerCase().includes(query.toLowerCase())));
        return;
      }
      setBusy(true);
      searchMarkets(query).then(setRemote).catch(() => setRemote([])).finally(() => setBusy(false));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.(".compare-toggle") && onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);

  const has = (m: Instrument) => list.some((c) => c.exchange === m.exchange && c.symbol === m.symbol);
  const options = markets
    .filter((m) => m.symbol && instrumentKey(m) !== currentKey && !has(m))
    .filter((m) => !q || `${m.label} ${m.symbol}`.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 8);
  const known = new Set(markets.map(instrumentKey));
  const found = remote.filter((r) => !known.has(instrumentKey(r)) && !has(r)).slice(0, 8);
  const add = (m: { exchange: Exchange; symbol: string; label: string }) => {
    onChange([...list, { exchange: m.exchange, symbol: m.symbol, label: m.label, color: nextColor(list), scale: "fit", style: "line" }]);
    setQ("");
  };
  const addRemote = (r: SearchResult) => {
    const { detail: _detail, ...item } = r;
    onAddMarket?.(item);
    add(item);
  };
  const patch = (i: number, p: Partial<CompareConfig>) => onChange(list.map((c, k) => (k === i ? { ...c, ...p } : c)));

  return (
    <div className="compare-menu" ref={ref} role="dialog" aria-label="Compare markets">
      <div className="compare-title">Overlay another market</div>
      {list.map((c, i) => (
        <div key={`${c.exchange}:${c.symbol}`} className="compare-row">
          <input type="color" value={c.color} aria-label={`${c.label} colour`} onChange={(e) => patch(i, { color: e.target.value })} />
          <span className="compare-name">{c.label}</span>
          <div className="seg" role="group" aria-label="Scale">
            <button aria-pressed={c.scale === "percent"} title="Same start point: compare % performance" onClick={() => patch(i, { scale: "percent" })}>%</button>
            <button aria-pressed={c.scale === "fit"} title="Stretch over this chart so the shapes overlap" onClick={() => patch(i, { scale: "fit" })}>Fit</button>
          </div>
          <div className="seg" role="group" aria-label="Style">
            <button aria-pressed={c.style === "line"} onClick={() => patch(i, { style: "line" })}>Line</button>
            <button aria-pressed={c.style === "candles"} onClick={() => patch(i, { style: "candles" })}>Candles</button>
          </div>
          <button className="mini-button" aria-label={`Remove ${c.label}`} title="Remove" onClick={() => onChange(list.filter((_, k) => k !== i))}><X aria-hidden /></button>
        </div>
      ))}
      <input className="compare-search" autoFocus placeholder="Search any market (BTC, EUR/USD, Gold)" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          if (options[0]) add({ ...options[0], symbol: options[0].symbol! });
          else if (found[0]) addRemote(found[0]);
        }} />
      <div className="compare-options">
        {options.map((m) => (
          <button key={instrumentKey(m)} onClick={() => add({ ...m, symbol: m.symbol! })}>
            <span>{m.label}</span>
            <span className="muted">{m.group}</span>
          </button>
        ))}
        {found.length > 0 && <div className="compare-title">Add from Binance, IG, Capital.com</div>}
        {found.map((r) => (
          <button key={`r-${instrumentKey(r)}`} title="Also adds it to your watchlist so it updates live" onClick={() => addRemote(r)}>
            <span>{r.label}</span>
            <span className="muted">{r.detail}</span>
          </button>
        ))}
        {busy && <div className="muted compare-empty">Searching…</div>}
        {!busy && !options.length && !found.length && (
          <div className="muted compare-empty">{q ? `No market matches “${q}”` : "All your markets are on the chart"}</div>
        )}
      </div>
    </div>
  );
}
