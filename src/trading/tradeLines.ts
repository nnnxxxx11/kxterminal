// Turn IG positions and pending orders into chart lines, and validate dragging them.
import type { TradeLine } from "../chart/engine";
import { OpenPosition, PendingOrder, positionPnl } from "../lib/market";

export type LineRef =
  | { kind: "position"; dealId: string; role: "entry" | "stop" | "target" }
  | { kind: "order"; dealId: string; role: "entry" | "stop" | "target" };

export const lineId = (r: LineRef) => `${r.kind}:${r.dealId}:${r.role}`;

export function parseLineId(id: string): LineRef | null {
  const [kind, dealId, role] = id.split(":");
  if ((kind !== "position" && kind !== "order") || !dealId) return null;
  if (role !== "entry" && role !== "stop" && role !== "target") return null;
  return { kind, dealId, role };
}

const money = (v: number, ccy: string) =>
  `${v >= 0 ? "+" : "−"}${ccy}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Lines for one market. `liveMid` moves position P&L between account refreshes. */
export function buildTradeLines(
  positions: OpenPosition[],
  orders: PendingOrder[],
  liveMid: number | null,
  ccy: string,
): TradeLine[] {
  const lines: TradeLine[] = [];
  for (const p of positions) {
    const dir = p.side === "buy" ? 1 : -1;
    const pnl = positionPnl(p, liveMid);
    const side = p.side === "buy" ? "Long" : "Short";
    lines.push({
      id: lineId({ kind: "position", dealId: p.dealId, role: "entry" }),
      role: "entry",
      price: p.level,
      text: `${side} ${p.size} · ${money(pnl, ccy)}`,
      tone: pnl >= 0 ? "up" : "down",
      draggable: false,
    });
    if (p.stop != null) {
      lines.push({
        id: lineId({ kind: "position", dealId: p.dealId, role: "stop" }),
        role: "stop",
        price: p.stop,
        text: `SL · ${money((p.stop - p.level) * dir * p.valuePerUnit, ccy)}`,
        tone: "down",
        draggable: true,
      });
    }
    if (p.limit != null) {
      lines.push({
        id: lineId({ kind: "position", dealId: p.dealId, role: "target" }),
        role: "target",
        price: p.limit,
        text: `TP · ${money((p.limit - p.level) * dir * p.valuePerUnit, ccy)}`,
        tone: "up",
        draggable: true,
      });
    }
  }
  for (const o of orders) {
    const side = o.side === "buy" ? "Buy" : "Sell";
    const type = o.orderType === "limit" ? "limit" : o.orderType === "stop" ? "stop" : o.orderType.toLowerCase();
    lines.push({
      id: lineId({ kind: "order", dealId: o.dealId, role: "entry" }),
      role: "entry",
      price: o.level,
      text: `${side} ${type} ${o.size}`,
      tone: "neutral",
      draggable: true,
    });
    if (o.stop != null)
      lines.push({ id: lineId({ kind: "order", dealId: o.dealId, role: "stop" }), role: "stop", price: o.stop, text: "SL", tone: "down", draggable: true });
    if (o.limit != null)
      lines.push({ id: lineId({ kind: "order", dealId: o.dealId, role: "target" }), role: "target", price: o.limit, text: "TP", tone: "up", draggable: true });
  }
  return lines;
}

/**
 * Why moving this line to `price` would be rejected, or null if fine.
 * Positions: a stop must stay on the losing side of the current price, a target on the winning side.
 * Orders: stop/target must stay on the correct side of the order level.
 */
export function moveProblem(
  ref: LineRef,
  price: number,
  target: { side: "buy" | "sell"; level: number; current: number | null },
): string | null {
  const dir = target.side === "buy" ? 1 : -1;
  const pivot = ref.kind === "position" ? (target.current ?? target.level) : target.level;
  const what = ref.kind === "position" ? "the current price" : "the order level";
  if (ref.role === "stop" && (price - pivot) * dir >= 0)
    return `Stop must be ${target.side === "buy" ? "below" : "above"} ${what}`;
  if (ref.role === "target" && (price - pivot) * dir <= 0)
    return `Take profit must be ${target.side === "buy" ? "above" : "below"} ${what}`;
  return null;
}
