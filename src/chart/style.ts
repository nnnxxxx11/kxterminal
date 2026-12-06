// User-configurable chart appearance (Chart settings dialog). Saved in settings.json.
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../lib/market";

export type ChartType = "candles" | "hollow" | "heikinashi" | "bars" | "line" | "area" | "baseline";
export const CHART_TYPES: { id: ChartType; label: string }[] = [
  { id: "candles", label: "Candles" },
  { id: "hollow", label: "Hollow candles" },
  { id: "heikinashi", label: "Heikin Ashi" },
  { id: "bars", label: "Bars" },
  { id: "line", label: "Line" },
  { id: "area", label: "Area" },
  { id: "baseline", label: "Baseline" },
];
export type PriceScale = "linear" | "log" | "percent";

export type ChartStyle = {
  chartType: ChartType;
  /** Regular, logarithmic, or percent from the first visible bar. */
  priceScale: PriceScale;
  invertScale: boolean;
  /** Line / area / baseline colour and width. */
  lineColor: string;
  lineWidth: number;
  upColor: string;
  downColor: string;
  showBody: boolean;
  showBorders: boolean;
  borderUpColor: string;
  borderDownColor: string;
  showWicks: boolean;
  wickUpColor: string;
  wickDownColor: string;
  /** Body width as a share of bar spacing (0.3–1). */
  bodyRatio: number;
  background: string;
  showGridH: boolean;
  showGridV: boolean;
  gridColor: string;
  /** 0–1 */
  gridOpacity: number;
  showVolume: boolean;
  /** 0–1 */
  volumeOpacity: number;
  /** Share of the chart height used by the volume bars (0.05–0.5). */
  volumeHeight: number;
  showLastPriceLine: boolean;
  /** Time until the current candle closes, under the last price label. */
  showCountdown: boolean;
  /** Quick Sell / Buy buttons on the chart (they only open the order ticket). */
  showTradeButtons: boolean;
  /** "local", "UTC" or an IANA zone (scale.ts TIME_ZONES). */
  timeZone: string;
  crosshairStyle: "dashed" | "dotted" | "solid";
  /** Legend contents (top left). */
  legendOHLC: boolean;
  legendChange: boolean;
  legendVolume: boolean;
  legendIndicatorValues: boolean;
  /** Big faint symbol + timeframe in the middle of the chart. */
  watermark: boolean;
  crosshairColor: string;
  /** Use the candle up/down colours for price changes and P&L across the app. */
  syncAppColors: boolean;
  /** Colour a candle by its close vs. the previous close (TradingView option), not vs. its open. */
  colorByPrevClose: boolean;
  /** Price/time scale text. */
  scaleTextColor: string;
  scaleFontSize: number;
  /** Empty space above/below the visible price range, as a share of the chart height (0–0.4). */
  marginTop: number;
  marginBottom: number;
  /** Empty bars to the right of the newest candle. */
  rightBars: number;
};

/** TradingView-like defaults on the app's dark panel. */
export const DEFAULT_STYLE: ChartStyle = {
  chartType: "candles",
  priceScale: "linear",
  invertScale: false,
  lineColor: "#d1d4dc",
  lineWidth: 2,
  upColor: "#089981",
  downColor: "#f23645",
  showBody: true,
  showBorders: true,
  borderUpColor: "#089981",
  borderDownColor: "#f23645",
  showWicks: true,
  wickUpColor: "#089981",
  wickDownColor: "#f23645",
  bodyRatio: 0.8,
  background: "#0c0d0e",
  showGridH: true,
  showGridV: true,
  gridColor: "#ffffff",
  gridOpacity: 0.035,
  showVolume: true,
  volumeOpacity: 0.45,
  volumeHeight: 0.18,
  showLastPriceLine: true,
  showCountdown: true,
  showTradeButtons: true,
  timeZone: "local",
  crosshairStyle: "dashed",
  legendOHLC: true,
  legendChange: true,
  legendVolume: true,
  legendIndicatorValues: true,
  watermark: false,
  crosshairColor: "#7c8083",
  syncAppColors: true,
  colorByPrevClose: false,
  scaleTextColor: "#7c8083",
  scaleFontSize: 11,
  marginTop: 0.1,
  marginBottom: 0.08,
  rightBars: 4,
};

/**
 * The owner's own TradingView chart settings, read from screenshots of TradingView's
 * Settings dialog (Symbol + Canvas tabs) on 2026-12-01. Raw pixel values match
 * TradingView palette colours exactly.
 */
export const MY_TRADINGVIEW: ChartStyle = {
  ...DEFAULT_STYLE,
  upColor: "#b2b5be",
  downColor: "#434651",
  borderUpColor: "#b2b5be",
  borderDownColor: "#434651",
  wickUpColor: "#b2b5be",
  wickDownColor: "#434651",
  colorByPrevClose: true,
  background: "#888177",
  showGridH: false,
  showGridV: false,
  crosshairColor: "#9c9c9c",
  scaleTextColor: "#b8b8b8",
  scaleFontSize: 12,
  marginTop: 0.1,
  marginBottom: 0.08,
  rightBars: 10,
  // Grey candles would make up/down P&L unreadable, so keep green/red elsewhere in the app.
  syncAppColors: false,
};

const candles = (up: string, down: string): Partial<ChartStyle> => ({
  upColor: up,
  downColor: down,
  borderUpColor: up,
  borderDownColor: down,
  wickUpColor: up,
  wickDownColor: down,
});

