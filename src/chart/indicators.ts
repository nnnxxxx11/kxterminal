// Technical indicators: definitions (what the settings dialog shows) and the maths.
// Every calculation returns arrays aligned with the candles; `null` where there is not
// enough history yet. Pure functions, unit-tested against hand-checked values.

import type { Candle } from "../lib/market";

export type Series = (number | null)[];

export type IndicatorType = "sma" | "ema" | "vwap" | "bb" | "rsi" | "macd" | "atr";

/** A user-added indicator instance (saved in settings.json). */
export type IndicatorConfig = {
  id: string;
  type: IndicatorType;
  params: Record<string, number>;
  /** One colour per output, by output key. */
  colors: Record<string, string>;
  visible: boolean;
};

type ParamDef = { key: string; label: string; default: number; min: number; max: number; step?: number };
type OutputDef = { key: string; label: string; style: "line" | "histogram" };

export type IndicatorDef = {
  type: IndicatorType;
  name: string;
  short: string;
  /** Drawn over the candles, or in its own pane below. */
  placement: "overlay" | "pane";
  params: ParamDef[];
  outputs: OutputDef[];
  /** Fixed scale for panes (RSI 0–100), and horizontal guide levels. */
  range?: [number, number];
  levels?: number[];
};

const length = (d: number, max = 500): ParamDef => ({ key: "length", label: "Length", default: d, min: 1, max });

export const INDICATORS: IndicatorDef[] = [
  { type: "sma", name: "Moving Average (SMA)", short: "SMA", placement: "overlay", params: [length(20)], outputs: [{ key: "value", label: "SMA", style: "line" }] },
  { type: "ema", name: "Exponential Moving Average (EMA)", short: "EMA", placement: "overlay", params: [length(20)], outputs: [{ key: "value", label: "EMA", style: "line" }] },
  { type: "vwap", name: "VWAP (daily)", short: "VWAP", placement: "overlay", params: [], outputs: [{ key: "value", label: "VWAP", style: "line" }] },
  {
    type: "bb",
    name: "Bollinger Bands",
    short: "BB",
    placement: "overlay",
    params: [length(20), { key: "mult", label: "Std dev", default: 2, min: 0.1, max: 10, step: 0.1 }],
    outputs: [
      { key: "basis", label: "Basis", style: "line" },
      { key: "upper", label: "Upper", style: "line" },
      { key: "lower", label: "Lower", style: "line" },
    ],
  },
  {
    type: "rsi",
    name: "Relative Strength Index (RSI)",
    short: "RSI",
    placement: "pane",
    params: [length(14)],
    outputs: [{ key: "value", label: "RSI", style: "line" }],
    range: [0, 100],
    levels: [30, 70],
  },
  {
    type: "macd",
    name: "MACD",
    short: "MACD",
    placement: "pane",
    params: [
      { key: "fast", label: "Fast", default: 12, min: 1, max: 200 },
      { key: "slow", label: "Slow", default: 26, min: 1, max: 400 },
      { key: "signal", label: "Signal", default: 9, min: 1, max: 200 },
    ],
    outputs: [
      { key: "hist", label: "Histogram", style: "histogram" },
      { key: "macd", label: "MACD", style: "line" },
      { key: "signal", label: "Signal", style: "line" },
    ],
    levels: [0],
  },
  { type: "atr", name: "Average True Range (ATR)", short: "ATR", placement: "pane", params: [length(14)], outputs: [{ key: "value", label: "ATR", style: "line" }] },
];

export const indicatorDef = (type: IndicatorType) => INDICATORS.find((d) => d.type === type)!;

/** Default line colours: monochrome (owner's rule), then greys. Users can change them. */
const PALETTE = ["#ffffff", "#131722", "#d1d4dc", "#5d606b", "#f0f0f2", "#2a2e39"];

export function newIndicator(type: IndicatorType, existing: IndicatorConfig[]): IndicatorConfig {
  const def = indicatorDef(type);
  const params = Object.fromEntries(def.params.map((p) => [p.key, p.default]));
  const offset = existing.length;
  const colors = Object.fromEntries(def.outputs.map((o, i) => [o.key, PALETTE[(offset + i) % PALETTE.length]]));
  if (type === "macd") colors.hist = "#8a8a94";
  return { id: Math.random().toString(36).slice(2, 10), type, params, colors, visible: true };
}

/** "EMA 50", "BB 20 2", "MACD 12 26 9" */
export function indicatorTitle(c: IndicatorConfig): string {
  const def = indicatorDef(c.type);
  return [def.short, ...def.params.map((p) => c.params[p.key] ?? p.default)].join(" ");
}

