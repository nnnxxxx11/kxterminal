import { describe, expect, it } from "vitest";
import type { Candle } from "../lib/market";
import {
  Drawing,
  constrainLine,
  TOOLS,
  View,
  anchoredVwap,
  fibPrice,
  handleAt,
  handles,
  hitTest,
  moveBy,
  newPosition,
  positionStats,
  regression,
  render,
  volumeProfile,
} from "./drawings";

// 1 px per ms horizontally, 1 px per price unit vertically (price 0 at y=500).
const view: View = { x: (t) => t, y: (p) => 500 - p, t: (x) => x, p: (y) => 500 - y, w: 800, h: 500 };
const ctx = { font: "", measureText: (s: string) => ({ width: s.length * 7 }) } as unknown as CanvasRenderingContext2D;

describe("positions", () => {
  it("long defaults to a 2R target above and stop below", () => {
    const d = newPosition("long", { t: 100, p: 200 }, 10, 300);
    const s = positionStats(d);
    expect([s.entry, s.target, s.stop]).toEqual([200, 220, 190]);
    expect(s.rr).toBeCloseTo(2);
    expect(s.rewardPct).toBeCloseTo(10);
    expect(s.riskPct).toBeCloseTo(5);
  });

  it("short mirrors the long", () => {
    const s = positionStats(newPosition("short", { t: 100, p: 200 }, 10, 300));
    expect([s.target, s.stop]).toEqual([180, 210]);
    expect(s.rr).toBeCloseTo(2);
  });

  it("dragging the target handle changes only the target price", () => {
    const d = newPosition("long", { t: 100, p: 200 }, 10, 300);
    const target = handleAt(d, view, 100, view.y(220))!;
    const moved = target.set(d, { t: 999, p: 240 });
    expect(moved.pts[1]).toEqual({ t: 300, p: 240 });
    expect(moved.pts[0]).toEqual(d.pts[0]);
    expect(positionStats(moved).rr).toBeCloseTo(4);
  });

  it("the end handle moves the right edge for target and stop", () => {
    const d = newPosition("long", { t: 100, p: 200 }, 10, 300);
    const end = handles(d, view)[3];
    const moved = end.set(d, { t: 450, p: 1 });
    expect(moved.pts[1].t).toBe(450);
    expect(moved.pts[2].t).toBe(450);
    expect(moved.pts[1].p).toBe(220);
  });

  it("is hit inside its zones only", () => {
    const d = newPosition("long", { t: 100, p: 200 }, 10, 300);
    expect(hitTest(d, view, 200, view.y(205), ctx)).toBe(true);
    expect(hitTest(d, view, 200, view.y(260), ctx)).toBe(false);
    expect(hitTest(d, view, 50, view.y(205), ctx)).toBe(false);
  });
});

describe("lines and shapes", () => {
  const line: Drawing = { id: "a", kind: "trendline", pts: [{ t: 0, p: 0 }, { t: 100, p: 100 }] };

  it("trendline is hit near the segment, not beyond its ends", () => {
    expect(hitTest(line, view, 50, view.y(52), ctx)).toBe(true);
    expect(hitTest(line, view, 50, view.y(70), ctx)).toBe(false);
    expect(hitTest(line, view, 200, view.y(200), ctx)).toBe(false);
  });

  it("a ray continues past its second point", () => {
    expect(hitTest({ ...line, kind: "ray" }, view, 200, view.y(200), ctx)).toBe(true);
  });

  it("horizontal line is hit anywhere at its price", () => {
    const h: Drawing = { id: "h", kind: "hline", pts: [{ t: 10, p: 150 }] };
    expect(hitTest(h, view, 700, view.y(153), ctx)).toBe(true);
    expect(hitTest(h, view, 700, view.y(170), ctx)).toBe(false);
  });

  it("moving shifts every point by the same delta", () => {
    expect(moveBy(line, 5, -2).pts).toEqual([{ t: 5, p: -2 }, { t: 105, p: 98 }]);
  });

  it("fib level 0 is the end point and 1 the start", () => {
    const fib: Drawing = { id: "f", kind: "fib", pts: [{ t: 0, p: 100 }, { t: 50, p: 200 }] };
    expect(fibPrice(fib, 0)).toBe(200);
    expect(fibPrice(fib, 1)).toBe(100);
    expect(fibPrice(fib, 0.5)).toBe(150);
    expect(fibPrice(fib, 0.618)).toBeCloseTo(138.2);
  });
});

