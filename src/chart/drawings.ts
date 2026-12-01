// Chart drawings: data model, geometry (handles, hit testing) and rendering.
// Drawings are anchored in data space (time ms, price) so they stay put when the
// view pans/zooms and survive timeframe changes. The engine supplies a `View`
// that converts between data space and screen pixels for the current frame.

import type { ChartTheme } from "./engine";
import { formatNumber, priceDecimals } from "./scale";
import { textOn } from "./style";

export type DrawingKind =
  | "trendline"
  | "ray"
  | "hline"
  | "vline"
  | "rect"
  | "fib"
  | "text"
  | "long"
  | "short";

/** Toolbar tools: a drawing kind, or the plain cursor. */
export type Tool = "cursor" | DrawingKind;

/** A point in data space. */
export type Point = { t: number; p: number };

/**
 * One drawing. `pts` meaning per kind:
 * - trendline / ray / rect / fib: [start, end]
 * - hline: [pt] (only price matters); vline: [pt] (only time matters); text: [anchor]
 * - long / short: [entry, (endTime, target), (endTime, stop)]
 */
export type Drawing = { id: string; kind: DrawingKind; pts: Point[]; text?: string };

export type View = {
  x: (t: number) => number;
  y: (p: number) => number;
  t: (x: number) => number;
  p: (y: number) => number;
  /** Plot area size in px (excludes axes). */
  w: number;
  h: number;
};

/** Tools placed with one click; the rest take two points (click-click or drag). */
export const ONE_CLICK: ReadonlySet<DrawingKind> = new Set(["hline", "vline", "text", "long", "short"]);

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

const HIT_PX = 6;
const HANDLE_PX = 4;

export function newId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

/** A new position with a sensible default size: stop `risk` away, target at 2R. */
export function newPosition(kind: "long" | "short", entry: Point, risk: number, endT: number): Drawing {
  const dir = kind === "long" ? 1 : -1;
  return {
    id: newId(),
    kind,
    pts: [entry, { t: endT, p: entry.p + dir * risk * 2 }, { t: endT, p: entry.p - dir * risk }],
  };
}

/** Risk/reward numbers for a position drawing. */
export function positionStats(d: Drawing) {
  const [entry, tp, sl] = d.pts;
  const reward = Math.abs(tp.p - entry.p);
  const risk = Math.abs(entry.p - sl.p);
  return {
    entry: entry.p,
    target: tp.p,
    stop: sl.p,
    rewardPct: (reward / entry.p) * 100,
    riskPct: (risk / entry.p) * 100,
    rr: risk > 0 ? reward / risk : 0,
  };
}

// ---- Geometry ---------------------------------------------------------------

export type Handle = { x: number; y: number; set: (d: Drawing, pt: Point) => Drawing };

const withPt = (d: Drawing, i: number, pt: Point): Drawing => ({
  ...d,
  pts: d.pts.map((q, j) => (j === i ? pt : q)),
});

/** Draggable handles for a drawing, in screen space. */
export function handles(d: Drawing, v: View): Handle[] {
  switch (d.kind) {
    case "trendline":
    case "ray":
    case "rect":
    case "fib":
      return d.pts.map((pt, i) => ({ x: v.x(pt.t), y: v.y(pt.p), set: (dd, q) => withPt(dd, i, q) }));
    case "hline":
      return [{ x: Math.min(v.w - 30, Math.max(30, v.x(d.pts[0].t))), y: v.y(d.pts[0].p), set: (dd, q) => withPt(dd, 0, { t: dd.pts[0].t, p: q.p }) }];
    case "vline":
      return [{ x: v.x(d.pts[0].t), y: v.h / 2, set: (dd, q) => withPt(dd, 0, { t: q.t, p: dd.pts[0].p }) }];
    case "text":
      return [];
    case "long":
    case "short": {
      const [e, tp, sl] = d.pts;
      const x0 = v.x(e.t);
      return [
        // entry: moves start time and entry price
        { x: x0, y: v.y(e.p), set: (dd, q) => withPt(dd, 0, q) },
        // target / stop: price only
        { x: x0, y: v.y(tp.p), set: (dd, q) => withPt(dd, 1, { t: dd.pts[1].t, p: q.p }) },
        { x: x0, y: v.y(sl.p), set: (dd, q) => withPt(dd, 2, { t: dd.pts[2].t, p: q.p }) },
        // right edge: end time
        {
          x: v.x(tp.t),
          y: v.y(e.p),
          set: (dd, q) => ({ ...dd, pts: [dd.pts[0], { ...dd.pts[1], t: q.t }, { ...dd.pts[2], t: q.t }] }),
        },
      ];
    }
  }
}

