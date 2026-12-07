import { Bell, X } from "@phosphor-icons/react";
import { formatPct, formatPrice, positionPnl, type Instrument, type OpenPosition, type Ticker } from "../lib/market";
import { formatCountdown } from "../chart/scale";
import { opLabel, sourceName, type Alert } from "../alerts/api";
import type { CalEvent } from "../calendar/api";
import { fmtMinutes, sessionRows, useNow } from "./live";

const CCY: Record<string, string> = { EUR: "€", USD: "$", GBP: "£" };
const money = (v: number, ccy: string) =>
  `${v < 0 ? "−" : "+"}${CCY[ccy] ?? ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const HM = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
const DAY = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const compact = (v: number) => v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
const IMPACT_BARS: Record<string, number> = { high: 3, medium: 2, low: 1, holiday: 0 };

/** Three rising bars, filled by impact (shape, not colour). */
function ImpactBars({ impact }: { impact: string }) {
  const n = IMPACT_BARS[impact] ?? 0;
  return (
    <span className="mp-impact" title={`${impact} impact`} aria-label={`${impact} impact`}>
      {[0, 1, 2].map((i) => <i key={i} className={i < n ? "on" : ""} />)}
    </span>
  );
}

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

function Row({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="mp-kv">
      <span>{label}</span>
      <b className={tone}>{value}</b>
    </div>
  );
}

/** Right-hand panel with everything about the active market at a glance. */
export function MarketPanel({ inst, ticker: t, positions, currency, events, alerts, onAddAlert, onEditAlert, onClose }: Props) {
  const now = useNow(1000);
  const sessions = sessionRows(now);
  const upcoming = events.filter((e) => e.time > now - 60_000).slice(0, 5);
  const active = alerts.filter((a) => a.active);
  const range = t ? t.high - t.low : 0;
  const pos = t && range > 0 ? Math.min(1, Math.max(0, (t.last - t.low) / range)) : 0.5;

  return (
    <aside className="market-panel" aria-label={`${inst.label} details`}>
      <section className="mp-section">
        <div className="mp-title">
          <h4>Quote details</h4>
          <button className="mini-button" aria-label="Hide market panel" title="Hide panel" onClick={onClose}><X aria-hidden /></button>
        </div>
        {t ? (
          <>
            <Row label="Open" value={formatPrice(t.open)} />
            <Row label="High" value={formatPrice(t.high)} />
            <Row label="Low" value={formatPrice(t.low)} />
            <Row label="Change" value={`${t.last >= t.open ? "+" : "\u2212"}${formatPrice(Math.abs(t.last - t.open))}  ${formatPct(t.changePct)}`} tone={t.last >= t.open ? "up" : "down"} />
            {(t.quoteVolume > 0 || t.volume > 0) && <Row label="Volume 24h" value={compact(t.quoteVolume || t.volume)} />}
            <div className="mp-range">
              <div className="mp-kv"><span>Day range</span><b>{Math.round(pos * 100)}%</b></div>
              <div className="mp-bar"><i style={{ left: `${pos * 100}%` }} /></div>
              <div className="mp-kv mp-ends"><span>{formatPrice(t.low)}</span><span>{formatPrice(t.high)}</span></div>
            </div>
          </>
        ) : (
          <div className="mp-row muted">Waiting for prices</div>
        )}
      </section>

      <section className="mp-section">
        <h4>Trading sessions</h4>
        {sessions.map((s) => (
          <div key={s.key} className={s.open ? "mp-session open" : "mp-session"}>
            <div className="mp-kv"><span>{s.name}</span><span>{s.open ? "Open" : "Closed"}</span></div>
            <div className="mp-track"><i style={{ width: `${s.progress * 100}%` }} /></div>
            <small>{s.hours} · {s.open ? "closes" : "opens"} in {fmtMinutes(s.minutes)}</small>
          </div>
        ))}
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
        <h4>Economic calendar</h4>
        {!upcoming.length && <div className="mp-row muted">Nothing scheduled for this market</div>}
        {upcoming.map((e, i) => (
          <div key={`${e.time}-${i}`} className="mp-event">
            <span className="mp-time">{HM.format(e.time)}</span>
            <span className="mp-event-title">
              {e.title}
              <small>{e.currency}{e.forecast ? ` · forecast ${e.forecast}` : ""}{new Date(e.time).toDateString() !== new Date(now).toDateString() ? ` · ${DAY.format(e.time)}` : ""}</small>
            </span>
            <span className="mp-event-side">
              <ImpactBars impact={e.impact} />
              <span className="mp-in">{e.time > now ? `in ${formatCountdown(e.time - now)}` : "now"}</span>
            </span>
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
              : a.target.kind === "dol" ? `Draw on Liquidity · ${a.target.timeframe}`
              : a.target.kind === "level" ? `${opLabel(a)} ${formatPrice(a.target.price)}`
              : `${opLabel(a)} ${a.target.kind === "range" ? "zone" : "trend line"}`}
          </button>
        ))}
      </section>
    </aside>
  );
}
