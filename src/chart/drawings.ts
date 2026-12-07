// Chart drawings: data model, tool registry, geometry (handles, hit testing) and rendering.
// Drawings are anchored in data space (time ms, price) so they stay put when the
// view pans/zooms and survive timeframe changes. The engine supplies a `View`
// that converts between data space and screen pixels for the current frame.
//
// Every tool turns its points into a list of screen primitives (lines, fills, text,
// labels). Rendering and hit testing both work on those primitives, so a new tool
// only needs a `shapes` function and an entry in TOOLS.

import { normalizeDrawingStyle, type DrawingStyle } from "./drawingStyle";
import type { Candle } from "../lib/market";
import type { ChartTheme } from "./engine";
import { formatNumber, priceDecimals } from "./scale";
import { textOn } from "./style";

export type DrawingKind =
  // lines
  | "trendline"
  | "ray"
  | "infoline"
  | "extended"
  | "trendangle"
  | "hline"
  | "hray"
  | "vline"
  | "crossline"
  // channels and pitchforks
  | "channel"
  | "flatchannel"
  | "regression"
  | "pitchfork"
  | "schiff"
  // fibonacci and gann
  | "fib"
  | "fibext"
  | "fibchannel"
  | "fibtime"
  | "fibfan"
  | "fibcircles"
  | "gannbox"
  | "gannfan"
  // patterns and waves
  | "xabcd"
  | "cypher"
  | "abcd"
  | "headshoulders"
  | "trianglepattern"
  | "threedrives"
  | "elliott5"
  | "elliott3"
  | "elliotttriangle"
  | "elliottcombo"
  // cycles
  | "cyclic"
  | "timecycles"
  | "sine"
  // projection and measure
  | "long"
  | "short"
  | "pricerange"
  | "daterange"
  | "datepricerange"
  // shapes
  | "rect"
  | "circle"
  | "ellipse"
  | "triangle"
  | "arc"
  | "polyline"
  | "path"
  | "arrow"
  | "arrowup"
  | "arrowdown"
  | "brush"
  | "highlighter"
  // annotations
  | "text"
  | "note"
  | "callout"
  | "pricelabel"
  | "flag"
  // volume
  | "avwap"
  | "volprofile"
  | "anchoredvp";

/** Toolbar tools: a drawing kind, or the plain cursor. */
export type Tool = "cursor" | DrawingKind;

/** A point in data space. */
export type Point = { t: number; p: number };

/**
 * One drawing. `pts` holds the clicked points in order (see each tool's `points`).
 * Position tools: [entry, (endTime, target), (endTime, stop)].
 */
export type Drawing = { id: string; kind: DrawingKind; pts: Point[]; text?: string; style?: DrawingStyle; locked?: boolean; hidden?: boolean; name?: string };

export type View = {
  x: (t: number) => number;
  y: (p: number) => number;
  t: (x: number) => number;
  p: (y: number) => number;
  /** Plot area size in px (excludes axes). */
  w: number;
  h: number;
  /** Candle length in ms (for bar counts). */
  tfMs?: number;
  /** Candles with time in [from, to] (for regression, VWAP, volume profile). */
  bars?: (from: number, to: number) => Candle[];
};

export type ToolGroup = "lines" | "fib" | "patterns" | "measure" | "shapes" | "notes";

/**
 * How a tool is placed:
 * - a number: that many clicks (a 2-point tool can also be dragged out)
 * - "multi": click to add points, double-click or Enter to finish
 * - "free": press and drag, release to finish (brush)
 */
export type Placement = number | "multi" | "free";

export type ToolDef = {
  kind: DrawingKind;
  label: string;
  group: ToolGroup;
  points: Placement;
  /** Ask for text after placing (and on double-click). */
  text?: boolean;
};

export const TOOLS: ToolDef[] = [
  { kind: "trendline", label: "Trend line", group: "lines", points: 2 },
  { kind: "ray", label: "Ray", group: "lines", points: 2 },
  { kind: "infoline", label: "Info line", group: "lines", points: 2 },
  { kind: "extended", label: "Extended line", group: "lines", points: 2 },
  { kind: "trendangle", label: "Trend angle", group: "lines", points: 2 },
  { kind: "hline", label: "Horizontal line", group: "lines", points: 1 },
  { kind: "hray", label: "Horizontal ray", group: "lines", points: 1 },
  { kind: "vline", label: "Vertical line", group: "lines", points: 1 },
  { kind: "crossline", label: "Cross line", group: "lines", points: 1 },
  { kind: "channel", label: "Parallel channel", group: "lines", points: 3 },
  { kind: "flatchannel", label: "Flat top/bottom", group: "lines", points: 3 },
  { kind: "regression", label: "Regression trend", group: "lines", points: 2 },
  { kind: "pitchfork", label: "Pitchfork", group: "lines", points: 3 },
  { kind: "schiff", label: "Schiff pitchfork", group: "lines", points: 3 },

  { kind: "fib", label: "Fib retracement", group: "fib", points: 2 },
  { kind: "fibext", label: "Trend-based fib extension", group: "fib", points: 3 },
  { kind: "fibchannel", label: "Fib channel", group: "fib", points: 3 },
  { kind: "fibtime", label: "Fib time zone", group: "fib", points: 2 },
  { kind: "fibfan", label: "Fib speed resistance fan", group: "fib", points: 2 },
  { kind: "fibcircles", label: "Fib circles", group: "fib", points: 2 },
  { kind: "gannbox", label: "Gann box", group: "fib", points: 2 },
  { kind: "gannfan", label: "Gann fan", group: "fib", points: 2 },

  { kind: "xabcd", label: "XABCD pattern", group: "patterns", points: 5 },
  { kind: "cypher", label: "Cypher pattern", group: "patterns", points: 5 },
  { kind: "abcd", label: "ABCD pattern", group: "patterns", points: 4 },
  { kind: "headshoulders", label: "Head and shoulders", group: "patterns", points: 7 },
  { kind: "trianglepattern", label: "Triangle pattern", group: "patterns", points: 4 },
  { kind: "threedrives", label: "Three drives pattern", group: "patterns", points: 7 },
  { kind: "elliott5", label: "Elliott impulse wave (12345)", group: "patterns", points: 6 },
  { kind: "elliott3", label: "Elliott correction wave (ABC)", group: "patterns", points: 4 },
  { kind: "elliotttriangle", label: "Elliott triangle wave (ABCDE)", group: "patterns", points: 6 },
  { kind: "elliottcombo", label: "Elliott double combo (WXY)", group: "patterns", points: 4 },
  { kind: "cyclic", label: "Cyclic lines", group: "patterns", points: 2 },
  { kind: "timecycles", label: "Time cycles", group: "patterns", points: 2 },
  { kind: "sine", label: "Sine line", group: "patterns", points: 2 },

  { kind: "long", label: "Long position", group: "measure", points: 1 },
  { kind: "short", label: "Short position", group: "measure", points: 1 },
  { kind: "pricerange", label: "Price range", group: "measure", points: 2 },
  { kind: "daterange", label: "Date range", group: "measure", points: 2 },
  { kind: "datepricerange", label: "Date and price range", group: "measure", points: 2 },
  { kind: "avwap", label: "Anchored VWAP", group: "measure", points: 1 },
  { kind: "volprofile", label: "Fixed range volume profile", group: "measure", points: 2 },
  { kind: "anchoredvp", label: "Anchored volume profile", group: "measure", points: 1 },

  { kind: "brush", label: "Brush", group: "shapes", points: "free" },
  { kind: "highlighter", label: "Highlighter", group: "shapes", points: "free" },
  { kind: "rect", label: "Rectangle", group: "shapes", points: 2 },
  { kind: "circle", label: "Circle", group: "shapes", points: 2 },
  { kind: "ellipse", label: "Ellipse", group: "shapes", points: 2 },
  { kind: "triangle", label: "Triangle", group: "shapes", points: 3 },
  { kind: "arc", label: "Arc", group: "shapes", points: 3 },
  { kind: "polyline", label: "Polyline", group: "shapes", points: "multi" },
  { kind: "path", label: "Path", group: "shapes", points: "multi" },
  { kind: "arrow", label: "Arrow", group: "shapes", points: 2 },
  { kind: "arrowup", label: "Arrow mark up", group: "shapes", points: 1 },
  { kind: "arrowdown", label: "Arrow mark down", group: "shapes", points: 1 },

  { kind: "text", label: "Text", group: "notes", points: 1, text: true },
  { kind: "note", label: "Note", group: "notes", points: 1, text: true },
  { kind: "callout", label: "Callout", group: "notes", points: 2, text: true },
  { kind: "pricelabel", label: "Price label", group: "notes", points: 1 },
  { kind: "flag", label: "Flag mark", group: "notes", points: 1 },
];