export function handleAt(d: Drawing, v: View, x: number, y: number): Handle | null {
  for (const h of handles(d, v)) {
    if (Math.abs(h.x - x) <= HANDLE_PX + 3 && Math.abs(h.y - y) <= HANDLE_PX + 3) return h;
  }
  return null;
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** End point of a ray from (x1,y1) through (x2,y2), extended to well past the plot. */
function rayEnd(x1: number, y1: number, x2: number, y2: number, v: View): [number, number] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return [x2, y2];
  const k = (Math.max(v.w, v.h) * 4) / Math.hypot(dx, dy);
  return [x1 + dx * k, y1 + dy * k];
}

export function hitTest(d: Drawing, v: View, x: number, y: number, ctx: CanvasRenderingContext2D): boolean {
  const pts = d.pts.map((q) => [v.x(q.t), v.y(q.p)] as const);
  switch (d.kind) {
    case "trendline":
      return distToSegment(x, y, pts[0][0], pts[0][1], pts[1][0], pts[1][1]) <= HIT_PX;
    case "ray": {
      const [ex, ey] = rayEnd(pts[0][0], pts[0][1], pts[1][0], pts[1][1], v);
      return distToSegment(x, y, pts[0][0], pts[0][1], ex, ey) <= HIT_PX;
    }
    case "hline":
      return Math.abs(y - pts[0][1]) <= HIT_PX;
    case "vline":
      return Math.abs(x - pts[0][0]) <= HIT_PX;
    case "rect": {
      const [x1, x2] = [Math.min(pts[0][0], pts[1][0]), Math.max(pts[0][0], pts[1][0])];
      const [y1, y2] = [Math.min(pts[0][1], pts[1][1]), Math.max(pts[0][1], pts[1][1])];
      return x >= x1 - HIT_PX && x <= x2 + HIT_PX && y >= y1 - HIT_PX && y <= y2 + HIT_PX;
    }
    case "fib": {
      const [x1, x2] = [Math.min(pts[0][0], pts[1][0]), Math.max(pts[0][0], pts[1][0])];
      if (x < x1 - HIT_PX || x > x2 + HIT_PX) return false;
      return FIB_LEVELS.some((l) => Math.abs(y - v.y(fibPrice(d, l))) <= HIT_PX);
    }
    case "text": {
      ctx.font = TEXT_FONT;
      const w = ctx.measureText(d.text || "Text").width;
      return x >= pts[0][0] - 4 && x <= pts[0][0] + w + 4 && y >= pts[0][1] - 18 && y <= pts[0][1] + 6;
    }
    case "long":
    case "short": {
      const [x1, x2] = [Math.min(pts[0][0], pts[1][0]), Math.max(pts[0][0], pts[1][0])];
      const ys = [pts[1][1], pts[2][1]];
      return x >= x1 - HIT_PX && x <= x2 + HIT_PX && y >= Math.min(...ys) - HIT_PX && y <= Math.max(...ys) + HIT_PX;
    }
  }
}

/** Move all points of a drawing by a delta in data space. */
export function moveBy(d: Drawing, dt: number, dp: number): Drawing {
  return { ...d, pts: d.pts.map((q) => ({ t: q.t + dt, p: q.p + dp })) };
}

/** Fib level price: level 0 at the end point, 1 at the start point. */
export function fibPrice(d: Drawing, level: number): number {
  const [a, b] = d.pts;
  return b.p + (a.p - b.p) * level;
}

// ---- Rendering --------------------------------------------------------------

const TEXT_FONT = "500 13px 'Inter Variable', Inter, -apple-system, sans-serif";
const LINE = "rgba(237, 237, 239, 0.9)";
const LINE_DIM = "rgba(237, 237, 239, 0.45)";
const FILL = "rgba(255, 255, 255, 0.05)";

const crisp = (v: number) => Math.round(v) + 0.5;

function withAlpha(color: string, alpha: number): string {
  const m = color.match(/^#([0-9a-f]{6})$/i);
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, bg: string, _fg: string, theme: ChartTheme) {
  const fg = textOn(bg);
  ctx.font = `600 11px ${theme.font}`;
  const w = ctx.measureText(text).width + 10;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - 9, w, 18, 3);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
}

