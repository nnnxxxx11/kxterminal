// Technical indicators: definitions (what the settings dialog shows) and the maths.
// Every calculation returns arrays aligned with the candles; `null` where there is not
// enough history yet. Pure functions, unit-tested against hand-checked values.

import type { Candle } from "../lib/market";
import { sessionBoxes, type SessionBox, type SessionDef } from "./indicatorMath";
import { zoneOffsetMinutes } from "./scale";
import { adx, cci, donchian, fvgs, hma, ichimoku, mfi, obv, pivots, psar, roc, stochRsi, stochastic, supertrend, williamsR, wma, type Fvg } from "./indicatorMath";

export type Series = (number | null)[];

export type IndicatorType =
  | "sma" | "ema" | "wma" | "hma" | "vwap" | "bb" | "keltner" | "donchian" | "ichimoku" | "supertrend" | "psar" | "pivots"
  | "rsi" | "macd" | "stoch" | "stochrsi" | "cci" | "adx" | "willr" | "roc" | "mfi" | "obv" | "atr" | "fvg" | "sessions" | "dol" | "formula";

/** A user-added indicator instance (saved in settings.json). */
export type IndicatorConfig = {
  id: string;
  type: IndicatorType;
  params: Record<string, number>;
  /** One colour per output, by output key. */
  colors: Record<string, string>;
  visible: boolean;
  /** Formula indicator only: the formula text (src/formula). */
  formula?: string;
};

/** Number input, or a checkbox (`bool`, 0/1) or a choice list (`options`). */
type ParamDef = {
  key: string; label: string; default: number; min: number; max: number; step?: number;
  bool?: boolean;
  options?: { value: number; label: string }[];
};
/** line; histogram; dots (Parabolic SAR); step = horizontal segments that jump (pivots). */
type OutputDef = { key: string; label: string; style: "line" | "histogram" | "dots" | "step" | "zone" | "marker" };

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
  /** Shade between two outputs (bands, Ichimoku cloud). `updown`: up colour where a ≥ b, else down. */
  fill?: { a: string; b: string; updown?: boolean };
  /** Default colours per output (otherwise the monochrome palette). */
  colors?: Record<string, string>;
  group: "Trend" | "Momentum" | "Volatility" | "Volume" | "Custom";
};

const length = (d: number, max = 500): ParamDef => ({ key: "length", label: "Length", default: d, min: 1, max });

const num = (key: string, label: string, d: number, min: number, max: number, step?: number): ParamDef => ({ key, label, default: d, min, max, step });
const line = (key: string, label: string): OutputDef => ({ key, label, style: "line" });
const UP = "#089981";
const DOWN = "#f23645";

