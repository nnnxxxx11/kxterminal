import { describe, expect, it } from "vitest";
import { heikinAshi } from "./chartTypes";
import { formatPercent, fromScale, logTicks, percentTicks, toScale } from "./scale";
import { normalizeStyle } from "./style";

const c = (time: number, open: number, high: number, low: number, close: number) => ({ time, open, high, low, close, volume: 1 });

describe("chart types", () => {
  it("builds Heikin Ashi candles", () => {
    const ha = heikinAshi([c(0, 10, 14, 8, 12), c(1, 12, 16, 11, 15)]);
    expect(ha[0]).toMatchObject({ open: 11, close: 11, high: 14, low: 8 });
    // open = (11 + 11) / 2, close = (12 + 16 + 11 + 15) / 4
    expect(ha[1]).toMatchObject({ open: 11, close: 13.5, high: 16, low: 11 });
  });

  it("keeps unknown chart types and scales out of saved settings", () => {
    expect(normalizeStyle({ chartType: "renko", priceScale: "weird" })).toMatchObject({ chartType: "candles", priceScale: "linear" });
    expect(normalizeStyle({ chartType: "heikinashi", priceScale: "log", invertScale: true })).toMatchObject({
      chartType: "heikinashi", priceScale: "log", invertScale: true,
    });
  });
});

describe("price scale modes", () => {
  it("log scale maps through log10 and back", () => {
    expect(toScale("log", 1000)).toBeCloseTo(3);
    expect(fromScale("log", toScale("log", 123.45))).toBeCloseTo(123.45);
    expect(toScale("linear", 5)).toBe(5);
  });

  it("log ticks use 1-2-5 per decade over wide ranges, linear ticks over narrow ones", () => {
    expect(logTicks(1, 1000, 12)).toEqual([1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]);
    const narrow = logTicks(100, 120, 5);
    expect(narrow.length).toBeGreaterThan(2);
    expect(narrow.every((v) => v >= 100 && v <= 120)).toBe(true);
  });

  it("percent ticks are relative to the base", () => {
    const t = percentTicks(95, 110, 100, 5);
    expect(t.some((x) => x.text === "0.0%" || x.text === "0%")).toBe(true);
    expect(t.find((x) => x.text.startsWith("+"))!.price).toBeGreaterThan(100);
    expect(formatPercent(-2.5, 2)).toBe("−2.50%");
  });
});
