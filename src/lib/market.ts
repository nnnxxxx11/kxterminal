// Types and helpers mirroring the Rust market model (src-tauri/src/market/model.rs).
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";

export type Exchange = "binance";
export type Timeframe =
  | "1s" | "1m" | "3m" | "5m" | "15m" | "30m"
  | "1h" | "2h" | "4h" | "6h" | "12h" | "1d" | "1w";

export type Candle = {
  time: number; // open time, ms UTC
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type Ticker = {
  exchange: Exchange;
  symbol: string;
  last: number;
  open: number;
  high: number;
  low: number;
  changePct: number;
  volume: number;
  quoteVolume: number;
  time: number;
};

export type FeedStatus =
  | { exchange: Exchange; state: "connecting" }
  | { exchange: Exchange; state: "live" }
  | { exchange: Exchange; state: "reconnecting"; reason: string; retryInSecs: number };

export type CandleUpdate = {
  exchange: Exchange;
  symbol: string;
  timeframe: Timeframe;
  candle: Candle;
};

export const isTauri = () => "__TAURI_INTERNALS__" in window;

export const getTickers = () => invoke<Ticker[]>("tickers");
export const getFeedStatus = () => invoke<FeedStatus[]>("feed_status");
export const getCandles = (symbol: string, timeframe: Timeframe) =>
  invoke<Candle[]>("get_candles", { symbol, timeframe });

export const onTicker = (cb: (t: Ticker) => void): Promise<UnlistenFn> =>
  listen<Ticker>("market:ticker", (e) => cb(e.payload));
export const onStatus = (cb: (s: FeedStatus) => void): Promise<UnlistenFn> =>
  listen<FeedStatus>("market:status", (e) => cb(e.payload));
export const onCandles = (cb: (u: CandleUpdate[]) => void): Promise<UnlistenFn> =>
  listen<CandleUpdate[]>("market:candles", (e) => cb(e.payload));

/** Price with sensible precision for its size (61,234.50 / 3.1416 / 0.00001234). */
export function formatPrice(p: number): string {
  const abs = Math.abs(p);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.01 ? 6 : 8;
  return p.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatPct(p: number): string {
  return `${p >= 0 ? "+" : ""}${p.toFixed(2)}%`;
}

export function formatCompact(n: number): string {
  return n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
}
