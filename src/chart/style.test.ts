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

describe("My TradingView preset", () => {
  it("survives saving and loading unchanged", async () => {
    const { MY_TRADINGVIEW } = await import("./style");
    expect(normalizeStyle(JSON.parse(JSON.stringify(MY_TRADINGVIEW)))).toEqual(MY_TRADINGVIEW);
  });
  it("matches the owner's TradingView screenshots", async () => {
    const { MY_TRADINGVIEW: s } = await import("./style");
    expect([s.upColor, s.downColor, s.background, s.crosshairColor]).toEqual(["#b2b5be", "#434651", "#888177", "#9c9c9c"]);
    expect([s.showGridH, s.showGridV, s.colorByPrevClose, s.rightBars]).toEqual([false, false, true, 10]);
  });
});

describe("textOn", () => {
  it("picks readable text colour", async () => {
    const { textOn } = await import("./style");
    expect(textOn("#089981")).toBe("#000000");
    expect(textOn("#f23645")).toBe("#000000");
    expect(textOn("#434651")).toBe("#ffffff");
    expect(textOn("#ededef")).toBe("#000000");
    expect(textOn("#0d0d10")).toBe("#ffffff");
    expect(textOn("rgba(20, 20, 24, 0.9)")).toBe("#ffffff");
  });
});
