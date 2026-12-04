import { useEffect, useState } from "react";
import { formatCountdown } from "../chart/scale";
import type { CalEvent, CalendarView, Impact } from "./api";

const DAY_FMT = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "short" });
const TIME_FMT = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export type CalendarFilters = { impacts: Impact[]; onlyMarket: boolean; remind: boolean };
export const DEFAULT_CAL_FILTERS: CalendarFilters = { impacts: ["high", "medium"], onlyMarket: false, remind: true };

type Props = {
  view: CalendarView | null;
  /** Currencies of the market on the active chart (for "this market only"). */
  marketCurrencies: string[];
  marketLabel: string;
  filters: CalendarFilters;
  onFilters: (f: CalendarFilters) => void;
  onRefresh: () => void;
};

/** Calendar tab of the bottom panel: this week's (and next week's) events, filterable. */
export function CalendarList({ view, marketCurrencies, marketLabel, filters, onFilters, onRefresh }: Props) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const events = (view?.events ?? []).filter(
    (e) => filters.impacts.includes(e.impact) && (!filters.onlyMarket || marketCurrencies.includes(e.currency) || e.currency === "All"),
  );
  const next = events.find((e) => e.time > now && e.impact === "high");
  // Group by local day.
  const days: { day: string; list: CalEvent[] }[] = [];
  for (const e of events) {
    const day = DAY_FMT.format(e.time);
    if (days[days.length - 1]?.day !== day) days.push({ day, list: [] });
    days[days.length - 1].list.push(e);
  }
  const toggleImpact = (i: Impact) =>
    onFilters({ ...filters, impacts: filters.impacts.includes(i) ? filters.impacts.filter((x) => x !== i) : [...filters.impacts, i] });

  return (
    <div className="alerts-list calendar-list">
      <div className="alerts-bar">
        <span className="seg-choice">
          {(["high", "medium", "low", "holiday"] as Impact[]).map((i) => (
            <button key={i} aria-pressed={filters.impacts.includes(i)} onClick={() => toggleImpact(i)}>
              <span className={`impact impact-${i}`} />{i[0].toUpperCase() + i.slice(1)}
            </button>
          ))}
        </span>
        <label className="check">
          <input type="checkbox" checked={filters.onlyMarket} onChange={(e) => onFilters({ ...filters, onlyMarket: e.target.checked })} />
          <span>Only {marketLabel} ({marketCurrencies.join(", ")})</span>
        </label>
        <label className="check" title="A notice 10 and 2 minutes before high-impact news for the markets on your charts">
          <input type="checkbox" checked={filters.remind} onChange={(e) => onFilters({ ...filters, remind: e.target.checked })} />
          <span>Remind me</span>
        </label>
        <span className="spacer" />
        {next && <span className="muted">Next high impact: <b className="cal-next">{next.currency} {next.title}</b> in {formatCountdown(next.time - now)}</span>}
        <button className="row-action" onClick={onRefresh} title={view?.fetchedAt ? `Updated ${TIME_FMT.format(view.fetchedAt)}` : ""}>Refresh</button>
      </div>
      {view?.error && <div className="panel-error">{view.error}{view.events.length ? " (showing the last saved copy)" : ""}</div>}
      {!view && <div className="panel-empty">Loading the calendar…</div>}
      {view && !events.length && <div className="panel-empty">No events match the filters.</div>}
      <table className="grid">
        <tbody>
          {days.map(({ day, list }) => [
            <tr key={day} className="cal-day"><td colSpan={6}>{day}</td></tr>,
            ...list.map((e, k) => (
              <tr key={`${day}-${k}`} className={e.time + 60_000 < now ? "muted-row" : e.time - now < 3_600_000 && e.time > now ? "cal-soon" : ""}>
                <td className="cal-time">{TIME_FMT.format(e.time)}</td>
                <td><b>{e.currency}</b></td>
                <td><span className={`impact impact-${e.impact}`} title={e.impact} /></td>
                <td>{e.title}</td>
                <td className="r muted">{e.forecast && `F ${e.forecast}`}</td>
                <td className="r muted">{e.previous && `P ${e.previous}`}</td>
              </tr>
            )),
          ])}
        </tbody>
      </table>
      <p className="muted cal-source">Source: ForexFactory calendar feed (public). Times in your Mac's time zone.</p>
    </div>
  );
}
