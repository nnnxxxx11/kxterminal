// Candles for formulas: the same history the chart uses (backend cache), or demo data in the preview.

import { demoFor } from "../chart/demo";
import { TIMEFRAME_MS, getCandles, isTauri, type Candle, type Exchange, type Timeframe } from "../lib/market";

export type MarketRef = { exchange: Exchange; symbol: string; label: string };

export async function loadSeries(m: MarketRef, tf: Timeframe): Promise<Candle[]> {
  if (!isTauri()) return demoFor(m.label, TIMEFRAME_MS[tf], 1500);
  return getCandles(m.exchange, m.symbol, tf);
}

/** Run `fn` over items with at most `n` at a time (keeps provider requests polite). */
export async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}
