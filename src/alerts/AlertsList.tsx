import { X } from "@phosphor-icons/react";
import { useState } from "react";
import { formatPrice } from "../lib/market";
import { clearAlertLog, deleteAlert, dolEvents, opLabel, saveAlert, sourceName, type Alert, type AlertsState } from "./api";

const when = (ms: number | null) => {
  if (ms == null) return "-";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

function value(a: Alert) {
  const t = a.target;
  if (t.kind === "level") return formatPrice(t.price);
  if (t.kind === "range") return `${formatPrice(t.low)} - ${formatPrice(t.high)}`;
  if (t.kind === "indicator") return `${sourceName(t.right)} · ${t.timeframe}${t.barClose ? " close" : ""}`;
  if (t.kind === "dol") return `${dolEvents(t)} · ${t.timeframe}`;
  return a.drawingId ? "Trend line" : "Line";
}

function status(a: Alert) {
  if (a.active) return "Active";
  if (a.expired) return "Expired";
  return a.firedCount ? "Triggered" : "Stopped";
}

type Props = {
  state: AlertsState;
  sound: boolean;
  onSound: (on: boolean) => void;
  onEdit: (a: Alert) => void;
  onNew: () => void;
  onSelectMarket: (a: { exchange: string; symbol: string }) => void;
};

/** Alerts tab of the bottom panel: every alert with its state, plus the log of fired alerts. */
export function AlertsList({ state, sound, onSound, onEdit, onNew, onSelectMarket }: Props) {
  const [view, setView] = useState<"alerts" | "log">("alerts");
  const { alerts, log } = state;
  const sorted = alerts.slice().sort((x, y) => Number(y.active) - Number(x.active) || y.createdAt - x.createdAt);
  return (
    <div className="alerts-list">
      <div className="alerts-bar">
        <span className="seg mini">
          <button className={view === "alerts" ? "on" : ""} onClick={() => setView("alerts")}>Alerts {alerts.filter((a) => a.active).length}/{alerts.length}</button>
          <button className={view === "log" ? "on" : ""} onClick={() => setView("log")}>Log {log.length}</button>
        </span>
        <span className="spacer" />
        <label className="check">
          <input type="checkbox" checked={sound} onChange={(e) => onSound(e.target.checked)} />
          <span>Sound</span>
        </label>
        {view === "log" ? (
          <button className="row-action" disabled={!log.length} onClick={() => void clearAlertLog()}>Clear log</button>
        ) : (
          <button className="row-action" onClick={onNew} title="New alert on this chart (Alt+A)">+ New alert</button>
        )}
      </div>
      {view === "alerts" ? (
        <table className="grid">
          <thead>
            <tr>
              <th>Market</th>
              <th>Condition</th>
              <th className="r">Value</th>
              <th>Trigger</th>
              <th>Status</th>
              <th>Last fired</th>
              <th>Expires</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!sorted.length && (
              <tr>
                <td colSpan={8} className="panel-empty">
                  No alerts yet. Right-click the chart → Add alert, use the bell on a selected drawing, or press Alt+A.
                </td>
              </tr>
            )}
            {sorted.map((a) => (
              <tr key={a.id} className={a.active ? "" : "muted-row"}>
                <td>
                  <button className="link" onClick={() => onSelectMarket(a)}>{a.label}</button>
                </td>
                <td>{a.target.kind === "indicator" ? `${sourceName(a.target.left)} ${opLabel(a).toLowerCase()}` : opLabel(a)}{a.message ? <span className="muted"> · {a.message}</span> : null}</td>
                <td className="r">{value(a)}</td>
                <td>{a.trigger === "once" ? "Once" : "Every time"}</td>
                <td>{status(a)}{a.firedCount ? <span className="muted"> ({a.firedCount}×)</span> : null}</td>
                <td>{when(a.lastFired)}</td>
                <td>{a.expiresAt ? when(a.expiresAt) : "Never"}</td>
                <td className="r row-actions">
                  <button className="row-action" onClick={() => void saveAlert({ ...a, active: !a.active, expired: false })}>
                    {a.active ? "Pause" : "Restart"}
                  </button>
                  <button className="row-action" onClick={() => onEdit(a)}>Edit</button>
                  <button className="row-action" aria-label={`Delete alert ${a.label}`} onClick={() => void deleteAlert(a.id)}><X aria-hidden /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>Time</th>
              <th>Market</th>
              <th>Message</th>
              <th className="r">Price</th>
            </tr>
          </thead>
          <tbody>
            {!log.length && (
              <tr>
                <td colSpan={4} className="panel-empty">Fired alerts will be listed here.</td>
              </tr>
            )}
            {log.map((f, i) => (
              <tr key={`${f.alertId}-${f.time}-${i}`}>
                <td>{when(f.time)}</td>
                <td>
                  <button className="link" onClick={() => onSelectMarket(f)}>{f.label}</button>
                </td>
                <td>{f.text}</td>
                <td className="r">{formatPrice(f.price)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
