import { describe, expect, it } from "vitest";
import { currenciesFor, relevant, type CalEvent } from "./api";
import { sessionBoxes } from "../chart/indicatorMath";
import { zoneOffsetMinutes } from "../chart/scale";

const inst = (label: string, symbol: string | null = label, group = "") => ({ label, symbol, group });

describe("calendar relevance", () => {
  it("maps markets to the currencies whose news moves them", () => {
    expect(currenciesFor(inst("EUR/USD", "CS.D.EURUSD.CFD.IP")).sort()).toEqual(["EUR", "USD"]);
    expect(currenciesFor(inst("USD/JPY")).sort()).toEqual(["JPY", "USD"]);
    expect(currenciesFor(inst("Gold", "GOLD"))).toEqual(["USD"]);
    expect(currenciesFor(inst("BTCUSDT"))).toEqual(["USD"]);
    expect(currenciesFor(inst("Germany 40", "IX.D.DAX.IFD.IP"))).toEqual(["EUR"]);
  });

  it("keeps matching currencies and 'All' at or above the impact", () => {
    const ev = (currency: string, impact: CalEvent["impact"]): CalEvent => ({ time: 0, title: "x", currency, impact, forecast: "", previous: "" });
    const list = [ev("USD", "high"), ev("USD", "low"), ev("EUR", "high"), ev("All", "medium")];
    expect(relevant(list, ["USD"], "medium").map((e) => `${e.currency}:${e.impact}`)).toEqual(["USD:high", "All:medium"]);
  });
});

describe("trading sessions", () => {
  it("boxes London 08:00–16:30 (London time, winter = UTC) on 30-minute candles", () => {
    const day = Date.UTC(2026, 11, 3); // 3 Dec 2026, London = UTC
    const c = Array.from({ length: 48 }, (_, i) => ({ time: day + i * 1_800_000, open: 1, high: 1 + i, low: 1 - i / 100, close: 1, volume: 1 }));
    const boxes = sessionBoxes(c, [{ key: "london", name: "London", zone: "Europe/London", from: 8, to: 16.5 }], zoneOffsetMinutes);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ start: 16, end: 32, high: 33 }); // 08:00 … 16:00 candle
  });

  it("follows daylight saving (New York 08:00 = 12:00 UTC in summer, 13:00 in winter)", () => {
    const mk = (utc: number) => Array.from({ length: 24 }, (_, i) => ({ time: utc + i * 3_600_000, open: 1, high: 2, low: 0, close: 1, volume: 1 }));
    const def = [{ key: "ny", name: "New York", zone: "America/New_York", from: 8, to: 17 }];
    expect(sessionBoxes(mk(Date.UTC(2026, 6, 1)), def, zoneOffsetMinutes)[0].start).toBe(12);
    expect(sessionBoxes(mk(Date.UTC(2026, 11, 1)), def, zoneOffsetMinutes)[0].start).toBe(13);
  });
});
