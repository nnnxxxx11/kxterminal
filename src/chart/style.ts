// User-configurable chart appearance (Chart settings dialog). Saved in settings.json.
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../lib/market";

export type ChartStyle = {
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
  showLastPriceLine: boolean;
  crosshairColor: string;
  /** Use the candle up/down colours for price changes and P&L across the app. */
  syncAppColors: boolean;
};

/** TradingView-like defaults on the app's dark panel. */
export const DEFAULT_STYLE: ChartStyle = {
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
  background: "#0d0d10",
  showGridH: true,
  showGridV: true,
  gridColor: "#ffffff",
  gridOpacity: 0.04,
  showVolume: true,
  volumeOpacity: 0.45,
  showLastPriceLine: true,
  crosshairColor: "#9598a1",
  syncAppColors: true,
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
    style: { ...candles("#089981", "#f23645"), upColor: "#0d0d10", showBorders: true },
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
  out.bodyRatio = Math.min(1, Math.max(0.3, out.bodyRatio));
  out.gridOpacity = Math.min(1, Math.max(0, out.gridOpacity));
  out.volumeOpacity = Math.min(1, Math.max(0, out.volumeOpacity));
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

export async function loadChartStyle(): Promise<ChartStyle> {
  return normalizeStyle((await readSettings())[KEY]);
}

export async function saveChartStyle(style: ChartStyle): Promise<void> {
  const all = { ...(await readSettings()), [KEY]: style };
  const json = JSON.stringify(all);
  if (isTauri()) return invoke("save_settings", { json });
  try {
    localStorage.setItem("kx.settings", json);
  } catch {
    /* preview only */
  }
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