export const PRESETS: { name: string; style: Partial<ChartStyle> }[] = [
  { name: "My TradingView", style: MY_TRADINGVIEW },
  { name: "TradingView", style: DEFAULT_STYLE },
  { name: "Classic", style: candles("#26a69a", "#ef5350") },
  { name: "Soft", style: { ...candles("#3fb68b", "#e5566b"), bodyRatio: 0.65 } },
  {
    name: "Mono",
    style: {
      ...candles("#f0f0f2", "#55555f"),
      borderDownColor: "#8a8a94",
      wickDownColor: "#8a8a94",
    },
  },
  {
    name: "Hollow",
    style: { ...candles("#089981", "#f23645"), upColor: "#0c0d0e", showBorders: true },
  },
  {
    // Matches the app's light theme (Settings → Appearance → Theme: Light).
    name: "Light",
    style: {
      ...candles("#089981", "#f23645"),
      background: "#ffffff",
      gridColor: "#121313",
      gridOpacity: 0.05,
      lineColor: "#121313",
      crosshairColor: "#686c6f",
      scaleTextColor: "#686c6f",
    },
  },
];

const KEY = "chartStyle";

/** Fill in anything missing or invalid (older settings files, hand edits). */
export function normalizeStyle(raw: unknown): ChartStyle {
  const out: ChartStyle = { ...DEFAULT_STYLE };
  if (!raw || typeof raw !== "object") return out;
  for (const [k, def] of Object.entries(DEFAULT_STYLE) as [keyof ChartStyle, unknown][]) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof def === "string" && typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) (out[k] as string) = v;
    else if (typeof def === "boolean" && typeof v === "boolean") (out[k] as boolean) = v;
    else if (typeof def === "number" && typeof v === "number" && Number.isFinite(v)) (out[k] as number) = v;
  }
  const r = raw as Record<string, unknown>;
  out.chartType = CHART_TYPES.some((t) => t.id === r.chartType) ? (r.chartType as ChartType) : DEFAULT_STYLE.chartType;
  out.priceScale = ["linear", "log", "percent"].includes(r.priceScale as string) ? (r.priceScale as PriceScale) : "linear";
  out.timeZone = typeof r.timeZone === "string" && r.timeZone.length < 40 ? r.timeZone : "local";
  out.crosshairStyle = ["dashed", "dotted", "solid"].includes(r.crosshairStyle as string) ? (r.crosshairStyle as ChartStyle["crosshairStyle"]) : "dashed";
  out.lineWidth = Math.min(4, Math.max(1, Math.round(out.lineWidth)));
  out.bodyRatio = Math.min(1, Math.max(0.3, out.bodyRatio));
  out.gridOpacity = Math.min(1, Math.max(0, out.gridOpacity));
  out.volumeOpacity = Math.min(1, Math.max(0, out.volumeOpacity));
  out.volumeHeight = Math.min(0.5, Math.max(0.05, out.volumeHeight));
  out.marginTop = Math.min(0.4, Math.max(0, out.marginTop));
  out.marginBottom = Math.min(0.4, Math.max(0, out.marginBottom));
  out.rightBars = Math.min(200, Math.max(0, Math.round(out.rightBars)));
  out.scaleFontSize = Math.min(16, Math.max(9, Math.round(out.scaleFontSize)));
  return out;
}

async function readSettings(): Promise<Record<string, unknown>> {
  try {
    const json = isTauri() ? await invoke<string>("load_settings") : (localStorage.getItem("kx.settings") ?? "{}");
    const v = JSON.parse(json);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** Bumped when a new default style should replace what older versions saved. */
const STYLE_VERSION = 2;

export async function loadChartStyle(): Promise<ChartStyle> {
  const all = await readSettings();
  // Version 2 imported the owner's TradingView settings: apply them once over older saves.
  if (all.chartStyleVersion !== STYLE_VERSION) return MY_TRADINGVIEW;
  return normalizeStyle(all[KEY]);
}

/** Settings writes go through one queue so two quick saves can't overwrite each other. */
let writeQueue: Promise<void> = Promise.resolve();

/** Merge keys into settings.json (read-modify-write, serialized). */
export function updateSettings(patch: Record<string, unknown>): Promise<void> {
  const run = async () => {
    const json = JSON.stringify({ ...(await readSettings()), ...patch });
    if (isTauri()) return invoke<void>("save_settings", { json });
    try {
      localStorage.setItem("kx.settings", json);
    } catch {
      /* preview only */
    }
  };
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

/** One key of settings.json (undefined if not saved yet). */
export async function loadSetting(key: string): Promise<unknown> {
  return (await readSettings())[key];
}

export async function saveChartStyle(style: ChartStyle): Promise<void> {
  return updateSettings({ [KEY]: style, chartStyleVersion: STYLE_VERSION });
}

/** Push candle colours into the app's CSS so watchlist, P&L and buttons match the chart. */
export function applyAppColors(style: ChartStyle) {
  const root = document.documentElement.style;
  if (style.syncAppColors) {
    root.setProperty("--up", style.upColor === style.background ? style.borderUpColor : style.upColor);
    root.setProperty("--down", style.downColor === style.background ? style.borderDownColor : style.downColor);
  } else {
    root.removeProperty("--up");
    root.removeProperty("--down");
  }
}

/** "#rrggbb" + alpha → rgba() */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Black or white text, whichever reads better on `bg` (hex or rgb/rgba). */
export function textOn(bg: string): string {
  let r = 0, g = 0, b = 0;
  const hex = /^#([0-9a-f]{6})$/i.exec(bg);
  const rgb = /rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(bg);
  if (hex) {
    const n = parseInt(hex[1], 16);
    [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  } else if (rgb) {
    [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  } else return "#ffffff";
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  // Contrast against white vs. black; pick the larger.
  return (1.05 / (L + 0.05)) >= (L + 0.05) / 0.05 ? "#ffffff" : "#000000";
}
