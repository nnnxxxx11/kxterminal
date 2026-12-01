import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { TIMEFRAME_MS, formatCompact, type Exchange, type Timeframe } from "./market";

export type DepthLevel = { price: number; quantity: number };
export type DepthSnapshot = { exchange: Exchange; symbol: string; time: number; bids: DepthLevel[]; asks: DepthLevel[] };
export type DepthStatus = { symbol: string; state: string; message: string };
export type DepthInspection = {
  start: number; end: number; count: number; low: number; high: number; maxQuantity: number;
  columns: { time: number; quantities: number[] }[]; book: DepthSnapshot | null;
};
// Serialize lifecycle changes so an old chart's cleanup cannot stop a new recording.
let targetQueue: Promise<unknown> = Promise.resolve();
export function setDepthTarget(symbol: string | null): Promise<void> {
  const task = targetQueue.then(() => invoke<void>("set_depth_target", { symbol }));
  targetQueue = task.catch(() => {});
  return task;
}
export const inspectDepth = (exchange: Exchange, symbol: string, start: number, timeframe: Timeframe) =>
  invoke<DepthInspection>("inspect_depth", { exchange, symbol, start, timeframe });
export const onDepthStatus = (callback: (status: DepthStatus) => void) =>
  listen<DepthStatus>("depth:status", (event) => callback(event.payload));

/** Synthetic browser-only preview, never stored or represented as recorded market data. */
export function demoDepth(symbol: string, start: number, timeframe: Timeframe, price: number): DepthInspection {
  const duration = TIMEFRAME_MS[timeframe];
  const step = price * 0.00005;
  const bids = Array.from({ length: 20 }, (_, i) => ({ price: price - step * (i + 1), quantity: 0.2 + ((i * 13 + 7) % 31) / 5 }));
  const asks = Array.from({ length: 20 }, (_, i) => ({ price: price + step * (i + 1), quantity: 0.2 + ((i * 7 + 11) % 37) / 5 }));
  const columns = Array.from({ length: 60 }, (_, i) => ({ time: start + Math.floor(duration * i / 60), quantities: Array.from({ length: 32 }, (_, j) =>
    Math.max(0, Math.sin(j * 1.8 + i * 0.09) * 3 + (j === 8 || j === 22 ? 5 : 0))) }));
  return { start, end: start + duration, count: 60, low: price - 20 * step, high: price + 20 * step, maxQuantity: 8,
    columns, book: { exchange: "binance", symbol, time: columns[59].time, bids, asks } };
}

export function heatCells(data: DepthInspection) {
  const span = data.end - data.start;
  if (span <= 0 || data.maxQuantity <= 0) return [];
  return data.columns.flatMap((column) => column.quantities.flatMap((quantity, row) => quantity > 0 ? [{
    time: column.time, row, quantity,
    x: (column.time - data.start) / span * 260,
    // One observed snapshot is one second. Never stretch it over an unrecorded gap.
    width: Math.max(0.7, Math.min(260, 1000 / span * 260)),
    y: (31 - row) * 4.5,
    opacity: 0.12 + 0.88 * Math.sqrt(quantity / data.maxQuantity),
  }] : []));
}

export const formatDepthQuantity = (quantity: number) => quantity >= 1000 ? formatCompact(quantity) : quantity.toLocaleString("en-US", { maximumFractionDigits: 8 });
