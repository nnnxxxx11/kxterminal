// Backtest a formula strategy on one candle series.
// Signals are read on a closed bar and filled at the next bar's open (no look-ahead).
// Stop loss / take profit are checked inside each bar from its high / low; if both are inside
// one bar the stop counts first, so results are never flattering.

import type { Candle } from "../lib/market";

export type BacktestOptions = {
  side: "long" | "short";
  /** Exit on this condition (1 / 0 per bar), if given. */
  exit?: (number | null)[] | null;
  /** Percent from entry; null = none. */
  stopPct?: number | null;
  targetPct?: number | null;
  /** Percent per side, e.g. 0.05 for 0.05%. */
  feePct?: number;
};

export type BacktestTrade = { entryIndex: number; exitIndex: number; entry: number; exit: number; pct: number; reason: "exit" | "stop" | "target" | "end" };

export type BacktestResult = {
  trades: BacktestTrade[];
  wins: number;
  winRate: number;
  /** Compounded return over all trades, in %. */
  netPct: number;
  avgPct: number;
  profitFactor: number | null;
  maxDrawdownPct: number;
  /** Buy and hold over the same bars, in %. */
  holdPct: number;
  /** Equity after each trade (starting at 1). */
  equity: number[];
};

export function backtest(c: Candle[], entry: (number | null)[], o: BacktestOptions): BacktestResult {
  const long = o.side === "long";
  const fee = (o.feePct ?? 0) / 100;
  const trades: BacktestTrade[] = [];
  let open: { i: number; price: number; stop: number | null; target: number | null } | null = null;

  const close = (i: number, price: number, reason: BacktestTrade["reason"]) => {
    const raw = long ? price / open!.price - 1 : open!.price / price - 1;
    trades.push({ entryIndex: open!.i, exitIndex: i, entry: open!.price, exit: price, pct: (raw - 2 * fee) * 100, reason });
    open = null;
  };

  for (let i = 1; i < c.length; i++) {
    const bar = c[i];
    // Fill the previous bar's signals at this bar's open.
    if (open && o.exit?.[i - 1] === 1 && i - 1 >= open.i) close(i, bar.open, "exit");
    if (!open && entry[i - 1] === 1) {
      const p = bar.open;
      open = {
        i,
        price: p,
        stop: o.stopPct ? p * (1 + ((long ? -1 : 1) * o.stopPct) / 100) : null,
        target: o.targetPct ? p * (1 + ((long ? 1 : -1) * o.targetPct) / 100) : null,
      };
    }
    if (open) {
      const { stop, target } = open;
      // A gap through the level fills at the open, else at the level.
      if (stop != null && (long ? bar.low <= stop : bar.high >= stop)) close(i, long ? Math.min(stop, bar.open) : Math.max(stop, bar.open), "stop");
      else if (target != null && (long ? bar.high >= target : bar.low <= target)) close(i, long ? Math.max(target, bar.open) : Math.min(target, bar.open), "target");
    }
  }
  if (open && c.length) close(c.length - 1, c[c.length - 1].close, "end");

  const equity: number[] = [];
  let eq = 1, peak = 1, dd = 0;
  for (const t of trades) {
    eq *= 1 + t.pct / 100;
    equity.push(eq);
    peak = Math.max(peak, eq);
    dd = Math.max(dd, (peak - eq) / peak);
  }
  const wins = trades.filter((t) => t.pct > 0).length;
  const gain = trades.filter((t) => t.pct > 0).reduce((s, t) => s + t.pct, 0);
  const loss = -trades.filter((t) => t.pct < 0).reduce((s, t) => s + t.pct, 0);
  return {
    trades,
    wins,
    winRate: trades.length ? wins / trades.length : 0,
    netPct: (eq - 1) * 100,
    avgPct: trades.length ? trades.reduce((s, t) => s + t.pct, 0) / trades.length : 0,
    profitFactor: loss > 0 ? gain / loss : gain > 0 ? null : 0,
    maxDrawdownPct: dd * 100,
    holdPct: c.length > 1 ? (c[c.length - 1].close / c[0].open - 1) * 100 * (long ? 1 : -1) : 0,
    equity,
  };
}
