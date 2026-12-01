// Synthetic candles for the browser-only preview (`npm run dev` without Tauri),
// so the chart can be developed and checked without the Rust backend.
import type { Candle } from "../lib/market";

/** Deterministic pseudo-random generator so the demo looks the same every load. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function seedOf(symbol: string, tfMs: number) {
  let h = tfMs;
  for (const ch of symbol) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** `count` candles ending at the bucket that contains `end`, as a random walk. */
export function demoCandles(symbol: string, tfMs: number, count: number, end = Date.now(), startPrice = 61_000): Candle[] {
  const rand = rng(seedOf(symbol, tfMs) ^ Math.floor(end / tfMs));
  const lastStart = end - (end % tfMs);
  const out: Candle[] = [];
  let price = startPrice;
  const vol = Math.sqrt(tfMs / 60_000) * 0.0012;
  for (let i = count - 1; i >= 0; i--) {
    const open = price;
    const drift = (rand() - 0.5) * 2 * vol * open;
    const close = Math.max(0.01, open + drift);
    const high = Math.max(open, close) * (1 + rand() * vol * 0.8);
    const low = Math.min(open, close) * (1 - rand() * vol * 0.8);
    out.push({ time: lastStart - i * tfMs, open, high, low, close, volume: 5 + rand() * 40 * (1 + Math.abs(drift / open) * 400) });
    price = close;
  }
  return out;
}

/** Typical price levels so preview charts look like the real markets. */
const DEMO_LEVELS: Record<string, number> = {
  BTCUSDT: 61_000,
  ETHUSDT: 1_710,
  SOLUSDT: 150,
  "EUR/USD": 1.0919,
  "GBP/USD": 1.307,
  "USD/JPY": 159.8,
  Gold: 3_663,
  Silver: 44.3,
  WTI: 83.1,
  Brent: 91.5,
};

/** Demo candles for a watchlist label, scaled so the latest close sits at a realistic level. */
export function demoFor(label: string, tfMs: number, count: number): Candle[] {
  const raw = demoCandles(label, tfMs, count);
  const target = DEMO_LEVELS[label];
  const last = raw[raw.length - 1];
  if (!target || !last) return raw;
  const k = target / last.close;
  return raw.map((c) => ({ ...c, open: c.open * k, high: c.high * k, low: c.low * k, close: c.close * k }));
}
