// Formula language: one-line rules like "EMA(20) crosses above SMA(50) and RSI(14) < 70".
// Parsed once, evaluated over a candle series bar by bar (vectorised). Used for chart plots,
// alerts, the screener and backtests. Indicators come from the same code as the chart's.

import type { Candle } from "../lib/market";
import { INDICATORS, compute, indicatorDef, setFormulaRunner, type IndicatorType, type Series } from "../chart/indicators";
import { rmaS, smaS, wma as wmaS } from "../chart/indicatorMath";

export class FormulaError extends Error {
  constructor(message: string, public pos: number) {
    super(message);
  }
}

// ---- Tokens ------------------------------------------------------------------------

type Tok = { t: "num" | "id" | "op" | "eof"; v: string; pos: number };
const OPS = ["<=", ">=", "==", "!=", "<", ">", "=", "+", "-", "*", "/", "(", ")", "[", "]", ","];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)/.exec(src.slice(i))!;
      if (!m) throw new FormulaError(`Unexpected "${c}"`, i);
      out.push({ t: "num", v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    if (/[a-z_]/i.test(c)) {
      const m = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?/i.exec(src.slice(i))!;
      out.push({ t: "id", v: m[0].toLowerCase(), pos: i });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new FormulaError(`Unexpected "${c}"`, i);
    out.push({ t: "op", v: op, pos: i });
    i += op.length;
  }
  out.push({ t: "eof", v: "", pos: src.length });
  return out;
}

// ---- Syntax tree -------------------------------------------------------------------

export type Node =
  | { k: "num"; v: number; pos: number }
  | { k: "id"; name: string; pos: number }
  | { k: "call"; name: string; args: Node[]; pos: number }
  | { k: "index"; of: Node; n: number; pos: number }
  | { k: "neg"; of: Node; pos: number }
  | { k: "not"; of: Node; pos: number }
  | { k: "bin"; op: string; a: Node; b: Node; pos: number };

const KEYWORDS = new Set(["and", "or", "not", "crosses", "above", "below"]);

export function parse(src: string): Node {
  if (!src.trim()) throw new FormulaError("Type a formula", 0);
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek().t === "op" && peek().v === v;
  const isWord = (v: string) => peek().t === "id" && peek().v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new FormulaError(`Expected "${v}"`, peek().pos);
    p++;
  };

  const or = (): Node => {
    let a = and();
    while (isWord("or")) {
      const pos = toks[p++].pos;
      a = { k: "bin", op: "or", a, b: and(), pos };
    }
    return a;
  };
  const and = (): Node => {
    let a = not();
    while (isWord("and")) {
      const pos = toks[p++].pos;
      a = { k: "bin", op: "and", a, b: not(), pos };
    }
    return a;
  };
  const not = (): Node => {
    if (isWord("not")) {
      const pos = toks[p++].pos;
      return { k: "not", of: not(), pos };
    }
    return cmp();
  };
  const cmp = (): Node => {
    const a = add();
    const t = peek();
    if (t.t === "op" && ["<", ">", "<=", ">=", "==", "!=", "="].includes(t.v)) {
      p++;
      return { k: "bin", op: t.v === "=" ? "==" : t.v, a, b: add(), pos: t.pos };
    }
    if (isWord("crosses")) {
      p++;
      let op = "crosses";
      if (isWord("above")) (op = "crosses above"), p++;
      else if (isWord("below")) (op = "crosses below"), p++;
      return { k: "bin", op, a, b: add(), pos: t.pos };
    }
    return a;
  };
  const add = (): Node => {
    let a = mul();
    while (isOp("+") || isOp("-")) {
      const t = toks[p++];
      a = { k: "bin", op: t.v, a, b: mul(), pos: t.pos };
    }
    return a;
  };
  const mul = (): Node => {
    let a = unary();
    while (isOp("*") || isOp("/")) {
      const t = toks[p++];
      a = { k: "bin", op: t.v, a, b: unary(), pos: t.pos };
    }
    return a;
  };
  const unary = (): Node => {
    if (isOp("-")) {
      const pos = toks[p++].pos;
      const of = unary();
      return of.k === "num" ? { ...of, v: -of.v } : { k: "neg", of, pos };
    }
    return postfix();
  };
  const postfix = (): Node => {
    let n = primary();
    while (isOp("[")) {
      const pos = toks[p++].pos;
      const t = peek();
      if (t.t !== "num" || !/^\d+$/.test(t.v)) throw new FormulaError("Expected a whole number of bars back, like close[1]", t.pos);
      p++;
      expect("]");
      n = { k: "index", of: n, n: Number(t.v), pos };
    }
    return n;
  };
  const primary = (): Node => {
    const t = peek();
    if (t.t === "num") {
      p++;
      return { k: "num", v: Number(t.v), pos: t.pos };
    }
    if (isOp("(")) {
      p++;
      const e = or();
      expect(")");
      return e;
    }
    if (t.t === "id" && !KEYWORDS.has(t.v)) {
      p++;
      if (isOp("(")) {
        p++;
        const args: Node[] = [];
        if (!isOp(")")) {
          args.push(or());
          while (isOp(",")) {
            p++;
            args.push(or());
          }
        }
        expect(")");
        return { k: "call", name: t.v, args, pos: t.pos };
      }
      return { k: "id", name: t.v, pos: t.pos };
    }
    throw new FormulaError(t.t === "eof" ? "The formula ends too early" : `Unexpected "${t.v}"`, t.pos);
  };

  const root = or();
  if (peek().t !== "eof") throw new FormulaError(`Unexpected "${peek().v}"`, peek().pos);
  return root;
}

