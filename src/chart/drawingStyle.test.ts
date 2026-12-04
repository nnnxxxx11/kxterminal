import { describe, expect, it } from "vitest";
import { normalizeDrawingStyle } from "./drawingStyle";

describe("drawing style compatibility", () => {
  it("keeps old drawings at their defaults and clamps saved edits", () => {
    expect(normalizeDrawingStyle()).toEqual({});
    expect(normalizeDrawingStyle({ lineWidth: 50, fontSize: -2, fillOpacity: 5, color: "#FF0000", textColor: "red", levels: [1, 0, 0.618, 1, NaN, 200] })).toEqual({ color: "#ff0000", lineWidth: 8, fontSize: 10, fillOpacity: 1, levels: [0, 0.618, 1] });
  });
});

describe("position zone colours", () => {
  it("keeps valid target / stop colours and drops others", () => {
    expect(normalizeDrawingStyle({ targetColor: "#2962FF", stopColor: "orange" })).toEqual({ targetColor: "#2962ff" });
  });
});
