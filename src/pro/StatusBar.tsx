import { formatCountdown } from "../chart/scale";
import type { CalEvent } from "../calendar/api";
import type { Exchange, FeedStatus, Ticker } from "../lib/market";
import { useNow } from "./live";

const NAMES: Record<Exchange, string> = { binance: "Binance", ig: "IG", capital: "Capital.com" };
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const UTC = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

const ago = (ms: number) => (ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))}s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${Math.round(ms / 3_600_000)}h`);

type Props = {
  preview: boolean;
  statuses: Partial<Record<Exchange, FeedStatus>>;
  tickers: Record<string, Ticker>;
  /** High-impact events that matter for the markets on screen. */
  nextEvents: CalEvent[];
  activeAlerts: number;
  extra?: React.ReactNode;
  version: string;
};

/** Bottom status bar: feed health, clocks, next news and alerts. Ticks on its own each second. */
export function StatusBar({ preview, statuses, tickers, nextEvents, activeAlerts, extra, version }: Props) {
  const now = useNow(1000);
  // Newest tick per feed.
  const lastTick: Partial<Record<Exchange, number>> = {};
  for (const t of Object.values(tickers)) lastTick[t.exchange] = Math.max(lastTick[t.exchange] ?? 0, t.time);
  const next = nextEvents.find((e) => e.time > now);
  return (
    <footer className="statusbar">
      {preview && <span>Preview with simulated prices</span>}
      {(Object.keys(NAMES) as Exchange[]).map((ex) => {
        const s = statuses[ex];
        if (!s && !preview) return null;
        const t = lastTick[ex];
        const live = preview ? !!t : s?.state === "live";
        const quiet = t != null && now - t > 120_000;
        const label = !live ? (s?.state === "notConfigured" ? "not set up" : s?.state ?? "offline") : t ? (quiet ? `quiet ${ago(now - t)}` : `${ago(now - t)} ago`) : "live";
        return (
          <span key={ex} className="sb-feed" title={s && "reason" in s ? String(s.reason) : undefined}>
            <i className={!live ? "sb-dot off" : quiet ? "sb-dot quiet" : "sb-dot"} />
            {NAMES[ex]} <span className="muted">{label}</span>
          </span>
        );
      })}
      <span className="spacer" />
      {next && (
        <span className="sb-news" title={`${next.currency} ${next.title}`}>
          Next high impact: <b>{next.currency} {next.title}</b> in <b className="sb-mono">{formatCountdown(next.time - now)}</b>
        </span>
      )}
      <span className="muted">{activeAlerts ? `${activeAlerts} alert${activeAlerts === 1 ? "" : "s"} active` : "No alerts"}</span>
      {extra}
      <span className="sb-mono">{CLOCK.format(now)}</span>
      <span className="sb-mono muted">UTC {UTC.format(now)}</span>
      <span className="muted">{version}</span>
    </footer>
  );
}
