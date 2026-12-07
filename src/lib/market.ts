// Types and helpers mirroring the Rust market model (src-tauri/src/market/model.rs).
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";

export type Exchange = "binance" | "ig" | "capital";
export type Timeframe =
  | "1s" | "1m" | "3m" | "5m" | "15m" | "30m"
  | "1h" | "2h" | "4h" | "6h" | "12h" | "1d" | "1w";

const S = 1_000, M = 60 * S, H = 60 * M, D = 24 * H;
export const TIMEFRAME_MS: Record<Timeframe, number> = {
  "1s": S, "1m": M, "3m": 3 * M, "5m": 5 * M, "15m": 15 * M, "30m": 30 * M,
  "1h": H, "2h": 2 * H, "4h": 4 * H, "6h": 6 * H, "12h": 12 * H, "1d": D, "1w": 7 * D,
};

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
  | { exchange: Exchange; state: "reconnecting"; reason: string; retryInSecs: number }
  | { exchange: Exchange; state: "notConfigured"; reason: string }
  | { exchange: Exchange; state: "failed"; reason: string };

/** Watchlist entry. `symbol` is null until the provider has resolved it (IG epic lookup). */
export type Instrument = { group: string; label: string; exchange: Exchange; symbol: string | null };

export type Allowance = { remaining: number; total: number; resetsInSecs: number };

/** Key for per-symbol maps (tickers). */
export const symbolKey = (exchange: Exchange, symbol: string) => `${exchange}:${symbol}`;

export type CandleUpdate = {
  exchange: Exchange;
  symbol: string;
  timeframe: Timeframe;
  candle: Candle;
};

export const isTauri = () => "__TAURI_INTERNALS__" in window;

export const getTickers = () => invoke<Ticker[]>("tickers");
export const getFeedStatus = () => invoke<FeedStatus[]>("feed_status");
/** Skip the rest of a feed's reconnect wait and try again now. */
export const retryFeed = (exchange: Exchange) => invoke<void>("feed_retry", { exchange });
export const getInstruments = () => invoke<Instrument[]>("instruments");
export const getIgAllowance = () => invoke<Allowance | null>("ig_allowance");
export const getCandles = (exchange: Exchange, symbol: string, timeframe: Timeframe) =>
  invoke<Candle[]>("get_candles", { exchange, symbol, timeframe });
/** One page of candles opened before `before` (ms). Empty = no older data. */
export const loadOlderCandles = (exchange: Exchange, symbol: string, timeframe: Timeframe, before: number) =>
  invoke<Candle[]>("load_older_candles", { exchange, symbol, timeframe, before });

export const onTicker = (cb: (t: Ticker) => void): Promise<UnlistenFn> =>
  listen<Ticker>("market:ticker", (e) => cb(e.payload));
export const onStatus = (cb: (s: FeedStatus) => void): Promise<UnlistenFn> =>
  listen<FeedStatus>("market:status", (e) => cb(e.payload));
export const onInstruments = (cb: (list: Instrument[]) => void): Promise<UnlistenFn> =>
  listen<Instrument[]>("market:instruments", (e) => cb(e.payload));
export const onCandles = (cb: (u: CandleUpdate[]) => void): Promise<UnlistenFn> =>
  listen<CandleUpdate[]>("market:candles", (e) => cb(e.payload));

/**
 * Decimal places for a price of this size, matching how markets are usually quoted:
 * 61,234.50 (BTC) / 3,662.99 (gold) / 159.796 (USD/JPY) / 83.121 (oil) / 1.09187 (EUR/USD).
 */
export function priceDecimals(p: number): number {
  const abs = Math.abs(p);
  return abs >= 1000 ? 2 : abs >= 10 ? 3 : abs >= 1 ? 5 : abs >= 0.01 ? 6 : 8;
}

