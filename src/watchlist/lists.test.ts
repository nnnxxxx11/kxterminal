import { describe, expect, it } from "vitest";
import { parseTimeframe } from "../QuickSwitcher";
import { moveKey, newList, normalizeLists, unusedKeys } from "./lists";

describe("quick switcher timeframes", () => {
  it("reads TradingView-style intervals", () => {
    expect(parseTimeframe("15")).toBe("15m");
    expect(parseTimeframe("60")).toBe("1h");
    expect(parseTimeframe("240")).toBe("4h");
    expect(parseTimeframe("4H")).toBe("4h");
    expect(parseTimeframe("d")).toBe("1d");
    expect(parseTimeframe("1W")).toBe("1w");
    expect(parseTimeframe("7")).toBeNull();
    expect(parseTimeframe("btc")).toBeNull();
  });
});

describe("named watchlists", () => {
  it("starts with one list holding every streamed market", () => {
    const w = normalizeLists(undefined, ["binance:BTCUSDT", "ig:Gold"]);
    expect(w.lists).toHaveLength(1);
    expect(w.lists[0].keys).toEqual(["binance:BTCUSDT", "ig:Gold"]);
    expect(w.active).toBe(w.lists[0].id);
  });

  it("drops bad saved data and keeps valid lists", () => {
    const good = { ...newList("Swing", ["a", "a", "b"]), flags: { a: "#f23645", b: "pink" } };
    const w = normalizeLists({ lists: [good, { nope: 1 }], active: "missing", columns: { volume: true } }, []);
    expect(w.lists).toHaveLength(1);
    expect(w.lists[0].keys).toEqual(["a", "b"]);
    expect(w.lists[0].flags).toEqual({ a: "#f23645" });
    expect(w.active).toBe(good.id);
    expect(w.columns).toEqual({ change: true, changeAbs: false, volume: true });
  });

  it("reorders and finds markets no list uses", () => {
    expect(moveKey(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(moveKey(["a", "b", "c"], "a", null)).toEqual(["b", "c", "a"]);
    const w = normalizeLists({ lists: [newList("x", ["a"]), newList("y", ["b"])] }, []);
    expect(unusedKeys(w, ["a", "b", "c"])).toEqual(["c"]);
  });
});