const bar = (time: number, close: number, volume = 10): Candle => ({ time, open: close, high: close + 1, low: close - 1, close, volume });

describe("tool registry", () => {
  it("has one entry per kind", () => {
    const kinds = TOOLS.map((t) => t.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
  });

  it("every tool renders and hit-tests, also while being placed", () => {
    const calls = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 20 }) : () => {}), set: () => true });
    const draw = calls as unknown as CanvasRenderingContext2D;
    const bars = Array.from({ length: 50 }, (_, i) => bar(i * 10, 100 + i));
    const v: View = { ...view, tfMs: 10, bars: (from, to) => bars.filter((b) => b.time >= from && b.time <= to) };
    const theme = { bg: "#000000", grid: "", text: "#ffffff", textMuted: "#888888", border: "", crosshair: "", up: "#089981", down: "#f23645", labelBg: "#333333", labelText: "#ffffff", font: "Inter" };
    for (const t of TOOLS) {
      const count = typeof t.points === "number" ? t.points : 4;
      const all = Array.from({ length: Math.max(count, 3) }, (_, i) => ({ t: 50 + i * 60, p: 100 + ((i * 37) % 80) }));
      for (let n = 1; n <= count; n++) {
        const d: Drawing = t.kind === "long" || t.kind === "short" ? newPosition(t.kind, all[0], 10, 300) : { id: t.kind, kind: t.kind, pts: all.slice(0, n) };
        expect(() => render(draw, d, v, theme, true)).not.toThrow();
        expect(() => hitTest(d, v, 120, 300, ctx)).not.toThrow();
      }
    }
  });
});

describe("channels and patterns", () => {
  it("parallel channel is hit on its second line and inside", () => {
    const ch: Drawing = { id: "c", kind: "channel", pts: [{ t: 0, p: 100 }, { t: 200, p: 200 }, { t: 100, p: 100 }] };
    // a-b runs from (0,100) to (200,200); the copy is 50 lower.
    expect(hitTest(ch, view, 100, view.y(100), ctx)).toBe(true);
    expect(hitTest(ch, view, 100, view.y(125), ctx)).toBe(true);
    expect(hitTest(ch, view, 100, view.y(40), ctx)).toBe(false);
  });

  it("polyline is hit along its legs", () => {
    const pl: Drawing = { id: "p", kind: "polyline", pts: [{ t: 0, p: 0 }, { t: 100, p: 100 }, { t: 200, p: 0 }] };
    expect(hitTest(pl, view, 150, view.y(50), ctx)).toBe(true);
    expect(hitTest(pl, view, 100, view.y(20), ctx)).toBe(false);
  });

  it("brush has no handles", () => {
    const br: Drawing = { id: "b", kind: "brush", pts: [{ t: 0, p: 0 }, { t: 5, p: 5 }, { t: 9, p: 2 }] };
    expect(handles(br, view)).toEqual([]);
  });
});

