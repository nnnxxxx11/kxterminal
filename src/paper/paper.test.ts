import { describe, expect, it } from "vitest";
import { PaperAccount, paperPnl } from "./paper";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe("paper trading", () => {
  it("profit in USD, converting USD/XXX pairs", () => {
    expect(paperPnl("Gold", "buy", 2, 3000, 3010)).toBe(20);
    expect(paperPnl("BTCUSDT", "sell", 0.5, 60000, 59000)).toBe(500);
    expect(paperPnl("USD/JPY", "buy", 10000, 150, 151)).toBeCloseTo(10000 / 151);
  });

  it("opens, closes and books the result", () => {
    const a = new PaperAccount(mem());
    expect(a.open({ key: "ig:Gold", label: "Gold", side: "buy", size: 1, price: 3000, time: 0 })).toBeNull();
    a.feed("ig:Gold", { time: 1, high: 3005, low: 3005, close: 3005 }, "live");
    expect(a.openPnl()).toBe(5);
    a.close(a.state.positions[0].id, 2);
    expect(a.state.balance).toBe(10_005);
    expect(a.state.history[0]).toMatchObject({ exit: 3005, pnl: 5, reason: "manual" });
  });

  it("rejects bad levels and fills stops and targets from bar ranges", () => {
    const a = new PaperAccount(mem());
    expect(a.open({ key: "k", label: "Gold", side: "buy", size: 1, price: 100, time: 0, stop: 101 })).toMatch(/below/);
    a.open({ key: "k", label: "Gold", side: "buy", size: 1, price: 100, time: 0, stop: 95, target: 110 });
    a.open({ key: "k", label: "Gold", side: "sell", size: 1, price: 100, time: 0, stop: 104 });
    a.feed("k", { time: 5, high: 105, low: 99, close: 102 }, "replay");
    // The short's stop (104) was inside the bar; the long is still open.
    expect(a.state.positions.map((p) => p.side)).toEqual(["buy"]);
    expect(a.state.history[0]).toMatchObject({ reason: "stop", exit: 104, pnl: -4 });
    a.feed("k", { time: 6, high: 111, low: 94, close: 100 }, "replay");
    expect(a.state.history[0]).toMatchObject({ reason: "stop", exit: 95 });
  });

  it("ignores live prices for a market in replay", () => {
    const a = new PaperAccount(mem());
    a.setReplay("k", true);
    a.feed("k", { time: 1, high: 50, low: 50, close: 50 }, "replay");
    a.feed("k", { time: 2, high: 99, low: 99, close: 99 }, "live");
    expect(a.prices.k).toBe(50);
  });

  it("is saved and restored", () => {
    const s = mem();
    const a = new PaperAccount(s);
    a.open({ key: "k", label: "Gold", side: "buy", size: 1, price: 100, time: 0 });
    expect(new PaperAccount(s).state.positions.length).toBe(1);
  });
});
