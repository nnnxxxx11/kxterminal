// Pure helpers for axes: nice price steps, time-label intervals, formatting.
// Kept free of DOM/canvas so they can be unit-tested.

/** Round a raw step up to 1, 2 or 5 × 10^n. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !isFinite(raw)) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return m * pow;
}

/** Decimal places needed to show values on a grid of `step`. */
export function stepDecimals(step: number): number {
  if (step >= 1) return 0;
  return Math.min(10, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
}

/** Price ticks in [min, max] spaced `step` apart. */
export function priceTicks(min: number, max: number, step: number): number[] {
  const out: number[] = [];
  if (!(max > min) || !(step > 0)) return out;
  const first = Math.ceil(min / step) * step;
  for (let v = first; v <= max + step * 1e-9 && out.length < 200; v += step) {
    out.push(Number(v.toFixed(stepDecimals(step) + 2)));
  }
  return out;
}

export function formatNumber(v: number, decimals: number): string {
  return v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** Decimal places for prices around `p` (61,234.50 / 3.1416 / 0.00001234). */
export function priceDecimals(p: number): number {
  const a = Math.abs(p);
  return a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 6 : 8;
}

export function formatVolume(v: number): string {
  return v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
}

// ---- Time axis ----------------------------------------------------------

const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A label interval. `key` maps a time to a bucket; a label goes where the bucket changes. */
export type TimeInterval = { ms: number; unit: "sec" | "min" | "hour" | "day" | "month" | "year"; key: (t: number) => number };

const tzShift = (t: number) => t - new Date(t).getTimezoneOffset() * MIN;
const fixed = (ms: number, unit: TimeInterval["unit"]): TimeInterval => ({ ms, unit, key: (t) => Math.floor(tzShift(t) / ms) });
const months = (n: number): TimeInterval => ({
  ms: n * 30 * DAY,
  unit: n >= 12 ? "year" : "month",
  key: (t) => {
    const d = new Date(t);
    return Math.floor((d.getFullYear() * 12 + d.getMonth()) / n);
  },
});

export const TIME_INTERVALS: TimeInterval[] = [
  fixed(1 * SEC, "sec"), fixed(5 * SEC, "sec"), fixed(15 * SEC, "sec"), fixed(30 * SEC, "sec"),
  fixed(1 * MIN, "min"), fixed(5 * MIN, "min"), fixed(15 * MIN, "min"), fixed(30 * MIN, "min"),
  fixed(1 * HOUR, "hour"), fixed(2 * HOUR, "hour"), fixed(3 * HOUR, "hour"), fixed(6 * HOUR, "hour"), fixed(12 * HOUR, "hour"),
  fixed(1 * DAY, "day"), fixed(2 * DAY, "day"), fixed(7 * DAY, "day"),
  months(1), months(3), months(6), months(12), months(24), months(60),
];

/** Smallest interval that keeps labels at least `minPx` apart and is no finer than the candle timeframe. */
export function pickTimeInterval(tfMs: number, barSpacing: number, minPx = 90): TimeInterval {
  const target = (minPx / barSpacing) * tfMs;
  return TIME_INTERVALS.find((i) => i.ms >= target && i.ms >= tfMs) ?? TIME_INTERVALS[TIME_INTERVALS.length - 1];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");

/** Axis label for a boundary at `t`. Day/month/year boundaries show the larger unit. */
export function formatTimeLabel(t: number, interval: TimeInterval): string {
  const d = new Date(t);
  const isYearStart = d.getMonth() === 0 && d.getDate() === 1 && d.getHours() === 0 && d.getMinutes() === 0;
  const isMonthStart = d.getDate() === 1 && d.getHours() === 0 && d.getMinutes() === 0;
  const isDayStart = d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0;
  switch (interval.unit) {
    case "year":
      return String(d.getFullYear());
    case "month":
      return isYearStart ? String(d.getFullYear()) : MONTHS[d.getMonth()];
    case "day":
      if (isYearStart) return String(d.getFullYear());
      return isMonthStart ? MONTHS[d.getMonth()] : String(d.getDate());
    case "hour":
    case "min":
      if (isDayStart) return isMonthStart ? MONTHS[d.getMonth()] : `${d.getDate()} ${MONTHS[d.getMonth()]}`;
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    case "sec":
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
}

/** Full timestamp for the crosshair label. */
export function formatCrosshairTime(t: number, tfMs: number): string {
  const d = new Date(t);
  const date = `${d.getDate()} ${MONTHS[d.getMonth()]} '${String(d.getFullYear()).slice(2)}`;
  if (tfMs >= DAY) return date;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}${tfMs < MIN ? `:${pad(d.getSeconds())}` : ""}`;
  return `${date}  ${time}`;
}
