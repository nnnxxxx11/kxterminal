// User preferences beyond the chart style: app appearance, drawing defaults / favourites and
// keyboard shortcuts. Saved in settings.json under "prefs" (local, like everything else).

import { loadSetting, updateSettings } from "../chart/style";
import { TOOLS, type DrawingKind } from "../chart/drawings";
import { normalizeDrawingStyle, type DrawingStyle } from "../chart/drawingStyle";
import type { Timeframe } from "../lib/market";

// ---- Appearance ------------------------------------------------------------------

export type Appearance = {
  /** Whole-app zoom (text and controls). */
  uiScale: number;
  density: "compact" | "normal" | "roomy";
  /** Theme: three dark grayscale shades, or the light theme. */
  shade: "black" | "graphite" | "dim" | "light";
};
export const UI_SCALES = [0.85, 0.9, 1, 1.1, 1.25];
export const DEFAULT_APPEARANCE: Appearance = { uiScale: 1, density: "normal", shade: "black" };

// ---- Shortcuts -------------------------------------------------------------------

export type ActionId =
  | "undo" | "redo" | "magnet" | "resetView" | "alert" | "logScale" | "percentScale" | "invertScale"
  | "tool.cursor" | "tool.trendline" | "tool.hline" | "tool.vline" | "tool.rect" | "tool.fib" | "tool.long" | "tool.short"
  | "tool.text" | "tool.brush" | "tool.pricerange"
  | `tf.${Timeframe}` | "layout.1" | "layout.2v" | "layout.4" | "toggleWatchlist" | "chartSettings" | "indicators";

export type ActionDef = { id: ActionId; label: string; group: "Chart" | "Drawing tools" | "Timeframes" | "Layout"; combo: string };

/** Defaults follow TradingView where it has one. "" = no shortcut. */
export const ACTIONS: ActionDef[] = [
  { id: "undo", label: "Undo drawing edit", group: "Chart", combo: "mod+z" },
  { id: "redo", label: "Redo drawing edit", group: "Chart", combo: "mod+shift+z" },
  { id: "resetView", label: "Reset chart view", group: "Chart", combo: "alt+r" },
  { id: "alert", label: "Add alert", group: "Chart", combo: "alt+a" },
  { id: "magnet", label: "Magnet on / off", group: "Chart", combo: "alt+m" },
  { id: "logScale", label: "Logarithmic scale", group: "Chart", combo: "alt+l" },
  { id: "percentScale", label: "Percent scale", group: "Chart", combo: "alt+p" },
  { id: "invertScale", label: "Invert scale", group: "Chart", combo: "alt+i" },
  { id: "indicators", label: "Open indicators", group: "Chart", combo: "" },
  { id: "chartSettings", label: "Open settings", group: "Chart", combo: "mod+," },
  { id: "tool.cursor", label: "Cursor", group: "Drawing tools", combo: "" },
  { id: "tool.trendline", label: "Trend line", group: "Drawing tools", combo: "alt+t" },
  { id: "tool.hline", label: "Horizontal line", group: "Drawing tools", combo: "alt+h" },
  { id: "tool.vline", label: "Vertical line", group: "Drawing tools", combo: "alt+v" },
  { id: "tool.rect", label: "Rectangle", group: "Drawing tools", combo: "alt+shift+r" },
  { id: "tool.fib", label: "Fib retracement", group: "Drawing tools", combo: "alt+f" },
  { id: "tool.long", label: "Long position", group: "Drawing tools", combo: "alt+shift+l" },
  { id: "tool.short", label: "Short position", group: "Drawing tools", combo: "alt+shift+s" },
  { id: "tool.pricerange", label: "Price range", group: "Drawing tools", combo: "" },
  { id: "tool.text", label: "Text", group: "Drawing tools", combo: "alt+shift+t" },
  { id: "tool.brush", label: "Brush", group: "Drawing tools", combo: "alt+b" },
  ...(["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"] as Timeframe[]).map((tf) => ({
    id: `tf.${tf}` as ActionId, label: `Timeframe ${tf}`, group: "Timeframes" as const, combo: "",
  })),
  { id: "layout.1", label: "Single chart", group: "Layout", combo: "" },
  { id: "layout.2v", label: "2 charts side by side", group: "Layout", combo: "" },
  { id: "layout.4", label: "2 × 2 charts", group: "Layout", combo: "" },
  { id: "toggleWatchlist", label: "Show / hide watchlist", group: "Layout", combo: "alt+w" },
];

