import { describe, expect, it } from "vitest";
import { mapCompare, type CompareSeries } from "./engine";
import type { Candle } from "../lib/market";

const k = (time: number, close: number): Candle => ({ time, open: close, high: close + 1, low: close - 1, close, volume: 0 } as Candle);
const main = [k(0, 100), k(1, 110), k(2, 120)];

describe("compare overlay", () => {
  it("percent: starts at the main close and follows its own % change", () => {
    const data = [k(0, 50), k(1, 55), k(2, 45)];
    const cmp: CompareSeries = { id: "x", label: "X", color: "#fff", data, scale: "percent", style: "line" };
    const out = mapCompare(main, cmp, new Map(data.map((c) => [c.time, c])), 0, 2, 99, 121);
    expect(out.map((m) => m!.c)).toEqual([100, 110, 90]);
  });
  it("fit: stretches its range over the chart's and skips missing bars", () => {
    const data = [k(0, 10), k(2, 20)];
    const cmp: CompareSeries = { id: "x", label: "X", color: "#fff", data, scale: "fit", style: "line" };
    const out = mapCompare(main, cmp, new Map(data.map((c) => [c.time, c])), 0, 2, 0, 100);
    expect(out[1]).toBeNull();
    expect(out[0]!.l).toBeCloseTo(0);
    expect(out[2]!.h).toBeCloseTo(100);
  });
});