const BY_KIND = new Map(TOOLS.map((t) => [t.kind, t]));

export function toolDef(kind: DrawingKind): ToolDef {
  return BY_KIND.get(kind) ?? { kind, label: kind, group: "lines", points: 2 };
}

/** Tools placed with one click. */
export const ONE_CLICK: ReadonlySet<DrawingKind> = new Set(TOOLS.filter((t) => t.points === 1).map((t) => t.kind));

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_EXT_LEVELS = [0, 0.382, 0.5, 0.618, 1, 1.272, 1.618, 2, 2.618];
const FIB_CHANNEL_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];
const FIB_TIME = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
const FAN_LEVELS = [0.25, 0.382, 0.5, 0.618, 0.75];
const GANN_LEVELS = [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1];
const GANN_FAN: [number, number, string][] = [
  [1, 8, "1/8"],
  [1, 4, "1/4"],
  [1, 3, "1/3"],
  [1, 2, "1/2"],
  [1, 1, "1/1"],
  [2, 1, "2/1"],
  [3, 1, "3/1"],
  [4, 1, "4/1"],
  [8, 1, "8/1"],
];

let HIT_PX = 6;
let HANDLE_PX = 4;
/** Generous grab radius around a handle, larger than it looks (TradingView-like). */
let HANDLE_GRAB_PX = 9;

/**
 * Finger-sized targets while the last input was a touch (a fingertip covers ~40px): lines are
 * easier to pick up and handles bigger to see and grab. The mouse keeps the precise sizes.
 */
export function setTouchTargets(touch: boolean) {
  HIT_PX = touch ? 16 : 6;
  HANDLE_PX = touch ? 7 : 4;
  HANDLE_GRAB_PX = touch ? 26 : 9;
}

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

/** Fib level price: level 0 at the end point, 1 at the start point. */
export function fibPrice(d: Drawing, level: number): number {
  const [a, b] = d.pts;
  return b.p + (a.p - b.p) * level;
}

/** Least-squares line through the closes of `bars`: price at time t, plus the std deviation. */
export function regression(bars: Candle[]): { at: (t: number) => number; sd: number } | null {
  const n = bars.length;
  if (n < 2) return null;
  const t0 = bars[0].time;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const b of bars) {
    const x = b.time - t0;
    sx += x;
    sy += b.close;
    sxx += x * x;
    sxy += x * b.close;
  }
  const den = n * sxx - sx * sx;
  const slope = den === 0 ? 0 : (n * sxy - sx * sy) / den;
  const icpt = (sy - slope * sx) / n;
  const at = (t: number) => icpt + slope * (t - t0);
  let ss = 0;
  for (const b of bars) ss += (b.close - at(b.time)) ** 2;
  return { at, sd: Math.sqrt(ss / n) };
}

/** Volume-weighted average price from the first bar on, one value per bar. */
export function anchoredVwap(bars: Candle[]): number[] {
  let pv = 0;
  let vol = 0;
  return bars.map((b) => {
    const typical = (b.high + b.low + b.close) / 3;
    pv += typical * b.volume;
    vol += b.volume;
    return vol > 0 ? pv / vol : typical;
  });
}

/** Volume per price row over `bars`, each bar's volume spread evenly over its high-low range. */
export function volumeProfile(bars: Candle[], rows: number) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const b of bars) {
    lo = Math.min(lo, b.low);
    hi = Math.max(hi, b.high);
  }
  if (!bars.length || !(hi > lo)) return null;
  const step = (hi - lo) / rows;
  const vols = new Array<number>(rows).fill(0);
  // Volume of bars that closed up (close >= open); the rest closed down.
  const up = new Array<number>(rows).fill(0);
  for (const b of bars) {
    const r0 = Math.min(rows - 1, Math.floor((b.low - lo) / step));
    const r1 = Math.min(rows - 1, Math.floor((b.high - lo) / step));
    const share = b.volume / (r1 - r0 + 1);
    const rising = b.close >= b.open;
    for (let r = r0; r <= r1; r++) {
      vols[r] += share;
      if (rising) up[r] += share;
    }
  }
  const poc = vols.indexOf(Math.max(...vols));
  // Value area: grow from the POC towards the bigger neighbour until 70% of volume.
  const total = vols.reduce((a, b) => a + b, 0);
  let [va0, va1] = [poc, poc];
  let inArea = vols[poc];
  while (inArea < total * 0.7 && (va0 > 0 || va1 < rows - 1)) {
    const down = va0 > 0 ? vols[va0 - 1] : -1;
    const upN = va1 < rows - 1 ? vols[va1 + 1] : -1;
    if (upN >= down) inArea += vols[++va1];
    else inArea += vols[--va0];
  }
  return { lo, hi, step, vols, up, poc, va0, va1, total };
}

/** Rows for a profile drawn `px` tall: about one row per 5 px, 12 to 120 rows. */
export function profileRows(px: number): number {
  return Math.max(12, Math.min(120, Math.round(Math.abs(px) / 5)));
}

/**
 * Volume profile histogram for the bars in [t0, t1], drawn from x0 to the right, at most maxW
 * wide. Each row is split into up-bar volume (up colour) and down-bar volume (down colour);
 * the 70% value area is stronger, with POC / VAH / VAL lines from x0 to x1.
 */
