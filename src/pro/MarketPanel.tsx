import { Bell, X } from "@phosphor-icons/react";
import { formatPct, formatPrice, positionPnl, type Instrument, type OpenPosition, type Ticker } from "../lib/market";
import { formatCountdown } from "../chart/scale";
import { opLabel, sourceName, type Alert } from "../alerts/api";
import type { CalEvent } from "../calendar/api";
import { fmtMinutes, sessionState, useNow, useTickFlash } from "./live";

const CCY: Record<string, string> = { EUR: "€", USD: "$", GBP: "£" };
const money = (v: number, ccy: string) =>
  `${v < 0 ? "−" : "+"}${CCY[ccy] ?? ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const TIME = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });

type Props = {
  inst: Instrument;
  ticker?: Ticker;
  positions: OpenPosition[];
  currency: string;
  /** Calendar events that move this market (already filtered). */
  events: CalEvent[];
  alerts: Alert[];
  onAddAlert: () => void;
  onEditAlert: (a: Alert) => void;
  onClose: () => void;
};

function Figure({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="mp-fig">
      <span>{label}</span>
      <b className={tone}>{value}</b>
    </div>
  );
}

/** Right-hand panel with everything about the active market at a glance. */
export function MarketPanel({ inst, ticker: t, positions, currency, events, alerts, onAddAlert, onEditAlert, onClose }: Props) {
  const now = useNow(1000);
  const flash = useTickFlash(t?.last);
  const sessions = sessionState(now);
  const upcoming = events.filter((e) => e.time > now - 60_000).slice(0, 5);
  const active = alerts.filter((a) => a.active);
  const range = t ? t.high - t.low : 0;
  const pct = (a: number, b: number) => (b ? ((a - b) / b) * 100 : 0);

  return (
    <aside className="market-panel" aria-label={`${inst.label} details`}>
      <header className="mp-head">
        <div>
          <strong>{inst.label}</strong>
          <span className="muted">{inst.group}</span>
        </div>
        <button className="mini-button" aria-label="Hide market panel" title="Hide panel" onClick={onClose}><X aria-hidden /></button>
      </header>

      {t ? (
        <section className="mp-section">
          <div className={`mp-last${flash ? ` flash-${flash}` : ""}`}>{formatPrice(t.last)}</div>
          <div className={t.last >= t.open ? "mp-change up" : "mp-change down"}>
            {t.last >= t.open ? "+" : "−"}{formatPrice(Math.abs(t.last - t.open))} ({formatPct(t.changePct)}) today
          </div>
          <div className="mp-grid">
            <Figure label="Open" value={formatPrice(t.open)} />
            <Figure label="Day range" value={`${range ? ((range / t.open) * 100).toFixed(2) : "0.00"}%`} />
            <Figure label="High" value={formatPrice(t.high)} />
            <Figure label="Off high" value={formatPct(pct(t.last, t.high))} tone={t.last < t.high ? "down" : undefined} />
            <Figure label="Low" value={formatPrice(t.low)} />
            <Figure label="Off low" value={formatPct(pct(t.last, t.low))} tone={t.last > t.low ? "up" : undefined} />
          </div>
        </section>
      ) : (
        <section className="mp-section muted">Waiting for prices</section>
      )}

      <section className="mp-section">
        <h4>Sessions</h4>
        {sessions.open.length ? (
          sessions.open.map((s) => (
            <div key={s.name} className="mp-row">
              <span><i className="mp-live" />{s.name} open</span>
              <span className="muted">closes in {fmtMinutes(s.left)}</span>
            </div>
          ))
        ) : (
          <div className="mp-row"><span className="muted">No major session open</span></div>
        )}
        {sessions.next && (
          <div className="mp-row">
            <span className="muted">{sessions.next.name} opens</span>
            <span className="muted">in {fmtMinutes(sessions.next.in)}</span>
          </div>
        )}
      </section>

      {positions.length > 0 && (
        <section className="mp-section">
          <h4>Your position</h4>
          {positions.map((p) => {
            const pnl = positionPnl(p, t?.last ?? null);
            return (
              <div key={p.dealId} className="mp-pos">
                <div className="mp-row">
                  <span className={p.side === "buy" ? "up" : "down"}>{p.side === "buy" ? "Long" : "Short"} {p.size}</span>
                  <b className={pnl >= 0 ? "up" : "down"}>{money(pnl, currency)}</b>
                </div>
                <div className="mp-row muted">
                  <span>at {formatPrice(p.level)}</span>
                  <span>{p.stop != null ? `SL ${formatPrice(p.stop)}` : "no stop"}{p.limit != null ? `  TP ${formatPrice(p.limit)}` : ""}</span>
                </div>
              </div>
            );
          })}
        </section>
      )}

      <section className="mp-section">
        <h4>Upcoming news</h4>
        {!upcoming.length && <div className="mp-row muted">Nothing scheduled for this market</div>}
        {upcoming.map((e, i) => (
          <div key={`${e.time}-${i}`} className="mp-event">
            <span className={`impact impact-${e.impact}`} />
            <span className="mp-event-title">
              {e.currency} {e.title}
              <small className="muted">{TIME.format(e.time)}{e.forecast ? `, forecast ${e.forecast}` : ""}</small>
            </span>
            <span className="mp-in">{e.time > now ? formatCountdown(e.time - now) : "now"}</span>
          </div>
        ))}
      </section>

      <section className="mp-section">
        <div className="mp-row">
          <h4>Alerts</h4>
          <button className="row-action" onClick={onAddAlert}><Bell aria-hidden /> Add</button>
        </div>
        {!active.length && <div className="mp-row muted">No active alerts on {inst.label}</div>}
        {active.slice(0, 4).map((a) => (
          <button key={a.id} className="mp-alert" onClick={() => onEditAlert(a)}>
            {a.target.kind === "indicator" ? `${sourceName(a.target.left)} ${opLabel(a).toLowerCase()} ${sourceName(a.target.right)}`
              : a.target.kind === "level" ? `${opLabel(a)} ${formatPrice(a.target.price)}`
              : `${opLabel(a)} ${a.target.kind === "range" ? "zone" : "trend line"}`}
          </button>
        ))}
      </section>
    </aside>
  );
}
