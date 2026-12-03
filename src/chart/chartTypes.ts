// Candle transforms for chart types that do not draw the raw candles.

import type { Candle } from "../lib/market";

/**
 * Heikin Ashi: close = average of OHLC, open = midpoint of the previous HA candle,
 * high/low include the HA open and close. Times and volumes are unchanged.
 */
export function heikinAshi(data: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    const close = (c.open + c.high + c.low + c.close) / 4;
    const open = i === 0 ? (c.open + c.close) / 2 : (out[i - 1].open + out[i - 1].close) / 2;
    out.push({ ...c, open, close, high: Math.max(c.high, open, close), low: Math.min(c.low, open, close) });
  }
  return out;
}
