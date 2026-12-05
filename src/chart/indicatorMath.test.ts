import { describe, expect, it } from "vitest";
import type { Candle } from "../lib/market";
import { INDICATORS, compute, newIndicator } from "./indicators";
import { adx, cci, donchian, fvgs, hma, ichimoku, obv, pivots, psar, roc, stochastic, supertrend, williamsR, wma } from "./indicatorMath";

const bar = (i: number, close: number, spread = 1, volume = 10): Candle => ({
  time: i * 60_000, open: close, high: close + spread, low: close - spread, close, volume,
});
/** Deterministic wavy series, the same one the Rust parity test uses. */
export const WAVE: Candle[] = Array.from({ length: 120 }, (_, i) => {
  const c = 100 + Math.sin(i / 6) * 8 + i * 0.05;
  return { time: i * 3_600_000, open: c - Math.cos(i / 3), high: c + 1.5 + (i % 3) * 0.2, low: c - 1.2 - (i % 4) * 0.1, close: c, volume: 100 + (i % 7) * 10 };
});

describe("extended indicators", () => {
  it("weighted and Hull moving averages", () => {
    expect(wma([1, 2, 3], 3)[2]).toBeCloseTo((1 + 4 + 9) / 6);
    const h = hma(WAVE.map((c) => c.close), 9);
    expect(h[7]).toBeNull();
    expect(h[119]).not.toBeNull();
  });

  it("stochastic, Williams %R and Donchian use the high/low window", () => {
    const c = [bar(0, 10), bar(1, 12), bar(2, 14)]; // highs 11..15, lows 9..13
    const s = stochastic(c, 3, 1, 1);
    expect(s.k[2]).toBeCloseTo((100 * (14 - 9)) / (15 - 9));
    expect(williamsR(c, 3)[2]).toBeCloseTo((-100 * (15 - 14)) / (15 - 9));
    expect(donchian(c, 3)).toMatchObject({ upper: [null, null, 15], lower: [null, null, 9], basis: [null, null, 12] });
  });

  it("CCI is zero on a flat series and ROC measures percent change", () => {
    expect(cci(Array.from({ length: 25 }, (_, i) => bar(i, 50)), 20)[24]).toBe(0);
    expect(roc([100, 110], 1)[1]).toBeCloseTo(10);
  });

  it("ADX is high and +DI leads in a steady uptrend", () => {
    const up = Array.from({ length: 80 }, (_, i) => bar(i, 100 + i));
    const r = adx(up, 14, 14);
    expect(r.plus[79]!).toBeGreaterThan(r.minus[79]!);
    expect(r.adx[79]!).toBeGreaterThan(50);
  });

  it("Ichimoku spans run displacement − 1 bars into the future", () => {
    const r = ichimoku(WAVE, 9, 26, 52, 26);
    expect(r.spanA.length).toBe(120 + 25);
    expect(r.spanB[144]).not.toBeNull();
    expect(r.lagging[0]).toBe(WAVE[25].close);
  });

  it("Supertrend and SAR flip sides with the trend", () => {
    const up = Array.from({ length: 40 }, (_, i) => bar(i, 100 + i * 2));
    const st = supertrend(up, 10, 3);
    expect(st.up[39]).not.toBeNull();
    expect(st.down[39]).toBeNull();
    expect(st.up[39]!).toBeLessThan(up[39].close);
    const sar = psar(up, 0.02, 0.02, 0.2);
    expect(sar[39]!).toBeLessThan(up[39].low);
  });

  it("OBV adds volume on up closes and subtracts on down closes", () => {
    expect(obv([bar(0, 10, 1, 5), bar(1, 11, 1, 7), bar(2, 10, 1, 3)])).toEqual([0, 7, 4]);
  });

  it("pivots come from the previous day", () => {
    const day = 86_400_000;
    const c: Candle[] = [
      { time: 0, open: 10, high: 12, low: 8, close: 11, volume: 1 },
      { time: day / 2, open: 11, high: 13, low: 9, close: 10, volume: 1 },
      { time: day, open: 10, high: 10, low: 10, close: 10, volume: 1 },
    ];
    const p = pivots(c);
    expect(p.p[1]).toBeNull();
    // Previous day: H 13, L 8, C 10 → P = 31/3.
    expect(p.p[2]).toBeCloseTo(31 / 3);
    expect(p.r1[2]).toBeCloseTo((2 * 31) / 3 - 8);
  });

  it("every indicator computes every declared output", () => {
    for (const def of INDICATORS.filter((d) => d.type !== "formula")) {
      const out = compute(newIndicator(def.type, []), WAVE);
      for (const o of def.outputs.filter((x) => x.style !== "zone")) {
        expect(out[o.key], `${def.type}.${o.key}`).toBeDefined();
        expect(out[o.key].some((v) => v != null && Number.isFinite(v)), `${def.type}.${o.key} has values`).toBe(true);
      }
    }
  });


  it("finds fair value gaps and tracks how they fill", () => {
    const k = (i: number, open: number, high: number, low: number, close: number): Candle => ({ time: i, open, high, low, close, volume: 1 });
    // Bullish gap: candle 0 high 101, candle 2 low 103 → gap 101–103 (middle candle 1).
    const up = [k(0, 100, 101, 99, 100.5), k(1, 101, 106, 100.8, 105), k(2, 105, 108, 103, 107), k(3, 107, 108, 102.5, 103), k(4, 103, 104, 100.5, 101)];
    const full = fvgs(up, { minPct: 0, fill: 2, shrink: true });
    expect(full).toHaveLength(1);
    expect(full[0]).toMatchObject({ bull: true, start: 1, origTop: 103, origBottom: 101, end: 4 });
    // Touch: the first dip into the gap (candle 3, low 102.5) fills it.
    expect(fvgs(up, { minPct: 0, fill: 0, shrink: false })[0].end).toBe(3);
    // Half: 50% level is 102; candle 3 (102.5) does not reach it, candle 4 does.
    expect(fvgs(up, { minPct: 0, fill: 1, shrink: false })[0].end).toBe(4);
    // Shrink: before filling, the remaining gap is 101–102.5.
    const open = fvgs(up.slice(0, 4), { minPct: 0, fill: 2, shrink: true })[0];
    expect(open).toMatchObject({ end: null, top: 102.5, bottom: 101 });
    // Minimum size filters small gaps (2 / 105 ≈ 1.9%).
    expect(fvgs(up, { minPct: 2, fill: 2, shrink: true })).toHaveLength(0);
    // Bearish gap: candle 0 low 99, candle 2 high 97.
    const down = [k(0, 100, 101, 99, 99.5), k(1, 99, 99.2, 94, 95), k(2, 95, 97, 93, 94)];
    expect(fvgs(down, { minPct: 0, fill: 2, shrink: true })[0]).toMatchObject({ bull: false, top: 99, bottom: 97, end: null });
  });
});
