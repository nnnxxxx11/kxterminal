import { describe, expect, it } from "vitest";
import { formatUntil, weekendClosure } from "./marketHours";

describe("weekendClosure", () => {
  it("is open on a weekday", () => {
    // Wed 2026-12-02 15:00 UTC = 10:00 New York.
    expect(weekendClosure("ig", Date.UTC(2026, 11, 2, 15))).toBeNull();
  });
  it("never closes crypto", () => {
    expect(weekendClosure("binance", Date.UTC(2026, 11, 5, 12))).toBeNull();
  });
  it("is closed on Saturday and opens Sunday 17:00 New York", () => {
    // Sat 2026-12-05 12:00 UTC; Sunday 17:00 EST = Sun 22:00 UTC.
    const now = Date.UTC(2026, 11, 5, 12);
    const c = weekendClosure("capital", now)!;
    expect(c.opensAt).toBe(Date.UTC(2026, 11, 6, 22));
    expect(c.countdown).toBe("in 1d 10h 00m");
  });
  it("closes Friday 17:00 New York", () => {
    expect(weekendClosure("ig", Date.UTC(2026, 11, 4, 21, 59))).toBeNull();
    expect(weekendClosure("ig", Date.UTC(2026, 11, 4, 22, 0))).not.toBeNull();
  });
});

describe("formatUntil", () => {
  it("drops empty units", () => {
    expect(formatUntil(5 * 60_000)).toBe("in 5m");
    expect(formatUntil(65 * 60_000)).toBe("in 1h 05m");
  });
});
