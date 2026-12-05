import { describe, expect, it } from "vitest";
import { formulaProblem, parse, runFormula, FORMULA_HELP } from "./formula";
import { compute, newIndicator, sma } from "../chart/indicators";
import type { Candle } from "../lib/market";

const k = (close: number, i: number): Candle => ({ time: i * 60_000, open: close, high: close + 1, low: close - 1, close, volume: 10 } as Candle);
const line = (closes: number[]) => closes.map(k);
const WAVE: Candle[] = Array.from({ length: 120 }, (_, i) => {
  const c = 100 + Math.sin(i / 6) * 8 + i * 0.05;
  return { time: i * 3_600_000, open: c - Math.cos(i / 3), high: c + 1.5 + (i % 3) * 0.2, low: c - 1.2 - (i % 4) * 0.1, close: c, volume: 100 + (i % 7) * 10 };
});

describe("formula language", () => {
  it("does arithmetic, history and comparisons", () => {
    const c = line([1, 2, 3, 4]);
    expect(runFormula("close * 2 + 1", c).v).toEqual([3, 5, 7, 9]);
    expect(runFormula("close - close[1]", c).v).toEqual([null, 1, 1, 1]);
    expect(runFormula("(high + low) / 2 = hl2", c).v).toEqual([1, 1, 1, 1]);
    expect(runFormula("close > 2 and close < 4", c)).toMatchObject({ kind: "bool", v: [0, 0, 1, 0] });
    expect(runFormula("close < 2 or not close < 4", c).v).toEqual([1, 0, 0, 1]);
    expect(runFormula("-close", c).v).toEqual([-1, -2, -3, -4]);
  });

  it("finds crosses", () => {
    const c = line([1, 3, 5, 3, 1]);
    expect(runFormula("close crosses above 4", c).v).toEqual([null, 0, 1, 0, 0]);
    expect(runFormula("close crosses below 2", c).v).toEqual([null, 0, 0, 0, 1]);
    expect(runFormula("close crosses 4", c).v).toEqual([null, 0, 1, 1, 0]);
  });

  it("matches the chart's indicators", () => {
    const closes = WAVE.map((x) => x.close);
    expect(runFormula("sma(20)", WAVE).v).toEqual(sma(closes, 20));
    expect(runFormula("SMA(close, 20)", WAVE).v).toEqual(sma(closes, 20));
    const macd = compute(newIndicator("macd", []), WAVE);
    expect(runFormula("macd.signal(12, 26, 9)", WAVE).v).toEqual(macd.signal);
    const rsiChart = compute(newIndicator("rsi", []), WAVE).value;
    const rsiF = runFormula("rsi(14)", WAVE).v;
    rsiChart.forEach((v, i) => (v == null ? expect(rsiF[i]).toBeNull() : expect(rsiF[i]).toBeCloseTo(v, 6)));
    expect(runFormula("ema(rsi(14), 5) > 50", WAVE).kind).toBe("bool");
  });

  it("windows over any series", () => {
    const c = line([3, 1, 4, 1, 5]);
    expect(runFormula("highest(close, 3)", c).v).toEqual([null, null, 4, 4, 5]);
    expect(runFormula("lowest(low, 2)", c).v).toEqual([null, 0, 0, 0, 0]);
    expect(runFormula("change(close)", c).v).toEqual([null, -2, 3, -3, 4]);
  });

  it("explains mistakes with a position", () => {
    expect(formulaProblem("close >")).toMatchObject({ message: "The formula ends too early", pos: 7 });
    expect(formulaProblem("foo > 1")?.message).toMatch(/Unknown name "foo"/);
    expect(formulaProblem("close and open")?.message).toMatch(/Expected a condition/);
    expect(formulaProblem("bb.middle(20, 2)")?.message).toMatch(/bb has no "middle"/);
    expect(formulaProblem("sma(close, x)")?.message).toMatch(/Unknown name|must be a number/);
    expect(formulaProblem("EMA(20) crosses above SMA(50) and RSI(14) < 70")).toBeNull();
  });

  it("every help entry is valid", () => {
    for (const h of FORMULA_HELP) {
      if (["crosses above", "crosses below", "and", "or", "not"].includes(h.name) || ["abs()", "min()", "max()", "round()"].includes(h.insert)) continue;
      expect(formulaProblem(h.insert), h.insert).toBeNull();
    }
    expect(() => parse("close[1.5]")).toThrow(/whole number/);
  });
});
