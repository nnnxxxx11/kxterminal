import type { DrawingKind } from "./drawings";

export const DRAWING_GRAYS = ["#ffffff", "#d4d4d4", "#a3a3a3", "#737373", "#404040", "#171717"];
/** Drawings are the trader's own marks, so they may use colour (TradingView's palette). */
export const DRAWING_HUES = ["#f23645", "#ff9800", "#ffeb3b", "#4caf50", "#089981", "#00bcd4", "#2962ff", "#673ab7", "#9c27b0", "#e91e63"];
export const DRAWING_COLORS = [...DRAWING_GRAYS, ...DRAWING_HUES];
const HEX = /^#[0-9a-f]{6}$/i;
export type DrawingStyle = {
  color?: string;
  lineWidth?: number;
  lineStyle?: "solid" | "dashed" | "dotted";
  fillColor?: string;
  fillOpacity?: number;
  showFill?: boolean;
  textColor?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  showLabels?: boolean;
  extendLeft?: boolean;
  extendRight?: boolean;
  levels?: number[];
  /** Long / short position tool: target (profit) and stop (loss) zone colours. */
  targetColor?: string;
  stopColor?: string;
};

const POSITION_COLORS_KEY = "kx.positionColors";
/** Last target / stop colours picked; new long / short positions start with them. */
export function positionColorDefaults(): Pick<DrawingStyle, "targetColor" | "stopColor"> {
  try {
    const raw = JSON.parse(localStorage.getItem(POSITION_COLORS_KEY) ?? "{}");
    const s = normalizeDrawingStyle(raw);
    return { ...(s.targetColor ? { targetColor: s.targetColor } : {}), ...(s.stopColor ? { stopColor: s.stopColor } : {}) };
  } catch {
    return {};
  }
}
export function rememberPositionColors(patch: Pick<DrawingStyle, "targetColor" | "stopColor">) {
  try {
    localStorage.setItem(POSITION_COLORS_KEY, JSON.stringify({ ...positionColorDefaults(), ...patch }));
  } catch {
    /* storage unavailable */
  }
}

export function normalizeDrawingStyle(raw: DrawingStyle = {}): DrawingStyle {
  if (!raw || typeof raw !== "object") return {};
  const s: DrawingStyle = {};
  for (const key of ["color", "fillColor", "textColor", "targetColor", "stopColor"] as const) {
    const c = raw[key];
    if (typeof c === "string" && HEX.test(c)) s[key] = c.toLowerCase();
  }
  for (const [key, min, max] of [["lineWidth", 1, 8], ["fillOpacity", 0, 1], ["fontSize", 10, 32]] as const) {
    const n = raw[key];
    if (typeof n === "number" && Number.isFinite(n)) s[key] = Math.max(min, Math.min(max, n));
  }
  if (["solid", "dashed", "dotted"].includes(raw.lineStyle ?? "")) s.lineStyle = raw.lineStyle;
  for (const key of ["showFill", "bold", "italic", "showLabels", "extendLeft", "extendRight"] as const) {
    if (typeof raw[key] === "boolean") s[key] = raw[key];
  }
  if (Array.isArray(raw.levels)) {
    const levels = [...new Set(raw.levels.filter((n) => Number.isFinite(n) && Math.abs(n) <= 100))].sort((a, b) => a - b);
    if (levels.length) s.levels = levels;
  }
  return s;
}

export const canExtend = (kind: DrawingKind) => ["trendline", "ray", "extended"].includes(kind);
export const canFill = (kind: DrawingKind) => ["rect", "circle", "ellipse", "triangle", "channel", "flatchannel", "regression", "xabcd", "cypher", "abcd", "headshoulders", "trianglepattern", "threedrives", "gannbox", "pricerange", "datepricerange", "long", "short"].includes(kind);
