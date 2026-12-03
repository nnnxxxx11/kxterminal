import { useEffect, useState } from "react";
import { formatPrice } from "../lib/market";
import { OPS, saveAlert, type Alert, type AlertOp } from "./api";

const pad = (n: number) => String(n).padStart(2, "0");
/** ms → value for <input type="datetime-local"> in local time. */
const toLocalInput = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Create or edit an alert (TradingView-like: condition, value, trigger, expiry, message). */
export function AlertDialog({ alert: initial, onClose, onSaved }: { alert: Alert; onClose: () => void; onSaved?: (a: Alert) => void }) {
  const [a, setA] = useState<Alert>(initial);
  const [priceText, setPriceText] = useState(() =>
    initial.target.kind === "level" && Number.isFinite(initial.target.price) ? String(initial.target.price) : "",
  );
  const [range, setRange] = useState(() =>
    initial.target.kind === "range" ? { low: String(initial.target.low), high: String(initial.target.high) } : { low: "", high: "" },
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const editing = !!initial.id;
  const fromDrawing = !!initial.drawingId;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const submit = async () => {
    let target = a.target;
    if (target.kind === "level") {
      const price = Number(priceText);
      if (!priceText.trim() || !Number.isFinite(price)) return setError("Enter a valid price.");
      target = { kind: "level", price };
    } else if (target.kind === "range" && !fromDrawing) {
      const low = Number(range.low), high = Number(range.high);
      if (!Number.isFinite(low) || !Number.isFinite(high) || !range.low.trim() || !range.high.trim()) return setError("Enter both prices.");
      target = { kind: "range", low: Math.min(low, high), high: Math.max(low, high) };
    }
    if (a.expiresAt != null && a.expiresAt <= Date.now()) return setError("The expiry is in the past.");
    setBusy(true);
    try {
      // Saving re-arms the alert.
      const saved = await saveAlert({ ...a, target, active: true, expired: false });
      onSaved?.(saved);
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  const ops = OPS[a.target.kind];
  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings alert-dialog" role="dialog" aria-label={editing ? "Edit alert" : "Create alert"}>
        <header className="settings-head">
          <span className="settings-title">{editing ? "Edit alert" : "Create alert"} · {a.label}</span>
          <button className="ticket-close" onClick={onClose} aria-label="Close">×</button>
        </header>
        <form
          className="alert-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label className="alert-field">
            <span>Condition</span>
            <span className="alert-condition">
              <b>Price</b>
              <select aria-label="Condition" value={a.op} onChange={(e) => setA({ ...a, op: e.target.value as AlertOp })}>
                {ops.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
              </select>
            </span>
          </label>

          {a.target.kind === "level" && (
            <label className="alert-field">
              <span>Value</span>
              <input aria-label="Alert price" inputMode="decimal" autoFocus value={priceText}
                onChange={(e) => setPriceText(e.target.value.replace(",", "."))} />
            </label>
          )}
          {a.target.kind === "line" && (
            <div className="alert-field">
              <span>Value</span>
              <span className="alert-note">Trend line{a.target.extendRight ? " (extended right)" : ""}, follows the drawing when you move it</span>
            </div>
          )}
          {a.target.kind === "range" && (
            fromDrawing ? (
              <div className="alert-field">
                <span>Value</span>
                <span className="alert-note">Zone {formatPrice(a.target.low)} – {formatPrice(a.target.high)}, follows the drawing</span>
              </div>
            ) : (
              <div className="alert-field">
                <span>Zone</span>
                <span className="alert-condition">
                  <input aria-label="Zone low" inputMode="decimal" value={range.low} onChange={(e) => setRange({ ...range, low: e.target.value })} />
                  <input aria-label="Zone high" inputMode="decimal" value={range.high} onChange={(e) => setRange({ ...range, high: e.target.value })} />
                </span>
              </div>
            )
          )}

          <div className="alert-field">
            <span>Trigger</span>
            <span className="seg mini">
              <button type="button" className={a.trigger === "once" ? "on" : ""} onClick={() => setA({ ...a, trigger: "once" })}>Only once</button>
              <button type="button" className={a.trigger === "everyTime" ? "on" : ""} onClick={() => setA({ ...a, trigger: "everyTime" })}>Every time (max 1/min)</button>
            </span>
          </div>

          <div className="alert-field">
            <span>Expiry</span>
            <span className="alert-condition">
              <label className="check">
                <input type="checkbox" checked={a.expiresAt == null}
                  onChange={(e) => setA({ ...a, expiresAt: e.target.checked ? null : Date.now() + 30 * 86_400_000 })} />
                <span>Never</span>
              </label>
              {a.expiresAt != null && (
                <input type="datetime-local" aria-label="Expires at" value={toLocalInput(a.expiresAt)}
                  onChange={(e) => {
                    const t = new Date(e.target.value).getTime();
                    if (Number.isFinite(t)) setA({ ...a, expiresAt: t });
                  }} />
              )}
            </span>
          </div>

          <label className="alert-field alert-message">
            <span>Message</span>
            <textarea rows={2} value={a.message} placeholder="Optional. Empty: e.g. “BTCUSDT crossed 61,000.00 (at 61,004.10)”"
              onChange={(e) => setA({ ...a, message: e.target.value })} />
          </label>

          {error && <p className="alert-error" role="alert">{error}</p>}
          <footer className="alert-actions">
            <button type="button" className="row-action" onClick={onClose}>Cancel</button>
            <button type="submit" className="position-order" disabled={busy}>{editing ? "Save" : "Create"}</button>
          </footer>
        </form>
      </div>
    </div>
  );
}