// ---- Names ---------------------------------------------------------------------------

export type HelpItem = { name: string; insert: string; info: string };

const PRICE: Record<string, (c: Candle) => number> = {
  open: (c) => c.open,
  high: (c) => c.high,
  low: (c) => c.low,
  close: (c) => c.close,
  volume: (c) => c.volume,
  hl2: (c) => (c.high + c.low) / 2,
  hlc3: (c) => (c.high + c.low + c.close) / 3,
  ohlc4: (c) => (c.open + c.high + c.low + c.close) / 4,
  hour: (c) => new Date(c.time).getHours(),
  minute: (c) => new Date(c.time).getMinutes(),
  dayofweek: (c) => ((new Date(c.time).getDay() + 6) % 7) + 1,
};

/** Functions on any series: name(source, length). The source defaults to close. */
const SERIES_FNS: Record<string, { info: string; len: number | null }> = {
  sma: { info: "Simple moving average", len: 20 },
  ema: { info: "Exponential moving average", len: 20 },
  wma: { info: "Weighted moving average", len: 20 },
  rma: { info: "Wilder's moving average", len: 14 },
  rsi: { info: "Relative strength index", len: 14 },
  roc: { info: "Rate of change in %", len: 9 },
  highest: { info: "Highest value over the last n bars", len: 20 },
  lowest: { info: "Lowest value over the last n bars", len: 20 },
  sum: { info: "Sum over the last n bars", len: 20 },
  stdev: { info: "Standard deviation over n bars", len: 20 },
  change: { info: "Change since n bars ago", len: 1 },
};
const MATH_FNS: Record<string, string> = {
  abs: "Absolute value",
  min: "Smaller of two values",
  max: "Larger of two values",
  round: "Round to whole number",
};

/** Built-in indicators callable by type, e.g. macd(12, 26, 9) or bb.upper(20, 2). */
const INDICATOR_FNS = INDICATORS.filter((d) => !["fvg", "sessions", "dol", "formula"].includes(d.type) && !(d.type in SERIES_FNS));
const numParams = (type: IndicatorType) => indicatorDef(type).params.filter((p) => !p.bool && !p.options);

