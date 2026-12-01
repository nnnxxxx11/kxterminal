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

/** Round down to 2 decimals (IG accepts 0.01 steps); never below the minimum size. */
export function roundSize(size: number, info: Pick<DealingInfo, "minSize">): number {
  const s = Math.floor(size * 100 + 1e-9) / 100;
  return Math.max(info.minSize, s);
}

/** Contracts so that hitting the stop loses `riskAmount` (account currency). */
export function sizeForRisk(riskAmount: number, entry: number, stop: number, info: DealingInfo): number {
  const perContract = moneyPerContract(entry - stop, info);
  if (!(perContract > 0) || !(riskAmount > 0)) return info.minSize;
  return roundSize(riskAmount / perContract, info);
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
  entry: number;
  stop: number | null;
  takeProfit: number | null;
  size: number;
  info: DealingInfo;
}): string[] {
  const errors: string[] = [];
  const dir = o.side === "buy" ? 1 : -1;
  if (!(o.size >= o.info.minSize)) errors.push(`Minimum size is ${o.info.minSize}`);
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
