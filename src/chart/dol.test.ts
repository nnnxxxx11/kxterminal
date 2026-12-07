import { describe, expect, it } from "vitest";
import type { Candle } from "../lib/market";
import { DOL_DEFAULTS, drawOnLiquidity, lowVolumeNodes, probabilityOfTouch, resample, structureBias } from "./dol";

const M = 60_000;
/** Candles from closes: open at the previous close, wicks 0.5 past the close and 0.2 past the open. */
function bars(closes: number[], start = Date.UTC(2026, 11, 1)): Candle[] {
  return closes.map((close, i) => {
    const open = i ? closes[i - 1] : close;
    return { time: start + i * 15 * M, open, close, high: Math.max(close + 0.5, open + 0.2), low: Math.min(close - 0.5, open - 0.2), volume: 10 };
  });
}

describe("probabilityOfTouch", () => {
  it("is high when close and low when far, capped at 95%", () => {
    expect(probabilityOfTouch(0, 1, 10)).toBe(0.95);
    expect(probabilityOfTouch(0.5, 1, 50)).toBeGreaterThan(0.9);
    const far = probabilityOfTouch(30, 1, 50);
    expect(far).toBeLessThan(0.001);
    expect(probabilityOfTouch(5, 1, 50)).toBeGreaterThan(probabilityOfTouch(10, 1, 50));
  });
});

describe("structureBias", () => {
  it("turns bullish when a close breaks the last swing high", () => {
    // Up, pull back (swing high at 105 confirmed), then break above it.
    const b = structureBias(bars([100, 102, 105, 103, 101, 100, 102, 104, 106, 108]));
    expect(b[3]).toBe("neutral");
    expect(b[b.length - 1]).toBe("bull");
  });
  it("turns bearish when a close breaks the last swing low", () => {
    const b = structureBias(bars([110, 108, 105, 107, 109, 110, 108, 106, 104, 102]));
    expect(b[b.length - 1]).toBe("bear");
  });
});

describe("resample", () => {
  it("merges bars into higher-timeframe buckets", () => {
    const r = resample(bars([1, 2, 3, 4, 5, 6, 7, 8]), 60 * M);
    expect(r).toHaveLength(2);
    expect(r[0].open).toBe(1);
    expect(r[0].close).toBe(4);
    expect(r[1].high).toBe(8.5);
  });
});

describe("drawOnLiquidity", () => {
  // Range with two equal highs at ~110.5 (BSL pool), drifting near them, then a live bar.
  const closes = [100, 103, 106, 110, 107, 104, 102, 104, 107, 110, 107, 105, 104, 105, 106, 107, 106, 107, 108, 107, 108];
  const c = bars(closes);

  it("targets the equal highs as buy-side liquidity", () => {
    const r = drawOnLiquidity(c, 15 * M, { ...DOL_DEFAULTS, strength: 2 });
    expect(r.target?.kind).toBe("BSL");
    expect(r.target!.above).toBe(true);
    expect(r.target!.equal).toBeGreaterThanOrEqual(1);
    expect(r.target!.score).toBeGreaterThan(0);
    expect(r.target!.score).toBeLessThanOrEqual(100);
    expect(r.pot).toBeGreaterThan(0);
    expect(r.sweptLive).toBe(false);
  });

  it("marks the target swept when the live bar reaches it and leaves a ghost once a bar closes through", () => {
    const up = [...closes, 112, 113];
    const r = drawOnLiquidity(bars(up), 15 * M, { ...DOL_DEFAULTS, strength: 2 });
    expect(r.ghosts.some((g) => g.level.kind === "BSL" && g.why === "swept")).toBe(true);
    const live = drawOnLiquidity(bars([...closes, 111]), 15 * M, { ...DOL_DEFAULTS, strength: 2 });
    expect(live.sweptLive).toBe(true);
  });

  it("ignores levels beyond the max ATR distance", () => {
    const r = drawOnLiquidity(c, 15 * M, { ...DOL_DEFAULTS, strength: 2, maxAtr: 0.01 });
    expect(r.target).toBeNull();
  });

  it("flips a gap that price closes through into an inversion FVG", () => {
    // Gap up between bar 1 high (101.5) and bar 3 low (103.5), then a close below it.
    const g = bars([100, 101, 104, 106, 105, 103, 101, 100, 99, 100]);
    g[3].low = 103.5;
    g[1].high = 101.5;
    const r = drawOnLiquidity(g, 15 * M, { ...DOL_DEFAULTS, strength: 2 });
    expect(r.ifvgs.length).toBeGreaterThan(0);
    expect(r.ifvgs[0].bull).toBe(false);
  });

  it("reports one bias row per timeframe of the mode", () => {
    const r = drawOnLiquidity(c, 15 * M, DOL_DEFAULTS);
    expect(r.bias.map((b) => b.label)).toEqual(["1D", "4h", "15m"]);
  });

  it("marks the last down candle before a break of structure as a bullish order block, then a breaker", () => {
    // Swing high at 105 (bar 2), pull back with a down candle, break above 105 → bullish OB.
    const up = [100, 102, 105, 103, 101, 100, 99, 102, 104, 106, 108, 107];
    const r = drawOnLiquidity(bars(up), 15 * M, { ...DOL_DEFAULTS, strength: 2 });
    const ob = r.blocks.find((b) => b.flip == null && b.bull);
    expect(ob).toBeTruthy();
    expect(bars(up)[ob!.start].close).toBeLessThan(bars(up)[ob!.start].open);
    // Then a collapse closing below it: it flips into a bearish breaker.
    const down = [...up, 104, 100, 96, 93, 92];
    const r2 = drawOnLiquidity(bars(down), 15 * M, { ...DOL_DEFAULTS, strength: 2 });
    expect(r2.blocks.some((b) => b.flip != null && !b.bull)).toBe(true);
  });
});

describe("lowVolumeNodes", () => {
  it("finds the thin part of the profile between two busy ranges", () => {
    const t0 = Date.UTC(2026, 11, 1);
    const c: Candle[] = [];
    // Lots of trading around 100 and 120, one quick bar through 110.
    for (let i = 0; i < 30; i++) c.push({ time: t0 + i * M, open: 100, high: 101, low: 99, close: 100, volume: 100 });
    c.push({ time: t0 + 30 * M, open: 101, high: 119, low: 101, close: 119, volume: 5 });
    for (let i = 31; i < 60; i++) c.push({ time: t0 + i * M, open: 120, high: 121, low: 119, close: 120, volume: 100 });
    const z = lowVolumeNodes(c, 100, 120);
    expect(z.length).toBeGreaterThan(0);
    const below = z.filter((x) => !x.above);
    expect(below[0].bottom).toBeGreaterThan(101);
    expect(below[0].top).toBeLessThan(119.5);
    expect(lowVolumeNodes(c, 0, 120)).toEqual([]);
  });
});
