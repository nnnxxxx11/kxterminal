// Maths for the extended indicator set (TradingView's default formulas). Same conventions as
// indicators.ts: arrays aligned with the candles, `null` until there is enough history.
// Mirrored in src-tauri/src/market/indicators.rs for alerts; keep both in sync.

import type { Candle } from "../lib/market";
import type { Series } from "./indicators";

const nulls = (n: number): Series => new Array(n).fill(null);

/** Rolling max/min of `values` over the last n items (inclusive). */
function rolling(values: number[], n: number, pick: (a: number, b: number) => number): Series {
  const out = nulls(values.length);
  for (let i = n - 1; i < values.length; i++) {
    let v = values[i];
    for (let j = i - n + 1; j < i; j++) v = pick(v, values[j]);
    out[i] = v;
  }
  return out;
}
export const highest = (v: number[], n: number) => rolling(v, n, Math.max);
export const lowest = (v: number[], n: number) => rolling(v, n, Math.min);

/** SMA over a series with leading nulls (starts at the first full window of values). */
export function smaS(s: Series, n: number): Series {
  const out = nulls(s.length);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const v = s[i];
    if (v == null) {
      sum = 0;
      count = 0;
      continue;
    }
    sum += v;
    count++;
    if (count > n) sum -= s[i - n]!;
    if (count >= n) out[i] = sum / n;
  }
  return out;
}

/** Wilder's RMA over a series with leading nulls, seeded with the SMA of the first n values. */
export function rmaS(s: Series, n: number): Series {
  const out = nulls(s.length);
  const first = s.findIndex((v) => v != null);
  if (first < 0 || s.length - first < n) return out;
  let prev = 0;
  for (let i = first; i < first + n; i++) prev += s[i] ?? 0;
  prev /= n;
  out[first + n - 1] = prev;
  for (let i = first + n; i < s.length; i++) {
    prev = (prev * (n - 1) + (s[i] ?? 0)) / n;
    out[i] = prev;
  }
  return out;
}

export function wma(values: Series, n: number): Series {
  const out = nulls(values.length);
  const denom = (n * (n + 1)) / 2;
  for (let i = n - 1; i < values.length; i++) {
    let sum = 0;
    let ok = true;
    for (let k = 0; k < n; k++) {
      const v = values[i - k];
      if (v == null) {
        ok = false;
        break;
      }
      sum += v * (n - k);
    }
    if (ok) out[i] = sum / denom;
  }
  return out;
}

/** Hull MA: WMA(2·WMA(n/2) − WMA(n), √n). */
export function hma(closes: number[], n: number): Series {
  const half = wma(closes, Math.max(1, Math.floor(n / 2)));
  const full = wma(closes, n);
  const diff = half.map((h, i) => (h != null && full[i] != null ? 2 * h - full[i]! : null));
  return wma(diff, Math.max(1, Math.round(Math.sqrt(n))));
}

/** Stochastic %K (smoothed) and %D. */
export function stochastic(c: Candle[], kLen: number, kSmooth: number, dLen: number) {
  const hh = highest(c.map((x) => x.high), kLen);
  const ll = lowest(c.map((x) => x.low), kLen);
  const raw = c.map((x, i) => (hh[i] == null ? null : hh[i] === ll[i] ? 50 : (100 * (x.close - ll[i]!)) / (hh[i]! - ll[i]!)));
  const k = smaS(raw, kSmooth);
  return { k, d: smaS(k, dLen) };
}

export function stochRsi(rsiSeries: Series, stochLen: number, kSmooth: number, dSmooth: number) {
  const raw = nulls(rsiSeries.length);
  for (let i = 0; i < rsiSeries.length; i++) {
    if (i < stochLen - 1) continue;
    const win = rsiSeries.slice(i - stochLen + 1, i + 1);
    if (win.some((v) => v == null)) continue;
    const hi = Math.max(...(win as number[]));
    const lo = Math.min(...(win as number[]));
    raw[i] = hi === lo ? 50 : (100 * (rsiSeries[i]! - lo)) / (hi - lo);
  }
  const k = smaS(raw, kSmooth);
  return { k, d: smaS(k, dSmooth) };
}

export function cci(c: Candle[], n: number): Series {
  const tp = c.map((x) => (x.high + x.low + x.close) / 3);
  const out = nulls(c.length);
  for (let i = n - 1; i < c.length; i++) {
    let mean = 0;
    for (let j = i - n + 1; j <= i; j++) mean += tp[j];
    mean /= n;
    let dev = 0;
    for (let j = i - n + 1; j <= i; j++) dev += Math.abs(tp[j] - mean);
    dev /= n;
    out[i] = dev === 0 ? 0 : (tp[i] - mean) / (0.015 * dev);
  }
  return out;
}

