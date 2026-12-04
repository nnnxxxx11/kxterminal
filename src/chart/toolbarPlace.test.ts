import { describe, expect, it } from "vitest";
import { clampPlace, loadPlace } from "./Toolbar";

describe("floating drawing panel", () => {
  it("stays inside the chart", () => {
    expect(clampPlace(900, 500, 40, 300, 800, 600)).toEqual({ x: 756, y: 296 });
    expect(clampPlace(-20, -5, 40, 300, 800, 600)).toEqual({ x: 4, y: 4 });
  });
  it("falls back to docked when nothing is stored", () => {
    expect(loadPlace().floating).toBe(false);
  });
});
