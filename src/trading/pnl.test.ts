import { describe, expect, it } from "vitest";
import { OpenPosition, positionPnl } from "../lib/market";

// The EUR/USD position from the demo account: buy 2.65 at 1.09221 (€91,580 per 1.0 move per contract).
const pos: OpenPosition = {
  dealId: "D",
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

describe("positionPnl", () => {
  it("values a long at the bid", () => {
    // (1.09198 − 1.09221) × 242,687 ≈ −€55.82
    expect(positionPnl(pos, null)).toBeCloseTo(-55.82, 1);
  });

  it("follows the live mid price", () => {
    // mid moves +5 pips from 1.092025 → close at bid 1.09248 → +€65.53
    expect(positionPnl(pos, 1.092525)).toBeCloseTo(65.53, 1);
  });

  it("values a short at the offer, profit when price falls", () => {
    const short = { ...pos, side: "sell" as const, level: 1.0925 };
    expect(positionPnl(short, null)).toBeCloseTo((1.0925 - 1.09207) * pos.valuePerUnit, 6);
    expect(positionPnl(short, null)).toBeGreaterThan(0);
  });
});

describe("tradeEventText", async () => {
  const { tradeEventText } = await import("../lib/market");
  const name = () => "EUR/USD";
  const base = { epic: "CS.D.EURUSD.CFD.IP", dealId: "D", reason: "SUCCESS", dealStatus: "ACCEPTED", side: "buy" as const, size: 2.28, level: 1.0907 };
  it("describes position and order changes", () => {
    expect(tradeEventText({ ...base, kind: "position", status: "OPEN" }, name)).toBe("EUR/USD position opened: Buy 2.28 at 1.09070");
    expect(tradeEventText({ ...base, kind: "position", status: "DELETED" }, name)).toBe("EUR/USD position closed at 1.09070");
    expect(tradeEventText({ ...base, kind: "order", status: "DELETED" }, name)).toBe("EUR/USD order removed (filled or cancelled)");
  });
  it("only reports rejected confirmations", () => {
    expect(tradeEventText({ ...base, kind: "confirm", status: "OPEN" }, name)).toBeNull();
    expect(tradeEventText({ ...base, kind: "confirm", status: "", dealStatus: "REJECTED", reason: "INSUFFICIENT_FUNDS" }, name)).toBe(
      "EUR/USD: rejected (insufficient funds)",
    );
  });
});
