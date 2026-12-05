import { Minus, Plus, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { BROKER_NAMES, formatPrice, type Broker } from "../lib/market";

export type SheetOrder = { side: "buy" | "sell"; size: number; stop: number | null; target: number | null };

type Props = {
  label: string;
  /** Live price (or the replay price). */
  price: number;
  side: "buy" | "sell";
  /** Paper size to start from. */
  size: number;
  /** The market's broker, if it can be traded there. */
  broker: Broker | null;
  /** Start on paper (paper mode on, or replaying). */
  paperFirst: boolean;
  replaying: boolean;
  /** Paper: fills at once. Returns an error text, or null. */
  onPaper: (o: SheetOrder) => string | null;
  /** Broker: opens the order ticket to confirm there (nothing is sent from the sheet). */
  onBroker: (o: SheetOrder) => void;
  onClose: () => void;
};

const num = (s: string) => {
  const v = Number(s.replace(",", "."));
  return s.trim() === "" || !Number.isFinite(v) || v <= 0 ? null : v;
};
/** Size steps: one digit of the current size (0.1 → 0.1, 3 → 1, 250 → 100). */
const stepOf = (v: number) => 10 ** Math.floor(Math.log10(Math.max(v, 1e-8)));
const round = (v: number) => Number(v.toPrecision(10));

/** Phone order sheet: slides up from the bottom; big targets, one hand. */
export function TradeSheet({ label, price, side: initialSide, size: initialSize, broker, paperFirst, replaying, onPaper, onBroker, onClose }: Props) {
  const [side, setSide] = useState(initialSide);
  const [size, setSize] = useState(String(initialSize));
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [dest, setDest] = useState<"paper" | "broker">(replaying || paperFirst || !broker ? "paper" : "broker");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const n = num(size);
  const long = side === "buy";
  const sl = num(stop), tp = num(target);
  const problem =
    n == null ? "Enter a size"
      : stop.trim() && sl == null ? "Stop loss is not a price"
        : target.trim() && tp == null ? "Take profit is not a price"
          : sl != null && (long ? sl >= price : sl <= price) ? `Stop loss must be ${long ? "below" : "above"} ${formatPrice(price)}`
            : tp != null && (long ? tp <= price : tp >= price) ? `Take profit must be ${long ? "above" : "below"} ${formatPrice(price)}`
              : null;
  const step = (dir: 1 | -1) => {
    const v = n ?? initialSize;
    const s = stepOf(dir < 0 && v === stepOf(v) ? v / 10 : v);
    setSize(String(round(Math.max(s, v + dir * s))));
  };
  const submit = () => {
    if (problem || n == null) return;
    const order = { side, size: n, stop: sl, target: tp };
    if (dest === "broker") {
      onBroker(order);
      onClose();
      return;
    }
    const err = onPaper(order);
    if (err) setError(err);
    else onClose();
  };

  return (
    <div className="sheet-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-label={`Order ${label}`}>
        <div className="sheet-grip" aria-hidden />
        <header className="sheet-head">
          <div>
            <b>{label}</b>
            <span className="muted">{formatPrice(price)}{replaying ? " · replay" : ""}</span>
          </div>
          <button className="mini-button" aria-label="Close" onClick={onClose}><X aria-hidden /></button>
        </header>

        <div className="sheet-sides" role="group" aria-label="Side">
          <button className={side === "sell" ? "sell on" : "sell"} onClick={() => setSide("sell")}>Sell</button>
          <button className={side === "buy" ? "buy on" : "buy"} onClick={() => setSide("buy")}>Buy</button>
        </div>

        <label className="sheet-row">
          <span>Size</span>
          <span className="sheet-stepper">
            <button aria-label="Smaller" onClick={() => step(-1)}><Minus aria-hidden /></button>
            <input inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} />
            <button aria-label="Larger" onClick={() => step(1)}><Plus aria-hidden /></button>
          </span>
        </label>
        <label className="sheet-row">
          <span>Stop loss</span>
          <input inputMode="decimal" placeholder="optional" value={stop} onChange={(e) => setStop(e.target.value)} />
        </label>
        <label className="sheet-row">
          <span>Take profit</span>
          <input inputMode="decimal" placeholder="optional" value={target} onChange={(e) => setTarget(e.target.value)} />
        </label>

        {broker && !replaying && (
          <div className="sheet-dest" role="group" aria-label="Account">
            <button className={dest === "paper" ? "on" : ""} onClick={() => setDest("paper")}>Paper</button>
            <button className={dest === "broker" ? "on" : ""} onClick={() => setDest("broker")}>{BROKER_NAMES[broker]}</button>
          </div>
        )}

        {(problem || error) && <div className="sheet-error">{error ?? problem}</div>}
        <button className={long ? "sheet-go buy" : "sheet-go sell"} disabled={!!problem} onClick={submit}>
          {dest === "broker" ? `Review ${long ? "buy" : "sell"} order` : `${long ? "Buy" : "Sell"} ${n ?? ""} on paper`}
        </button>
        <div className="muted sheet-note">
          {dest === "broker"
            ? `Opens the ${broker ? BROKER_NAMES[broker] : ""} order ticket. Nothing is sent until you confirm there.`
            : "Simulated, filled at the chart price. No money involved."}
        </div>
      </div>
    </div>
  );
}
