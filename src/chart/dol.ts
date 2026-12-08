// Draw on Liquidity (DOL): which liquidity level price is most likely drawn to next.
//
// Our own take on the ICT "draw on liquidity" idea. Candidate levels are buy-side liquidity
// (swing / equal highs), sell-side liquidity (swing / equal lows), the previous day's high and
// low, open fair value gaps, order blocks and breakers. Each is scored 0-100 from four parts:
//   proximity   distance from price in ATRs (beyond `maxAtr` a level is not eligible)
//   freshness   exponential half-life decay by age in bars
//   confluence  near the previous day high / low, the day open or the day's mid-point, and
//               on the side the higher-timeframe bias points to
//   density     equal highs / lows merged into one pool, later probes that didn't break it,
//               and tight (coiled) candles before it formed
// The highest score becomes the DOL target, and stays it until it is swept, drops out of range,
// or another level scores 10 points more. `src-tauri/src/market/dol.rs` is a Rust copy for alerts:
// change both, then run `UPDATE_DOL_FIXTURE=1 npx vitest run src/chart/dolParity.test.ts` and
// the Rust tests (they compare against the same fixture).
//
// Structure (pivots, gaps, blocks, bias) only uses closed bars, so nothing repaints; the live
// bar only moves the probability of touch and can sweep the target.

import type { Candle } from "../lib/market";

export type DolKind = "BSL" | "SSL" | "FVG" | "PDH" | "PDL" | "OB" | "BRK";
export type Bias = "bull" | "bear" | "neutral";

export type DolLevel = {
  id: number;
  kind: DolKind;
  /** Zone in price; a single price has top === bottom. */
  top: number;
  bottom: number;
  /** Above or below price when it formed (which edge a sweep has to reach). */
  above: boolean;
  /** Bar the level formed at; the zone is drawn from here. */
  born: number;
  equal: number;
  touches: number;
  coil: number;
  swept: number | null;
  score: number;
  parts: { proximity: number; freshness: number; confluence: number; density: number };
};

export type DolGhost = { level: DolLevel; end: number; why: "swept" | "ejected" };

/** A fair value gap that price closed through; it now acts the other way (bull = support). */
export type Ifvg = { start: number; flip: number; end: number | null; top: number; bottom: number; bull: boolean };

/**
 * An order block: the last opposite candle before a break of structure (bull = demand below).
 * Once a candle closes through it, it becomes a breaker and acts the other way (`flip`).
 */
export type OrderBlock = { start: number; flip: number | null; top: number; bottom: number; bull: boolean };

/** A low volume node: a thin part of the volume profile price tends to move through fast. */
export type Lvn = { top: number; bottom: number; above: boolean; from: number };

export type BiasRow = { label: string; bias: Bias };

export type DolResult = {
  target: DolLevel | null;
  /** Probability (0-0.95) that price touches the target within the horizon. */
  pot: number | null;
  /** The target was reached by the live (unclosed) bar. */
  sweptLive: boolean;
  candidates: DolLevel[];
  /** The best-scored level on the other side of price from the target (where price goes if wrong). */
  opposite: DolLevel | null;
  ghosts: DolGhost[];
  ifvgs: Ifvg[];
  blocks: OrderBlock[];
  lvns: Lvn[];
  bias: BiasRow[];
  atr: number;
};

export type DolOptions = {
  /** 0 scalping, 1 day trading, 2 swing: picks the bias timeframes. */
  mode: number;
  /** Bars left and right of a swing high / low. */
  strength: number;
  maxAtr: number;
  halfLife: number;
  pool: number;
  candidates: number;
  /** Bars ahead for the probability of touch. */
  horizon: number;
  /** Closes inside an inverted gap before it is dropped. */
  ifvgCloses: number;
  /** Newest inversion FVGs kept (still active ones only). */
  ifvgMax: number;
  /** Newest active order blocks / breakers kept. */
  obMax: number;
  /** Bars in the volume profile for low volume nodes (0 = off). */
  lvnBars: number;
  ghosts: number;
};

export const DOL_DEFAULTS: DolOptions = { mode: 1, strength: 5, maxAtr: 6, halfLife: 120, pool: 40, candidates: 4, horizon: 50, ifvgCloses: 3, ifvgMax: 5, obMax: 5, lvnBars: 0, ghosts: 5 };

const H = 3_600_000, D = 86_400_000;
/** Higher / sub / execution timeframes for each mode. */
export const DOL_MODES: { name: string; tfs: [string, number][] }[] = [
  { name: "Scalping", tfs: [["4h", 4 * H], ["1h", H], ["5m", 5 * 60_000]] },
  { name: "Day trading", tfs: [["1D", D], ["4h", 4 * H], ["15m", 15 * 60_000]] },
  { name: "Swing", tfs: [["1W", 7 * D], ["1D", D], ["4h", 4 * H]] },
];

