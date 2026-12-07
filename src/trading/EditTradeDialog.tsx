import { X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { amendOrder, amendPosition, formatPrice, type Broker, type DealResult, type OpenPosition, type PendingOrder } from "../lib/market";

export type EditTarget = { kind: "position"; item: OpenPosition } | { kind: "order"; item: PendingOrder };

type Levels = { level: number; stop: number | null; limit: number | null };

/**
 * Why the broker would refuse these levels, or an empty list.
 * Positions: stop on the losing side of the current price, target on the winning side.
 * Orders: limit orders wait below (buy) / above (sell) the price, stop orders the other way;
 * stop and target sit on the correct side of the order level.
 */
export function editProblems(t: EditTarget, v: Levels, current: number | null): string[] {
  const out: string[] = [];
  const buy = t.item.side === "buy";
  const dir = buy ? 1 : -1;
  if (t.kind === "order") {
    if (!(v.level > 0)) out.push("Enter an order level");
    else if (current != null) {
      const limit = t.item.orderType === "limit";
      const wrong = limit ? (v.level - current) * dir >= 0 : (v.level - current) * dir <= 0;
      if (wrong) out.push(`A ${buy ? "buy" : "sell"} ${limit ? "limit" : "stop"} order must be ${(limit ? buy : !buy) ? "below" : "above"} the current price (${formatPrice(current)})`);
    }
  }
  const pivot = t.kind === "position" ? (current ?? t.item.level) : v.level;
  const what = t.kind === "position" ? "the current price" : "the order level";
  if (v.stop != null && (v.stop - pivot) * dir >= 0) out.push(`Stop loss must be ${buy ? "below" : "above"} ${what}`);
  if (v.limit != null && (v.limit - pivot) * dir <= 0) out.push(`Take profit must be ${buy ? "above" : "below"} ${what}`);
  return out;
}

/** "" → null (no stop / target); otherwise a number, or NaN when it isn't one. */
const parse = (s: string): number | null => (s.trim() === "" ? null : Number(s.replace(",", ".")));
const text = (n: number | null) => (n == null ? "" : String(n));

/** Change a pending order's level, stop and target, or an open position's stop and target. */
export function EditTradeDialog({ target, broker, current, onClose, onDone }: {
  target: EditTarget;
  broker: Broker;
  current: number | null;
  onClose: () => void;
  onDone: (what: string, r: DealResult) => void;
}) {
  const t = target;
  const [level, setLevel] = useState(text(t.item.level));
  const [stop, setStop] = useState(text(t.item.stop));
  const [limit, setLimit] = useState(text(t.item.limit));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !sending && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, sending]);

  const v: Levels = { level: t.kind === "order" ? Number(level.replace(",", ".")) : t.item.level, stop: parse(stop), limit: parse(limit) };
  const bad = [v.level, v.stop, v.limit].some((n) => n != null && !Number.isFinite(n));
  const problems = bad ? ["Prices must be numbers"] : editProblems(t, v, current);
  const unchanged = v.level === t.item.level && v.stop === t.item.stop && v.limit === t.item.limit;
  const side = t.item.side === "buy" ? "Buy" : "Sell";
  const title = t.kind === "order"
    ? `${side} ${t.item.orderType === "stop" ? "stop" : "limit"} ${t.item.size} ${t.item.name}`
    : `${side} ${t.item.size} ${t.item.name}`;

  const save = async () => {
    setSending(true);
    setError(null);
    try {
      const r = t.kind === "position"
        ? await amendPosition(broker, t.item.dealId, t.item.epic, v.stop, v.limit)
        : await amendOrder(broker, {
          dealId: t.item.dealId,
          epic: t.item.epic,
          side: t.item.side,
          orderType: t.item.orderType === "stop" ? "stop" : "limit",
          level: v.level,
          stop: v.stop,
          limit: v.limit,
        });
      if (r.status === "ACCEPTED") {
        onDone(`Changed ${title}`, r);
        onClose();
      } else setError(`Rejected: ${r.reason.toLowerCase().replace(/_/g, " ")}`);
    } catch (e) {
      setError(String(e));
    } finally {
      setSending(false);
    }
  };

  const field = (label: string, value: string, set: (s: string) => void, was: number | null, clearable: boolean) => (
    <label className="tk-group">
      <span className="tk-label">{label}<span className="tk-hint">{was != null ? `now ${formatPrice(was)}` : "none"}</span></span>
      <span className="tk-input">
        <input className="mono" value={value} inputMode="decimal" placeholder={clearable ? "None" : ""} onChange={(e) => set(e.target.value)} />
        {clearable && value !== "" && <button type="button" className="tk-clear" aria-label={`Remove ${label.toLowerCase()}`} onClick={() => set("")}><X aria-hidden /></button>}
      </span>
    </label>
  );

  return (
    <div className="ticket-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !sending && onClose()}>
      <div className="ticket ticket-confirm" role="dialog" aria-label={`Edit ${t.kind}`}>
        <header className="ticket-head">
          <span className="ticket-title">Edit {t.kind}</span>
          <span className="ticket-sub">{title} · {current != null ? formatPrice(current) : "-"}</span>
          <button className="ticket-close" onClick={onClose} aria-label="Close" disabled={sending}><X aria-hidden /></button>
        </header>
        <div className="ticket-review">
          {t.kind === "order" && field("Order level", level, setLevel, t.item.level, false)}
          <div className="tk-pair">
            {field("Stop loss", stop, setStop, t.item.stop, true)}
            {field("Take profit", limit, setLimit, t.item.limit, true)}
          </div>
          {problems.map((p) => <div key={p} className="ticket-error">{p}</div>)}
          {error && <div className="ticket-error">{error}</div>}
        </div>
        <footer className="ticket-foot">
          <button className="tk-btn ghost" disabled={sending} onClick={onClose}>Cancel <kbd>Esc</kbd></button>
          <button className="tk-btn pri" disabled={sending || unchanged || problems.length > 0} onClick={save}>
            {sending ? "Sending…" : "Save changes"}
          </button>
        </footer>
      </div>
    </div>
  );
}