export const FORMULA_HELP: HelpItem[] = [
  ...Object.keys(PRICE).map((n) => ({ name: n, insert: n, info: n === "dayofweek" ? "Day of week, 1 Monday to 7 Sunday" : n === "hour" || n === "minute" ? `Bar ${n} (your time)` : `Bar ${n}` })),
  ...Object.entries(SERIES_FNS).map(([n, f]) => ({ name: n, insert: `${n}(close, ${f.len})`, info: f.info })),
  ...INDICATOR_FNS.flatMap((d) => {
    const ps = numParams(d.type);
    const args = ps.map((p) => p.default).join(", ");
    const outs = d.outputs.filter((o) => o.style !== "zone");
    return outs.map((o, i) => {
      const name = i === 0 ? d.type : `${d.type}.${o.key.toLowerCase()}`;
      return { name, insert: `${name}(${args})`, info: outs.length > 1 ? `${d.name}: ${o.label}` : d.name };
    });
  }),
  ...Object.entries(MATH_FNS).map(([n, info]) => ({ name: n, insert: `${n}()`, info })),
  { name: "crosses above", insert: "crosses above ", info: "Was below on the previous bar, above now" },
  { name: "crosses below", insert: "crosses below ", info: "Was above on the previous bar, below now" },
  { name: "and", insert: "and ", info: "Both are true" },
  { name: "or", insert: "or ", info: "Either is true" },
  { name: "not", insert: "not ", info: "Opposite" },
];

// ---- Evaluation ----------------------------------------------------------------------

export type Value = { kind: "num" | "bool"; v: (number | null)[]; constant?: number };

const map2 = (a: Value, b: Value, f: (x: number, y: number) => number | null, kind: Value["kind"]): Value => ({
  kind,
  v: a.v.map((x, i) => (x == null || b.v[i] == null ? null : f(x, b.v[i]!))),
});