/** ADX with +DI / −DI (Wilder). */
export function adx(c: Candle[], diLen: number, adxLen: number) {
  const n = c.length;
  const tr: Series = nulls(n), pdm: Series = nulls(n), mdm: Series = nulls(n);
  for (let i = 1; i < n; i++) {
    const up = c[i].high - c[i - 1].high;
    const down = c[i - 1].low - c[i].low;
    pdm[i] = up > down && up > 0 ? up : 0;
    mdm[i] = down > up && down > 0 ? down : 0;
    tr[i] = Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
  }
  const atr = rmaS(tr, diLen), sp = rmaS(pdm, diLen), sm = rmaS(mdm, diLen);
  const plus = atr.map((a, i) => (a == null || sp[i] == null ? null : a === 0 ? 0 : (100 * sp[i]!) / a));
  const minus = atr.map((a, i) => (a == null || sm[i] == null ? null : a === 0 ? 0 : (100 * sm[i]!) / a));
  const dx = plus.map((p, i) => {
    const m = minus[i];
    if (p == null || m == null) return null;
    return p + m === 0 ? 0 : (100 * Math.abs(p - m)) / (p + m);
  });
  return { adx: rmaS(dx, adxLen), plus, minus };
}

/** Ichimoku. The spans are shifted forward (arrays run `disp - 1` bars past the data). */
export function ichimoku(c: Candle[], conv: number, base: number, spanB: number, disp: number) {
  const n = c.length;
  const highs = c.map((x) => x.high), lows = c.map((x) => x.low);
  const mid = (len: number) => {
    const h = highest(highs, len), l = lowest(lows, len);
    return h.map((v, i) => (v == null ? null : (v + l[i]!) / 2));
  };
  const tenkan = mid(conv), kijun = mid(base), b = mid(spanB);
  const shift = Math.max(0, disp - 1);
  const spanA = nulls(n + shift), spanBOut = nulls(n + shift), lagging = nulls(n + shift);
  const tk = nulls(n + shift), kj = nulls(n + shift);
  for (let i = 0; i < n; i++) {
    tk[i] = tenkan[i];
    kj[i] = kijun[i];
    if (tenkan[i] != null && kijun[i] != null) spanA[i + shift] = (tenkan[i]! + kijun[i]!) / 2;
    spanBOut[i + shift] = b[i];
    if (i - shift >= 0) lagging[i - shift] = c[i].close;
  }
  return { tenkan: tk, kijun: kj, spanA, spanB: spanBOut, lagging };
}

/** Supertrend: one line per direction (the other is null), like TradingView's two colours. */
export function supertrend(c: Candle[], atrLen: number, factor: number) {
  const n = c.length;
  const tr: number[] = c.map((x, i) =>
    i === 0 ? x.high - x.low : Math.max(x.high - x.low, Math.abs(x.high - c[i - 1].close), Math.abs(x.low - c[i - 1].close)),
  );
  const atr = rmaS(tr, atrLen);
  const up = nulls(n), down = nulls(n);
  let upper = NaN, lower = NaN, dir = 1, prevST = NaN;
  for (let i = 0; i < n; i++) {
    const a = atr[i];
    if (a == null) continue;
    const hl2 = (c[i].high + c[i].low) / 2;
    let u = hl2 + factor * a;
    let l = hl2 - factor * a;
    const prevClose = i > 0 ? c[i - 1].close : c[i].close;
    if (!Number.isNaN(lower)) l = l > lower || prevClose < lower ? l : lower;
    if (!Number.isNaN(upper)) u = u < upper || prevClose > upper ? u : upper;
    if (Number.isNaN(prevST)) dir = 1;
    else if (prevST === upper) dir = c[i].close > u ? -1 : 1;
    else dir = c[i].close < l ? 1 : -1;
    // dir −1 = uptrend (line below price), +1 = downtrend (TradingView's convention).
    const st = dir === -1 ? l : u;
    if (dir === -1) up[i] = st;
    else down[i] = st;
    upper = u;
    lower = l;
    prevST = st;
  }
  return { up, down };
}