export function formatPrice(p: number): string {
  const digits = priceDecimals(p);
  return p.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatPct(p: number): string {
  return `${p >= 0 ? "+" : ""}${p.toFixed(2)}%`;
}

export function formatCompact(n: number): string {
  return n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
}

// ---- Drawings persistence -----------------------------------------------------
// Saved per chart (exchange + symbol) in files under the app data folder. In the
// browser preview there is no backend, so localStorage is used instead.

export const drawingsKey = (exchange: Exchange, symbol: string) => `${exchange}:${symbol}`;

export async function loadDrawings<T>(key: string): Promise<T[]> {
  try {
    const json = isTauri()
      ? await invoke<string>("load_drawings", { key })
      : (localStorage.getItem(`kx.drawings.${key}`) ?? "[]");
    const list = JSON.parse(json);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function saveDrawings<T>(key: string, list: T[]): Promise<void> {
  const json = JSON.stringify(list);
  if (isTauri()) return invoke("save_drawings", { key, json });
  try {
    localStorage.setItem(`kx.drawings.${key}`, json);
  } catch {
    /* preview only; ignore */
  }
}

// ---- Trading (IG) ---------------------------------------------------------------

export type DealingInfo = {
  accountId: string;
  accountCurrency: string;
  balance: number;
  available: number;
  demo: boolean;
  tradingAllowed: boolean;
  name: string;
  /** Instrument (P&L) currency. */
  currency: string;
  /** Multiply an amount in `currency` by this to get account currency. */
  toAccountRate: number;
  /** One pip in real price units. */
  pipSize: number;
  /** Value of one pip for one contract, in `currency`. */
  pipValue: number;
  minSize: number;
  minStopPips: number;
  /** Margin as % of position value (e.g. 3.33), when the broker provides it. */
  marginPct: number | null;
  /** Sizes are multiples of this (IG 0.01; Capital.com per market, e.g. EUR/USD 100 units). */
  sizeStep: number;
  /** Smallest guaranteed-stop distance in pips, where offered (Capital.com). */
  minGuaranteedStopPips: number | null;
};

export type OrderType = "market" | "limit" | "stop";
export type Side = "buy" | "sell";

export type OrderRequest = {
  epic: string;
  side: Side;
  orderType: OrderType;
  size: number;
  level: number | null;
  stop: number | null;
  takeProfit: number | null;
  /** Guaranteed stop (Capital.com; some accounts require it). */
  guaranteedStop?: boolean;
};

export type DealResult = {
  dealReference: string;
  status: string;
  reason: string;
  dealId: string;
  level: number | null;
};

/** Brokers kxterminal can trade through. */
export type Broker = "ig" | "capital";
export const BROKERS: Broker[] = ["ig", "capital"];
export const BROKER_NAMES: Record<Broker, string> = { ig: "IG", capital: "Capital.com" };
export const isBroker = (e: Exchange): e is Broker => e === "ig" || e === "capital";

export const getDealingInfo = (broker: Broker, epic: string) => invoke<DealingInfo>("dealing_info", { broker, epic });
export const placeOrder = (broker: Broker, order: OrderRequest) => invoke<DealResult>("place_order", { broker, order });

export type OpenPosition = {
  dealId: string;
  epic: string;
  name: string;
  side: Side;
  size: number;
  level: number;
  stop: number | null;
  limit: number | null;
  bid: number | null;
  offer: number | null;
  createdUtc: number | null;
  /** Account-currency P&L per 1.0 price move for this position's size. */
  valuePerUnit: number;
};

export type PendingOrder = {
  dealId: string;
  epic: string;
  name: string;
  side: Side;
  size: number;
  orderType: string;
  level: number;
  stop: number | null;
  limit: number | null;
  bid: number | null;
  offer: number | null;
  createdUtc: number | null;
  goodTill: string | null;
};

export type AccountSnapshot = {
  accountId: string;
  currency: string;
  balance: number;
  available: number;
  profitLoss: number;
  demo: boolean;
  positions: OpenPosition[];
  orders: PendingOrder[];
};

export type ClosedTrade = {
  time: number;
  opened: number | null;
  name: string;
  reference: string;
  size: number;
  openLevel: number | null;
  closeLevel: number | null;
  profitLoss: number | null;
  currency: string;
};

export type ActivityItem = {
  time: number;
  epic: string;
  name: string;
  kind: string;
  status: string;
  description: string;
  side: Side | null;
  size: number | null;
  level: number | null;
  dealId: string;
};

export type AccountHistory = { trades: ClosedTrade[]; activity: ActivityItem[] };

export const getAccount = (broker: Broker) => invoke<AccountSnapshot>("account", { broker });
export const getHistory = (broker: Broker, from: number) => invoke<AccountHistory>("history", { broker, from });
export const closePosition = (broker: Broker, dealId: string) => invoke<DealResult>("close_position", { broker, dealId });
export const cancelOrder = (broker: Broker, dealId: string) => invoke<DealResult>("cancel_order", { broker, dealId });

/**
 * Live P&L of a position: IG's close price (bid for longs, offer for shorts) from the last
 * snapshot, moved by how far the live mid price has moved since then.
 */
export function positionPnl(p: OpenPosition, liveMid: number | null): number {
  const close = p.side === "buy" ? p.bid : p.offer;
  if (close == null) return 0;
  const snapMid = p.bid != null && p.offer != null ? (p.bid + p.offer) / 2 : close;
  const now = liveMid != null ? close + (liveMid - snapMid) : close;
  return (now - p.level) * (p.side === "buy" ? 1 : -1) * p.valuePerUnit;
}

export const amendPosition = (broker: Broker, dealId: string, epic: string, stop: number | null, limit: number | null) =>
  invoke<DealResult>("amend_position", { broker, dealId, epic, stop, limit });

export type OrderAmend = {
  dealId: string;
  epic: string;
  side: Side;
  orderType: "limit" | "stop";
  level: number;
  stop: number | null;
  limit: number | null;
};
export const amendOrder = (broker: Broker, amend: OrderAmend) => invoke<DealResult>("amend_order", { broker, amend });

// ---- Watchlist editing -------------------------------------------------------------

/** A saved watchlist entry (always has a provider symbol). */
export type WatchItem = { group: string; label: string; exchange: Exchange; symbol: string };
export type SearchResult = WatchItem & { detail: string };
export type ImportRow = { source: string; item: WatchItem | null; note: string };

/** Stable key for an instrument (labels can repeat across providers). */
export const instrumentKey = (i: { exchange: Exchange; symbol: string | null; label: string }) =>
  `${i.exchange}:${i.symbol ?? i.label}`;

/** Desktop notification (macOS notification centre). */
export const notify = (title: string, body: string) => invoke<void>("notify", { title, body });
export const searchMarkets = (query: string) => invoke<SearchResult[]>("search_markets", { query });
export const setWatchlist = (items: WatchItem[]) => invoke<void>("set_watchlist", { items });
export const importTradingView = (text: string) => invoke<ImportRow[]>("import_tradingview", { text });

/** Saved entries of a watchlist (drops markets still waiting for IG to resolve them). */
export const toWatchItems = (list: Instrument[]): WatchItem[] =>
  list.flatMap((i) => (i.symbol ? [{ group: i.group, label: i.label, exchange: i.exchange, symbol: i.symbol }] : []));

// ---- Live account events (IG stream) ----------------------------------------------

/** Account numbers pushed by IG, in account currency. */
export type AccountLive = {
  pnl: number | null;
  funds: number | null;
  equity: number | null;
  available: number | null;
  margin: number | null;
};

/** A deal confirmation ("confirm"), position change ("position") or order change ("order"). */
export type TradeEvent = {
  kind: "confirm" | "position" | "order";
  status: string;
  dealStatus: string;
  reason: string;
  epic: string;
  dealId: string;
  side: Side | null;
  size: number | null;
  level: number | null;
};

export const onAccountLive = (cb: (a: AccountLive) => void): Promise<UnlistenFn> =>
  listen<AccountLive>("account:balance", (e) => cb(e.payload));
export const onAccountTrade = (cb: (t: TradeEvent) => void): Promise<UnlistenFn> =>
  listen<TradeEvent>("account:trade", (e) => cb(e.payload));

/** Short notification text for a trade event, or null if it isn't worth showing. */
export function tradeEventText(t: TradeEvent, name: (epic: string) => string): string | null {
  const market = name(t.epic);
  const side = t.side === "buy" ? "Buy" : t.side === "sell" ? "Sell" : "";
  const at = t.level != null ? ` at ${formatPrice(t.level)}` : "";
  const what = [side, t.size ?? ""].filter(Boolean).join(" ");
  if (t.kind === "confirm") {
    // Accepted deals show up as position/order events; only rejections need a separate note.
    return t.dealStatus === "REJECTED" ? `${market}: rejected (${t.reason.toLowerCase().replace(/_/g, " ")})` : null;
  }
  const noun = t.kind === "position" ? "position" : "order";
  switch (t.status) {
    case "OPEN":
      return `${market} ${noun} ${t.kind === "position" ? "opened" : "placed"}: ${what}${at}`;
    case "UPDATED":
      return `${market} ${noun} updated`;
    case "DELETED":
      return t.kind === "position" ? `${market} position closed${at}` : `${market} order removed (filled or cancelled)`;
    default:
      return null;
  }
}
