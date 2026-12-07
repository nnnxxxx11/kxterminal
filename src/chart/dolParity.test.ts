// The Rust copy of the DOL maths (src-tauri/src/market/dol.rs, used by alerts) is tested against
// the same fixture. Regenerate after changing dol.ts: UPDATE_DOL_FIXTURE=1 npx vitest run src/chart/dolParity.test.ts
import { describe, expect, it } from "vitest";
import type { Candle } from "../lib/market";
import { DOL_DEFAULTS, drawOnLiquidity, type DolLevel, type DolOptions } from "./dol";

// Node's fs, typed here (the app's tsconfig has no Node types).
type Fs = { readFileSync(p: URL, enc: "utf8"): string; writeFileSync(p: URL, s: string): void };
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

const FIXTURE = new URL("../../src-tauri/src/market/dol_fixture.json", import.meta.url);
const TF = 15 * 60_000;

/** Seeded random walk with occasional trends and jumps (gaps, breaks of structure). */
function candles(seed: number, n: number): Candle[] {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out: Candle[] = [];
  let p = 1000;
  for (let i = 0; i < n; i++) {
    const drift = Math.sin(i / 60) * 0.8;
    const jump = rnd() < 0.03 ? (rnd() - 0.5) * 30 : 0;
    const open = p;
    const close = Math.round((open + drift + (rnd() - 0.5) * 8 + jump) * 100) / 100;
    const high = Math.round((Math.max(open, close) + rnd() * 3) * 100) / 100;
    const low = Math.round((Math.min(open, close) - rnd() * 3) * 100) / 100;
    out.push({ time: Date.UTC(2026, 10, 2) + i * TF, open, high, low, close, volume: Math.round(rnd() * 1000) });
    p = close;
  }
  return out;
}

const level = (l: DolLevel) => ({ kind: l.kind, born: l.born, top: l.top, bottom: l.bottom, above: l.above, score: l.score });

function summary(c: Candle[], o: DolOptions) {
  const r = drawOnLiquidity(c, TF, o);
  return {
    target: r.target && level(r.target),
    pot: r.pot,
    sweptLive: r.sweptLive,
    candidates: r.candidates.map(level),
    ghosts: r.ghosts.map((g) => ({ ...level(g.level), end: g.end, why: g.why })),
    ifvgs: r.ifvgs.map((g) => ({ start: g.start, flip: g.flip, top: g.top, bottom: g.bottom, bull: g.bull })),
    blocks: r.blocks.map((b) => ({ start: b.start, flip: b.flip, top: b.top, bottom: b.bottom, bull: b.bull })),
    bias: r.bias.map((b) => [b.label, b.bias]),
  };
}

const CASES: { name: string; seed: number; bars: number; options: DolOptions }[] = [
  { name: "default", seed: 7, bars: 900, options: DOL_DEFAULTS },
  { name: "tight", seed: 42, bars: 700, options: { ...DOL_DEFAULTS, mode: 0, strength: 3, maxAtr: 3, halfLife: 40, pool: 20, candidates: 6, ghosts: 10, ifvgMax: 10, obMax: 10 } },
  { name: "swing", seed: 99, bars: 1200, options: { ...DOL_DEFAULTS, mode: 2, strength: 8, ifvgCloses: 1 } },
];

describe("DOL fixture shared with the Rust copy", () => {
  it("matches the saved results", async () => {
    const { readFileSync, writeFileSync } = (await import(/* @vite-ignore */ "node:fs" as string)) as Fs;
    const now = CASES.map((k) => ({ name: k.name, options: k.options, candles: candles(k.seed, k.bars), expected: summary(candles(k.seed, k.bars), k.options) }));
    if (env.UPDATE_DOL_FIXTURE) writeFileSync(FIXTURE, JSON.stringify(now));
    const saved = JSON.parse(readFileSync(FIXTURE, "utf8"));
    expect(now).toEqual(saved);
    // The cases are only useful if they exercise every part.
    for (const k of now) expect(k.expected.target).not.toBeNull();
    expect(now.some((k) => k.expected.ghosts.length > 0)).toBe(true);
    expect(now.some((k) => k.expected.ifvgs.length > 0)).toBe(true);
    expect(now.some((k) => k.expected.blocks.some((b) => b.flip != null))).toBe(true);
  });
});