/** Parabolic SAR. */
export function psar(c: Candle[], start: number, inc: number, max: number): Series {
  const n = c.length;
  const out = nulls(n);
  if (n < 2) return out;
  let long = c[1].close >= c[0].close;
  let af = start;
  let ep = long ? Math.max(c[0].high, c[1].high) : Math.min(c[0].low, c[1].low);
  let sar = long ? Math.min(c[0].low, c[1].low) : Math.max(c[0].high, c[1].high);
  out[1] = sar;
  for (let i = 2; i < n; i++) {
    sar = sar + af * (ep - sar);
    if (long) {
      sar = Math.min(sar, c[i - 1].low, c[i - 2].low);
      if (c[i].low < sar) {
        long = false;
        sar = ep;
        ep = c[i].low;
        af = start;
      } else if (c[i].high > ep) {
        ep = c[i].high;
        af = Math.min(max, af + inc);
      }
    } else {
      sar = Math.max(sar, c[i - 1].high, c[i - 2].high);
      if (c[i].high > sar) {
        long = true;
        sar = ep;
        ep = c[i].high;
        af = start;
      } else if (c[i].low < ep) {
        ep = c[i].low;
        af = Math.min(max, af + inc);
      }
    }
    out[i] = sar;
  }
  return out;
}

export function obv(c: Candle[]): Series {
  let v = 0;
  return c.map((x, i) => {
    if (i > 0) v += x.close > c[i - 1].close ? x.volume : x.close < c[i - 1].close ? -x.volume : 0;
    return v;
  });
}

export function mfi(c: Candle[], n: number): Series {
  const tp = c.map((x) => (x.high + x.low + x.close) / 3);
  const out = nulls(c.length);
  for (let i = n; i < c.length; i++) {
    let pos = 0, neg = 0;
    for (let j = i - n + 1; j <= i; j++) {
      const flow = tp[j] * c[j].volume;
      if (tp[j] > tp[j - 1]) pos += flow;
      else if (tp[j] < tp[j - 1]) neg += flow;
    }
    out[i] = neg === 0 ? (pos === 0 ? 50 : 100) : 100 - 100 / (1 + pos / neg);
  }
  return out;
}

export function williamsR(c: Candle[], n: number): Series {
  const hh = highest(c.map((x) => x.high), n), ll = lowest(c.map((x) => x.low), n);
  return c.map((x, i) => (hh[i] == null ? null : hh[i] === ll[i] ? -50 : (-100 * (hh[i]! - x.close)) / (hh[i]! - ll[i]!)));
}

export function roc(closes: number[], n: number): Series {
  return closes.map((v, i) => (i < n || closes[i - n] === 0 ? null : (100 * (v - closes[i - n])) / closes[i - n]));
}

export function donchian(c: Candle[], n: number) {
  const upper = highest(c.map((x) => x.high), n), lower = lowest(c.map((x) => x.low), n);
  return { upper, lower, basis: upper.map((u, i) => (u == null ? null : (u + lower[i]!) / 2)) };
}

/** Period of a pivot set: UTC day for intraday charts, week for daily, month for weekly. */
function pivotPeriod(c: Candle[]): (t: number) => number {
  let step = Infinity;
  for (let i = 1; i < Math.min(c.length, 50); i++) step = Math.min(step, c[i].time - c[i - 1].time);
  const DAY = 86_400_000;
  if (step < DAY) return (t) => Math.floor(t / DAY);
  if (step < 7 * DAY) return (t) => Math.floor((t / DAY + 3) / 7); // weeks starting Monday
  return (t) => {
    const d = new Date(t);
    return d.getUTCFullYear() * 12 + d.getUTCMonth();
  };
}

/** Classic floor pivots from the previous period's high, low and close. */
export function pivots(c: Candle[]) {
  const keys = ["p", "r1", "s1", "r2", "s2", "r3", "s3"] as const;
  const out = Object.fromEntries(keys.map((k) => [k, nulls(c.length)])) as Record<(typeof keys)[number], Series>;
  const period = pivotPeriod(c);
  let cur = NaN, h = -Infinity, l = Infinity, close = NaN;
  let levels: Record<string, number> | null = null;
  for (let i = 0; i < c.length; i++) {
    const k = period(c[i].time);
    if (k !== cur) {
      if (!Number.isNaN(cur)) {
        const p = (h + l + close) / 3;
        levels = { p, r1: 2 * p - l, s1: 2 * p - h, r2: p + (h - l), s2: p - (h - l), r3: h + 2 * (p - l), s3: l - 2 * (h - p) };
      }
      cur = k;
      h = -Infinity;
      l = Infinity;
    }
    h = Math.max(h, c[i].high);
    l = Math.min(l, c[i].low);
    close = c[i].close;
    if (levels) for (const key of keys) out[key][i] = levels[key];
  }
  return out;
}

