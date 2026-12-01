import { describe, expect, it } from "vitest";
import type { Candle } from "../lib/market";
import { atr, bollinger, ema, indicatorTitle, macd, newIndicator, normalizeIndicators, rsi, sma, vwap } from "./indicators";

const c = (time: number, o: number, h: number, l: number, cl: number, v = 1): Candle => ({ time, open: o, high: h, low: l, close: cl, volume: v });

describe("moving averages", () => {
  it("SMA", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  });
  it("EMA is seeded with the SMA and then smooths with k = 2/(n+1)", () => {
    const e = ema([1, 2, 3, 4, 5], 3);
    expect(e.slice(0, 2)).toEqual([null, null]);
    expect(e[2]).toBe(2);
    expect(e[3]).toBeCloseTo(3); // 4*0.5 + 2*0.5
    expect(e[4]).toBeCloseTo(4); // 5*0.5 + 3*0.5
  });
});

describe("RSI", () => {
  it("is 100 when price only rises and 0 when it only falls", () => {
    expect(rsi([1, 2, 3, 4, 5, 6], 3)[5]).toBe(100);
    expect(rsi([6, 5, 4, 3, 2, 1], 3)[5]).toBe(0);
  });
  it("matches a hand-computed Wilder RSI", () => {
    // changes: +1, -1, +2, -1 ; n=2 → seed gains (1+0)/2=0.5, losses (0+1)/2=0.5
    // next: gain (0.5*1+2)/2 = 1.25, loss (0.5*1+0)/2 = 0.25 → RSI = 100 - 100/(1+5) = 83.33
    const r = rsi([10, 11, 10, 12, 11], 2);
    expect(r[2]).toBe(50);
    expect(r[3]).toBeCloseTo(83.333, 2);
    // next: gain 1.25/2 = 0.625, loss (0.25+1)/2 = 0.625 → 50
    expect(r[4]).toBeCloseTo(50, 6);
  });
});

describe("MACD", () => {
  it("histogram = macd − signal, nulls until enough history", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 3) * 5 + i * 0.1);
    const m = macd(closes, 12, 26, 9);
    expect(m.macd[24]).toBeNull();
    expect(m.macd[25]).not.toBeNull();
    expect(m.signal[25 + 7]).toBeNull();
    expect(m.signal[25 + 8]).not.toBeNull();
    const i = 50;
    expect(m.hist[i]!).toBeCloseTo(m.macd[i]! - m.signal[i]!, 10);
  });
});

describe("ATR and Bollinger", () => {
  it("ATR uses the true range including gaps", () => {
    const candles = [c(0, 10, 11, 9, 10), c(1, 12, 13, 12, 12.5), c(2, 12, 12.5, 11, 11)];
    // TR: 2, max(1, |13-10|, |12-10|) = 3, max(1.5, 0, 1.5) = 1.5 → RMA(2): seed 2.5, then (2.5+1.5)/2 = 2
    expect(atr(candles, 2)).toEqual([null, 2.5, 2]);
  });
  it("Bollinger bands are basis ± mult × population std dev", () => {
    const b = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2);
    expect(b.basis[7]).toBe(5);
    expect(b.upper[7]).toBe(9); // std dev of this classic set is 2
    expect(b.lower[7]).toBe(1);
  });
});

describe("VWAP", () => {
  it("weights typical price by volume and restarts each UTC day", () => {
    const day = 86_400_000;
    const v = vwap([c(0, 0, 12, 9, 9, 1), c(60_000, 0, 15, 12, 12, 3), c(day, 0, 20, 20, 20, 5)]);
    expect(v[0]).toBe(10); // (12+9+9)/3
    expect(v[1]).toBe((10 * 1 + 13 * 3) / 4);
    expect(v[2]).toBe(20); // new day
  });
});

describe("configs", () => {
  it("titles and defaults", () => {
    expect(indicatorTitle(newIndicator("macd", []))).toBe("MACD 12 26 9");
    expect(indicatorTitle(newIndicator("ema", []))).toBe("EMA 20");
  });
  it("normalizes saved indicators", () => {
    const saved = normalizeIndicators([
      { id: "a", type: "ema", params: { length: 50 }, colors: { value: "#ff0000" }, visible: false },
      { type: "nonsense" },
      { id: "b", type: "rsi", params: { length: -5 } },
    ]);
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ id: "a", params: { length: 50 }, colors: { value: "#ff0000" }, visible: false });
    expect(saved[1].params.length).toBe(1);
  });
});
