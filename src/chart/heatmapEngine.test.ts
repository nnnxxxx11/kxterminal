import { afterEach, describe, expect, it, vi } from "vitest";
import { AXIS, DEFAULT_SPAN, HeatmapEngine, MIN_SPAN, PROFILE, lastValue, timeTicks, type HeatmapViewport } from "./heatmapEngine";
import { demoHeatmap, type Heatmap } from "../lib/heatmap";

const charts: HeatmapEngine[] = [];
afterEach(() => {
  charts.splice(0).forEach((chart) => chart.destroy());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const NOW = 1_800_000_000_000;
const W = 900,
  H = 600;
const plotW = W - AXIS - PROFILE;

function surface() {
  const texts: string[] = [],
    fills: string[] = [],
    images: { x: number; y: number; w: number; h: number }[] = [],
    arcs: { x: number; y: number; r: number }[] = [];
  const ctx: Record<string, unknown> = {
    fillStyle: "",
    strokeStyle: "",
    fillText: (text: string) => texts.push(text),
    fillRect: () => fills.push(ctx.fillStyle as string),
    drawImage: (_i: unknown, x: number, y: number, w: number, h: number) => images.push({ x, y, w, h }),
    arc: (x: number, y: number, r: number) => arcs.push({ x, y, r }),
    measureText: (t: string) => ({ width: t.length * 6 }),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
  };
  for (const name of ["setTransform", "beginPath", "moveTo", "lineTo", "stroke", "fill", "save", "restore", "rect", "clip", "setLineDash", "putImageData"])
    ctx[name] = () => {};
  const listeners = new Map<string, (event: unknown) => void>();
  const rect = { left: 0, top: 0, width: W, height: H };
  const canvas = () => ({
    style: {},
    getContext: () => ctx,
    getBoundingClientRect: () => rect,
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
    remove: () => {},
  });
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.stubGlobal("document", { createElement: canvas });
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++next, callback);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const chart = new HeatmapEngine({ appendChild: () => {}, getBoundingClientRect: () => rect } as unknown as HTMLElement);
  let now = NOW;
  chart.now = () => now;
  charts.push(chart);
  const viewports: HeatmapViewport[] = [];
  chart.onViewport = (v) => viewports.push(v);
  const follows: boolean[] = [];
  chart.onFollow = (f) => follows.push(f);
  const render = () => {
    texts.length = 0;
    fills.length = 0;
    images.length = 0;
    arcs.length = 0;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((f) => f(0));
    return { texts: [...texts], fills: [...fills], images: [...images], arcs: [...arcs], viewport: chart.viewport() };
  };
  const event = (type: string, data: object) => listeners.get(type)!({ preventDefault() {}, pointerId: 1, ...data });
  const tick = (ms: number) => (now += ms);
  return { chart, render, event, viewports, follows, tick };
}
const data = (v: HeatmapViewport): Heatmap => demoHeatmap({ ...v, contrast: 1 }, NOW, 100_000);

describe("heatmap chart", () => {
  it("asks Rust for a live window sized to the plot, with automatic price range", () => {
    const { render, viewports } = surface();
    render();
    const v = viewports[0];
    expect(v.end - v.start).toBe(DEFAULT_SPAN);
    expect(v.end).toBeGreaterThanOrEqual(NOW);
    expect(v.end - NOW).toBeLessThan(DEFAULT_SPAN * 0.05);
    expect([v.low, v.high]).toEqual([0, 0]);
    expect(v.columns).toBe(Math.ceil(plotW / 2));
    expect(v.rows).toBe(Math.ceil((H - 36) / 2));
  });

  it("draws the grid where it belongs, trades, profile and price labels", () => {
    const { chart, render } = surface();
    const first = render();
    chart.setData(data(first.viewport));
    const drawn = render();
    expect(drawn.images).toHaveLength(1);
    expect(drawn.images[0].x).toBeCloseTo(0, 0);
    expect(drawn.images[0].w).toBeCloseTo(plotW, 0);
    expect(drawn.arcs.length).toBeGreaterThan(0);
    expect(drawn.fills.some((f) => f === "rgba(236,236,233,0.8)")).toBe(true); // bid side of the profile (light gray)
    expect(drawn.texts.some((t) => /^\d{2}:\d{2}$/.test(t))).toBe(true); // time axis
    expect(drawn.texts.some((t) => t.startsWith("99,") || t.startsWith("100,"))).toBe(true); // price axis
    chart.setTrades(false);
    expect(render().arcs).toHaveLength(0);
  });

  it("follows the clock until panned into the past, and returns to live", () => {
    const { chart, render, event, follows, tick } = surface();
    render();
    event("pointerdown", { clientX: 400, clientY: 300 });
    event("pointermove", { clientX: 500, clientY: 301 });
    event("pointerup", {});
    expect(follows).toEqual([false]);
    const panned = render().viewport;
    expect(panned.end).toBeLessThan(NOW);
    expect(panned.end - panned.start).toBe(DEFAULT_SPAN);
    // Time passes: a panned view stays put.
    tick(60_000);
    expect(render().viewport.end).toBe(panned.end);
    // A small sideways drag does not move the price; it stayed automatic.
    expect([panned.low, panned.high]).toEqual([0, 0]);
    chart.live();
    expect(follows).toEqual([false, true]);
    expect(render().viewport.end).toBeGreaterThanOrEqual(NOW + 60_000);
  });

  it("zooms with the newest data fixed on the wheel, and clamps the span", () => {
    const { render, event, follows } = surface();
    render();
    event("wheel", { clientX: 300, clientY: 300, deltaY: -200, deltaX: 0, deltaMode: 0 });
    const zoomed = render().viewport;
    expect(zoomed.end - zoomed.start).toBeLessThan(DEFAULT_SPAN);
    expect(follows).toEqual([]); // still live, right edge = now
    expect(zoomed.end).toBeGreaterThanOrEqual(NOW);
    for (let i = 0; i < 40; i++) event("wheel", { clientX: 300, clientY: 300, deltaY: -500, deltaX: 0, deltaMode: 0 });
    const v = render().viewport;
    expect(v.end - v.start).toBe(MIN_SPAN);
  });

  it("drags the price axis and plot vertically into a manual range; double-click restores auto", () => {
    const { chart, render, event } = surface();
    chart.setData(data(render().viewport));
    render();
    event("pointerdown", { clientX: W - 20, clientY: 300 });
    event("pointermove", { clientX: W - 20, clientY: 360 });
    event("pointerup", {});
    const scaled = render().viewport;
    expect(scaled.high).toBeGreaterThan(scaled.low);
    const span = scaled.high - scaled.low;
    event("pointerdown", { clientX: 300, clientY: 300 });
    event("pointermove", { clientX: 300, clientY: 400 });
    event("pointerup", {});
    const moved = render().viewport;
    expect(moved.high - moved.low).toBeCloseTo(span, 6);
    expect(moved.low).toBeGreaterThan(scaled.low);
    event("dblclick", { clientX: W - 20, clientY: 300 });
    const auto = render().viewport;
    expect([auto.low, auto.high]).toEqual([0, 0]);
  });
});

describe("heatmap helpers", () => {
  it("picks round time ticks at least 90px apart", () => {
    const { step, ticks } = timeTicks(0, 600_000, 600);
    expect(step).toBe(120_000);
    expect(ticks.length).toBeGreaterThan(3);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i] - ticks[i - 1]).toBe(step);
    expect(timeTicks(0, 0, 100).ticks).toEqual([]);
  });
  it("finds the newest value of a column series", () => {
    expect(lastValue([1, null, 3, null])).toBe(3);
    expect(lastValue([null])).toBeNull();
  });
});
