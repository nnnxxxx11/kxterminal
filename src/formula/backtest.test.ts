import { describe, expect, it } from "vitest";
import { backtest } from "./backtest";
import type { Candle } from "../lib/market";

const bar = (i: number, open: number, high: number, low: number, close: number): Candle => ({ time: i, open, high, low, close, volume: 1 } as Candle);

describe("backtest", () => {
  const c = [bar(0, 100, 101, 99, 100), bar(1, 100, 106, 99, 105), bar(2, 105, 111, 104, 110), bar(3, 110, 111, 94, 95), bar(4, 95, 96, 90, 92)];

  it("enters on the next open and exits on the exit signal", () => {
    const r = backtest(c, [1, 0, 0, 0, 0], { side: "long", exit: [0, 1, 0, 0, 0] });
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]).toMatchObject({ entryIndex: 1, exitIndex: 2, entry: 100, exit: 105, reason: "exit" });
    expect(r.trades[0].pct).toBeCloseTo(5);
    expect(r.winRate).toBe(1);
    expect(r.netPct).toBeCloseTo(5);
  });

  it("stop first when both levels are inside one bar, and fees", () => {
    // Entry 100 at bar 1; stop 1% = 99 and target 5% = 105 are both inside bar 1.
    const r = backtest(c, [1, 0, 0, 0, 0], { side: "long", stopPct: 1, targetPct: 5, feePct: 0.1 });
    expect(r.trades[0]).toMatchObject({ exit: 99, reason: "stop" });
    expect(r.trades[0].pct).toBeCloseTo(-1.2);
  });

  it("shorts, closes at the end and measures drawdown", () => {
    const r = backtest(c, [0, 0, 1, 0, 0], { side: "short" });
    expect(r.trades[0]).toMatchObject({ entryIndex: 3, entry: 110, exit: 92, reason: "end" });
    expect(r.trades[0].pct).toBeCloseTo((110 / 92 - 1) * 100);
    const two = backtest(c, [1, 0, 1, 0, 0], { side: "long", exit: [0, 1, 0, 0, 0] });
    expect(two.trades.length).toBe(2);
    expect(two.maxDrawdownPct).toBeGreaterThan(0);
  });
});
