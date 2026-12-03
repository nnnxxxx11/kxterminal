// Multi-chart layouts: how many charts, what each one shows, and what they share.
// Saved locally (localStorage); the focused chart is the one the watchlist and timeframe
// buttons change.

import type { Timeframe } from "../lib/market";

export type LayoutId = "1" | "2v" | "2h" | "3" | "4";
export const LAYOUTS: { id: LayoutId; label: string; panes: number }[] = [
  { id: "1", label: "Single chart", panes: 1 },
  { id: "2v", label: "2 side by side", panes: 2 },
  { id: "2h", label: "2 stacked", panes: 2 },
  { id: "3", label: "1 large + 2", panes: 3 },
  { id: "4", label: "2 × 2 grid", panes: 4 },
];

export type Pane = { active: string; timeframe: Timeframe };
export type ChartLayout = {
  layout: LayoutId;
  /** Market and timeframe of every pane (index = position in the grid). */
  panes: Pane[];
  focused: number;
  /** Linked: every chart shows the focused chart's market / timeframe; crosshair shared. */
  linkSymbol: boolean;
  linkTimeframe: boolean;
  linkCrosshair: boolean;
};

const KEY = "kx.chartLayout";
const TIMEFRAMES: Timeframe[] = ["1s", "1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d", "1w"];
/** Timeframes new panes start with, so a fresh 4-grid is useful straight away. */
const START_TFS: Timeframe[] = ["1m", "15m", "1h", "4h"];

export const paneCount = (l: LayoutId) => LAYOUTS.find((x) => x.id === l)?.panes ?? 1;

/** Make sure there is a pane per slot (new slots copy the focused market on another timeframe). */
export function withPanes(l: ChartLayout, layout: LayoutId, base: Pane): ChartLayout {
  const n = paneCount(layout);
  const panes = l.panes.slice(0, Math.max(n, l.panes.length));
  while (panes.length < n) panes.push({ active: base.active, timeframe: START_TFS[panes.length % START_TFS.length] });
  return { ...l, layout, panes, focused: Math.min(l.focused, n - 1) };
}

export function loadLayout(base: Pane): ChartLayout {
  const fallback: ChartLayout = { layout: "1", panes: [base], focused: 0, linkSymbol: false, linkTimeframe: false, linkCrosshair: true };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!raw || typeof raw !== "object") return fallback;
    const layout: LayoutId = LAYOUTS.some((x) => x.id === raw.layout) ? raw.layout : "1";
    const panes: Pane[] = Array.isArray(raw.panes)
      ? raw.panes
          .filter((p: unknown): p is Pane => !!p && typeof (p as Pane).active === "string" && TIMEFRAMES.includes((p as Pane).timeframe))
          .slice(0, 4)
      : [];
    const l: ChartLayout = {
      layout,
      panes: panes.length ? panes : [base],
      focused: Number.isInteger(raw.focused) ? raw.focused : 0,
      linkSymbol: raw.linkSymbol === true,
      linkTimeframe: raw.linkTimeframe === true,
      linkCrosshair: raw.linkCrosshair !== false,
    };
    return withPanes(l, layout, base);
  } catch {
    return fallback;
  }
}

export function saveLayout(l: ChartLayout) {
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    /* storage unavailable */
  }
}