/** Keep only valid saved indicators (older files, hand edits). */
export function normalizeIndicators(raw: unknown): IndicatorConfig[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    if (!r || typeof r !== "object") return [];
    const def = INDICATORS.find((d) => d.type === (r as IndicatorConfig).type);
    if (!def) return [];
    const base = newIndicator(def.type, []);
    const src = r as Partial<IndicatorConfig>;
    const params = { ...base.params };
    for (const p of def.params) {
      const v = src.params?.[p.key];
      if (typeof v === "number" && Number.isFinite(v)) params[p.key] = Math.min(p.max, Math.max(p.min, v));
    }
    const colors = { ...base.colors };
    for (const o of def.outputs) {
      const v = src.colors?.[o.key];
      if (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) colors[o.key] = v;
    }
    return [{ id: typeof src.id === "string" ? src.id : base.id, type: def.type, params, colors, visible: src.visible !== false }];
  });
}

// ---- Maths ------------------------------------------------------------------------

export function sma(values: number[], n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/** EMA seeded with the SMA of the first n values (TradingView's convention). */
export function ema(values: number[], n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  if (values.length < n) return out;
  const k = 2 / (n + 1);
  let prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  out[n - 1] = prev;
  for (let i = n; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** EMA over a series that starts with nulls (for MACD's signal line). */
function emaOfSeries(s: Series, n: number): Series {
  const first = s.findIndex((v) => v != null);
  const out: Series = new Array(s.length).fill(null);
  if (first < 0) return out;
  const part = ema(s.slice(first) as number[], n);
  for (let i = 0; i < part.length; i++) out[first + i] = part[i];
  return out;
}

/** Wilder's smoothing (RMA), seeded with the SMA of the first n values. */
function rma(values: number[], n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  if (values.length < n) return out;
  let prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  out[n - 1] = prev;
  for (let i = n; i < values.length; i++) {
    prev = (prev * (n - 1) + values[i]) / n;
    out[i] = prev;
  }
  return out;
}

export function rsi(closes: number[], n: number): Series {
  const out: Series = new Array(closes.length).fill(null);
  if (closes.length <= n) return out;
  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gains.push(Math.max(d, 0));
    losses.push(Math.max(-d, 0));
  }
  const g = rma(gains, n);
  const l = rma(losses, n);
  for (let i = 0; i < gains.length; i++) {
    const ag = g[i];
    const al = l[i];
    if (ag == null || al == null) continue;
    out[i + 1] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
  }
  return out;
}

export function macd(closes: number[], fast: number, slow: number, signal: number) {
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const line: Series = closes.map((_, i) => (f[i] != null && s[i] != null ? f[i]! - s[i]! : null));
  const sig = emaOfSeries(line, signal);
  const hist: Series = line.map((v, i) => (v != null && sig[i] != null ? v - sig[i]! : null));
  return { macd: line, signal: sig, hist };
}

export function atr(candles: Candle[], n: number): Series {
  const tr = candles.map((c, i) =>
    i === 0 ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close)),
  );
  return rma(tr, n);
}

export function bollinger(closes: number[], n: number, mult: number) {
  const basis = sma(closes, n);
  const upper: Series = new Array(closes.length).fill(null);
  const lower: Series = new Array(closes.length).fill(null);
  for (let i = n - 1; i < closes.length; i++) {
    const m = basis[i]!;
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (closes[j] - m) ** 2;
    const sd = Math.sqrt(v / n); // population std dev, like TradingView
    upper[i] = m + mult * sd;
    lower[i] = m - mult * sd;
  }
  return { basis, upper, lower };
}

/** VWAP of typical price, restarting at each UTC day. */
export function vwap(candles: Candle[]): Series {
  const out: Series = new Array(candles.length).fill(null);
  let day = -1;
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const d = Math.floor(c.time / 86_400_000);
    if (d !== day) {
      day = d;
      pv = 0;
      vol = 0;
    }
    const tp = (c.high + c.low + c.close) / 3;
    pv += tp * c.volume;
    vol += c.volume;
    out[i] = vol > 0 ? pv / vol : tp;
  }
  return out;
}

/** All outputs of one indicator for these candles, keyed by output key. */
export function compute(cfg: IndicatorConfig, candles: Candle[]): Record<string, Series> {
  const closes = candles.map((c) => c.close);
  const p = (k: string) => Math.max(1, Math.round(cfg.params[k] ?? indicatorDef(cfg.type).params.find((x) => x.key === k)!.default));
  switch (cfg.type) {
    case "sma":
      return { value: sma(closes, p("length")) };
    case "ema":
      return { value: ema(closes, p("length")) };
    case "vwap":
      return { value: vwap(candles) };
    case "bb":
      return bollinger(closes, p("length"), cfg.params.mult ?? 2);
    case "rsi":
      return { value: rsi(closes, p("length")) };
    case "macd":
      return macd(closes, p("fast"), p("slow"), p("signal"));
    case "atr":
      return { value: atr(candles, p("length")) };
  }
}
