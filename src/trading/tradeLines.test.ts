import { describe, expect, it } from "vitest";
import type { OpenPosition, PendingOrder } from "../lib/market";
import { buildTradeLines, moveProblem, parseLineId } from "./tradeLines";

const pos: OpenPosition = {
  dealId: "DIAAAAYYTKCW3BD",
  epic: "CS.D.EURUSD.CFD.IP",
  name: "EUR/USD",
  side: "buy",
  size: 2.65,
  level: 1.09221,
  stop: 1.09179,
  limit: 1.09258,
  bid: 1.09198,
  offer: 1.09207,
  createdUtc: null,
  valuePerUnit: 2.65 * 91_580,
};

const order: PendingOrder = {
  dealId: "ORD1",
  epic: "CS.D.EURUSD.CFD.IP",
  name: "EUR/USD",
  side: "sell",
  size: 1,
  orderType: "limit",
  level: 1.095,
  stop: 1.097,
  limit: null,
  bid: 1.092,
  offer: 1.0921,
  createdUtc: null,
  goodTill: null,
};

describe("buildTradeLines", () => {
  it("draws entry, stop and target for a position with money at each", () => {
    const lines = buildTradeLines([pos], [], null, "€");
    expect(lines.map((l) => l.role)).toEqual(["entry", "stop", "target"]);
    expect(lines[0].text).toBe("Long 2.65 · −€55.82");
    expect(lines[0].draggable).toBe(false);
    // stop: (1.09179 − 1.09221) × 242,687 = −€101.93 (IG booked −€102.44 incl. spread/fx)
    expect(lines[1].text).toBe("SL · −€101.93");
    expect(lines[2].text).toBe("TP · +€89.79");
    expect(lines[1].draggable && lines[2].draggable).toBe(true);
  });

  it("draws a draggable order line and its stop", () => {
    const lines = buildTradeLines([], [order], null, "€");
    expect(lines.map((l) => [l.role, l.text])).toEqual([
      ["entry", "Sell limit 1"],
      ["stop", "SL"],
    ]);
    expect(lines.every((l) => l.draggable)).toBe(true);
  });

  it("ids round-trip", () => {
    const [entry] = buildTradeLines([pos], [], null, "€");
    expect(parseLineId(entry.id)).toEqual({ kind: "position", dealId: pos.dealId, role: "entry" });
    expect(parseLineId("nonsense")).toBeNull();
  });
});

describe("moveProblem", () => {
  const p = { side: "buy" as const, level: 1.09221, current: 1.092 };
  it("keeps a long's stop below the current price and target above", () => {
    expect(moveProblem({ kind: "position", dealId: "x", role: "stop" }, 1.0915, p)).toBeNull();
    expect(moveProblem({ kind: "position", dealId: "x", role: "stop" }, 1.0921, p)).toMatch(/below the current price/);
    expect(moveProblem({ kind: "position", dealId: "x", role: "target" }, 1.0919, p)).toMatch(/above the current price/);
  });
  it("checks order stops against the order level", () => {
    const o = { side: "sell" as const, level: 1.095, current: 1.092 };
    expect(moveProblem({ kind: "order", dealId: "x", role: "stop" }, 1.094, o)).toMatch(/above the order level/);
    expect(moveProblem({ kind: "order", dealId: "x", role: "stop" }, 1.096, o)).toBeNull();
  });
});
