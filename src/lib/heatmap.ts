import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Exchange } from "./market";

/** What the heatmap canvas wants to see; `high <= low` asks Rust for an automatic range. */
export type HeatmapRequest = {
  start: number;
  end: number;
  low: number;
  high: number;
  columns: number;
  rows: number;
  contrast: number;
};
export type HeatmapTrade = { time: number; price: number; buy: number; sell: number };
/** Time × price liquidity grid aggregated in Rust (`market/depth.rs`). */
export type Heatmap = {
  start: number;
  end: number;
  low: number;
  high: number;
  columns: number;
  rows: number;
  /** Row-major, top (highest price) row first, 0–255 brightness. */
  cells: number[];
  /** Resting size that maps to full brightness. */
  reference: number;
  maxQuantity: number;
  bestBid: (number | null)[];
  bestAsk: (number | null)[];
  trades: HeatmapTrade[];
  /** Newest book's resting size per row, top row first. */
  profile: number[];
  /** Price bucket of the recorded band; 0 for exact top-20 books. */
  bucket: number;
  samples: number;
  firstRecorded: number | null;
  lastRecorded: number | null;
};

export const MAX_COLUMNS = 2000;
export const MAX_ROWS = 1000;

export const getHeatmap = (exchange: Exchange, symbol: string, request: HeatmapRequest) =>
  invoke<Heatmap>("depth_heatmap", { exchange, symbol, request });
/** Fires once per recorded book (about every second) while recording. */
export const onDepthSnapshot = (callback: () => void) => listen("depth:snapshot", () => callback());

/** Approximate resting size of a cell from its brightness (inverse of the square-root scale). */
export const cellQuantity = (value: number, reference: number) =>
  value <= 0 ? 0 : reference * (value / 255) ** 2;

/** Bubble radius in px: area grows with volume, so radius with its square root. */
export function bubbleRadius(volume: number, maxVolume: number, maxRadius = 14) {
  if (!(volume > 0) || !(maxVolume > 0)) return 0;
  return Math.max(1.6, Math.sqrt(Math.min(1, volume / maxVolume)) * maxRadius);
}

/**
 * Synthetic browser-preview data shaped like the Rust response. Never stored, never shown as
 * recorded data: the desktop app always reads the real local recording.
 */
export function demoHeatmap(request: HeatmapRequest, now: number, base = 97_000): Heatmap {
  const { start, end, columns, rows } = request;
  const width = (end - start) / columns;
  const mid = (t: number) =>
    base + Math.sin(t / 95_000) * 60 + Math.sin(t / 23_000) * 22 + Math.sin(t / 7_100) * 7;
  const latest = Math.min(now, end - 1);
  let { low, high } = request;
  if (!(high > low)) {
    const m = mid(latest);
    low = m * 0.9975;
    high = m * 1.0025;
  }
  const step = (high - low) / rows;
  const bucket = 5;
  // Liquidity per price bucket at time t: persistent walls that appear and get pulled, thin
  // flickering orders near the price, and a little noise.
  const hash = (x: number) => {
    const v = Math.sin(x) * 43758.5453;
    return v - Math.floor(v);
  };
  const size = (price: number, t: number) => {
    const m = mid(t);
    const distance = Math.abs(price - m);
    if (distance < 1.5 || distance > m * 0.01) return 0;
    const b = Math.floor(price / bucket);
    const epoch = Math.floor(t / 4000);
    const flicker = hash(b * 12.9898 + epoch * 78.233) > 0.82 ? hash(b * 3.1 + epoch) * 3 : 0;
    const life = Math.floor(t / 90_000 + hash(b) * 7);
    const wall = hash(b * 7.7 + life * 1.3) > 0.93 ? 8 + hash(b + life) * 30 : 0;
    const round = price % 100 < bucket && hash(Math.floor(t / 300_000) + b) > 0.3 ? 40 : 0;
    const near = 2.5 * Math.exp(-distance / 30) * hash(b * 1.7 + epoch * 0.11);
    return flicker + wall + round + near;
  };
  const values = new Float64Array(columns * rows);
  const bestBid: (number | null)[] = [];
  const bestAsk: (number | null)[] = [];
  for (let c = 0; c < columns; c++) {
    const t = start + (c + 1) * width;
    if (t - width > now) {
      bestBid.push(null);
      bestAsk.push(null);
      continue;
    }
    const m = mid(Math.min(t, now));
    bestBid.push(m - 0.5);
    bestAsk.push(m + 0.5);
    for (let r = 0; r < rows; r++) values[(rows - 1 - r) * columns + c] = size(low + (r + 0.5) * step, Math.min(t, now));
  }
  const sorted = Array.from(values).filter((v) => v > 0).sort((a, b) => a - b);
  const reference = (sorted[Math.round((sorted.length - 1) * 0.95)] ?? 1) / request.contrast;
  const cells = Array.from(values, (v) => (v > 0 ? Math.max(1, Math.round(Math.sqrt(Math.min(1, v / reference)) * 255)) : 0));
  const profile = Array.from({ length: rows }, (_, i) => size(high - (i + 0.5) * step, latest));
  const trades: HeatmapTrade[] = [];
  const every = Math.max(width, 700);
  for (let t = Math.ceil(start / every) * every; t < Math.min(end, now); t += every) {
    const seed = hash(t * 0.0013);
    if (seed < 0.35) continue;
    const buy = hash(t * 0.0071) > 0.5;
    const m = mid(t);
    const price = m + (buy ? 0.5 : -0.5);
    if (price < low || price >= high) continue;
    // Mostly small prints with the occasional large one.
    const volume = 0.01 + seed ** 12 * 6;
    trades.push({ time: t, price, buy: buy ? volume : volume * 0.15, sell: buy ? volume * 0.15 : volume });
  }
  return {
    start, end, low, high, columns, rows, cells, reference,
    maxQuantity: sorted[sorted.length - 1] ?? 0,
    bestBid, bestAsk, trades, profile, bucket,
    samples: Math.max(0, Math.round((Math.min(end, now) - start) / 1000)),
    firstRecorded: now - 3_600_000,
    lastRecorded: now,
  };
}