/** Wilder ATR per bar (the first bars use the average true range so far). */
export function atrSeries(c: Candle[], n = 14): number[] {
  const out: number[] = [];
  let a = 0;
  for (let i = 0; i < c.length; i++) {
    const tr = i === 0 ? c[i].high - c[i].low : Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
    a = i < n ? (a * i + tr) / (i + 1) : (a * (n - 1) + tr) / n;
    out.push(a);
  }
  return out;
}

/** Candles merged into `tfMs` buckets (weeks start Monday 00:00 UTC). */
export function resample(c: Candle[], tfMs: number): Candle[] {
  const out: Candle[] = [];
  const WEEK_SHIFT = 4 * D; // 1970-01-01 was a Thursday
  for (const b of c) {
    const t = tfMs === 7 * D ? Math.floor((b.time - WEEK_SHIFT) / tfMs) * tfMs + WEEK_SHIFT : Math.floor(b.time / tfMs) * tfMs;
    const last = out[out.length - 1];
    if (last && last.time === t) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
    } else out.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
  }
  return out;
}

/**
 * Market structure bias after each bar: bullish once a candle body closes above the last
 * confirmed swing high, bearish once one closes below the last swing low.
 */
export function structureBias(c: Candle[], strength = 2): Bias[] {
  const out: Bias[] = [];
  let bias: Bias = "neutral";
  let swingHigh: number | null = null, swingLow: number | null = null;
  for (let i = 0; i < c.length; i++) {
    const j = i - strength;
    if (j >= strength) {
      let hi = true, lo = true;
      for (let k = j - strength; k <= j + strength; k++) {
        if (k === j) continue;
        if (c[k].high >= c[j].high) hi = false;
        if (c[k].low <= c[j].low) lo = false;
      }
      if (hi) swingHigh = c[j].high;
      if (lo) swingLow = c[j].low;
    }
    if (swingHigh != null && c[i].close > swingHigh) {
      bias = "bull";
      swingHigh = null;
    } else if (swingLow != null && c[i].close < swingLow) {
      bias = "bear";
      swingLow = null;
    }
    out.push(bias);
  }
  return out;
}