describe("volume tools", () => {
  it("regression fits a straight series exactly", () => {
    const fit = regression([bar(0, 10), bar(10, 20), bar(20, 30)])!;
    expect(fit.at(30)).toBeCloseTo(40);
    expect(fit.sd).toBeCloseTo(0);
  });

  it("anchored VWAP weights by volume", () => {
    const vw = anchoredVwap([bar(0, 10, 1), bar(1, 20, 3)]);
    expect(vw[0]).toBeCloseTo(10);
    expect(vw[1]).toBeCloseTo(17.5);
  });

  it("volume profile puts the POC where most volume traded", () => {
    const prof = volumeProfile([bar(0, 10, 1), bar(1, 20, 100), bar(2, 30, 1)], 10)!;
    const pocPrice = prof.lo + prof.step * (prof.poc + 0.5);
    expect(Math.abs(pocPrice - 20)).toBeLessThan(2);
    expect(prof.va0).toBeLessThanOrEqual(prof.poc);
    expect(prof.va1).toBeGreaterThanOrEqual(prof.poc);
  });

  it("volume profile splits rows into up-bar and down-bar volume", () => {
    const upBar: Candle = { time: 0, open: 10, high: 11, low: 9, close: 11, volume: 30 };
    const downBar: Candle = { time: 1, open: 11, high: 11, low: 9, close: 9, volume: 10 };
    const prof = volumeProfile([upBar, downBar], 4)!;
    expect(prof.total).toBeCloseTo(40);
    expect(prof.up.reduce((a, b) => a + b, 0)).toBeCloseTo(30);
    prof.up.forEach((u, r) => expect(u).toBeLessThanOrEqual(prof.vols[r] + 1e-9));
  });

  it("anchored volume profile covers the anchor to the newest bar and can be grabbed", () => {
    const bars = [bar(100, 200, 5), bar(110, 210, 50), bar(120, 220, 5), bar(130, 230, 5)];
    let asked: [number, number] | null = null;
    const v: View = { ...view, bars: (from, to) => ((asked = [from, to]), bars.filter((b) => b.time >= from && b.time <= to)) };
    const d: Drawing = { id: "a", kind: "anchoredvp", pts: [{ t: 100, p: 200 }] };
    // The POC line runs through the busiest price (210) from the anchor.
    expect(hitTest(d, v, 110, v.y(210), ctx)).toBe(true);
    expect(asked).toEqual([100, Infinity]);
    expect(hitTest(d, v, 60, v.y(210), ctx)).toBe(false);
  });
});


describe("Shift straight-line geometry", () => {
  const scaled: View = { ...view, x: (t) => t * 5, t: (x) => x / 5, y: (p) => 500 - p * 2, p: (y) => (500 - y) / 2 };
  const a = { t: 10, p: 100 };
  it("locks near-horizontal and near-vertical endpoints exactly to the anchor", () => {
    expect(constrainLine(a, { t: 30, p: 103 }, scaled)).toEqual({ t: 30, p: 100 });
    expect(constrainLine(a, { t: 11, p: 130 }, scaled)).toEqual({ t: 10, p: 130 });
    expect(constrainLine(a, a, scaled)).toEqual(a);
  });
  it.each([[1, 1], [1, -1], [-1, 1], [-1, -1]])("locks screen diagonals with unequal price/time scales (%s, %s)", (sx, sy) => {
    const p = constrainLine(a, { t: a.t + sx * 20, p: a.p + sy * 40 }, scaled);
    expect(Math.abs(scaled.x(p.t) - scaled.x(a.t))).toBeCloseTo(Math.abs(scaled.y(p.p) - scaled.y(a.p)));
    expect(Math.sign(p.t - a.t)).toBe(sx);
    expect(Math.sign(p.p - a.p)).toBe(sy);
  });
});

describe("drawing options geometry", () => {
  const line: Drawing = { id: "options", kind: "trendline", pts: [{ t: 100, p: 100 }, { t: 200, p: 100 }] };
  it("hidden drawings are neither hit-tested nor editable; locked drawings remain selectable", () => {
    expect(hitTest({ ...line, hidden: true }, view, 150, 400, ctx)).toBe(false);
    expect(handles({ ...line, hidden: true }, view)).toEqual([]);
    expect(handles({ ...line, locked: true }, view)).toEqual([]);
    expect(hitTest({ ...line, locked: true }, view, 150, 400, ctx)).toBe(true);
  });
  it("uses extended geometry and user line width for selection", () => {
    expect(hitTest(line, view, 500, 400, ctx)).toBe(false);
    expect(hitTest({ ...line, style: { extendRight: true } }, view, 500, 400, ctx)).toBe(true);
    expect(hitTest(line, view, 150, 409, ctx)).toBe(false);
    expect(hitTest({ ...line, style: { lineWidth: 8 } }, view, 150, 409, ctx)).toBe(true);
  });
  it("custom fib ratios replace the default levels", () => {
    const fib: Drawing = { ...line, kind: "fib", pts: [{ t: 100, p: 100 }, { t: 200, p: 200 }], style: { levels: [0, 1], showLabels: false } };
    expect(hitTest(fib, view, 150, 350, ctx)).toBe(false);
    expect(hitTest({ ...fib, style: { levels: [0, 0.5, 1], showLabels: false } }, view, 150, 350, ctx)).toBe(true);
  });
});