// ---- Fair Value Gaps ---------------------------------------------------------

/**
 * A fair value gap: the price range a candle jumped over (between candle i−2 and candle i).
 * `start` is the middle candle's index; `end` is where it was filled (null = still open).
 * `top` / `bottom` shrink as price fills part of it when `shrink` is on.
 */
export type Fvg = { start: number; end: number | null; top: number; bottom: number; origTop: number; origBottom: number; bull: boolean };

export type FvgOptions = {
  /** Minimum gap as % of price (0 = every gap). */
  minPct: number;
  /** When it counts as filled: 0 = first touch, 1 = half filled, 2 = fully filled. */
  fill: 0 | 1 | 2;
  /** Keep the remaining (unfilled) part only. */
  shrink: boolean;
};

export function fvgs(c: Candle[], o: FvgOptions): Fvg[] {
  const out: Fvg[] = [];
  for (let i = 2; i < c.length; i++) {
    const a = c[i - 2], b = c[i];
    let gap: Fvg | null = null;
    if (b.low > a.high) gap = { start: i - 1, end: null, top: b.low, bottom: a.high, origTop: b.low, origBottom: a.high, bull: true };
    else if (b.high < a.low) gap = { start: i - 1, end: null, top: a.low, bottom: b.high, origTop: a.low, origBottom: b.high, bull: false };
    if (!gap) continue;
    const ref = c[i - 1].close || 1;
    if (((gap.top - gap.bottom) / ref) * 100 < o.minPct) continue;
    const mid = (gap.top + gap.bottom) / 2;
    // Follow later candles until the gap is filled.
    for (let j = i + 1; j < c.length; j++) {
      const x = c[j];
      if (gap.bull) {
        const level = o.fill === 0 ? gap.origTop : o.fill === 1 ? mid : gap.origBottom;
        if (x.low <= level) {
          gap.end = j;
          break;
        }
        if (o.shrink && x.low < gap.top) gap.top = Math.max(gap.bottom, x.low);
      } else {
        const level = o.fill === 0 ? gap.origBottom : o.fill === 1 ? mid : gap.origTop;
        if (x.high >= level) {
          gap.end = j;
          break;
        }
        if (o.shrink && x.high > gap.bottom) gap.bottom = Math.min(gap.top, x.high);
      }
    }
    out.push(gap);
  }
  return out;
}

// Dev only: reload the page on change (see engine.ts).
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());

// ---- Trading sessions --------------------------------------------------------

/** A trading session on one day: candles `start`..`end` (inclusive) and their range. */
export type SessionBox = { name: string; key: string; start: number; end: number; high: number; low: number; open: number };

export type SessionDef = {
  key: string;
  name: string;
  /** IANA zone the hours are in (so daylight saving moves with the market). */
  zone: string;
  /** Local hours, e.g. 8 or 16.5 (= 16:30). End may be smaller than start (overnight). */
  from: number;
  to: number;
};

/** Each session's boxes on intraday candles; empty for daily and longer charts. */
export function sessionBoxes(c: Candle[], sessions: SessionDef[], offset: (zone: string, t: number) => number): SessionBox[] {
  if (c.length < 2) return [];
  let step = Infinity;
  for (let i = 1; i < Math.min(c.length, 50); i++) step = Math.min(step, c[i].time - c[i - 1].time);
  if (step >= 86_400_000) return [];
  const out: SessionBox[] = [];
  for (const s of sessions) {
    const from = Math.round(s.from * 60), to = Math.round(s.to * 60);
    let box: SessionBox | null = null;
    let lastDay = NaN;
    for (let i = 0; i < c.length; i++) {
      const local = c[i].time + offset(s.zone, c[i].time) * 60_000;
      const minute = Math.floor(local / 60_000) % 1440;
      // A candle belongs to the session when it opens inside it.
      const inside = from <= to ? minute >= from && minute < to : minute >= from || minute < to;
      // The session's "day": overnight sessions belong to the day they start.
      const day = Math.floor((local - (from > to && minute < to ? 86_400_000 : 0)) / 86_400_000);
      if (inside) {
        if (box && day === lastDay && i === box.end + 1) {
          box.end = i;
          box.high = Math.max(box.high, c[i].high);
          box.low = Math.min(box.low, c[i].low);
        } else {
          if (box) out.push(box);
          box = { name: s.name, key: s.key, start: i, end: i, high: c[i].high, low: c[i].low, open: c[i].open };
          lastDay = day;
        }
      } else if (box) {
        out.push(box);
        box = null;
      }
    }
    if (box) out.push(box);
  }
  return out;
}