export function render(
  ctx: CanvasRenderingContext2D,
  d: Drawing,
  v: View,
  theme: ChartTheme,
  selected: boolean,
) {
  const pts = d.pts.map((q) => [v.x(q.t), v.y(q.p)] as const);
  const dec = (p: number) => priceDecimals(p);
  ctx.save();
  ctx.lineWidth = selected ? 1.5 : 1;
  ctx.strokeStyle = LINE;
  ctx.fillStyle = LINE;
  ctx.textBaseline = "middle";

  switch (d.kind) {
    case "trendline": {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(pts[1][0], pts[1][1]);
      ctx.stroke();
      break;
    }
    case "ray": {
      const [ex, ey] = rayEnd(pts[0][0], pts[0][1], pts[1][0], pts[1][1], v);
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      break;
    }
    case "hline": {
      const y = crisp(pts[0][1]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(v.w, y);
      ctx.stroke();
      const p = d.pts[0].p;
      label(ctx, formatNumber(p, dec(p)), v.w - 44, y, theme.labelBg, theme.labelText, theme);
      break;
    }
    case "vline": {
      const x = crisp(pts[0][0]);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, v.h);
      ctx.stroke();
      break;
    }
    case "rect": {
      const x = Math.min(pts[0][0], pts[1][0]);
      const y = Math.min(pts[0][1], pts[1][1]);
      const w = Math.abs(pts[1][0] - pts[0][0]);
      const h = Math.abs(pts[1][1] - pts[0][1]);
      ctx.fillStyle = FILL;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(crisp(x), crisp(y), Math.round(w), Math.round(h));
      break;
    }
    case "fib": {
      const x1 = Math.min(pts[0][0], pts[1][0]);
      const x2 = Math.max(pts[0][0], pts[1][0]);
      // trend line between the anchors, dashed
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = LINE_DIM;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(pts[1][0], pts[1][1]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 11px ${theme.font}`;
      ctx.textAlign = "left";
      for (const l of FIB_LEVELS) {
        const p = fibPrice(d, l);
        const y = crisp(v.y(p));
        const key = l === 0 || l === 0.5 || l === 1;
        ctx.strokeStyle = key ? LINE : LINE_DIM;
        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.stroke();
        ctx.fillStyle = key ? LINE : LINE_DIM;
        ctx.fillText(`${l}  ${formatNumber(p, dec(p))}`, x2 + 6, y);
      }
      break;
    }
    case "text": {
      ctx.font = TEXT_FONT;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = d.text ? theme.text : theme.textMuted;
      ctx.fillText(d.text || "Text", pts[0][0], pts[0][1]);
      if (selected) {
        const w = ctx.measureText(d.text || "Text").width;
        ctx.strokeStyle = LINE_DIM;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(crisp(pts[0][0] - 4), crisp(pts[0][1] - 17), Math.round(w + 8), 23);
        ctx.setLineDash([]);
      }
      break;
    }
    case "long":
    case "short": {
      const s = positionStats(d);
      const x1 = Math.min(pts[0][0], pts[1][0]);
      const x2 = Math.max(pts[0][0], pts[1][0]);
      const w = Math.max(1, x2 - x1);
      const yE = pts[0][1];
      const yT = pts[1][1];
      const yS = pts[2][1];
      ctx.fillStyle = withAlpha(theme.up, 0.16);
      ctx.fillRect(x1, Math.min(yE, yT), w, Math.abs(yT - yE));
      ctx.fillStyle = withAlpha(theme.down, 0.16);
      ctx.fillRect(x1, Math.min(yE, yS), w, Math.abs(yS - yE));
      ctx.strokeStyle = LINE;
      ctx.beginPath();
      ctx.moveTo(x1, crisp(yE));
      ctx.lineTo(x2, crisp(yE));
      ctx.stroke();

      const cx = x1 + w / 2;
      const dTarget = formatNumber(Math.abs(s.target - s.entry), dec(s.entry));
      const dStop = formatNumber(Math.abs(s.entry - s.stop), dec(s.entry));
      const outside = (yEdge: number, toward: number) => yEdge + (toward < 0 ? -12 : 12);
      label(
        ctx,
        `Target ${formatNumber(s.target, dec(s.target))}  ${dTarget} (${s.rewardPct.toFixed(2)}%)`,
        cx,
        outside(yT, yT - yE),
        theme.up,
        theme.bg,
        theme,
      );
      label(
        ctx,
        `Stop ${formatNumber(s.stop, dec(s.stop))}  ${dStop} (${s.riskPct.toFixed(2)}%)`,
        cx,
        outside(yS, yS - yE),
        theme.down,
        theme.bg,
        theme,
      );
      if (selected || w > 120) {
        label(
          ctx,
          `${d.kind === "long" ? "Long" : "Short"} ${formatNumber(s.entry, dec(s.entry))}  R:R ${s.rr.toFixed(2)}`,
          cx,
          yE,
          theme.labelBg,
          theme.labelText,
          theme,
        );
      }
      break;
    }
  }

  if (selected) {
    for (const h of handles(d, v)) {
      ctx.fillStyle = theme.bg;
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.rect(Math.round(h.x) - HANDLE_PX + 0.5, Math.round(h.y) - HANDLE_PX + 0.5, HANDLE_PX * 2, HANDLE_PX * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}