/** Canonical combo for a key event: "alt+shift+r", "mod+z", "f2". Letters/digits by key position. */
export function comboOf(e: Pick<KeyboardEvent, "key" | "code" | "altKey" | "shiftKey" | "ctrlKey" | "metaKey">): string {
  const k = e.code.startsWith("Key") ? e.code.slice(3).toLowerCase()
    : e.code.startsWith("Digit") ? e.code.slice(5)
    : e.key === "," ? ","
    : e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  if (["shift", "alt", "control", "meta"].includes(k)) return "";
  return [e.ctrlKey || e.metaKey ? "mod" : "", e.altKey ? "alt" : "", e.shiftKey ? "shift" : "", k].filter(Boolean).join("+");
}

const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);
/** "alt+shift+r" → "⌥⇧R" on a Mac, "Alt+Shift+R" elsewhere. */
export function comboLabel(combo: string): string {
  if (!combo) return "";
  return combo.split("+").map((p) => {
    if (p === "mod") return isMac ? "⌘" : "Ctrl";
    if (p === "alt") return isMac ? "⌥" : "Alt";
    if (p === "shift") return isMac ? "⇧" : "Shift";
    return p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1);
  }).join(isMac ? "" : "+");
}

// ---- Stored preferences ------------------------------------------------------------

export type Prefs = {
  appearance: Appearance;
  /** Default style per drawing tool, applied to new drawings. */
  drawingDefaults: Partial<Record<DrawingKind, DrawingStyle>>;
  /** Favourite drawing tools, shown at the bottom of the drawing toolbar. */
  favourites: DrawingKind[];
  /** Shortcut overrides by action ("" = removed). */
  shortcuts: Partial<Record<ActionId, string>>;
};

export const DEFAULT_PREFS: Prefs = { appearance: DEFAULT_APPEARANCE, drawingDefaults: {}, favourites: [], shortcuts: {} };

export function normalizePrefs(raw: unknown): Prefs {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_PREFS };
  const r = raw as Partial<Prefs>;
  const a = (r.appearance ?? {}) as Partial<Appearance>;
  const kinds = new Set(TOOLS.map((t) => t.kind));
  const defaults: Prefs["drawingDefaults"] = {};
  for (const [k, v] of Object.entries(r.drawingDefaults ?? {})) {
    if (kinds.has(k as DrawingKind)) {
      const s = normalizeDrawingStyle(v as DrawingStyle);
      if (Object.keys(s).length) defaults[k as DrawingKind] = s;
    }
  }
  const actionIds = new Set(ACTIONS.map((x) => x.id));
  const shortcuts: Prefs["shortcuts"] = {};
  for (const [k, v] of Object.entries(r.shortcuts ?? {})) {
    if (actionIds.has(k as ActionId) && typeof v === "string" && v.length < 40) shortcuts[k as ActionId] = v;
  }
  return {
    appearance: {
      uiScale: UI_SCALES.includes(a.uiScale as number) ? (a.uiScale as number) : 1,
      density: (["compact", "normal", "roomy"] as const).includes(a.density as Appearance["density"]) ? (a.density as Appearance["density"]) : "normal",
      shade: (["black", "graphite", "dim", "light"] as const).includes(a.shade as Appearance["shade"]) ? (a.shade as Appearance["shade"]) : "black",
    },
    drawingDefaults: defaults,
    favourites: [...new Set((Array.isArray(r.favourites) ? r.favourites : []).filter((k): k is DrawingKind => kinds.has(k as DrawingKind)))].slice(0, 12),
    shortcuts,
  };
}

export const loadPrefs = async () => normalizePrefs(await loadSetting("prefs"));
export const savePrefs = (p: Prefs) => updateSettings({ prefs: p });

// ---- Live shortcut bindings (read by key handlers anywhere) -------------------------

let bindings: Map<string, ActionId> = new Map(ACTIONS.filter((a) => a.combo).map((a) => [a.combo, a.id]));

export function bindingFor(id: ActionId, overrides: Prefs["shortcuts"]): string {
  return overrides[id] ?? ACTIONS.find((a) => a.id === id)?.combo ?? "";
}

export function setShortcuts(overrides: Prefs["shortcuts"]) {
  bindings = new Map();
  for (const a of ACTIONS) {
    const c = bindingFor(a.id, overrides);
    if (c && !bindings.has(c)) bindings.set(c, a.id);
  }
}

/** The action a key event triggers, if any. */
export function actionFor(e: KeyboardEvent): ActionId | null {
  const c = comboOf(e);
  return c ? (bindings.get(c) ?? null) : null;
}
