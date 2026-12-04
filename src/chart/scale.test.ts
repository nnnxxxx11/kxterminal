import { describe, expect, it } from "vitest";
import { formatTimeLabel, niceStep, pickTimeInterval, priceDecimals, priceTicks, stepDecimals, TIME_INTERVALS } from "./scale";
import { formatCountdown } from "./scale";
import { demoCandles } from "./demo";

describe("niceStep", () => {
  it("rounds up to 1/2/5 × 10^n", () => {
    expect(niceStep(0.7)).toBe(1);
    expect(niceStep(1.3)).toBe(2);
    expect(niceStep(3)).toBe(5);
    expect(niceStep(7)).toBe(10);
    expect(niceStep(130)).toBe(200);
    expect(niceStep(0.00031)).toBeCloseTo(0.0005);
  });
  it("survives bad input", () => {
    expect(niceStep(0)).toBe(1);
    expect(niceStep(NaN)).toBe(1);
  });
});

describe("priceTicks", () => {
  it("covers the range on the step grid", () => {
    expect(priceTicks(61_013, 61_420, 100)).toEqual([61_100, 61_200, 61_300, 61_400]);
  });
  it("has no float noise", () => {
    expect(priceTicks(1.0841, 1.0862, 0.0005)).toEqual([1.0845, 1.085, 1.0855, 1.086]);
  });
  it("returns nothing for an empty range", () => {
    expect(priceTicks(5, 5, 1)).toEqual([]);
  });
});

describe("stepDecimals", () => {
  it("matches the step size", () => {
    expect(stepDecimals(100)).toBe(0);
    expect(stepDecimals(0.5)).toBe(1);
    expect(stepDecimals(0.05)).toBe(2);
    expect(stepDecimals(0.0001)).toBe(4);
  });
});

describe("pickTimeInterval", () => {
  const MIN = 60_000;
  it("never goes finer than the candle timeframe", () => {
    expect(pickTimeInterval(60 * MIN, 80).ms).toBeGreaterThanOrEqual(60 * MIN);
  });
  it("spaces labels at least ~90px apart", () => {
    // 1m candles at 8px: 90px ≈ 11 bars ≈ 11 minutes → 15 minute labels
    expect(pickTimeInterval(MIN, 8).ms).toBe(15 * MIN);
  });
  it("uses year labels for weekly candles zoomed far out", () => {
    // 1w at 1px: 90px ≈ 90 weeks → 2-year labels
    expect(pickTimeInterval(7 * 24 * 60 * MIN, 1).unit).toBe("year");
  });
  it("falls back to the largest interval past the end of the list", () => {
    expect(pickTimeInterval(7 * 24 * 60 * MIN, 0.1)).toBe(TIME_INTERVALS[TIME_INTERVALS.length - 1]);
  });
});

describe("formatTimeLabel", () => {
  const hour = TIME_INTERVALS.find((i) => i.unit === "hour")!;
  it("shows HH:mm inside a day and the date at midnight", () => {
    expect(formatTimeLabel(new Date(2026, 11, 1, 14, 30).getTime(), hour)).toBe("14:30");
    expect(formatTimeLabel(new Date(2026, 11, 2, 0, 0).getTime(), hour)).toBe("2 Dec");
    expect(formatTimeLabel(new Date(2027, 0, 1, 0, 0).getTime(), hour)).toBe("Jan");
  });
});

describe("demoCandles", () => {
  it("produces consecutive, valid candles", () => {
    const c = demoCandles("BTCUSDT", 60_000, 500, Date.UTC(2026, 11, 1, 12, 0, 30));
    expect(c).toHaveLength(500);
    expect(c[c.length - 1].time).toBe(Date.UTC(2026, 11, 1, 12, 0));
    for (let i = 1; i < c.length; i++) {
      expect(c[i].time - c[i - 1].time).toBe(60_000);
      expect(c[i].high).toBeGreaterThanOrEqual(Math.max(c[i].open, c[i].close));
      expect(c[i].low).toBeLessThanOrEqual(Math.min(c[i].open, c[i].close));
    }
  });
});

describe("priceDecimals", () => {
  it("matches common market quoting", () => {
    expect(priceDecimals(61234.5)).toBe(2); // BTC
    expect(priceDecimals(3662.99)).toBe(2); // gold
    expect(priceDecimals(159.796)).toBe(3); // USD/JPY
    expect(priceDecimals(83.121)).toBe(3); // oil
    expect(priceDecimals(1.09187)).toBe(5); // EUR/USD
  });
});

describe("candle countdown", () => {
  it("formats time left like TradingView", () => {
    expect(formatCountdown(42_000)).toBe("00:42");
    expect(formatCountdown(12 * 60_000 + 5_000)).toBe("12:05");
    expect(formatCountdown(3 * 3_600_000 + 12 * 60_000 + 5_000)).toBe("3:12:05");
    expect(formatCountdown(2 * 86_400_000 + 4 * 3_600_000 + 10 * 60_000)).toBe("2d 04:10");
    expect(formatCountdown(-5)).toBe("00:00");
  });
});