export const INDICATORS: IndicatorDef[] = [
  { type: "sma", group: "Trend", name: "Moving Average (SMA)", short: "SMA", placement: "overlay", params: [length(20)], outputs: [{ key: "value", label: "SMA", style: "line" }] },
  { type: "ema", group: "Trend", name: "Exponential Moving Average (EMA)", short: "EMA", placement: "overlay", params: [length(20)], outputs: [{ key: "value", label: "EMA", style: "line" }] },
  { type: "wma", group: "Trend", name: "Weighted Moving Average (WMA)", short: "WMA", placement: "overlay", params: [length(20)], outputs: [line("value", "WMA")] },
  { type: "hma", group: "Trend", name: "Hull Moving Average", short: "HMA", placement: "overlay", params: [length(9)], outputs: [line("value", "HMA")] },
  { type: "vwap", group: "Volume", name: "VWAP (daily)", short: "VWAP", placement: "overlay", params: [], outputs: [{ key: "value", label: "VWAP", style: "line" }] },
  {
    type: "ichimoku", group: "Trend", name: "Ichimoku Cloud", short: "Ichimoku", placement: "overlay",
    params: [num("conv", "Conversion", 9, 1, 200), num("base", "Base", 26, 1, 300), num("spanB", "Span B", 52, 1, 500), num("disp", "Displacement", 26, 1, 300)],
    outputs: [line("tenkan", "Conversion"), line("kijun", "Base"), line("lagging", "Lagging"), line("spanA", "Span A"), line("spanB", "Span B")],
    fill: { a: "spanA", b: "spanB", updown: true },
    colors: { tenkan: "#d1d4dc", kijun: "#ffffff", lagging: "#5d606b", spanA: UP, spanB: DOWN },
  },
  {
    type: "supertrend", group: "Trend", name: "Supertrend", short: "Supertrend", placement: "overlay",
    params: [num("atr", "ATR length", 10, 1, 200), num("factor", "Factor", 3, 0.1, 20, 0.1)],
    outputs: [line("up", "Up trend"), line("down", "Down trend")],
    colors: { up: UP, down: DOWN },
  },
  {
    type: "psar", group: "Trend", name: "Parabolic SAR", short: "SAR", placement: "overlay",
    params: [num("start", "Start", 0.02, 0.001, 1, 0.001), num("inc", "Increment", 0.02, 0.001, 1, 0.001), num("max", "Maximum", 0.2, 0.01, 1, 0.01)],
    outputs: [{ key: "value", label: "SAR", style: "dots" }],
  },
  {
    type: "pivots", group: "Trend", name: "Pivot Points (classic)", short: "Pivots", placement: "overlay", params: [],
    outputs: [
      { key: "r3", label: "R3", style: "step" }, { key: "r2", label: "R2", style: "step" }, { key: "r1", label: "R1", style: "step" },
      { key: "p", label: "P", style: "step" },
      { key: "s1", label: "S1", style: "step" }, { key: "s2", label: "S2", style: "step" }, { key: "s3", label: "S3", style: "step" },
    ],
    colors: { r3: "#5d606b", r2: "#787b86", r1: "#a3a6af", p: "#ffffff", s1: "#a3a6af", s2: "#787b86", s3: "#5d606b" },
  },
  {
    type: "bb",
    group: "Volatility",
    fill: { a: "upper", b: "lower" },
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
    group: "Momentum",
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
    group: "Momentum",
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
  {
    type: "fvg", group: "Trend", name: "Fair Value Gaps (auto)", short: "FVG", placement: "overlay",
    params: [
      num("minPct", "Min gap size (% of price)", 0, 0, 10, 0.01),
      { key: "fill", label: "Filled when", default: 2, min: 0, max: 2, options: [{ value: 0, label: "Touched" }, { value: 1, label: "50% filled" }, { value: 2, label: "Fully filled" }] },
      { key: "shrink", label: "Shrink as price fills it", default: 1, min: 0, max: 1, bool: true },
      { key: "showFilled", label: "Show filled gaps", default: 0, min: 0, max: 1, bool: true },
      num("max", "Max open gaps shown", 30, 1, 500),
    ],
    // Zones, not lines: colours only (no values for the legend or alerts).
    outputs: [{ key: "bull", label: "Bullish", style: "zone" }, { key: "bear", label: "Bearish", style: "zone" }],
    colors: { bull: UP, bear: DOWN },
  },
  {
    type: "dol", group: "Trend", name: "Draw on Liquidity (DOL)", short: "DOL", placement: "overlay",
    params: [
      { key: "view", label: "Display", default: 0, min: 0, max: 1, options: [{ value: 0, label: "Clean: target and the level on the other side" }, { value: 1, label: "Full: every level, zone and the bias table" }] },
      { key: "mode", label: "Trading mode (bias timeframes)", default: 1, min: 0, max: 2, options: [{ value: 0, label: "Scalping (4h / 1h / 5m)" }, { value: 1, label: "Day trading (1D / 4h / 15m)" }, { value: 2, label: "Swing (1W / 1D / 4h)" }] },
      num("strength", "Swing strength (bars each side)", 5, 1, 30),
      num("maxAtr", "Max distance (ATR)", 6, 0.5, 50, 0.5),
      num("halfLife", "Freshness half-life (bars)", 120, 5, 2000),
      num("pool", "Levels tracked", 40, 5, 200),
      num("candidates", "Other levels shown", 4, 0, 20),
      num("horizon", "Probability of touch: bars ahead", 50, 1, 1000),
      num("minPot", "Min probability of touch to show (%)", 0, 0, 95),
      { key: "ifvg", label: "Inversion FVGs", default: 1, min: 0, max: 1, bool: true },
      num("ifvgCloses", "Closes inside before an inversion FVG is dropped", 3, 1, 20),
      num("ifvgMax", "Inversion FVGs shown (newest)", 5, 0, 50),
      num("obMax", "Order blocks / breakers shown (newest)", 5, 0, 50),
      { key: "lvn", label: "Low volume nodes", default: 0, min: 0, max: 1, bool: true },
      num("lvnBars", "Low volume nodes: bars in the profile", 300, 50, 5000),
      num("ghosts", "Ghost trail (past targets)", 5, 0, 30),
      { key: "table", label: "Bias table", default: 1, min: 0, max: 1, bool: true },
    ],
    // Zones, not lines: colours only.
    outputs: [{ key: "above", label: "Target above (buy-side)", style: "zone" }, { key: "below", label: "Target below (sell-side)", style: "zone" }],
    colors: { above: UP, below: DOWN },
  },
  {
    type: "sessions", group: "Trend", name: "Trading Sessions (Asia, London, New York)", short: "Sessions", placement: "overlay",
    params: [
      { key: "asia", label: "Asia (Tokyo)", default: 1, min: 0, max: 1, bool: true },
      num("asiaFrom", "Asia from (Tokyo time, 9 = 09:00)", 9, 0, 23.75, 0.25),
      num("asiaTo", "Asia to", 18, 0, 24, 0.25),
      { key: "london", label: "London", default: 1, min: 0, max: 1, bool: true },
      num("londonFrom", "London from (London time)", 8, 0, 23.75, 0.25),
      num("londonTo", "London to", 16.5, 0, 24, 0.25),
      { key: "ny", label: "New York", default: 1, min: 0, max: 1, bool: true },
      num("nyFrom", "New York from (New York time)", 8, 0, 23.75, 0.25),
      num("nyTo", "New York to", 17, 0, 24, 0.25),
      { key: "range", label: "Box = session high / low (off: full-height band)", default: 1, min: 0, max: 1, bool: true },
      { key: "labels", label: "Session names", default: 1, min: 0, max: 1, bool: true },
      { key: "labelRange", label: "Show session range in the label", default: 0, min: 0, max: 1, bool: true },
      num("opacity", "Fill opacity %", 8, 0, 100, 1),
      { key: "border", label: "Border", default: 0, min: 0, max: 2, options: [{ value: 0, label: "Solid" }, { value: 1, label: "Dashed" }, { value: 2, label: "None" }] },
      { key: "mid", label: "Middle line (50% of the range)", default: 0, min: 0, max: 1, bool: true },
      { key: "openLine", label: "Session open price line", default: 0, min: 0, max: 1, bool: true },
      { key: "extend", label: "Extend latest high / low to the right", default: 0, min: 0, max: 1, bool: true },
      num("days", "Days shown (0 = all)", 0, 0, 365, 1),
    ],
    outputs: [{ key: "asia", label: "Asia", style: "zone" }, { key: "london", label: "London", style: "zone" }, { key: "ny", label: "New York", style: "zone" }],
    // Distinct hues (not green / red, which mean price direction) so they read on any background.
    colors: { asia: "#2962ff", london: "#ff9800", ny: "#9c27b0" },
  },
  {
    type: "formula", group: "Custom", name: "Formula (write your own)", short: "Formula", placement: "overlay",
    params: [{ key: "pane", label: "Own pane below the chart", default: 0, min: 0, max: 1, bool: true }],
    // A number draws a line; a condition (like close > open) draws a marker on each bar where it is true.
    outputs: [{ key: "value", label: "Value", style: "line" }, { key: "signal", label: "Signal", style: "marker" }],
    colors: { value: "#2962ff", signal: "#ff9800" },
  },
  { type: "atr", group: "Volatility", name: "Average True Range (ATR)", short: "ATR", placement: "pane", params: [length(14)], outputs: [{ key: "value", label: "ATR", style: "line" }] },
  {
    type: "keltner", group: "Volatility", name: "Keltner Channels", short: "KC", placement: "overlay",
    params: [length(20), num("mult", "Multiplier", 2, 0.1, 10, 0.1), num("atr", "ATR length", 10, 1, 200)],
    outputs: [line("basis", "Basis"), line("upper", "Upper"), line("lower", "Lower")],
    fill: { a: "upper", b: "lower" },
  },
  {
    type: "donchian", group: "Volatility", name: "Donchian Channels", short: "DC", placement: "overlay",
    params: [length(20)], outputs: [line("basis", "Basis"), line("upper", "Upper"), line("lower", "Lower")],
    fill: { a: "upper", b: "lower" },
  },
  {
    type: "stoch", group: "Momentum", name: "Stochastic", short: "Stoch", placement: "pane",
    params: [num("k", "%K length", 14, 1, 200), num("smooth", "%K smoothing", 1, 1, 50), num("d", "%D smoothing", 3, 1, 50)],
    outputs: [line("k", "%K"), line("d", "%D")], range: [0, 100], levels: [20, 80],
  },
  {
    type: "stochrsi", group: "Momentum", name: "Stochastic RSI", short: "Stoch RSI", placement: "pane",
    params: [num("rsi", "RSI length", 14, 1, 200), num("stoch", "Stochastic length", 14, 1, 200), num("k", "K", 3, 1, 50), num("d", "D", 3, 1, 50)],
    outputs: [line("k", "K"), line("d", "D")], range: [0, 100], levels: [20, 80],
  },
  { type: "cci", group: "Momentum", name: "Commodity Channel Index (CCI)", short: "CCI", placement: "pane", params: [length(20)], outputs: [line("value", "CCI")], levels: [-100, 100] },
  {
    type: "adx", group: "Trend", name: "ADX / DMI", short: "ADX", placement: "pane",
    params: [num("di", "DI length", 14, 1, 200), num("adx", "ADX smoothing", 14, 1, 200)],
    outputs: [line("adx", "ADX"), line("plus", "+DI"), line("minus", "−DI")], levels: [25],
    colors: { adx: "#ffffff", plus: UP, minus: DOWN },
  },
  { type: "willr", group: "Momentum", name: "Williams %R", short: "%R", placement: "pane", params: [length(14)], outputs: [line("value", "%R")], range: [-100, 0], levels: [-80, -20] },
  { type: "roc", group: "Momentum", name: "Rate of Change (ROC)", short: "ROC", placement: "pane", params: [length(9)], outputs: [line("value", "ROC")], levels: [0] },
  { type: "mfi", group: "Volume", name: "Money Flow Index (MFI)", short: "MFI", placement: "pane", params: [length(14)], outputs: [line("value", "MFI")], range: [0, 100], levels: [20, 80] },
  { type: "obv", group: "Volume", name: "On Balance Volume (OBV)", short: "OBV", placement: "pane", params: [], outputs: [line("value", "OBV")] },
];

export const indicatorDef = (type: IndicatorType) => INDICATORS.find((d) => d.type === type)!;

/** Over the candles or in its own pane (a formula can be either). */
export const placementOf = (c: IndicatorConfig): "overlay" | "pane" =>
  c.type === "formula" ? ((c.params.pane ?? 0) >= 0.5 ? "pane" : "overlay") : indicatorDef(c.type).placement;

/** Default line colours: monochrome (owner's rule), then greys. Users can change them. */
const PALETTE = ["#ffffff", "#131722", "#d1d4dc", "#5d606b", "#f0f0f2", "#2a2e39"];

export function newIndicator(type: IndicatorType, existing: IndicatorConfig[]): IndicatorConfig {
  const def = indicatorDef(type);
  const params = Object.fromEntries(def.params.map((p) => [p.key, p.default]));
  const offset = existing.length;
  const colors = Object.fromEntries(def.outputs.map((o, i) => [o.key, PALETTE[(offset + i) % PALETTE.length]]));
  if (type === "macd") colors.hist = "#8a8a94";
  Object.assign(colors, def.colors ?? {});
  if (type === "formula") return { id: Math.random().toString(36).slice(2, 10), type, params, colors, visible: true, formula: "ema(close, 20)" };
  return { id: Math.random().toString(36).slice(2, 10), type, params, colors, visible: true };
}

/** "EMA 50", "BB 20 2", "MACD 12 26 9" */
export function indicatorTitle(c: IndicatorConfig): string {
  const def = indicatorDef(c.type);
  if (c.type === "formula") return c.formula?.trim() || "Formula";
  // Switches and choices are settings, not part of the name ("FVG 0.1", not "FVG 0.1 2 1 0 30").
  return [def.short, ...def.params.filter((p) => !p.bool && !p.options && !(def.type === "fvg" && p.key === "max") && def.type !== "sessions" && def.type !== "dol").map((p) => c.params[p.key] ?? p.default)].join(" ");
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
    const cfg: IndicatorConfig = { id: typeof src.id === "string" ? src.id : base.id, type: def.type, params, colors, visible: src.visible !== false };
    if (def.type === "formula") cfg.formula = typeof src.formula === "string" ? src.formula.slice(0, 500) : base.formula;
    return [cfg];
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

/** FVG zones for an "fvg" indicator config. */
export function fvgZones(cfg: IndicatorConfig, candles: Candle[]): Fvg[] {
  const v = (k: string) => cfg.params[k] ?? indicatorDef("fvg").params.find((x) => x.key === k)!.default;
  return fvgs(candles, { minPct: v("minPct"), fill: Math.round(v("fill")) as 0 | 1 | 2, shrink: v("shrink") >= 0.5 });
}

/** Session boxes for a "sessions" indicator config. */
export function sessionZones(cfg: IndicatorConfig, candles: Candle[]): SessionBox[] {
  const v = (k: string) => cfg.params[k] ?? indicatorDef("sessions").params.find((x) => x.key === k)!.default;
  const defs: SessionDef[] = [];
  if (v("asia") >= 0.5) defs.push({ key: "asia", name: "Asia", zone: "Asia/Tokyo", from: v("asiaFrom"), to: v("asiaTo") });
  if (v("london") >= 0.5) defs.push({ key: "london", name: "London", zone: "Europe/London", from: v("londonFrom"), to: v("londonTo") });
  if (v("ny") >= 0.5) defs.push({ key: "ny", name: "New York", zone: "America/New_York", from: v("nyFrom"), to: v("nyTo") });
  return sessionBoxes(candles, defs, zoneOffsetMinutes);
}

/** All outputs of one indicator for these candles, keyed by output key. */
/**
 * Formula evaluator, registered by src/formula/formula.ts (it imports this module, so importing it
 * back here would be circular).
 */
let formulaRunner: ((text: string, candles: Candle[]) => { kind: "num" | "bool"; v: Series }) | null = null;
export const setFormulaRunner = (f: typeof formulaRunner) => {
  formulaRunner = f;
};

export function compute(cfg: IndicatorConfig, candles: Candle[]): Record<string, Series> {
  if (cfg.type === "formula") {
    if (!formulaRunner) return {};
    try {
      const r = formulaRunner(cfg.formula ?? "", candles);
      const pane = (cfg.params.pane ?? 0) >= 0.5;
      // Conditions: a marker under the bar (in a pane: at 1) wherever it is true.
      return r.kind === "num" ? { value: r.v } : { signal: r.v.map((x, i) => (x === 1 ? (pane ? 1 : candles[i].low) : null)) };
    } catch {
      return {};
    }
  }
  const closes = candles.map((c) => c.close);
  const p = (k: string) => Math.max(1, Math.round(cfg.params[k] ?? indicatorDef(cfg.type).params.find((x) => x.key === k)!.default));
  /** Raw (not rounded) number parameter. */
  const f = (k: string) => cfg.params[k] ?? indicatorDef(cfg.type).params.find((x) => x.key === k)!.default;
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
    case "wma":
      return { value: wma(closes, p("length")) };
    case "hma":
      return { value: hma(closes, p("length")) };
    case "ichimoku":
      return ichimoku(candles, p("conv"), p("base"), p("spanB"), p("disp"));
    case "supertrend":
      return supertrend(candles, p("atr"), f("factor"));
    case "psar":
      return { value: psar(candles, f("start"), f("inc"), f("max")) };
    case "pivots":
      return pivots(candles);
    case "keltner": {
      const basis = ema(closes, p("length"));
      const a = atr(candles, p("atr"));
      const m = f("mult");
      return {
        basis,
        upper: basis.map((b, i) => (b == null || a[i] == null ? null : b + m * a[i]!)),
        lower: basis.map((b, i) => (b == null || a[i] == null ? null : b - m * a[i]!)),
      };
    }
    case "donchian":
      return donchian(candles, p("length"));
    case "stoch":
      return stochastic(candles, p("k"), p("smooth"), p("d"));
    case "stochrsi":
      return stochRsi(rsi(closes, p("rsi")), p("stoch"), p("k"), p("d"));
    case "cci":
      return { value: cci(candles, p("length")) };
    case "adx":
      return adx(candles, p("di"), p("adx"));
    case "willr":
      return { value: williamsR(candles, p("length")) };
    case "roc":
      return { value: roc(closes, p("length")) };
    case "mfi":
      return { value: mfi(candles, p("length")) };
    case "obv":
      return { value: obv(candles) };
    case "fvg":
    case "sessions":
    case "dol":
      return {}; // drawn as zones (fvgZones / sessionZones), not series
  }
}

// Dev only: reload the page on change (see engine.ts).
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());
