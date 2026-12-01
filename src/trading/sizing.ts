// Order sizing math for the order ticket. Pure functions, unit-tested.
import type { DealingInfo, OrderType, Side } from "../lib/market";

/** Distance between two prices in pips. */
export function pipsBetween(a: number, b: number, info: Pick<DealingInfo, "pipSize">): number {
  return Math.abs(a - b) / info.pipSize;
}

/** Money (account currency) made or lost per contract over a price distance. */
export function moneyPerContract(distance: number, info: DealingInfo): number {
  return (Math.abs(distance) / info.pipSize) * info.pipValue * info.toAccountRate;
}

/** Round down to the broker's size step (IG 0.01; Capital.com e.g. 100 units); never below the minimum. */
export function roundSize(size: number, info: Pick<DealingInfo, "minSize"> & { sizeStep?: number }): number {
  const step = info.sizeStep && info.sizeStep > 0 ? info.sizeStep : 0.01;
  const decimals = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  const s = Number((Math.floor(size / step + 1e-9) * step).toFixed(decimals));
  return Math.max(info.minSize, s);
}

/** Contracts so that hitting the stop loses `riskAmount` (account currency). */
export function sizeForRisk(riskAmount: number, entry: number, stop: number, info: DealingInfo): number {
  const perContract = moneyPerContract(entry - stop, info);
  if (!(perContract > 0) || !(riskAmount > 0)) return info.minSize;
  return roundSize(riskAmount / perContract, info);
}

/**
 * Estimated margin (account currency) for `size` contracts at `price`.
 * Position value per contract = pip value / pip size × price (EUR/USD: 100,000 × 1.09;
 * gold: 100 oz × 3,663; US crude $10 contract: 1,000 barrels × 83). Null if IG gave no margin %.
 */
export function marginFor(size: number, price: number, info: DealingInfo): number | null {
  if (info.marginPct == null) return null;
  return size * (info.pipValue / info.pipSize) * price * (info.marginPct / 100) * info.toAccountRate;
}

/** Largest size the available funds can margin (keeping 2% headroom), rounded down to the size step. */
export function maxAffordableSize(price: number, info: DealingInfo): number | null {
  const perContract = marginFor(1, price, info);
  if (perContract == null || !(perContract > 0)) return null;
  const step = info.sizeStep > 0 ? info.sizeStep : 0.01;
  const decimals = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  return Number((Math.floor((info.available * 0.98) / perContract / step) * step).toFixed(decimals));
}

/**
 * Order type for a drawn entry, like TradingView: entering at a better price than now
 * is a Limit order, at a worse price a Stop order, at (almost) the current price Market.
 */
export function orderTypeFor(side: Side, entry: number, current: number, tolerance: number): OrderType {
  if (Math.abs(entry - current) <= tolerance) return "market";
  const better = side === "buy" ? entry < current : entry > current;
  return better ? "limit" : "stop";
}

/** Problems that would make IG reject the order, in plain words. Empty = OK. */
export function validateOrder(o: {
  side: Side;
  type: OrderType;
  entry: number;
  /** Current price, to catch pending orders placed right at the market. */
  current: number | null;
  stop: number | null;
  takeProfit: number | null;
  size: number;
  info: DealingInfo;
}): string[] {
  const errors: string[] = [];
  const dir = o.side === "buy" ? 1 : -1;
  if (!(o.size >= o.info.minSize)) errors.push(`Minimum size is ${o.info.minSize}`);
  const margin = marginFor(o.size, o.entry, o.info);
  if (margin != null && margin > o.info.available) {
    errors.push(
      `Needs about ${Math.round(margin).toLocaleString("en-US")} ${o.info.accountCurrency} margin, ` +
        `${Math.round(o.info.available).toLocaleString("en-US")} available. Lower the size or widen the stop.`,
    );
  }
  if (o.type !== "market" && o.current != null) {
    const gap = Math.abs(o.entry - o.current) / o.info.pipSize;
    const minGap = Math.max(o.info.minStopPips, 1);
    if (gap < minGap) errors.push(`Entry is only ${gap.toFixed(1)} pips from the price. Use Market, or move the entry further away.`);
    else if (o.type === "limit" && (o.entry - o.current) * dir > 0)
      errors.push(`A ${o.side} limit must be ${o.side === "buy" ? "below" : "above"} the current price (use Stop)`);
    else if (o.type === "stop" && (o.entry - o.current) * dir < 0)
      errors.push(`A ${o.side} stop must be ${o.side === "buy" ? "above" : "below"} the current price (use Limit)`);
  }
  if (o.stop != null) {
    if ((o.stop - o.entry) * dir >= 0) errors.push(`Stop loss must be ${o.side === "buy" ? "below" : "above"} the entry`);
    else if (pipsBetween(o.entry, o.stop, o.info) < o.info.minStopPips)
      errors.push(`Stop loss must be at least ${o.info.minStopPips} pips away`);
  }
  if (o.takeProfit != null) {
    if ((o.takeProfit - o.entry) * dir <= 0)
      errors.push(`Take profit must be ${o.side === "buy" ? "above" : "below"} the entry`);
    else if (pipsBetween(o.entry, o.takeProfit, o.info) < o.info.minStopPips)
      errors.push(`Take profit must be at least ${o.info.minStopPips} pips away`);
  }
  return errors;
}
