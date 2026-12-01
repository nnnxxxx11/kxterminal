import { describe, expect, it } from "vitest";
import type { DealingInfo } from "../lib/market";
import { marginFor, maxAffordableSize, moneyPerContract, orderTypeFor, pipsBetween, roundSize, sizeForRisk, validateOrder } from "./sizing";

// EUR/USD CFD on a EUR account, as read from the IG demo API on 2026-12-01.
const eurusd: DealingInfo = {
  accountId: "Z6GMGJ",
  accountCurrency: "EUR",
  balance: 9113,
  available: 9113,
  demo: true,
  tradingAllowed: true,
  name: "EUR/USD",
  currency: "USD",
  toAccountRate: 1 / 1.0917906,
  pipSize: 0.0001,
  pipValue: 10,
  minSize: 1,
  minStopPips: 2,
  marginPct: 3.33,
  sizeStep: 0.01,
  minGuaranteedStopPips: null,
};

const base = {
  side: "buy" as const,
  type: "limit" as const,
  entry: 1.0915,
  current: 1.092,
  stop: 1.09,
  takeProfit: 1.0945,
  size: 1,
  info: eurusd,
};

describe("sizing", () => {
  it("measures pips", () => {
    expect(pipsBetween(1.0915, 1.09, eurusd)).toBeCloseTo(15);
  });

  it("converts pip value to account currency", () => {
    // 15 pips × $10 = $150 → €137.39
    expect(moneyPerContract(0.0015, eurusd)).toBeCloseTo(137.39, 2);
  });

  it("sizes from risk and rounds down to 0.01", () => {
    // 1% of €9,113 = €91.13 over a 15-pip stop → 0.66 contracts, but min is 1
    expect(sizeForRisk(91.13, 1.0915, 1.09, eurusd)).toBe(1);
    // €500 risk → 3.63 contracts
    expect(sizeForRisk(500, 1.0915, 1.09, eurusd)).toBe(3.63);
  });

  it("never goes below the minimum size", () => {
    expect(roundSize(0.2, { minSize: 0.04 })).toBe(0.2);
    expect(roundSize(0.01, { minSize: 0.04 })).toBe(0.04);
  });
});

describe("order type like TradingView", () => {
  it("buy below market is a limit, above is a stop", () => {
    expect(orderTypeFor("buy", 1.09, 1.0918, 0.00002)).toBe("limit");
    expect(orderTypeFor("buy", 1.095, 1.0918, 0.00002)).toBe("stop");
  });
  it("sell above market is a limit, below is a stop", () => {
    expect(orderTypeFor("sell", 1.095, 1.0918, 0.00002)).toBe("limit");
    expect(orderTypeFor("sell", 1.09, 1.0918, 0.00002)).toBe("stop");
  });
  it("entry at the current price is a market order", () => {
    expect(orderTypeFor("buy", 1.09181, 1.0918, 0.00002)).toBe("market");
  });
});

describe("validateOrder", () => {
  it("accepts a sane order", () => {
    expect(validateOrder(base)).toEqual([]);
  });
  it("flags stops and targets on the wrong side or too close", () => {
    expect(validateOrder({ ...base, stop: 1.092 })[0]).toMatch(/below the entry/);
    expect(validateOrder({ ...base, takeProfit: 1.091 })[0]).toMatch(/above the entry/);
    expect(validateOrder({ ...base, stop: 1.09149 })[0]).toMatch(/at least 2 pips/);
  });
  it("flags sizes under the minimum", () => {
    expect(validateOrder({ ...base, size: 0.5 })[0]).toMatch(/Minimum size/);
  });
});

describe("margin", () => {
  it("estimates EUR/USD margin per contract in EUR", () => {
    // 100,000 × 1.092 × 3.33% = $3,636 → €3,330
    expect(marginFor(1, 1.092, eurusd)).toBeCloseTo(3330.4, 0);
  });

  it("caps affordable size by available funds", () => {
    // €9,113 × 0.98 / €3,330 ≈ 2.68
    expect(maxAffordableSize(1.092, eurusd)).toBe(2.68);
  });

  it("rejects the 3.68-contract order IG refused for insufficient funds", () => {
    const errs = validateOrder({ ...base, size: 3.68, entry: 1.09206, current: 1.0918, stop: 1.09179, takeProfit: 1.09258 });
    expect(errs.some((e) => /margin/.test(e))).toBe(true);
  });

  it("flags pending entries right at the market", () => {
    const errs = validateOrder({ ...base, entry: 1.09206, current: 1.09199, stop: 1.0915, takeProfit: 1.0935 });
    expect(errs.some((e) => /Use Market/.test(e))).toBe(true);
  });

  it("flags a buy limit above the market", () => {
    const errs = validateOrder({ ...base, entry: 1.095, current: 1.092, stop: 1.0925, takeProfit: 1.098 });
    expect(errs.some((e) => /use Stop/.test(e))).toBe(true);
  });
});

describe("size steps", () => {
  it("rounds down to the broker's step", () => {
    // Capital.com EUR/USD: units in steps of 100, minimum 100
    expect(roundSize(1234, { minSize: 100, sizeStep: 100 })).toBe(1200);
    expect(roundSize(50, { minSize: 100, sizeStep: 100 })).toBe(100);
    // Capital.com gold: 0.01 steps
    expect(roundSize(0.157, { minSize: 0.01, sizeStep: 0.01 })).toBe(0.15);
  });
});