/** Bias per chart bar from a higher timeframe, using only buckets that closed before the bar's. */
function htfBiasPerBar(c: Candle[], tfMs: number, chartTf: number): { perBar: Bias[]; now: Bias } {
  if (tfMs <= chartTf) {
    const b = structureBias(c);
    return { perBar: [b[0] ?? "neutral", ...b.slice(0, -1)], now: b[b.length - 1] ?? "neutral" };
  }
  const buckets = resample(c, tfMs);
  const states = structureBias(buckets);
  const perBar: Bias[] = [];
  let k = 0;
  for (const bar of c) {
    while (k + 1 < buckets.length && buckets[k + 1].time <= bar.time) k++;
    perBar.push(k > 0 ? states[k - 1] : "neutral");
  }
  // "Now": the last bucket that has closed (the newest one is still forming).
  return { perBar, now: states.length > 1 ? states[states.length - 2] : "neutral" };
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 via erf). */
function phi(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * Probability that a random walk with per-bar volatility `sigma` touches a level `dist` away
 * within `bars` bars (reflection principle), capped at 95%.
 */
export function probabilityOfTouch(dist: number, sigma: number, bars: number): number {
  if (!(sigma > 0) || bars <= 0) return 0;
  if (dist <= 0) return 0.95;
  return Math.min(0.95, 2 * (1 - phi(dist / (sigma * Math.sqrt(bars)))));
}

/**
 * Whether a bar takes the level: highs / lows (BSL, SSL, PDH, PDL) have to be traded through,
 * so equal highs build liquidity instead of sweeping each other; a gap only has to be touched.
 */
const isZone = (k: DolKind) => k === "FVG" || k === "OB" || k === "BRK";
const reached = (l: DolLevel, high: number, low: number) =>
  isZone(l.kind) ? (l.above ? high >= l.bottom : low <= l.top) : l.above ? high > l.top : low < l.bottom;

/**
 * Low volume nodes in the last `bars` candles: profile rows under 25% of the busiest row, merged
 * into zones; the two nearest above and below `price`.
 */
export function lowVolumeNodes(c: Candle[], bars: number, price: number, rows = 40): Lvn[] {
  if (bars <= 0 || c.length < 10) return [];
  const from = Math.max(0, c.length - Math.round(bars));
  let lo = Infinity, hi = -Infinity;
  for (let i = from; i < c.length; i++) {
    lo = Math.min(lo, c[i].low);
    hi = Math.max(hi, c[i].high);
  }
  if (!(hi > lo)) return [];
  const step = (hi - lo) / rows;
  const vol = new Array<number>(rows).fill(0);
  for (let i = from; i < c.length; i++) {
    const r0 = Math.min(rows - 1, Math.floor((c[i].low - lo) / step));
    const r1 = Math.min(rows - 1, Math.floor((c[i].high - lo) / step));
    for (let r = r0; r <= r1; r++) vol[r] += c[i].volume / (r1 - r0 + 1);
  }
  const max = Math.max(...vol);
  const zones: Lvn[] = [];
  // Skip the outer rows: the edges of any profile are thin by construction.
  for (let r = 1; r < rows - 1; r++) {
    if (vol[r] >= 0.25 * max) continue;
    const bottom = lo + r * step, top = bottom + step;
    const last = zones[zones.length - 1];
    if (last && Math.abs(last.top - bottom) < step * 1e-6) last.top = top;
    else zones.push({ top, bottom, above: false, from });
  }
  for (const z of zones) z.above = z.bottom > price;
  const above = zones.filter((z) => z.above && z.bottom > price).sort((a, b) => a.bottom - b.bottom).slice(0, 2);
  const below = zones.filter((z) => !z.above && z.top < price).sort((a, b) => b.top - a.top).slice(0, 2);
  return [...above, ...below];
}

/** The newest `k` items (none for k ≤ 0; plain `slice(-0)` would return all). */
const newest = <T>(a: T[], k: number): T[] => (Math.round(k) > 0 ? a.slice(-Math.round(k)) : []);

/** Distance from a price to a zone (0 inside it). */
const zoneDist = (p: number, top: number, bottom: number) => (p > top ? p - top : p < bottom ? bottom - p : 0);

/** Live-bar state for a target: reached already, and probability of touch from `close`. */
export function liveTarget(target: DolLevel, live: Candle, atr: number, horizon: number): { sweptLive: boolean; pot: number } {
  return {
    sweptLive: reached(target, live.high, live.low),
    pot: probabilityOfTouch(zoneDist(live.close, target.top, target.bottom), atr, horizon),
  };
}

export function drawOnLiquidity(all: Candle[], tfMs: number, o: DolOptions = DOL_DEFAULTS): DolResult {
  const empty: DolResult = { target: null, pot: null, sweptLive: false, candidates: [], opposite: null, ghosts: [], ifvgs: [], blocks: [], lvns: [], bias: [], atr: 0 };
  // Structure from closed bars only; the newest bar is still forming.
  const c = all.slice(0, -1);
  const live = all[all.length - 1];
  const n = c.length;
  const s = Math.max(1, Math.round(o.strength));
  if (n < 2 * s + 3 || !live) return empty;
  const atr = atrSeries(c);
  const mode = DOL_MODES[Math.max(0, Math.min(2, Math.round(o.mode)))];
  const tfs = mode.tfs.map(([label, ms]) => ({ label: ms < tfMs ? `${label} (chart)` : label, ...htfBiasPerBar(c, ms, tfMs) }));
  const htf = tfs[0].perBar;

  let nextId = 1;
  let pool: DolLevel[] = [];
  const ghosts: DolGhost[] = [];
  const gaps: { start: number; top: number; bottom: number; bull: boolean; flip: number | null; inside: number; end: number | null }[] = [];
  const blocks: (OrderBlock & { end: number | null })[] = [];
  let lastHigh: { price: number; idx: number } | null = null, lastLow: { price: number; idx: number } | null = null;
  let day = -1, dayOpen = NaN, dayHigh = -Infinity, dayLow = Infinity, pdh = NaN, pdl = NaN;
  let target: DolLevel | null = null;

  const add = (l: Omit<DolLevel, "id" | "swept" | "score" | "parts" | "touches" | "equal" | "coil"> & { equal?: number }, i: number) => {
    // Coiling: share of the 20 bars before it with a range under 0.7 ATR.
    let tight = 0, seen = 0;
    for (let k = Math.max(0, l.born - 20); k < l.born; k++, seen++) if (c[k].high - c[k].low < 0.7 * atr[i]) tight++;
    pool.push({ ...l, id: nextId++, equal: l.equal ?? 0, touches: 0, coil: seen ? tight / seen : 0, swept: null, score: 0, parts: { proximity: 0, freshness: 0, confluence: 0, density: 0 } });
    if (pool.length > o.pool) pool = pool.slice(pool.length - o.pool);
  };

  const score = (l: DolLevel, i: number, price: number) => {
    const a = atr[i] || 1;
    const d = zoneDist(price, l.top, l.bottom) / a;
    const proximity = d > o.maxAtr ? 0 : 1 - d / o.maxAtr;
    const freshness = Math.pow(0.5, (i - l.born) / Math.max(1, o.halfLife));
    const near = (p: number) => Number.isFinite(p) && zoneDist(p, l.top, l.bottom) <= 0.25 * a;
    let confluence = 0;
    if (l.kind !== "PDH" && l.kind !== "PDL" && (near(pdh) || near(pdl))) confluence += 0.3;
    if (near(dayOpen)) confluence += 0.15;
    if (near((pdh + pdl) / 2)) confluence += 0.15;
    if ((htf[i] === "bull" && l.above) || (htf[i] === "bear" && !l.above)) confluence += 0.4;
    confluence = Math.min(1, confluence);
    const density = Math.min(1, 0.4 * l.equal + 0.15 * l.touches + 0.5 * l.coil);
    l.parts = { proximity, freshness, confluence, density };
    l.score = proximity > 0 ? Math.round(100 * (0.35 * proximity + 0.25 * freshness + 0.2 * confluence + 0.2 * density)) : 0;
  };

  for (let i = 0; i < n; i++) {
    const b = c[i];
    const a = atr[i] || 1;

    // New day (UTC): yesterday's high / low become liquidity.
    const dIdx = Math.floor(b.time / D);
    if (dIdx !== day) {
      if (day >= 0) {
        pdh = dayHigh;
        pdl = dayLow;
        if (b.open < pdh) add({ kind: "PDH", top: pdh, bottom: pdh, above: true, born: i }, i);
        if (b.open > pdl) add({ kind: "PDL", top: pdl, bottom: pdl, above: false, born: i }, i);
      }
      day = dIdx;
      dayOpen = b.open;
      dayHigh = -Infinity;
      dayLow = Infinity;
    }
    dayHigh = Math.max(dayHigh, b.high);
    dayLow = Math.min(dayLow, b.low);

    // Sweeps and probes of existing levels by this bar.
    for (const l of pool) {
      if (l.swept != null || l.born >= i) continue;
      if (reached(l, b.high, b.low)) l.swept = i;
      else if (!isZone(l.kind) && (l.above ? l.bottom - b.high : b.low - l.top) <= 0.15 * a) l.touches++;
    }

    // A swing high / low confirmed `s` bars after it formed.
    const j = i - s;
    if (j >= s) {
      let hi = true, lo = true;
      for (let k = j - s; k <= j + s; k++) {
        if (k === j) continue;
        if (c[k].high >= c[j].high) hi = false;
        if (c[k].low <= c[j].low) lo = false;
      }
      if (hi) lastHigh = { price: c[j].high, idx: j };
      if (lo) lastLow = { price: c[j].low, idx: j };
      let unswept = true;
      for (let k = j + 1; k <= i; k++) if (c[k].high > c[j].high) unswept = false;
      if (hi && unswept) {
        // Equal highs: merge into an open pool within 0.1 ATR.
        const eq = pool.find((l) => l.swept == null && l.kind === "BSL" && Math.abs(l.top - c[j].high) <= 0.1 * a);
        if (eq) {
          eq.equal++;
          eq.top = Math.max(eq.top, c[j].high);
          eq.bottom = Math.min(eq.bottom, c[j].high);
        } else add({ kind: "BSL", top: c[j].high, bottom: c[j].high, above: true, born: j }, i);
      }
      unswept = true;
      for (let k = j + 1; k <= i; k++) if (c[k].low < c[j].low) unswept = false;
      if (lo && unswept) {
        const eq = pool.find((l) => l.swept == null && l.kind === "SSL" && Math.abs(l.bottom - c[j].low) <= 0.1 * a);
        if (eq) {
          eq.equal++;
          eq.top = Math.max(eq.top, c[j].low);
          eq.bottom = Math.min(eq.bottom, c[j].low);
        } else add({ kind: "SSL", top: c[j].low, bottom: c[j].low, above: false, born: j }, i);
      }
    }

    // Break of structure → order block: the last opposite candle before the move.
    if (lastHigh && b.close > lastHigh.price) {
      for (let k = i - 1; k >= Math.max(0, (lastLow?.idx ?? i - 30), i - 30); k--) {
        if (c[k].close < c[k].open) {
          blocks.push({ start: k, flip: null, end: null, top: c[k].high, bottom: c[k].low, bull: true });
          add({ kind: "OB", top: c[k].high, bottom: c[k].low, above: false, born: k }, i);
          break;
        }
      }
      lastHigh = null;
    } else if (lastLow && b.close < lastLow.price) {
      for (let k = i - 1; k >= Math.max(0, (lastHigh?.idx ?? i - 30), i - 30); k--) {
        if (c[k].close > c[k].open) {
          blocks.push({ start: k, flip: null, end: null, top: c[k].high, bottom: c[k].low, bull: false });
          add({ kind: "OB", top: c[k].high, bottom: c[k].low, above: true, born: k }, i);
          break;
        }
      }
      lastLow = null;
    }
    for (const ob of blocks) {
      if (ob.end != null || ob.start >= i) continue;
      const through = ob.bull ? b.close < ob.bottom : b.close > ob.top;
      if (!through) continue;
      if (ob.flip == null) {
        // Closed through: the order block becomes a breaker on the other side.
        ob.flip = i;
        ob.bull = !ob.bull;
        add({ kind: "BRK", top: ob.top, bottom: ob.bottom, above: !ob.bull, born: i }, i);
      } else ob.end = i;
    }

    // Fair value gaps: three-candle imbalance, tracked for fills and inversions.
    if (i >= 2) {
      const x = c[i - 2];
      // Gaps under 0.15 ATR are noise, not liquidity.
      if (b.low > x.high && b.low - x.high >= 0.15 * a) {
        gaps.push({ start: i - 1, top: b.low, bottom: x.high, bull: true, flip: null, inside: 0, end: null });
        add({ kind: "FVG", top: b.low, bottom: x.high, above: false, born: i - 1 }, i);
      } else if (b.high < x.low && x.low - b.high >= 0.15 * a) {
        gaps.push({ start: i - 1, top: x.low, bottom: b.high, bull: false, flip: null, inside: 0, end: null });
        add({ kind: "FVG", top: x.low, bottom: b.high, above: true, born: i - 1 }, i);
      }
    }
    for (const g of gaps) {
      if (g.end != null || g.start >= i - 1) continue;
      if (g.flip == null) {
        // Closed through the far edge: the gap flips (bullish gap → resistance and back).
        if (g.bull ? b.close < g.bottom : b.close > g.top) {
          g.flip = i;
          g.bull = !g.bull;
        }
      } else if (b.close <= g.top && b.close >= g.bottom && i > g.flip && ++g.inside >= o.ifvgCloses) g.end = i;
    }

    // Score the pool and pick the target.
    for (const l of pool) if (l.swept == null) score(l, i, b.close);
    let best = pool.filter((l) => l.swept == null && l.score > 0).sort((p, q) => q.score - p.score)[0] ?? null;
    // Hysteresis: keep the current target while it is live unless another beats it by 10 points.
    const cur: DolLevel | null = target && pool.includes(target) && target.swept == null && target.score > 0 ? target : null;
    if (cur && best && best !== cur && best.score < cur.score + 10) best = cur;
    if (target && target.id !== best?.id) {
      if (target.swept != null) ghosts.push({ level: { ...target }, end: target.swept, why: "swept" });
      else if (target.score === 0) ghosts.push({ level: { ...target }, end: i, why: "ejected" });
    }
    target = best;
    pool = pool.filter((l) => l.swept == null);
  }

  // Live bar: may already have reached the target; probability of touch from its close.
  let sweptLive = false, pot: number | null = null;
  if (target) ({ sweptLive, pot } = liveTarget(target, live, atr[n - 1], o.horizon));
  const candidates = pool
    .filter((l) => l.score > 0 && l.id !== target?.id)
    .sort((p, q) => q.score - p.score)
    .slice(0, Math.max(0, Math.round(o.candidates)));
  const opposite = target
    ? pool.filter((l) => l.score > 0 && l.above !== target!.above).sort((p, q) => q.score - p.score)[0] ?? null
    : null;
  return {
    target,
    pot,
    sweptLive,
    candidates,
    opposite,
    ghosts: newest(ghosts, o.ghosts),
    ifvgs: newest(gaps.filter((g) => g.flip != null && g.end == null), o.ifvgMax).map((g) => ({ start: g.start, flip: g.flip!, end: g.end, top: g.top, bottom: g.bottom, bull: g.bull })),
    blocks: newest(blocks.filter((b) => b.end == null), o.obMax).map(({ start, flip, top, bottom, bull }) => ({ start, flip, top, bottom, bull })),
    lvns: lowVolumeNodes(c, o.lvnBars, live.close),
    bias: tfs.map((t) => ({ label: t.label, bias: t.now })),
    atr: atr[n - 1],
  };
}
