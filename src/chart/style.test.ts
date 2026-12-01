import { describe, expect, it } from "vitest";
import { DEFAULT_STYLE, normalizeStyle, withAlpha } from "./style";

describe("normalizeStyle", () => {
  it("returns defaults for nothing saved", () => {
    expect(normalizeStyle(undefined)).toEqual(DEFAULT_STYLE);
    expect(normalizeStyle("nonsense")).toEqual(DEFAULT_STYLE);
  });

  it("keeps valid values and fills in the rest", () => {
    const s = normalizeStyle({ upColor: "#ffffff", showVolume: false });
    expect(s.upColor).toBe("#ffffff");
    expect(s.showVolume).toBe(false);
    expect(s.downColor).toBe(DEFAULT_STYLE.downColor);
  });

  it("drops invalid colours and wrong types, clamps ranges", () => {
    const s = normalizeStyle({ upColor: "red", showGridH: "yes", bodyRatio: 5, gridOpacity: -1 });
    expect(s.upColor).toBe(DEFAULT_STYLE.upColor);
    expect(s.showGridH).toBe(DEFAULT_STYLE.showGridH);
    expect(s.bodyRatio).toBe(1);
    expect(s.gridOpacity).toBe(0);
  });
});

describe("withAlpha", () => {
  it("converts hex to rgba", () => {
    expect(withAlpha("#089981", 0.5)).toBe("rgba(8, 153, 129, 0.5)");
  });
});
