import { X } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import type { IndicatorConfig } from "../chart/indicators";
import { formatPrice, type Timeframe } from "../lib/market";
import { OPS, indicatorSources, saveAlert, type Alert, type AlertOp, type AlertTarget, type Source } from "./api";

const TIMEFRAMES: Timeframe[] = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "12h", "1d", "1w"];

const pad = (n: number) => String(n).padStart(2, "0");
/** ms → value for <input type="datetime-local"> in local time. */
const toLocalInput = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** A reasonable starting value when an indicator is picked (RSI 70, else its default level). */
const defaultValue = (s: Source): string => {
  if (s.kind !== "indicator") return "";
  if (s.indicator === "rsi") return "70";
  if (s.indicator === "macd") return "0";
  return "";
};

type Option = { key: string; label: string; source: Source };

type Props = {
  alert: Alert;
  /** The chart's indicators, offered as alert sources. */
  indicators?: IndicatorConfig[];
  /** The chart's timeframe (default for indicator alerts). */
  timeframe?: Timeframe;
  onClose: () => void;
  onSaved?: (a: Alert) => void;
};

/** Create or edit an alert: price or indicator, against a value, the price or another indicator. */
export function AlertDialog({ alert: initial, indicators = [], timeframe = "1h", onClose, onSaved }: Props) {
  const [a, setA] = useState<Alert>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const editing = !!initial.id;
  const fromDrawing = !!initial.drawingId;
  const t0 = initial.target;
  // Price / indicator conditions use the left/right pickers; drawing alerts keep their shape.
  const picker = t0.kind === "level" || t0.kind === "indicator" || t0.kind === "dol";
  // Draw on Liquidity indicators on the chart (and an edited DOL alert's own settings).
  const dols = useMemo(() => {
    const list = indicators.filter((c) => c.type === "dol").map((c, i, all) => ({ key: `dol:${c.id}`, label: `Draw on Liquidity${all.length > 1 ? ` ${i + 1}` : ""} (events)`, params: { ...c.params } }));
    if (t0.kind === "dol") list.unshift({ key: "saved-dol", label: "Draw on Liquidity (events)", params: t0.params });
    return list;
  }, [indicators, t0]);

  // Options: price, the chart's indicator outputs, and an edited alert's own sources.
  const options = useMemo<Option[]>(() => {
    const list: Option[] = [{ key: "price", label: "Price", source: { kind: "price" } }, ...indicatorSources(indicators)];
    if (t0.kind === "indicator") {
      for (const [k, s] of [["saved-left", t0.left], ["saved-right", t0.right]] as const) {
        if (s.kind === "indicator" && !list.some((o) => o.source.kind === "indicator" && o.label === s.name)) {
          list.push({ key: k, label: s.name, source: s });
        }
      }
    }
    return list;
  }, [indicators, t0]);
  const keyOf = (s: Source) =>
    s.kind === "price" ? "price" : s.kind === "value" ? "value" : (options.find((o) => o.source.kind === "indicator" && o.label === s.name)?.key ?? "price");

  const [left, setLeft] = useState(() => (t0.kind === "indicator" ? keyOf(t0.left) : t0.kind === "dol" ? "saved-dol" : "price"));
  const [events, setEvents] = useState(() =>
    t0.kind === "dol" ? { onTarget: t0.onTarget, onSweep: t0.onSweep, onIfvg: t0.onIfvg } : { onTarget: true, onSweep: true, onIfvg: false });
  const isDol = dols.some((d) => d.key === left);
  const [right, setRight] = useState(() => (t0.kind === "indicator" ? keyOf(t0.right) : "value"));
  const [valueText, setValueText] = useState(() => {
    if (t0.kind === "level") return Number.isFinite(t0.price) ? String(t0.price) : "";
    if (t0.kind === "indicator" && t0.right.kind === "value") return String(t0.right.value);
    return "";
  });
  const [tf, setTf] = useState<Timeframe>(t0.kind === "indicator" || t0.kind === "dol" ? t0.timeframe : timeframe);
  const [barClose, setBarClose] = useState(t0.kind === "indicator" ? t0.barClose : true);
  const [range, setRange] = useState(() =>
    t0.kind === "range" ? { low: String(t0.low), high: String(t0.high) } : { low: "", high: "" },
  );
  const isIndicator = picker && !isDol && !(left === "price" && right === "value");
  const ops = OPS[isDol ? "dol" : picker ? (isIndicator ? "indicator" : "level") : t0.kind];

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

  const source = (key: string): Source => options.find((o) => o.key === key)?.source ?? { kind: "price" };

  const submit = async () => {
    let target: AlertTarget = a.target;
    if (isDol) {
      if (!events.onTarget && !events.onSweep && !events.onIfvg) return setError("Pick at least one event.");
      target = { kind: "dol", timeframe: tf, params: dols.find((d) => d.key === left)!.params, ...events };
    } else if (picker) {
      const value = Number(valueText);
      const needsValue = right === "value";
      if (needsValue && (!valueText.trim() || !Number.isFinite(value))) return setError("Enter a valid value.");
      if (left === right && right !== "value") return setError("Pick two different things to compare.");
      target = isIndicator
        ? { kind: "indicator", timeframe: tf, left: source(left), right: needsValue ? { kind: "value", value } : source(right), barClose }
        : { kind: "level", price: value };
    } else if (target.kind === "range" && !fromDrawing) {
      const low = Number(range.low), high = Number(range.high);
      if (!Number.isFinite(low) || !Number.isFinite(high) || !range.low.trim() || !range.high.trim()) return setError("Enter both prices.");
      target = { kind: "range", low: Math.min(low, high), high: Math.max(low, high) };
    }
    if (a.expiresAt != null && a.expiresAt <= Date.now()) return setError("The expiry is in the past.");
    const op = OPS[target.kind].some((o) => o.op === a.op) ? a.op : OPS[target.kind][0].op;
    setBusy(true);
    try {
      // Saving re-arms the alert.
      const saved = await saveAlert({ ...a, op, target, active: true, expired: false });
      onSaved?.(saved);
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings alert-dialog" role="dialog" aria-label={editing ? "Edit alert" : "Create alert"}>
        <header className="settings-head">
          <span className="settings-title">{editing ? "Edit alert" : "Create alert"} · {a.label}</span>
          <button className="ticket-close" onClick={onClose} aria-label="Close"><X aria-hidden /></button>
        </header>
        <form
          className="alert-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {picker ? (
            <>
              <label className="alert-field">
                <span>Alert on</span>
                <select aria-label="Alert on" value={left} onChange={(e) => {
                  const k = e.target.value;
                  setLeft(k);
                  if (k.startsWith("dol:") || k === "saved-dol") setA((x) => ({ ...x, trigger: "everyTime" }));
                  if (k === right) setRight("value");
                  if (k !== "price" && right === "value" && left === "price") setValueText(defaultValue(source(k)));
                }}>
                  {options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  {dols.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                </select>
              </label>
              {isDol ? (
                <>
                  <div className="alert-field">
                    <span>Events</span>
                    <span className="alert-condition alert-events">
                      {([["onTarget", "New target"], ["onSweep", "Target reached"], ["onIfvg", "New inversion FVG"]] as const).map(([k, label]) => (
                        <label key={k} className="check">
                          <input type="checkbox" checked={events[k]} onChange={(e) => setEvents({ ...events, [k]: e.target.checked })} />
                          <span>{label}</span>
                        </label>
                      ))}
                    </span>
                  </div>
                  <div className="alert-field">
                    <span>Timeframe</span>
                    <span className="alert-condition">
                      <select aria-label="Timeframe" value={tf} onChange={(e) => setTf(e.target.value as Timeframe)}>
                        {TIMEFRAMES.map((x) => <option key={x} value={x}>{x}</option>)}
                      </select>
                      <span className="alert-note">Uses the indicator's settings; checked when a bar closes</span>
                    </span>
                  </div>
                </>
              ) : (<>
              <label className="alert-field">
                <span>Condition</span>
                <select aria-label="Condition" value={a.op} onChange={(e) => setA({ ...a, op: e.target.value as AlertOp })}>
                  {ops.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
                </select>
              </label>
              <div className="alert-field">
                <span>Than / with</span>
                <span className="alert-condition">
                  <select aria-label="Compare with" value={right} onChange={(e) => setRight(e.target.value)}>
                    <option value="value">Value</option>
                    {options.filter((o) => o.key !== left).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                  {right === "value" && (
                    <input aria-label="Alert value" inputMode="decimal" autoFocus value={valueText}
                      onChange={(e) => setValueText(e.target.value.replace(",", "."))} />
                  )}
                </span>
              </div>
              {isIndicator && (
                <div className="alert-field">
                  <span>Timeframe</span>
                  <span className="alert-condition">
                    <select aria-label="Timeframe" value={tf} onChange={(e) => setTf(e.target.value as Timeframe)}>
                      {TIMEFRAMES.map((x) => <option key={x} value={x}>{x}</option>)}
                    </select>
                    <label className="check">
                      <input type="checkbox" checked={barClose} onChange={(e) => setBarClose(e.target.checked)} />
                      <span>Only on bar close</span>
                    </label>
                  </span>
                </div>
              )}
              </>)}
              {!indicators.length && (
                <p className="alert-note alert-hint">Add indicators to the chart (Indicators button) to alert on RSI, MACD, moving averages and more.</p>
              )}
            </>
          ) : (
            <>
              <label className="alert-field">
                <span>Condition</span>
                <span className="alert-condition">
                  <b>Price</b>
                  <select aria-label="Condition" value={a.op} onChange={(e) => setA({ ...a, op: e.target.value as AlertOp })}>
                    {ops.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
                  </select>
                </span>
              </label>
              {t0.kind === "line" && (
                <div className="alert-field">
                  <span>Value</span>
                  <span className="alert-note">Trend line{t0.extendRight ? " (extended right)" : ""}, follows the drawing when you move it</span>
                </div>
              )}
              {t0.kind === "range" && (
                fromDrawing ? (
                  <div className="alert-field">
                    <span>Value</span>
                    <span className="alert-note">Zone {formatPrice(t0.low)} - {formatPrice(t0.high)}, follows the drawing</span>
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
            </>
          )}

          <div className="alert-field">
            <span>Trigger</span>
            <span className="seg mini">
              <button type="button" className={a.trigger === "once" ? "on" : ""} onClick={() => setA({ ...a, trigger: "once" })}>Only once</button>
              <button type="button" className={a.trigger === "everyTime" ? "on" : ""} onClick={() => setA({ ...a, trigger: "everyTime" })}>
                {isDol ? "Every event" : isIndicator ? (barClose ? "Every bar close" : "Once per bar") : "Every time (max 1/min)"}
              </button>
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
            <textarea rows={2} value={a.message} placeholder="Optional. Empty: e.g. “BTCUSDT RSI 14 crossed up 70 (1h)”"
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
