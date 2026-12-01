import { describe, expect, it } from "vitest";
import { newManualEntry, type JournalEntry } from "./api";
import { breakdown, equityCurve, grade, rMultiple, summarize } from "./stats";

const trade = (e: Partial<JournalEntry>): JournalEntry => ({
  ...newManualEntry(),
  status: "closed",
  entry: 100,
  initialStop: 98,
  stop: 98,
  ...e,
});

describe("journal stats", () => {
  it("R multiple uses the initial stop and the side", () => {
    expect(rMultiple(trade({ exit: 104 }))).toBe(2);
    expect(rMultiple(trade({ side: "sell", initialStop: 101, exit: 103 }))).toBe(-3);
    expect(rMultiple(trade({ initialStop: null, stop: null, exit: 104 }))).toBeNull();
  });

  it("summarizes closed trades only", () => {
    const s = summarize([
      trade({ exit: 104, pnl: 40 }),
      trade({ exit: 98, pnl: -20 }),
      trade({ exit: 103, pnl: 30 }),
      trade({ status: "open", exit: null, pnl: null }),
    ]);
    expect(s.trades).toBe(3);
    expect(s.winRate).toBeCloseTo(2 / 3);
    expect(s.avgR).toBeCloseTo((2 - 1 + 1.5) / 3);
    expect(s.profitFactor).toBeCloseTo(70 / 20);
    expect(s.payoff).toBeCloseTo(1.75);
    expect(s.pnl).toBe(50);
  });

  it("breaks down by mistake, counting a trade once per mistake", () => {
    const b = breakdown(
      [trade({ exit: 98, pnl: -20, mistakes: ["FOMO entry", "Moved stop"] }), trade({ exit: 104, pnl: 40 })],
      "mistake",
    );
    expect(b.map((x) => x.key).sort()).toEqual(["(none)", "FOMO entry", "Moved stop"]);
  });

  it("equity curve adds R in close order", () => {
    const c = equityCurve([trade({ exit: 104, closedAt: 2 }), trade({ exit: 98, closedAt: 1 })]);
    expect(c.map((p) => p.v)).toEqual([-1, 1]);
  });

  it("reads the grade from an AI review", () => {
    expect(grade(trade({ aiReview: "Grade: B+ — solid" }))).toBe("B+");
    expect(grade(trade({ aiReview: "**Grade:** a" }))).toBe("A");
    expect(grade(trade({ aiReview: null }))).toBeNull();
  });
});
