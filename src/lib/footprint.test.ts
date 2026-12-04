import { describe, expect, it } from "vitest";
import { demoFootprint, footprintNumber } from "./footprint";
describe("footprint presentation", () => {
  it("keeps small executions readable and shows zero volume as a dash", () => {
    expect(footprintNumber(0.000123)).toBe("0.00012");
    expect(footprintNumber(0)).toBe("-");
  });
  it("synthetic preview totals equal its displayed rows", () => {
    const bar = demoFootprint(
      { time: 60_000, open: 100, high: 110, low: 95, close: 105, volume: 123 },
      1,
    );
    expect(bar.totalBid).toBeCloseTo(
      bar.rows.reduce((sum, row) => sum + row.bid, 0),
    );
    expect(bar.delta).toBeCloseTo(bar.totalAsk - bar.totalBid);
    expect(bar.rows[0].price).toBe(95);
  });
});
