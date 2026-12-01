import { invoke } from "@tauri-apps/api/core";
import type { Candle, Exchange, Timeframe } from "./market";
export type FootprintRow = { price: number; bid: number; ask: number };
export type FootprintBar = {
  time: number;
  step: number;
  rows: FootprintRow[];
  totalBid: number;
  totalAsk: number;
  delta: number;
  trades: number;
  complete: boolean;
  loadingMore: boolean;
};
export const getFootprint = (
  exchange: Exchange,
  symbol: string,
  start: number,
  timeframe: Timeframe,
  step: number,
) =>
  invoke<FootprintBar>("candle_footprint", {
    exchange,
    symbol,
    start,
    timeframe,
    step,
  });
export const footprintNumber = (n: number) =>
  n === 0
    ? "–"
    : Math.abs(n) < 0.01
      ? n.toPrecision(2)
      : n.toLocaleString("en-US", {
          notation: Math.abs(n) >= 1000 ? "compact" : "standard",
          maximumFractionDigits: 2,
        });

/** Illustrative only. Desktop footprints always come from aggressor-side executed trades. */
export function demoFootprint(candle: Candle, step: number): FootprintBar {
  const first = Math.floor(candle.low / step),
    last = Math.floor(candle.high / step);
  const rows = Array.from(
    { length: Math.min(256, last - first + 1) },
    (_, i) => {
      const seed = Math.abs(Math.sin(candle.time * 0.000001 + i * 1.77));
      const bid = seed * 12 + (i % 7 === 0 ? 20 : 0);
      const ask =
        Math.abs(Math.cos(i * 1.37 + candle.time * 0.00001)) * 14 +
        (i % 9 === 0 ? 24 : 0);
      return { price: (first + i) * step, bid, ask };
    },
  );
  const totalBid = rows.reduce((a, r) => a + r.bid, 0),
    totalAsk = rows.reduce((a, r) => a + r.ask, 0);
  return {
    time: candle.time,
    step,
    rows,
    totalBid,
    totalAsk,
    delta: totalAsk - totalBid,
    trades: 0,
    complete: true,
    loadingMore: false,
  };
}
