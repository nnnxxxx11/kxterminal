import { describe, expect, it } from "vitest";
import { demoDepth, heatCells, formatDepthQuantity } from "./depth";

describe("depth presentation", () => {
  it("maps observed times without extending liquidity across recording gaps", () => {
    const data = demoDepth("BTCUSDT",0,"1m",60_000);
    data.columns = [{ time: 1000, quantities: [5] }, { time: 59_000, quantities: [8] }];
    const cells = heatCells(data);
    expect(cells).toHaveLength(2);
    expect(cells[0].x + cells[0].width).toBeLessThan(cells[1].x);
    expect(cells[0].width).toBeCloseTo(260/60);
    expect(cells[1].opacity).toBe(1);
  });
  it("keeps small order sizes readable and handles empty heatmaps", () => {
    expect(formatDepthQuantity(0.000123)).toBe("0.000123");
    const data = demoDepth("ETHUSDT",0,"1m",3000);
    data.maxQuantity = 0;
    expect(heatCells(data)).toEqual([]);
    expect(data.book?.bids[0].price).toBeLessThan(data.book!.asks[0].price);
  });
});
