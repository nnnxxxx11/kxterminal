import { describe, expect, it } from "vitest";
import { Drawing, View, fibPrice, handleAt, handles, hitTest, moveBy, newPosition, positionStats } from "./drawings";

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