function profileShapes(bars: Candle[], x0: number, x1: number, maxW: number, v: View, env: Env, out: Prim[]): XY[] | null {
  const { theme, selected } = env;
  let lo = Infinity, hi = -Infinity;
  for (const b of bars) {
    lo = Math.min(lo, b.low);
    hi = Math.max(hi, b.high);
  }
  if (!(hi > lo)) return null;
  const prof = volumeProfile(bars, profileRows(v.y(lo) - v.y(hi)));
  if (!prof) return null;
  const ink = (a: number) => withAlpha(theme.text, a);
  const [yTop, yBot] = [v.y(prof.hi), v.y(prof.lo)];
  const box: XY[] = [[x0, yTop], [x1, yTop], [x1, yBot], [x0, yBot]];
  out.push({ k: "fill", pts: box, color: ink(0.025), nohit: true });
  const max = prof.vols[prof.poc] || 1;
  prof.vols.forEach((vol, r) => {
    if (vol <= 0) return;
    const ya = v.y(prof.lo + prof.step * (r + 1));
    const yb = v.y(prof.lo + prof.step * r);
    // Leave a hairline gap between rows once they are tall enough to show it.
    const gap = Math.abs(yb - ya) > 3 ? 0.5 : 0;
    const [y0, y1] = [Math.min(ya, yb) + gap, Math.max(ya, yb) - gap];
    const w = (vol / max) * maxW;
    const wUp = w * (prof.up[r] / vol);
    const a = r >= prof.va0 && r <= prof.va1 ? 0.5 : 0.2;
    if (wUp > 0) out.push({ k: "fill", pts: [[x0, y0], [x0 + wUp, y0], [x0 + wUp, y1], [x0, y1]], color: withAlpha(theme.up, a), nohit: true });
    if (w - wUp > 0) out.push({ k: "fill", pts: [[x0 + wUp, y0], [x0 + w, y0], [x0 + w, y1], [x0 + wUp, y1]], color: withAlpha(theme.down, a), nohit: true });
  });
  const priceOf = (r: number) => prof.lo + prof.step * r;
  const pocP = priceOf(prof.poc + 0.5);
  const vahP = priceOf(prof.va1 + 1), valP = priceOf(prof.va0);
  const right = Math.max(x1, x0 + maxW);
  out.push(seg([x0, crisp(v.y(pocP))], [right, crisp(v.y(pocP))], { color: ink(0.9), width: 1.5 }));
  out.push(seg([x0, crisp(v.y(vahP))], [right, crisp(v.y(vahP))], { color: ink(0.4), dash: [4, 3], nohit: true }));
  out.push(seg([x0, crisp(v.y(valP))], [right, crisp(v.y(valP))], { color: ink(0.4), dash: [4, 3], nohit: true }));
  // Labels right of the profile, or just inside the plot when that would run under the price axis.
  const inside = right + 110 > v.w;
  const tag = (text: string, p: number): Prim =>
    ({ k: "label", x: inside ? Math.min(right, v.w) - 4 : right + 4, y: v.y(p), text, bg: theme.labelBg, align: inside ? "right" : "left" });
  out.push(tag(`POC ${fmt(pocP)}`, pocP));
  if (selected) {
    out.push(tag(`VAH ${fmt(vahP)}`, vahP));
    out.push(tag(`VAL ${fmt(valP)}`, valP));
  }
  return box;
}

// ---- Geometry ---------------------------------------------------------------

/** Tools whose straight segments support Shift angle constraints. */
export function hasStraightSegments(kind: DrawingKind): boolean {
  return ["trendline", "ray", "infoline", "extended", "trendangle", "arrow", "polyline", "path"].includes(kind);
}

/** Project onto the nearest 45-degree direction in screen space, then store in data space. */
export function constrainLine(anchor: Point, point: Point, v: View): Point {
  const ax = v.x(anchor.t), ay = v.y(anchor.p);
  const dx = v.x(point.t) - ax, dy = v.y(point.p) - ay;
  if (dx === 0 && dy === 0) return { ...anchor };
  if (Math.abs(dy) <= Math.abs(dx) * Math.tan(Math.PI / 8)) return { t: point.t, p: anchor.p };
  if (Math.abs(dx) <= Math.abs(dy) * Math.tan(Math.PI / 8)) return { t: anchor.t, p: point.p };
  const size = (Math.abs(dx) + Math.abs(dy)) / 2;
  return { t: v.t(ax + Math.sign(dx) * size), p: v.p(ay + Math.sign(dy) * size) };
}

/** `i` is the index of the point the handle edits, when it edits exactly one stored point. */
export type Handle = { x: number; y: number; i?: number; set: (d: Drawing, pt: Point) => Drawing };

const withPt = (d: Drawing, i: number, pt: Point): Drawing => ({
  ...d,
  pts: d.pts.map((q, j) => (j === i ? pt : q)),
});

