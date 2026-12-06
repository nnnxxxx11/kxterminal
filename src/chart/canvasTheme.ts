// Colours for the footprint and heatmap canvases, read from the app's CSS tokens (App.css) so they
// follow the dark / light theme. Design: docs/design/2026-12-06-claude-design (Footprint, Liquidity).

export type CanvasTheme = {
  bg: string;
  text: string;
  text2: string;
  muted: string;
  border: string;
  borderStrong: string;
  tag: string;
  raised: string;
  up: string;
  down: string;
  font: string;
  mono: string;
  light: boolean;
  /** "r,g,b" of the text colour, for translucent greys. */
  textRgb: string;
  /** 256-entry grayscale ramp for heat intensity, [r,g,b] per level. */
  ramp: [number, number, number][];
};

/** Heat ramp stops from the design (`--hm1` … `--hm8`). */
const RAMP_DARK = ["#16181a", "#1e2122", "#292d2e", "#3a3f41", "#545a5d", "#7a8083", "#aeb3b5", "#e6e6e3"];
const RAMP_LIGHT = ["#eeeeec", "#e0e0dd", "#cdcdca", "#b0b3b4", "#8d9193", "#686c6f", "#3d4143", "#121313"];

function hexRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function buildRamp(stops: string[]): [number, number, number][] {
  const rgb = stops.map(hexRgb);
  const out: [number, number, number][] = [];
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (rgb.length - 1);
    const k = Math.min(rgb.length - 2, Math.floor(t));
    const f = t - k;
    const [a, b] = [rgb[k], rgb[k + 1]];
    out.push([0, 1, 2].map((j) => Math.round(a[j] + (b[j] - a[j]) * f)) as [number, number, number]);
  }
  return out;
}

let cached: { key: string; theme: CanvasTheme } | null = null;

/** Current theme; recomputed only when the app's shade or the up/down colours change. */
export function canvasTheme(): CanvasTheme {
  const root = typeof document !== "undefined" ? document.documentElement : undefined;
  // Tests run without a real DOM: fall back to the dark tokens.
  const css = root && typeof getComputedStyle === "function" ? getComputedStyle(root) : null;
  const v = (name: string, fallback: string) => css?.getPropertyValue(name).trim() || fallback;
  const key = `${root?.dataset?.shade ?? ""}|${v("--up", "")}|${v("--down", "")}|${v("--bg-chart", "")}`;
  if (cached?.key === key) return cached.theme;
  const light = v("--scheme", "dark") === "light";
  const text = v("--text", "#ecece9");
  const theme: CanvasTheme = {
    bg: v("--bg-chart", "#0c0d0e"),
    text,
    text2: v("--text-2", "#a8abad"),
    muted: v("--muted", "#7c8083"),
    border: v("--border", "#26292a"),
    borderStrong: v("--border-strong", "#383c3e"),
    tag: v("--panel-3", "#252829"),
    raised: v("--panel-2", "#17191a"),
    up: v("--up", "#089981"),
    down: v("--down", "#f23645"),
    font: v("--font", "system-ui, sans-serif"),
    mono: v("--mono", "ui-monospace, monospace"),
    light,
    textRgb: hexRgb(text).join(","),
    ramp: buildRamp(light ? RAMP_LIGHT : RAMP_DARK),
  };
  cached = { key, theme };
  return theme;
}

/** Text colour at an alpha, e.g. faint grid lines and volume cells. */
export const ink = (th: CanvasTheme, alpha: number) => `rgba(${th.textRgb},${alpha})`;

/** A hex colour at an alpha. */
export function alpha(hex: string, a: number): string {
  const [r, g, b] = hexRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}
