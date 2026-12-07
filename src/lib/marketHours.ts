// Weekly market hours for the CFD feeds (forex, metals, oil, indices on IG / Capital.com).
// These close from Friday 17:00 to Sunday 17:00 New York time. Crypto (Binance) never closes.
// Some CFDs trade at weekends (crypto CFDs), so the chart also checks that prices really
// stopped before it shows the market as closed.

import type { Exchange } from "./market";

const WEEK_MIN = 7 * 1440;
/** Sunday 17:00 New York, in minutes since Sunday 00:00. */
const OPEN_MIN = 17 * 60;
/** Friday 17:00 New York. */
const CLOSE_MIN = 5 * 1440 + 17 * 60;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Minutes since Sunday 00:00 in New York for a moment. */
function nyWeekMinutes(now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = DAYS.indexOf(get("weekday"));
  return Math.max(0, day) * 1440 + Number(get("hour")) * 60 + Number(get("minute"));
}

export type ClosedInfo = {
  /** When the market opens again (ms). */
  opensAt: number;
  /** e.g. "Opens Sun 23:00" in the user's local time. */
  opens: string;
  /** e.g. "in 1d 05h 18m". */
  countdown: string;
};

export function formatUntil(ms: number): string {
  const m = Math.max(0, Math.ceil(ms / 60_000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  const p2 = (n: number) => String(n).padStart(2, "0");
  return d > 0 ? `in ${d}d ${p2(h)}h ${p2(mm)}m` : h > 0 ? `in ${h}h ${p2(mm)}m` : `in ${mm}m`;
}

/** Weekend closure for a feed, or null while it is open (always null for crypto). */
export function weekendClosure(exchange: Exchange, now = Date.now()): ClosedInfo | null {
  if (exchange === "binance") return null;
  const w = nyWeekMinutes(now);
  if (w >= OPEN_MIN && w < CLOSE_MIN) return null;
  const minutes = (OPEN_MIN - w + WEEK_MIN) % WEEK_MIN;
  const opensAt = Math.floor(now / 60_000) * 60_000 + minutes * 60_000;
  const at = new Date(opensAt);
  const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  return { opensAt, opens: `Opens ${DAYS[at.getDay()]} ${time}`, countdown: formatUntil(opensAt - now) };
}
