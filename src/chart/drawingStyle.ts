import type { DrawingKind } from "./drawings";

export const DRAWING_COLORS = ["#ffffff", "#d4d4d4", "#a3a3a3", "#737373", "#404040", "#171717"];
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
};

export function normalizeDrawingStyle(raw: DrawingStyle = {}): DrawingStyle {
  if (!raw || typeof raw !== "object") return {};
  const s: DrawingStyle = {};
  for (const key of ["color", "fillColor", "textColor"] as const) {
    if (DRAWING_COLORS.includes(raw[key] ?? "")) s[key] = raw[key];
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
