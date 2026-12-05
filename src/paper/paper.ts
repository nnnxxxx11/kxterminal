// Paper trading: a local simulated account. No broker, no real money; all data stays on this machine.
// Prices come from the live feed, or from bar replay for markets being replayed.

import { useSyncExternalStore } from "react";

export type Side = "buy" | "sell";
export type PaperPosition = {
  id: string;
  /** instrumentKey of the market. */
  key: string;
  label: string;
  side: Side;
  /** Units of the market (coins, ounces, barrels, base currency). */
  size: number;
  entry: number;
  stop: number | null;
  target: number | null;
  openedAt: number;
  /** Opened during bar replay (history marks it). */
  replay: boolean;
};
export type PaperTrade = PaperPosition & { exit: number; closedAt: number; pnl: number; reason: "manual" | "stop" | "target" };
export type PaperState = {
  startBalance: number;
  balance: number;
  positions: PaperPosition[];
  history: PaperTrade[];
  /** Last size used per market, for the next order. */
  sizes: Record<string, number>;
};
/** A price update: a live tick (high = low = close) or a replayed bar. */
export type PriceBar = { time: number; high: number; low: number; close: number };

const KEY = "kx.paper";
export const DEFAULT_BALANCE = 10_000;
const fresh = (startBalance = DEFAULT_BALANCE): PaperState => ({ startBalance, balance: startBalance, positions: [], history: [], sizes: {} });

/**
 * Profit in the account currency (USD). Quotes are in USD for crypto (USDT), metals, oil and
 * XXX/USD pairs; for USD/XXX pairs the quote-currency profit is converted at the exit price.
 * Other crosses are shown in their quote currency as an approximation.
 */
export function paperPnl(label: string, side: Side, size: number, entry: number, price: number): number {
  const quote = (side === "buy" ? price - entry : entry - price) * size;
  return /^USD\//i.test(label) && price > 0 ? quote / price : quote;
}

const id = () => Math.random().toString(36).slice(2, 10);

export class PaperAccount {
  state: PaperState;
  /** Last known price per market (not saved). */
  prices: Record<string, number> = {};
  /** Time of the last price per market (bar time while replaying). */
  times: Record<string, number> = {};
  /** Markets being replayed: live prices are ignored for them. */
  private replaying = new Set<string>();
  private listeners = new Set<() => void>();

  constructor(private storage: Pick<Storage, "getItem" | "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage) {
    this.state = this.load();
  }

  private load(): PaperState {
    try {
      const r = JSON.parse(this.storage?.getItem(KEY) ?? "null") as Partial<PaperState> | null;
      if (!r || typeof r.balance !== "number") return fresh();
      return { ...fresh(r.startBalance ?? DEFAULT_BALANCE), ...r, positions: r.positions ?? [], history: r.history ?? [], sizes: r.sizes ?? {} };
    } catch {
      return fresh();
    }
  }

  private commit(next: PaperState) {
    this.state = next;
    try {
      this.storage?.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable: kept for this session */
    }
    this.emit();
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getState = () => this.state;

  /** "Now" for a market: the replayed bar's time while replaying, else the clock. */
  timeFor(key: string) {
    return this.replaying.has(key) && this.times[key] ? this.times[key] : Date.now();
  }

  isReplaying(key: string) {
    return this.replaying.has(key);
  }
  setReplay(key: string, on: boolean) {
    if (on) this.replaying.add(key);
    else this.replaying.delete(key);
  }

  /** Feed a price; closes positions whose stop or target was hit. Live prices skip replayed markets. */
  feed(key: string, bar: PriceBar, source: "live" | "replay") {
    if (source === "live" && this.replaying.has(key)) return;
    const changed = this.prices[key] !== bar.close;
    this.prices[key] = bar.close;
    this.times[key] = bar.time;
    let st = this.state;
    for (const p of st.positions) {
      if (p.key !== key) continue;
      const long = p.side === "buy";
      // Both inside one bar: assume the stop came first (the cautious reading).
      const stopHit = p.stop != null && (long ? bar.low <= p.stop : bar.high >= p.stop);
      const targetHit = p.target != null && (long ? bar.high >= p.target : bar.low <= p.target);
      if (stopHit) st = this.closeIn(st, p.id, p.stop!, bar.time, "stop");
      else if (targetHit) st = this.closeIn(st, p.id, p.target!, bar.time, "target");
    }
    if (st !== this.state) this.commit(st);
    // Replay: always tell listeners (the paper tab shows the replay price).
    else if (changed && (source === "replay" || st.positions.some((p) => p.key === key))) this.emit();
  }

  /** Market order at `price`. Returns an error text, or null when it was filled. */
  open(o: { key: string; label: string; side: Side; size: number; price: number; time: number; stop?: number | null; target?: number | null }): string | null {
    if (!(o.size > 0)) return "Size must be above zero";
    if (!(o.price > 0)) return "No price for this market yet";
    const long = o.side === "buy";
    if (o.stop != null && (long ? o.stop >= o.price : o.stop <= o.price)) return `Stop must be ${long ? "below" : "above"} the price`;
    if (o.target != null && (long ? o.target <= o.price : o.target >= o.price)) return `Target must be ${long ? "above" : "below"} the price`;
    this.prices[o.key] = o.price;
    const pos: PaperPosition = {
      id: id(), key: o.key, label: o.label, side: o.side, size: o.size, entry: o.price,
      stop: o.stop ?? null, target: o.target ?? null, openedAt: o.time, replay: this.replaying.has(o.key),
    };
    this.commit({ ...this.state, positions: [...this.state.positions, pos], sizes: { ...this.state.sizes, [o.key]: o.size } });
    return null;
  }

  close(posId: string, time?: number) {
    const p = this.state.positions.find((x) => x.id === posId);
    time ??= p ? this.timeFor(p.key) : Date.now();
    const price = p && this.prices[p.key];
    if (!p || !price) return;
    this.commit(this.closeIn(this.state, posId, price, time, "manual"));
  }

  closeAll(key?: string, time = Date.now()) {
    let st = this.state;
    for (const p of st.positions) if ((!key || p.key === key) && this.prices[p.key]) st = this.closeIn(st, p.id, this.prices[p.key], time, "manual");
    this.commit(st);
  }

  private closeIn(st: PaperState, posId: string, exit: number, time: number, reason: PaperTrade["reason"]): PaperState {
    const p = st.positions.find((x) => x.id === posId);
    if (!p) return st;
    const pnl = paperPnl(p.label, p.side, p.size, p.entry, exit);
    return {
      ...st,
      balance: st.balance + pnl,
      positions: st.positions.filter((x) => x.id !== posId),
      history: [{ ...p, exit, closedAt: time, pnl, reason }, ...st.history].slice(0, 500),
    };
  }

  setLevels(posId: string, stop: number | null, target: number | null) {
    this.commit({ ...this.state, positions: this.state.positions.map((p) => (p.id === posId ? { ...p, stop, target } : p)) });
  }

  reset(startBalance = this.state.startBalance) {
    this.commit(fresh(startBalance));
  }

  /** Open P&L of all positions at the last known prices. */
  openPnl(st = this.state) {
    return st.positions.reduce((s, p) => s + (this.prices[p.key] ? paperPnl(p.label, p.side, p.size, p.entry, this.prices[p.key]) : 0), 0);
  }
}

/** The app's one paper account. */
export const paper = new PaperAccount();

/** Re-renders when the paper account changes (orders, fills, prices of open positions). */
export function usePaper(): PaperState {
  return useSyncExternalStore(paper.subscribe, paper.getState);
}
