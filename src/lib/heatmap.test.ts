import { describe, expect, it } from "vitest";
import { bubbleRadius, cellQuantity, demoHeatmap } from "./heatmap";

describe("heatmap data", () => {
  it("synthetic preview matches the Rust response shape and never shows the future", () => {
    const now = 1_800_000_000_000;
    const request = { start: now - 60_000, end: now + 60_000, low: 0, high: 0, columns: 120, rows: 50, contrast: 1 };
    const map = demoHeatmap(request, now, 100_000);
    expect(map.cells).toHaveLength(120 * 50);
    expect(map.bestBid).toHaveLength(120);
    expect(map.profile).toHaveLength(50);
    expect(map.high).toBeGreaterThan(map.low);
    expect(map.cells.every((c) => c >= 0 && c <= 255)).toBe(true);
    // Columns after "now" stay empty.
    const future = 100;
    expect(map.bestBid[future]).toBeNull();
    for (let r = 0; r < 50; r++) expect(map.cells[r * 120 + future]).toBe(0);
    expect(map.cells.some((c) => c > 0)).toBe(true);
    expect(map.trades.every((t) => t.time < now && t.price >= map.low && t.price < map.high)).toBe(true);
    // More contrast = brighter.
    const brighter = demoHeatmap({ ...request, contrast: 4 }, now, 100_000);
    const sum = (cells: number[]) => cells.reduce((a, b) => a + b, 0);
    expect(sum(brighter.cells)).toBeGreaterThan(sum(map.cells));
  });
  it("reads approximate size back from brightness and sizes bubbles by area", () => {
    expect(cellQuantity(255, 10)).toBe(10);
    expect(cellQuantity(0, 10)).toBe(0);
    expect(cellQuantity(128, 10)).toBeCloseTo(2.52, 2);
    expect(bubbleRadius(1, 1)).toBe(14);
    expect(bubbleRadius(0.25, 1)).toBe(7);
    expect(bubbleRadius(0.000001, 1)).toBe(1.6);
    expect(bubbleRadius(0, 1)).toBe(0);
  });
});
