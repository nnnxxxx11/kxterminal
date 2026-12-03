import { describe, expect, it } from "vitest";
import type { Drawing } from "../chart/drawings";
import { canAlertOn, met, targetFromDrawing } from "./api";

const d = (kind: Drawing["kind"], pts: [number, number][], style?: Drawing["style"]): Drawing => ({
  id: "d1",
  kind,
  pts: pts.map(([t, p]) => ({ t, p })),
  style,
});

describe("alerts from drawings", () => {
  it("maps lines, levels and zones to alert targets", () => {
    expect(targetFromDrawing(d("hline", [[5, 101.5]]))).toEqual({ kind: "level", price: 101.5 });
    expect(targetFromDrawing(d("rect", [[0, 110], [10, 100]]))).toEqual({ kind: "range", low: 100, high: 110 });
    expect(targetFromDrawing(d("ray", [[0, 1], [10, 2]]))).toMatchObject({ kind: "line", extendLeft: false, extendRight: true });
    expect(targetFromDrawing(d("trendline", [[0, 1], [10, 2]], { extendRight: true }))).toMatchObject({ extendRight: true });
    expect(targetFromDrawing(d("fib", [[0, 1], [10, 2]]))).toBeNull();
    expect(canAlertOn(d("circle", [[0, 1], [1, 2]]))).toBe(false);
  });

  it("checks conditions like the backend", () => {
    const line = { kind: "line" as const, t1: 0, p1: 100, t2: 100, p2: 200, extendLeft: false, extendRight: true };
    expect(met({ op: "crossingUp", target: line }, 140, 160, 50)).toBe(true);
    expect(met({ op: "crossingUp", target: line }, null, 160, 50)).toBe(false);
    expect(met({ op: "crossing", target: line }, 140, 160, -5)).toBe(false); // before the line starts
    const zone = { kind: "range" as const, low: 100, high: 110 };
    expect(met({ op: "entering", target: zone }, 95, 105, 0)).toBe(true);
    expect(met({ op: "exiting", target: zone }, 105, 111, 0)).toBe(true);
    expect(met({ op: "below", target: { kind: "level", price: 50 } }, null, 49, 0)).toBe(true);
  });
});