/** Draggable handles for a drawing, in screen space. */
export function handles(d: Drawing, v: View): Handle[] {
  const def = toolDef(d.kind);
  if (d.locked || d.hidden) return [];
  if (def.points === "free" || d.kind === "text") return [];
  switch (d.kind) {
    case "hline":
    case "hray":
      return [
        {
          x: d.kind === "hline" ? Math.min(v.w - 30, Math.max(30, v.x(d.pts[0].t))) : v.x(d.pts[0].t),
          y: v.y(d.pts[0].p),
          set: (dd, q) => withPt(dd, 0, d.kind === "hline" ? { t: dd.pts[0].t, p: q.p } : q),
        },
      ];
    case "vline":
      return [{ x: v.x(d.pts[0].t), y: v.h / 2, set: (dd, q) => withPt(dd, 0, { t: q.t, p: dd.pts[0].p }) }];
    case "long":
    case "short": {
      const [e, tp, sl] = d.pts;
      const x0 = v.x(e.t);
      return [
        // entry: moves start time and entry price
        { x: x0, y: v.y(e.p), i: 0, set: (dd, q) => withPt(dd, 0, q) },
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
    default:
      return d.pts.map((pt, i) => ({ x: v.x(pt.t), y: v.y(pt.p), i, set: (dd, q) => withPt(dd, i, q) }));
  }
}

/** Nearest handle within grab range (so two close handles never steal from each other). */
export function handleAt(d: Drawing, v: View, x: number, y: number): Handle | null {
  let best: Handle | null = null;
  let bestDist = Infinity;
  for (const h of handles(d, v)) {
    const dist = Math.hypot(h.x - x, h.y - y);
    if (dist <= HANDLE_GRAB_PX && dist < bestDist) {
      best = h;
      bestDist = dist;
    }
  }
  return best;
}

/** Move all points of a drawing by a delta in data space. */
export function moveBy(d: Drawing, dt: number, dp: number): Drawing {
  return { ...d, pts: d.pts.map((q) => ({ t: q.t + dt, p: q.p + dp })) };
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function insidePolygon(x: number, y: number, pts: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** End point of a ray from (x1,y1) through (x2,y2), extended to well past the plot. */
function rayEnd(x1: number, y1: number, x2: number, y2: number, v: View): XY {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return [x2, y2];
  const k = (Math.max(v.w, v.h) * 4) / Math.hypot(dx, dy);
  return [x1 + dx * k, y1 + dy * k];
}

// ---- Primitives -------------------------------------------------------------

type XY = readonly [number, number];

type Prim =
  | { k: "line"; pts: XY[]; closed?: boolean; dash?: number[]; color?: string; width?: number; nohit?: boolean }
  | { k: "fill"; pts: XY[]; color: string; nohit?: boolean }
  | {
      k: "text";
      x: number;
      y: number;
      text: string;
      color?: string;
      align?: CanvasTextAlign;
      baseline?: CanvasTextBaseline;
      font?: string;
      hit?: boolean;
    }
  | { k: "label"; x: number; y: number; text: string; bg: string; font?: string; color?: string; align?: "center" | "left" | "right" };

type Env = { theme: ChartTheme; selected: boolean; editing?: boolean };

const TEXT_FONT = "500 13px 'Inter Variable', Inter, -apple-system, sans-serif";
const LINE = "rgba(237, 237, 239, 0.9)";
const LINE_DIM = "rgba(237, 237, 239, 0.45)";
const LINE_FAINT = "rgba(237, 237, 239, 0.22)";
const FILL = "rgba(255, 255, 255, 0.05)";

const crisp = (v: number) => Math.round(v) + 0.5;

function withAlpha(color: string, alpha: number): string {
  const m = color.match(/^#([0-9a-f]{6})$/i);
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

const fmt = (p: number) => formatNumber(p, priceDecimals(p));
const line = (pts: XY[], o: Partial<Extract<Prim, { k: "line" }>> = {}): Prim => ({ k: "line", pts, ...o });
const seg = (a: XY, b: XY, o: Partial<Extract<Prim, { k: "line" }>> = {}): Prim => line([a, b], o);

/** Filled arrow head at `to`, pointing away from `from`. */
function arrowHead(from: XY, to: XY, color = LINE, size = 9): Prim {
  const ang = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const p = (a: number): XY => [to[0] - size * Math.cos(ang + a), to[1] - size * Math.sin(ang + a)];
  return { k: "fill", pts: [to, p(0.45), p(-0.45)], color };
}

/** Sampled ellipse outline (centre, radii). */
function ellipsePts(cx: number, cy: number, rx: number, ry: number, from = 0, to = Math.PI * 2, n = 72): XY[] {
  const out: XY[] = [];
  for (let i = 0; i <= n; i++) {
    const a = from + ((to - from) * i) / n;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

/** Quadratic curve from a to b passing through m at its middle. */
function curveThrough(a: XY, m: XY, b: XY, n = 40): XY[] {
  const c: XY = [2 * m[0] - (a[0] + b[0]) / 2, 2 * m[1] - (a[1] + b[1]) / 2];
  const out: XY[] = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const u = 1 - s;
    out.push([u * u * a[0] + 2 * u * s * c[0] + s * s * b[0], u * u * a[1] + 2 * u * s * c[1] + s * s * b[1]]);
  }
  return out;
}

function duration(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

function compactVolume(v: number): string {
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)}K`;
  return v.toFixed(v < 10 ? 2 : 0);
}

const bars = (dt: number, v: View) => Math.round(dt / (v.tfMs || 60_000));

/** Labels placed just above or below a pattern point, away from the neighbouring legs. */
function pointLabels(s: XY[], names: string[], color: string): Prim[] {
  return s.map((q, i) => {
    const prev = s[i - 1] ?? s[i + 1];
    const next = s[i + 1] ?? s[i - 1];
    const peak = !prev || !next ? true : q[1] <= Math.min(prev[1], next[1]) || (q[1] < (prev[1] + next[1]) / 2);
    return { k: "text", x: q[0], y: q[1] + (peak ? -12 : 12), text: names[i] ?? "", color, align: "center" } as Prim;
  });
}

/** Ratio of leg (c-b) to leg (b-a) in price. */
const ratio = (a: Point, b: Point, c: Point) => {
  const base = Math.abs(b.p - a.p);
  return base > 0 ? Math.abs(c.p - b.p) / base : 0;
};

function pattern(s: XY[], names: string[], theme: ChartTheme, extra: Prim[] = []): Prim[] {
  return [...extra, line(s), ...pointLabels(s, names, theme.text)];
}

/** Screen primitives for a drawing. `d.pts` may hold fewer points while it is being placed. */
function rawShapes(d: Drawing, v: View, env: Env): Prim[] {
  const { theme } = env;
  const pts = d.pts;
  const s: XY[] = pts.map((q) => [v.x(q.t), v.y(q.p)]);
  const n = s.length;
  const out: Prim[] = [];
  const [a, b, c] = s;

  switch (d.kind) {
    case "trendline":
    case "ray":
    case "extended": {
      const bb = b ?? a;
      const left = d.style?.extendLeft ?? d.kind === "extended";
      const right = d.style?.extendRight ?? (d.kind === "ray" || d.kind === "extended");
      return [seg(left ? rayEnd(bb[0], bb[1], a[0], a[1], v) : a,
        right ? rayEnd(a[0], a[1], bb[0], bb[1], v) : bb)];
    }
    case "infoline": {
      const bb = b ?? a;
      out.push(seg(a, bb));
      if (n > 1) {
        const dp = pts[1].p - pts[0].p;
        const pct = (dp / pts[0].p) * 100;
        const ang = (Math.atan2(a[1] - bb[1], bb[0] - a[0]) * 180) / Math.PI;
        out.push({
          k: "label",
          x: bb[0] + 8,
          y: bb[1],
          align: "left",
          bg: theme.labelBg,
          text: `${dp >= 0 ? "+" : ""}${fmt(dp)} (${pct.toFixed(2)}%)  ${bars(pts[1].t - pts[0].t, v)} bars  ${ang.toFixed(1)}°`,
        });
      }
      return out;
    }
    case "trendangle": {
      const bb = b ?? a;
      out.push(seg(a, bb), seg(a, [a[0] + 70, a[1]], { dash: [3, 3], color: LINE_DIM, nohit: true }));
      const ang = Math.atan2(bb[1] - a[1], bb[0] - a[0]);
      out.push(line(ellipsePts(a[0], a[1], 34, 34, Math.min(0, ang), Math.max(0, ang), 20), { color: LINE_DIM, nohit: true }));
      out.push({ k: "text", x: a[0] + 74, y: a[1] + (ang < 0 ? -10 : 10), text: `${(-ang * 180 / Math.PI).toFixed(1)}°`, color: theme.text, align: "left" });
      return out;
    }
    case "hline": {
      const y = crisp(a[1]);
      return [seg([0, y], [v.w, y]), { k: "label", x: v.w - 44, y, text: fmt(pts[0].p), bg: theme.labelBg }];
    }
    case "hray": {
      const y = crisp(a[1]);
      return [seg([a[0], y], [v.w * 4, y]), { k: "label", x: v.w - 44, y, text: fmt(pts[0].p), bg: theme.labelBg }];
    }
    case "vline": {
      const x = crisp(a[0]);
      return [seg([x, 0], [x, v.h])];
    }
    case "crossline": {
      const [x, y] = [crisp(a[0]), crisp(a[1])];
      return [seg([0, y], [v.w, y]), seg([x, 0], [x, v.h]), { k: "label", x: v.w - 44, y, text: fmt(pts[0].p), bg: theme.labelBg }];
    }
    case "channel":
    case "flatchannel": {
      const bb = b ?? a;
      out.push(seg(a, bb));
      if (n < 3) return out;
      let a2: XY;
      let b2: XY;
      if (d.kind === "channel") {
        // Third point sets the width: a parallel copy of a-b through it.
        const k = pts[1].t === pts[0].t ? 0 : (pts[2].t - pts[0].t) / (pts[1].t - pts[0].t);
        const off = c[1] - (a[1] + (bb[1] - a[1]) * k);
        a2 = [a[0], a[1] + off];
        b2 = [bb[0], bb[1] + off];
      } else {
        a2 = [a[0], c[1]];
        b2 = [bb[0], c[1]];
      }
      out.unshift({ k: "fill", pts: [a, bb, b2, a2], color: FILL });
      out.push(seg(a2, b2), seg([(a[0] + a2[0]) / 2, (a[1] + a2[1]) / 2], [(bb[0] + b2[0]) / 2, (bb[1] + b2[1]) / 2], { dash: [4, 4], color: LINE_DIM }));
      return out;
    }
    case "regression": {
      const t0 = Math.min(pts[0].t, (pts[1] ?? pts[0]).t);
      const t1 = Math.max(pts[0].t, (pts[1] ?? pts[0]).t);
      const fit = v.bars ? regression(v.bars(t0, t1)) : null;
      if (!fit) return [seg(a, b ?? a)];
      const [x0, x1] = [v.x(t0), v.x(t1)];
      const at = (t: number, k: number) => v.y(fit.at(t) + k * 2 * fit.sd);
      const up: XY[] = [[x0, at(t0, 1)], [x1, at(t1, 1)]];
      const dn: XY[] = [[x0, at(t0, -1)], [x1, at(t1, -1)]];
      return [
        { k: "fill", pts: [up[0], up[1], dn[1], dn[0]], color: FILL },
        line(up, { color: LINE_DIM }),
        line(dn, { color: LINE_DIM }),
        seg([x0, at(t0, 0)], [x1, at(t1, 0)]),
      ];
    }
    case "pitchfork":
    case "schiff": {
      if (n < 3) return [seg(a, b ?? a)];
      const m: XY = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
      // Schiff: the handle starts halfway between the pivot and the first swing.
      const piv: XY = d.kind === "schiff" ? [a[0], (a[1] + b[1]) / 2] : a;
      const [dx, dy] = [m[0] - piv[0], m[1] - piv[1]];
      const tine = (q: XY): XY => rayEnd(q[0], q[1], q[0] + dx, q[1] + dy, v);
      const [eb, ec, em] = [tine(b), tine(c), rayEnd(piv[0], piv[1], m[0], m[1], v)];
      return [
        { k: "fill", pts: [b, eb, ec, c], color: FILL, nohit: true },
        seg(piv, em),
        seg(b, eb, { color: LINE_DIM }),
        seg(c, ec, { color: LINE_DIM }),
        seg(b, c),
        ...(d.kind === "schiff" ? [seg(a, piv, { dash: [3, 3], color: LINE_DIM })] : []),
      ];
    }
    case "fib": {
      if (n < 2) return [];
      const x1 = Math.min(a[0], b[0]);
      const x2 = Math.max(a[0], b[0]);
      out.push(seg(a, b, { dash: [4, 4], color: LINE_DIM, nohit: true }));
      for (const l of d.style?.levels ?? FIB_LEVELS) {
        const p = fibPrice(d, l);
        const y = crisp(v.y(p));
        const key = l === 0 || l === 0.5 || l === 1;
        out.push(seg([x1, y], [x2, y], { color: key ? LINE : LINE_DIM }));
        out.push({ k: "text", x: x2 + 6, y, text: `${l}  ${fmt(p)}`, color: key ? LINE : LINE_DIM, align: "left" });
      }
      return out;
    }
    case "fibext": {
      out.push(line(s, { dash: [4, 4], color: LINE_DIM }));
      if (n < 3) return out;
      const move = pts[1].p - pts[0].p;
      const x1 = c[0];
      const x2 = c[0] + Math.max(60, Math.abs(b[0] - a[0]));
      for (const l of d.style?.levels ?? FIB_EXT_LEVELS) {
        const p = pts[2].p + move * l;
        const y = crisp(v.y(p));
        const key = l === 0 || l === 1 || l === 1.618;
        out.push(seg([x1, y], [x2, y], { color: key ? LINE : LINE_DIM }));
        out.push({ k: "text", x: x2 + 6, y, text: `${l}  ${fmt(p)}`, color: key ? LINE : LINE_DIM, align: "left" });
      }
      return out;
    }
    case "fibchannel": {
      const bb = b ?? a;
      if (n < 3) return [seg(a, bb)];
      const k = pts[1].t === pts[0].t ? 0 : (pts[2].t - pts[0].t) / (pts[1].t - pts[0].t);
      const off = c[1] - (a[1] + (bb[1] - a[1]) * k);
      for (const l of d.style?.levels ?? FIB_CHANNEL_LEVELS) {
        const p0: XY = [a[0], a[1] + off * l];
        const p1: XY = [bb[0], bb[1] + off * l];
        const key = l === 0 || l === 1;
        out.push(seg(p0, rayEnd(p0[0], p0[1], p1[0], p1[1], v), { color: key ? LINE : LINE_DIM }));
        out.push({ k: "text", x: p0[0] - 6, y: p0[1], text: String(l), color: LINE_DIM, align: "right" });
      }
      return out;
    }
    case "fibtime": {
      const dt = (pts[1] ?? pts[0]).t - pts[0].t;
      if (dt === 0) return [seg([a[0], 0], [a[0], v.h])];
      for (const f of FIB_TIME) {
        const x = crisp(v.x(pts[0].t + dt * f));
        if (x > v.w + 10) break;
        out.push(seg([x, 0], [x, v.h], { color: f <= 1 ? LINE : LINE_DIM }));
        out.push({ k: "text", x: x + 4, y: v.h - 12, text: String(f), color: LINE_DIM, align: "left" });
      }
      out.push(seg(a, b, { dash: [4, 4], color: LINE_FAINT, nohit: true }));
      return out;
    }
    case "fibfan": {
      if (n < 2) return [];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      out.push(line([a, [b[0], a[1]], b, [a[0], b[1]]], { closed: true, color: LINE_FAINT, nohit: true }));
      out.push(seg(a, rayEnd(a[0], a[1], b[0], b[1], v)));
      for (const l of FAN_LEVELS) {
        const pp: XY = [b[0], a[1] + dy * l];
        const tp: XY = [a[0] + dx * l, b[1]];
        out.push(seg(a, rayEnd(a[0], a[1], pp[0], pp[1], v), { color: LINE_DIM }));
        out.push(seg(a, rayEnd(a[0], a[1], tp[0], tp[1], v), { color: LINE_DIM }));
        out.push({ k: "text", x: b[0] + 4, y: pp[1], text: String(l), color: LINE_DIM, align: "left" });
      }
      return out;
    }
    case "fibcircles": {
      if (n < 2) return [];
      const r = Math.hypot(b[0] - a[0], b[1] - a[1]);
      out.push(seg(a, b, { dash: [4, 4], color: LINE_DIM, nohit: true }));
      for (const l of [0.382, 0.5, 0.618, 1, 1.618, 2.618]) {
        out.push(line(ellipsePts(a[0], a[1], r * l, r * l), { color: l === 1 ? LINE : LINE_DIM }));
      }
      return out;
    }
    case "gannbox": {
      if (n < 2) return [];
      const [x0, x1] = [a[0], b[0]];
      const [y0, y1] = [a[1], b[1]];
      out.push({ k: "fill", pts: [a, [x1, y0], b, [x0, y1]], color: FILL });
      for (const l of GANN_LEVELS) {
        const x = x0 + (x1 - x0) * l;
        const y = y0 + (y1 - y0) * l;
        const edge = l === 0 || l === 1;
        out.push(seg([x, y0], [x, y1], { color: edge ? LINE : LINE_FAINT, nohit: !edge }));
        out.push(seg([x0, y], [x1, y], { color: edge ? LINE : LINE_FAINT, nohit: !edge }));
        out.push({ k: "text", x, y: Math.min(y0, y1) - 9, text: String(l), color: LINE_DIM, align: "center" });
        out.push({ k: "text", x: Math.min(x0, x1) - 5, y, text: String(l), color: LINE_DIM, align: "right" });
      }
      out.push(seg(a, b, { color: LINE_DIM, nohit: true }), seg([x0, y1], [x1, y0], { color: LINE_DIM, nohit: true }));
      return out;
    }
    case "gannfan": {
      if (n < 2) return [];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      for (const [tm, pr, name] of GANN_FAN) {
        const dir: XY = [a[0] + dx * tm, a[1] + dy * pr];
        const end = rayEnd(a[0], a[1], dir[0], dir[1], v);
        out.push(seg(a, end, { color: name === "1/1" ? LINE : LINE_DIM }));
        const len = Math.hypot(dir[0] - a[0], dir[1] - a[1]) || 1;
        const k = 140 / len;
        out.push({ k: "text", x: a[0] + (dir[0] - a[0]) * k, y: a[1] + (dir[1] - a[1]) * k - 7, text: name, color: LINE_DIM, align: "center" });
      }
      return out;
    }
    case "xabcd":
    case "cypher": {
      const fills: Prim[] = [];
      if (n >= 3) fills.push({ k: "fill", pts: [s[0], s[1], s[2]], color: FILL, nohit: true });
      if (n >= 5) fills.push({ k: "fill", pts: [s[2], s[3], s[4]], color: FILL, nohit: true });
      const ratios: Prim[] = [];
      const rl = (i: number, j: number, r: number) => {
        ratios.push(seg(s[i], s[j], { dash: [3, 3], color: LINE_DIM, nohit: true }));
        ratios.push({ k: "label", x: (s[i][0] + s[j][0]) / 2, y: (s[i][1] + s[j][1]) / 2, text: r.toFixed(3), bg: theme.labelBg });
      };
      if (n >= 3) rl(0, 2, ratio(pts[0], pts[1], pts[2]));
      if (n >= 4) rl(1, 3, ratio(pts[1], pts[2], pts[3]));
      if (n >= 5) {
        rl(2, 4, ratio(pts[2], pts[3], pts[4]));
        const xa = Math.abs(pts[1].p - pts[0].p);
        rl(0, 4, xa > 0 ? Math.abs(pts[4].p - pts[1].p) / xa : 0);
      }
      return pattern(s, ["X", "A", "B", "C", "D"], theme, [...fills, ...ratios]);
    }
    case "abcd": {
      const extra: Prim[] = [];
      if (n >= 3) {
        extra.push(seg(s[0], s[2], { dash: [3, 3], color: LINE_DIM, nohit: true }));
        extra.push({ k: "label", x: (s[0][0] + s[2][0]) / 2, y: (s[0][1] + s[2][1]) / 2, text: ratio(pts[0], pts[1], pts[2]).toFixed(3), bg: theme.labelBg });
      }
      if (n >= 4) {
        extra.push(seg(s[1], s[3], { dash: [3, 3], color: LINE_DIM, nohit: true }));
        extra.push({ k: "label", x: (s[1][0] + s[3][0]) / 2, y: (s[1][1] + s[3][1]) / 2, text: ratio(pts[1], pts[2], pts[3]).toFixed(3), bg: theme.labelBg });
      }
      return pattern(s, ["A", "B", "C", "D"], theme, extra);
    }
    case "headshoulders": {
      const extra: Prim[] = [];
      if (n >= 5) {
        const [n1, n2] = [s[2], s[4]];
        extra.push(seg(rayEnd(n2[0], n2[1], n1[0], n1[1], v), rayEnd(n1[0], n1[1], n2[0], n2[1], v), { dash: [4, 4], color: LINE_DIM, nohit: true }));
        extra.push({ k: "fill", pts: s.slice(0, n), color: FILL, nohit: true });
      }
      return pattern(s, ["", "Left Shoulder", "", "Head", "", "Right Shoulder", ""], theme, extra);
    }
    case "trianglepattern": {
      const extra: Prim[] = [];
      if (n >= 3) extra.push(seg(s[0], s[2], { color: LINE_DIM }));
      if (n >= 4) {
        extra.push(seg(s[1], s[3], { color: LINE_DIM }));
        extra.push({ k: "fill", pts: [s[0], s[1], s[3], s[2]], color: FILL, nohit: true });
      }
      return pattern(s, ["A", "B", "C", "D"], theme, extra);
    }
    case "threedrives":
      return pattern(s, ["", "", "1", "", "2", "", "3"], theme);
    case "elliott5":
      return pattern(s, ["0", "1", "2", "3", "4", "5"], theme);
    case "elliott3":
      return pattern(s, ["0", "A", "B", "C"], theme);
    case "elliotttriangle":
      return pattern(s, ["0", "A", "B", "C", "D", "E"], theme);
    case "elliottcombo":
      return pattern(s, ["0", "W", "X", "Y"], theme);
    case "cyclic": {
      const dx = (b ?? a)[0] - a[0];
      if (Math.abs(dx) < 2) return [seg([a[0], 0], [a[0], v.h])];
      const step = Math.abs(dx);
      for (let x = a[0] - Math.ceil(a[0] / step) * step; x <= v.w + step; x += step) {
        out.push(seg([crisp(x), 0], [crisp(x), v.h], { color: Math.abs(x - a[0]) < 1 ? LINE : LINE_DIM }));
      }
      return out;
    }
    case "timecycles": {
      const r = Math.abs((b ?? a)[0] - a[0]) / 2;
      if (r < 1) return [seg([a[0], 0], [a[0], v.h])];
      for (let x = a[0], k = 0; x <= v.w + r * 2 && k < 200; x += r * 2, k++) {
        out.push(line(ellipsePts(x + r, a[1], r, r, Math.PI, Math.PI * 2, 36), { color: k === 0 ? LINE : LINE_DIM }));
      }
      return out;
    }
    case "sine": {
      const bb = b ?? a;
      const half = bb[0] - a[0];
      const amp = (bb[1] - a[1]) / 2;
      if (Math.abs(half) < 2) return [seg(a, bb)];
      const mid = a[1] + amp;
      const w: XY[] = [];
      for (let x = Math.min(0, a[0]); x <= v.w; x += 3) w.push([x, mid - amp * Math.cos(((x - a[0]) / half) * Math.PI)]);
      return [line(w)];
    }
    case "long":
    case "short":
      return positionShapes(d, v, env);
    case "pricerange":
    case "daterange":
    case "datepricerange": {
      if (n < 2) return [];
      const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
      const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
      const dp = pts[1].p - pts[0].p;
      const dt = pts[1].t - pts[0].t;
      const tone = d.kind === "daterange" ? null : dp >= 0 ? theme.up : theme.down;
      out.push({ k: "fill", pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], color: tone ? withAlpha(tone, 0.14) : FILL });
      const parts: string[] = [];
      if (d.kind !== "daterange") {
        const cx = (x0 + x1) / 2;
        out.push(seg([x0, a[1]], [x1, a[1]], { color: LINE_DIM }), seg([x0, b[1]], [x1, b[1]], { color: LINE_DIM }));
        out.push(seg([cx, a[1]], [cx, b[1]]), arrowHead([cx, a[1]], [cx, b[1]]));
        parts.push(`${dp >= 0 ? "+" : ""}${fmt(dp)} (${((dp / pts[0].p) * 100).toFixed(2)}%)`);
      }
      if (d.kind !== "pricerange") {
        const cy = (y0 + y1) / 2;
        out.push(seg([a[0], y0], [a[0], y1], { color: LINE_DIM }), seg([b[0], y0], [b[0], y1], { color: LINE_DIM }));
        out.push(seg([a[0], cy], [b[0], cy]), arrowHead([a[0], cy], [b[0], cy]));
        parts.push(`${bars(dt, v)} bars, ${duration(dt)}`);
        if (v.bars) {
          const vol = v.bars(Math.min(pts[0].t, pts[1].t), Math.max(pts[0].t, pts[1].t)).reduce((sum, c) => sum + c.volume, 0);
          if (vol > 0) parts.push(`Vol ${compactVolume(vol)}`);
        }
      }
      const below = b[1] >= a[1];
      out.push({ k: "label", x: (x0 + x1) / 2, y: below ? y1 + 14 : y0 - 14, text: parts.join("   "), bg: tone ?? theme.labelBg });
      return out;
    }
    case "rect": {
      const bb = b ?? a;
      const r: XY[] = [a, [bb[0], a[1]], bb, [a[0], bb[1]]].map(([x, y]) => [crisp(x), crisp(y)] as XY);
      return [{ k: "fill", pts: r, color: FILL }, line(r, { closed: true })];
    }
    case "circle": {
      const bb = b ?? a;
      const r = Math.hypot(bb[0] - a[0], bb[1] - a[1]);
      const e = ellipsePts(a[0], a[1], r, r);
      return [{ k: "fill", pts: e, color: FILL }, line(e)];
    }
    case "ellipse": {
      const bb = b ?? a;
      const e = ellipsePts((a[0] + bb[0]) / 2, (a[1] + bb[1]) / 2, Math.abs(bb[0] - a[0]) / 2, Math.abs(bb[1] - a[1]) / 2);
      return [{ k: "fill", pts: e, color: FILL }, line(e)];
    }
    case "triangle":
      return n < 3 ? [line(s)] : [{ k: "fill", pts: s, color: FILL }, line(s, { closed: true })];
    case "arc":
      return n < 3 ? [line(s)] : [line(curveThrough(a, c, b))];
    case "polyline":
      return [line(s)];
    case "path":
      return n < 2 ? [] : [line(s), arrowHead(s[n - 2], s[n - 1])];
    case "arrow": {
      const bb = b ?? a;
      return [seg(a, bb), arrowHead(a, bb, LINE, 11)];
    }
    case "arrowup":
    case "arrowdown": {
      const up = d.kind === "arrowup";
      const k = up ? 1 : -1;
      const [x, y] = a;
      const shape: XY[] = [
        [x, y],
        [x + 9, y + 10 * k],
        [x + 4, y + 10 * k],
        [x + 4, y + 22 * k],
        [x - 4, y + 22 * k],
        [x - 4, y + 10 * k],
        [x - 9, y + 10 * k],
      ];
      return [{ k: "fill", pts: shape, color: up ? theme.up : theme.down }];
    }
    case "brush":
      return [line(s, { width: 2 })];
    case "highlighter":
      return [line(s, { width: 14, color: "rgba(255, 255, 255, 0.16)" })];
    case "text": {
      const text = d.text || "Text";
      out.push({ k: "text", x: a[0], y: a[1], text, font: TEXT_FONT, baseline: "alphabetic", align: "left", color: d.text ? theme.text : theme.textMuted, hit: true });
      return out;
    }
    case "note":
    case "callout": {
      const box = d.kind === "callout" ? b ?? a : a;
      if (d.kind === "callout") out.push(seg(a, box, { color: LINE_DIM }), { k: "fill", pts: ellipsePts(a[0], a[1], 2.5, 2.5, 0, Math.PI * 2, 12), color: LINE });
      out.push({ k: "label", x: box[0], y: box[1], text: d.text || "Note", bg: theme.labelBg, align: "left" });
      return out;
    }
    case "pricelabel": {
      const y = a[1] - 18;
      out.push(seg(a, [a[0] + 6, y + 9], { color: LINE_DIM }));
      out.push({ k: "label", x: a[0] + 4, y, text: fmt(pts[0].p), bg: theme.labelBg, align: "left" });
      return out;
    }
    case "flag": {
      const [x, y] = a;
      return [seg([x, y], [x, y - 24], { width: 1.5 }), { k: "fill", pts: [[x, y - 24], [x + 14, y - 19], [x, y - 14]], color: LINE }];
    }
    case "avwap": {
      out.push({ k: "fill", pts: [[a[0], a[1]], [a[0] - 5, a[1] + 8], [a[0] + 5, a[1] + 8]], color: LINE });
      const series = v.bars?.(pts[0].t, Infinity) ?? [];
      const vw = anchoredVwap(series);
      const path: XY[] = [];
      for (let i = 0; i < series.length; i++) {
        const x = v.x(series[i].time);
        if (x < -10) continue;
        if (x > v.w + 10) break;
        path.push([x, v.y(vw[i])]);
      }
      if (path.length > 1) {
        out.push(line(path, { width: 1.5 }));
        const last = path[path.length - 1];
        out.push({ k: "label", x: last[0] - 4, y: last[1] - 14, text: `VWAP ${fmt(vw[vw.length - 1])}`, bg: theme.labelBg, align: "right" });
      }
      return out;
    }
    case "volprofile": {
      const bb = b ?? a;
      const [t0, t1] = [Math.min(pts[0].t, (pts[1] ?? pts[0]).t), Math.max(pts[0].t, (pts[1] ?? pts[0]).t)];
      const [x0, x1] = [v.x(t0), v.x(t1)];
      const bars = v.bars?.(t0, t1) ?? [];
      const box = profileShapes(bars, x0, x1, Math.max(20, (x1 - x0) * 0.7), v, env, out);
      if (!box) return [seg(a, bb, { dash: [4, 4] })];
      // Range outline (also what you grab to move the drawing).
      out.push(line(box, { closed: true, dash: [3, 3], color: withAlpha(env.theme.text, 0.22) }));
      return out;
    }
    case "anchoredvp": {
      // From the anchor to the newest bar; grows as new bars come in.
      out.push({ k: "fill", pts: [[a[0], a[1]], [a[0] - 5, a[1] + 8], [a[0] + 5, a[1] + 8]], color: LINE });
      const bars = v.bars?.(pts[0].t, Infinity) ?? [];
      if (!bars.length) return out;
      const x0 = a[0], x1 = v.x(bars[bars.length - 1].time);
      profileShapes(bars, x0, x1, Math.max(40, Math.min(260, (x1 - x0) * 0.5)), v, env, out);
      return out;
    }
  }
  return out;
}

function positionShapes(d: Drawing, v: View, env: Env): Prim[] {
  const { theme, selected } = env;
  // Zone colours: the drawing's own, else the chart's up / down colours.
  const up = d.style?.targetColor ?? theme.up;
  const down = d.style?.stopColor ?? theme.down;
  const s = positionStats(d);
  const pts = d.pts.map((q) => [v.x(q.t), v.y(q.p)] as const);
  const x1 = Math.min(pts[0][0], pts[1][0]);
  const x2 = Math.max(pts[0][0], pts[1][0]);
  const w = Math.max(1, x2 - x1);
  const yE = pts[0][1];
  const yT = pts[1][1];
  const yS = pts[2][1];
  const box = (ya: number, yb: number): XY[] => [[x1, ya], [x1 + w, ya], [x1 + w, yb], [x1, yb]];
  const cx = x1 + w / 2;
  const dec = priceDecimals(s.entry);
  const dTarget = formatNumber(Math.abs(s.target - s.entry), dec);
  const dStop = formatNumber(Math.abs(s.entry - s.stop), dec);
  const outside = (yEdge: number, toward: number) => yEdge + (toward < 0 ? -12 : 12);
  const out: Prim[] = [
    { k: "fill", pts: box(yE, yT), color: withAlpha(up, 0.16) },
    { k: "fill", pts: box(yE, yS), color: withAlpha(down, 0.16) },
    seg([x1, crisp(yE)], [x2, crisp(yE)]),
    { k: "label", x: cx, y: outside(yT, yT - yE), text: `Target ${fmt(s.target)}  ${dTarget} (${s.rewardPct.toFixed(2)}%)`, bg: up },
    { k: "label", x: cx, y: outside(yS, yS - yE), text: `Stop ${fmt(s.stop)}  ${dStop} (${s.riskPct.toFixed(2)}%)`, bg: down },
  ];
  if (selected || w > 120) {
    out.push({
      k: "label",
      x: cx,
      y: yE,
      text: `${d.kind === "long" ? "Long" : "Short"} ${fmt(s.entry)}  R:R ${s.rr.toFixed(2)}`,
      bg: theme.labelBg,
    });
  }
  return out;
}

/** Shared styled geometry keeps rendering and hit tests consistent. */
function shapes(d: Drawing, v: View, env: Env): Prim[] {
  if (d.hidden) return [];
  const style = normalizeDrawingStyle(d.style);
  const font = `${style.italic ? "italic " : ""}${style.bold ? 700 : 500} ${style.fontSize ?? 13}px ${env.theme.font}`;
  const primitives = rawShapes({ ...d, style }, v, env);
  if (d.text?.trim() && !toolDef(d.kind).text && d.pts.length) {
    const a = d.pts[0], b = d.pts[1] ?? a;
    primitives.push({ k: "text", x: (v.x(a.t) + v.x(b.t)) / 2, y: (v.y(a.p) + v.y(b.p)) / 2 - 12,
      text: d.text, align: "center", hit: true });
  }
  return primitives.flatMap((p): Prim[] => {
    if (style.showLabels === false && (p.k === "text" || p.k === "label") && !toolDef(d.kind).text) return [];
    if (p.k === "line") return [{ ...p, color: style.color ?? p.color,
      width: style.lineWidth ?? p.width,
      dash: style.lineStyle === "solid" ? [] : style.lineStyle === "dashed" ? [8, 5] : style.lineStyle === "dotted" ? [1, 4] : p.dash }];
    if (p.k === "fill") {
      if (style.showFill === false) return [];
      const directional = ["long", "short", "pricerange", "datepricerange", "arrowup", "arrowdown"].includes(d.kind);
      // Preserve gain/loss semantics for position and price-range zones.
      let color = !directional && style.fillColor ? withAlpha(style.fillColor, style.fillOpacity ?? 0.12) : p.color;
      if (style.fillOpacity !== undefined && (directional || !style.fillColor)) {
        color = color.replace(/rgba\(([^)]+),\s*[\d.]+\)/, `rgba($1, ${style.fillOpacity})`);
        if (/^#[0-9a-f]{6}$/i.test(color)) color = withAlpha(color, style.fillOpacity);
      }
      return [{ ...p, color }];
    }
    if (p.k === "text") return [{ ...p, color: style.textColor ?? style.color ?? p.color,
      font: style.fontSize !== undefined || style.bold !== undefined || style.italic !== undefined ? font : p.font }];
    if (p.k === "label") return [{ ...p, color: style.textColor ?? p.color, font: style.fontSize !== undefined || style.bold !== undefined || style.italic !== undefined ? font : p.font }];
    return [p];
  });
}

// ---- Hit testing ------------------------------------------------------------

const LABEL_FONT = (theme: { font: string }) => `600 11px ${theme.font}`;

function labelBox(ctx: CanvasRenderingContext2D, p: Extract<Prim, { k: "label" }>, font: string) {
  ctx.font = p.font ?? font;
  const h = Math.max(18, (parseFloat((p.font ?? font).match(/([\d.]+)px/)?.[1] ?? "11")) + 8);
  const w = ctx.measureText(p.text).width + 10;
  const x = p.align === "left" ? p.x : p.align === "right" ? p.x - w : p.x - w / 2;
  return { x, y: p.y - h / 2, w, h };
}

function textBox(ctx: CanvasRenderingContext2D, p: Extract<Prim, { k: "text" }>, fallbackFont: string) {
  ctx.font = p.font ?? fallbackFont;
  const w = ctx.measureText(p.text).width;
  const x = p.align === "center" ? p.x - w / 2 : p.align === "right" ? p.x - w : p.x;
  const size = parseFloat((p.font ?? fallbackFont).match(/([\d.]+)px/)?.[1] ?? "13");
  const h = size + 8;
  const top = p.baseline === "alphabetic" ? p.y - size - 4 : p.y - h / 2;
  return { x: x - 4, y: top, w: w + 8, h };
}

const HIT_THEME: ChartTheme = {
  bg: "#000000",
  grid: "#000000",
  text: "#ffffff",
  textMuted: "#888888",
  border: "#333333",
  crosshair: "#ffffff",
  up: "#089981",
  down: "#f23645",
  labelBg: "#333333",
  labelText: "#ffffff",
  font: "Inter, sans-serif",
};

export function hitTest(d: Drawing, v: View, x: number, y: number, ctx: CanvasRenderingContext2D, theme: ChartTheme = HIT_THEME): boolean {
  for (const p of shapes(d, v, { theme, selected: false })) {
    switch (p.k) {
      case "line": {
        if (p.nohit) break;
        const tol = HIT_PX + (p.width ?? 1) / 2;
        const ps = p.closed ? [...p.pts, p.pts[0]] : p.pts;
        for (let i = 1; i < ps.length; i++) {
          if (distToSegment(x, y, ps[i - 1][0], ps[i - 1][1], ps[i][0], ps[i][1]) <= tol) return true;
        }
        break;
      }
      case "fill":
        if (!p.nohit && insidePolygon(x, y, p.pts)) return true;
        break;
      case "text": {
        if (!p.hit) break;
        const b = textBox(ctx, p, LABEL_FONT(theme));
        if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return true;
        break;
      }
      case "label": {
        const b = labelBox(ctx, p, LABEL_FONT(theme));
        if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return true;
        break;
      }
    }
  }
  return false;
}

// ---- Rendering --------------------------------------------------------------

export function render(
  ctx: CanvasRenderingContext2D,
  d: Drawing,
  v: View,
  theme: ChartTheme,
  selected: boolean,
  hovered = false,
  activeHandle: { x: number; y: number } | null = null,
) {
  if (d.hidden) return;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const prims = shapes(d, v, { theme, selected });
  for (const p of prims) {
    switch (p.k) {
      case "fill": {
        if (p.pts.length < 3) break;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.moveTo(p.pts[0][0], p.pts[0][1]);
        for (let i = 1; i < p.pts.length; i++) ctx.lineTo(p.pts[i][0], p.pts[i][1]);
        ctx.fill();
        break;
      }
      case "line": {
        if (p.pts.length < 2) break;
        ctx.strokeStyle = p.color ?? LINE;
        ctx.lineWidth = p.width ?? 1;
        ctx.setLineDash(p.dash ?? []);
        ctx.beginPath();
        ctx.moveTo(p.pts[0][0], p.pts[0][1]);
        for (let i = 1; i < p.pts.length; i++) ctx.lineTo(p.pts[i][0], p.pts[i][1]);
        if (p.closed) ctx.lineTo(p.pts[0][0], p.pts[0][1]);
        ctx.stroke();
        ctx.setLineDash([]);
        break;
      }
      case "text": {
        ctx.font = p.font ?? LABEL_FONT(theme);
        ctx.fillStyle = p.color ?? theme.text;
        ctx.textAlign = p.align ?? "left";
        ctx.textBaseline = p.baseline ?? "middle";
        ctx.fillText(p.text, p.x, p.y);
        if (p.hit && selected) {
          const b = textBox(ctx, p, LABEL_FONT(theme));
          ctx.strokeStyle = LINE_DIM;
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(crisp(b.x), crisp(b.y), Math.round(b.w), Math.round(b.h));
          ctx.setLineDash([]);
        }
        break;
      }
      case "label": {
        const b = labelBox(ctx, p, LABEL_FONT(theme));
        ctx.font = p.font ?? LABEL_FONT(theme);
        ctx.fillStyle = p.bg;
        ctx.beginPath();
        ctx.roundRect(b.x, b.y, b.w, b.h, 3);
        ctx.fill();
        ctx.fillStyle = p.color ?? textOn(p.bg);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(p.text, b.x + b.w / 2, p.y);
        break;
      }
    }
  }

  // Handles: round, shown on the selected drawing and (dimmer) on the hovered one; the handle
  // under the pointer grows and fills so it is obvious what a drag will grab.
  if (selected || hovered) {
    ctx.globalAlpha = selected ? 1 : 0.7;
    for (const h of handles(d, v)) {
      const active = !!activeHandle && Math.abs(activeHandle.x - h.x) < 0.5 && Math.abs(activeHandle.y - h.y) < 0.5;
      ctx.fillStyle = active ? LINE : theme.bg;
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(h.x, h.y, active ? HANDLE_PX + 1.5 : HANDLE_PX, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}


// Dev only: reload the page on change (see engine.ts).
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());