function emaS(s: Series, n: number): Series {
  const out: Series = new Array(s.length).fill(null);
  const k = 2 / (n + 1);
  let prev: number | null = null, seen = 0, sum = 0;
  for (let i = 0; i < s.length; i++) {
    const x = s[i];
    if (x == null) continue;
    if (prev == null) {
      sum += x;
      if (++seen === n) prev = sum / n;
      else continue;
    } else prev = x * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}
function windowFn(s: Series, n: number, f: (w: number[]) => number): Series {
  return s.map((_, i) => {
    if (i + 1 < n) return null;
    const w = s.slice(i + 1 - n, i + 1);
    return w.some((x) => x == null) ? null : f(w as number[]);
  });
}
function rsiS(s: Series, n: number): Series {
  const up: Series = s.map((x, i) => (i === 0 || x == null || s[i - 1] == null ? null : Math.max(0, x - s[i - 1]!)));
  const dn: Series = s.map((x, i) => (i === 0 || x == null || s[i - 1] == null ? null : Math.max(0, s[i - 1]! - x)));
  const au = rmaS(up, n), ad = rmaS(dn, n);
  return au.map((u, i) => (u == null || ad[i] == null ? null : ad[i] === 0 ? 100 : 100 - 100 / (1 + u / ad[i]!)));
}

function constArg(n: Node | undefined, what: string, fallback?: number): number {
  if (!n) {
    if (fallback == null) throw new FormulaError(`Missing ${what}`, 0);
    return fallback;
  }
  if (n.k !== "num") throw new FormulaError(`${what} must be a number`, n.pos);
  return n.v;
}

export function evaluate(node: Node, c: Candle[]): Value {
  const len = c.length;
  const ev = (n: Node): Value => evaluate(n, c);
  switch (node.k) {
    case "num":
      return { kind: "num", v: new Array(len).fill(node.v), constant: node.v };
    case "id": {
      const f = PRICE[node.name];
      if (!f) {
        if (INDICATOR_FNS.some((d) => d.type === node.name.split(".")[0]) || node.name in SERIES_FNS)
          return evaluate({ k: "call", name: node.name, args: [], pos: node.pos }, c);
        throw new FormulaError(`Unknown name "${node.name}"`, node.pos);
      }
      return { kind: "num", v: c.map(f) };
    }
    case "index": {
      const v = ev(node.of);
      return { kind: v.kind, v: v.v.map((_, i) => (i - node.n >= 0 ? v.v[i - node.n] : null)) };
    }
    case "neg": {
      const v = num(ev(node.of), node.pos);
      return { kind: "num", v: v.v.map((x) => (x == null ? null : -x)) };
    }
    case "not": {
      const v = bool(ev(node.of), node.pos);
      return { kind: "bool", v: v.v.map((x) => (x == null ? null : x ? 0 : 1)) };
    }
    case "bin": {
      const a = ev(node.a), b = ev(node.b);
      switch (node.op) {
        case "+": return map2(num(a, node.pos), num(b, node.pos), (x, y) => x + y, "num");
        case "-": return map2(num(a, node.pos), num(b, node.pos), (x, y) => x - y, "num");
        case "*": return map2(num(a, node.pos), num(b, node.pos), (x, y) => x * y, "num");
        case "/": return map2(num(a, node.pos), num(b, node.pos), (x, y) => (y === 0 ? null : x / y), "num");
        case "<": return map2(a, b, (x, y) => +(x < y), "bool");
        case ">": return map2(a, b, (x, y) => +(x > y), "bool");
        case "<=": return map2(a, b, (x, y) => +(x <= y), "bool");
        case ">=": return map2(a, b, (x, y) => +(x >= y), "bool");
        case "==": return map2(a, b, (x, y) => +(Math.abs(x - y) < 1e-12), "bool");
        case "!=": return map2(a, b, (x, y) => +(Math.abs(x - y) >= 1e-12), "bool");
        case "and": {
          const x = bool(a, node.pos), y = bool(b, node.pos);
          return { kind: "bool", v: x.v.map((p, i) => (p == null || y.v[i] == null ? (p === 0 || y.v[i] === 0 ? 0 : null) : p && y.v[i] ? 1 : 0)) };
        }
        case "or": {
          const x = bool(a, node.pos), y = bool(b, node.pos);
          return { kind: "bool", v: x.v.map((p, i) => (p === 1 || y.v[i] === 1 ? 1 : p == null || y.v[i] == null ? null : 0)) };
        }
        default: {
          // crosses / crosses above / crosses below
          const x = num(a, node.pos), y = num(b, node.pos);
          return {
            kind: "bool",
            v: x.v.map((p, i) => {
              const q = y.v[i], p0 = x.v[i - 1], q0 = y.v[i - 1];
              if (p == null || q == null || p0 == null || q0 == null) return null;
              const up = p0 <= q0 && p > q, down = p0 >= q0 && p < q;
              return +(node.op === "crosses above" ? up : node.op === "crosses below" ? down : up || down);
            }),
          };
        }
      }
    }
    case "call":
      return call(node, c);
  }
}

const num = (v: Value, pos: number): Value => {
  if (v.kind !== "num") throw new FormulaError("Expected a number here, not a true / false condition", pos);
  return v;
};
const bool = (v: Value, pos: number): Value => {
  if (v.kind !== "bool") throw new FormulaError("Expected a condition here (like close > open)", pos);
  return v;
};

function call(node: Extract<Node, { k: "call" }>, c: Candle[]): Value {
  const { name, args, pos } = node;
  if (name in MATH_FNS) {
    const vs = args.map((a) => num(evaluate(a, c), a.pos));
    if (name === "abs" || name === "round") {
      if (vs.length !== 1) throw new FormulaError(`${name}() takes one value`, pos);
      return { kind: "num", v: vs[0].v.map((x) => (x == null ? null : name === "abs" ? Math.abs(x) : Math.round(x))) };
    }
    if (vs.length !== 2) throw new FormulaError(`${name}() takes two values`, pos);
    return map2(vs[0], vs[1], name === "min" ? Math.min : Math.max, "num");
  }
  const sf = SERIES_FNS[name];
  if (sf) {
    // name(n) or name(source, n); the source defaults to close.
    const srcNode = args.length >= 2 || (args[0] && args[0].k !== "num") ? args[0] : null;
    const lenNode = srcNode ? args[1] : args[0];
    if (args.length > 2) throw new FormulaError(`${name}() takes a source and a length`, pos);
    const n = Math.round(constArg(lenNode, "Length", sf.len ?? undefined));
    if (n < 1 || n > 5000) throw new FormulaError("Length must be 1 to 5000", lenNode?.pos ?? pos);
    const s = srcNode ? num(evaluate(srcNode, c), srcNode.pos).v : c.map((k) => k.close);
    const out: Series =
      name === "sma" ? smaS(s, n)
        : name === "ema" ? emaS(s, n)
          : name === "wma" ? wmaS(s, n)
            : name === "rma" ? rmaS(s, n)
              : name === "rsi" ? rsiS(s, n)
                : name === "roc" ? s.map((x, i) => (x == null || i < n || !s[i - n] ? null : ((x - s[i - n]!) / s[i - n]!) * 100))
                  : name === "change" ? s.map((x, i) => (x == null || i < n || s[i - n] == null ? null : x - s[i - n]!))
                    : name === "highest" ? windowFn(s, n, (w) => Math.max(...w))
                      : name === "lowest" ? windowFn(s, n, (w) => Math.min(...w))
                        : name === "sum" ? windowFn(s, n, (w) => w.reduce((a, b) => a + b, 0))
                          : windowFn(s, n, (w) => {
                            const m = w.reduce((a, b) => a + b, 0) / w.length;
                            return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / w.length);
                          });
    return { kind: "num", v: out };
  }
  const [type, output] = name.split(".");
  const def = INDICATOR_FNS.find((d) => d.type === type);
  if (!def) throw new FormulaError(`Unknown function "${name}"`, pos);
  const outs = def.outputs.filter((o) => o.style !== "zone");
  const out = output ? outs.find((o) => o.key.toLowerCase() === output) : outs[0];
  if (!out) throw new FormulaError(`${type} has no "${output}". Use ${outs.map((o) => `${type}.${o.key.toLowerCase()}`).join(", ")}`, pos);
  const ps = numParams(def.type);
  if (args.length > ps.length) throw new FormulaError(`${type}() takes ${ps.length ? ps.map((p) => p.label.toLowerCase()).join(", ") : "no values"}`, pos);
  const params: Record<string, number> = Object.fromEntries(def.params.map((p) => [p.key, p.default]));
  args.forEach((a, i) => {
    const p = ps[i];
    const v = constArg(a, p.label);
    if (v < p.min || v > p.max) throw new FormulaError(`${p.label} must be ${p.min} to ${p.max}`, a.pos);
    params[p.key] = v;
  });
  const r = compute({ id: "formula", type: def.type, params, colors: {}, visible: true }, c);
  return { kind: "num", v: r[out.key] ?? new Array(c.length).fill(null) };
}

/** Parse and evaluate. Conditions come back as 1 / 0 (null while indicators warm up). */
export function runFormula(text: string, candles: Candle[]): Value {
  return evaluate(parse(text), candles);
}

/** Error text for a formula (checked against a short sample), or null when it is fine. */
export function formulaProblem(text: string): { message: string; pos: number } | null {
  try {
    const sample: Candle[] = Array.from({ length: 3 }, (_, i) => ({ time: i * 60_000, open: 1, high: 1, low: 1, close: 1, volume: 1 }) as Candle);
    runFormula(text, sample);
    return null;
  } catch (e) {
    return e instanceof FormulaError ? { message: e.message, pos: e.pos } : { message: String(e), pos: 0 };
  }
}

setFormulaRunner(runFormula);
