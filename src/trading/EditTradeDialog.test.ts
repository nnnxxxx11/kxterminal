import { describe, expect, it } from "vitest";
import { editProblems, type EditTarget } from "./EditTradeDialog";
import type { OpenPosition, PendingOrder } from "../lib/market";

const order = (side: "buy" | "sell", orderType: string): EditTarget => ({
  kind: "order",
  item: { dealId: "o", epic: "BTCUSD", name: "BTC", side, size: 1, orderType, level: 100, stop: 95, limit: 110, bid: null, offer: null, createdUtc: null, goodTill: null } as PendingOrder,
});
const pos = (side: "buy" | "sell"): EditTarget => ({
  kind: "position",
  item: { dealId: "p", epic: "BTCUSD", name: "BTC", side, size: 1, level: 100, stop: null, limit: null, bid: null, offer: null, createdUtc: null, valuePerUnit: 1 } as OpenPosition,
});

describe("editProblems", () => {
  it("accepts a buy limit below the price with stop below and target above the level", () => {
    expect(editProblems(order("buy", "limit"), { level: 100, stop: 95, limit: 110 }, 105)).toEqual([]);
  });
  it("rejects a buy limit above the price and a stop above the level", () => {
    const p = editProblems(order("buy", "limit"), { level: 106, stop: 107, limit: 110 }, 105);
    expect(p).toHaveLength(2);
    expect(p[1]).toMatch(/Stop loss must be below the order level/);
  });
  it("wants a buy stop order above the price", () => {
    expect(editProblems(order("buy", "stop"), { level: 100, stop: 95, limit: null }, 105)[0]).toMatch(/above the current price/);
  });
  it("checks a position's stop and target against the current price", () => {
    expect(editProblems(pos("sell"), { level: 100, stop: 103, limit: 90 }, 101)).toEqual([]);
    expect(editProblems(pos("sell"), { level: 100, stop: 99, limit: 102 }, 101)).toHaveLength(2);
  });
  it("allows removing stop and target", () => {
    expect(editProblems(pos("buy"), { level: 100, stop: null, limit: null }, 101)).toEqual([]);
  });
});
