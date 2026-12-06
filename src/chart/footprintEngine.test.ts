import { afterEach, describe, expect, it, vi } from "vitest";
import { FootprintEngine, type FootprintViewport } from "./footprintEngine";
import type { FootprintBar } from "../lib/footprint";
const charts: FootprintEngine[] = [];
afterEach(() => {
  charts.splice(0).forEach((chart) => chart.destroy());
  vi.unstubAllGlobals();
});
function surface() {
  const texts: string[] = [],
    fills: string[] = [];
  const bodies: { y: number; height: number }[] = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    fillText: (text: string) => texts.push(text),
    fillRect(_x: number, y: number, width: number, height: number) {
      fills.push(ctx.fillStyle);
      if (width === 6) bodies.push({ y, height });
    },
  };
  for (const name of [
    "setTransform",
    "beginPath",
    "moveTo",
    "lineTo",
    "stroke",
    "save",
    "restore",
    "rect",
    "clip",
    "setLineDash",
    "strokeRect",
  ])
    Object.assign(ctx, { [name]: () => {} });
  const listeners = new Map<string, (event: unknown) => void>();
  const rect = { left: 0, top: 0, width: 900, height: 650 };
  const container = {
    appendChild: () => {},
    getBoundingClientRect: () => rect,
  };
  const canvas = {
    style: {},
    getContext: () => ctx,
    getBoundingClientRect: () => rect,
    addEventListener: (type: string, handler: (event: unknown) => void) =>
      listeners.set(type, handler),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    remove: () => {},
  };
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++next, callback);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const chart = new FootprintEngine(container as unknown as HTMLElement);
  charts.push(chart);
  let viewport: FootprintViewport = { times: [], step: 1 };
  chart.onViewport = (v) => {
    viewport = v;
  };
  chart.setData(
    Array.from({ length: 20 }, (_, i) => ({
      time: i * 60_000,
      open: 100,
      close: 102,
      high: 105,
      low: 99,
      volume: 28,
    })),
    60_000,
  );
  const render = () => {
    texts.length = 0;
    fills.length = 0;
    bodies.length = 0;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((f) => f(0));
    return { texts: [...texts], fills: [...fills], bodies: [...bodies], viewport };
  };
  const event = (type: string, data: object) =>
    listeners.get(type)!({ preventDefault() {}, ...data });
  return { chart, render, event };
}
const bar: FootprintBar = {
  time: 19 * 60_000,
  step: 1,
  rows: [
    { price: 100, bid: 3, ask: 8 },
    { price: 101, bid: 15, ask: 2 },
  ],
  totalBid: 18,
  totalAsk: 10,
  delta: -8,
  trades: 20,
  complete: true,
  loadingMore: false,
};
describe("footprint chart", () => {
  it("renders real bid/ask cells and candle totals, and collapses to candles on zoom-out", () => {
    const { chart, render } = surface();
    render();
    chart.setBar(bar);
    const detailed = render();
    expect(detailed.texts).toContain("3");
    expect(detailed.texts).toContain("8");
    expect(detailed.texts).toContain("15");
    expect(detailed.texts).toContain("Δ -8");
    expect(detailed.texts).toContain("Vol 28");
    // Design: bid and ask volume are gray intensities of the text colour (no red / green cells).
    expect(detailed.fills.some((c) => c.startsWith("rgba(236,236,233,"))).toBe(
      true,
    );
    expect(detailed.fills.some((c) => c.startsWith("rgba(242,54,69"))).toBe(
      false,
    );
    chart.zoom(0.2);
    const distant = render();
    expect(distant.viewport.times).toEqual([]);
    expect(distant.texts).not.toContain("Δ -8");
    expect(distant.texts).toContain(
      "Pinch or scroll in to reveal the footprint",
    );
  });
  it("reveals the footprint through native pinch and does not compound cumulative scale", () => {
    const { chart, render, event } = surface();
    chart.zoom(0.2);
    render();
    chart.setBar(bar);
    render();
    event("gesturestart", { scale: 1, clientX: 400 });
    event("gesturechange", { scale: 4 });
    const detailed = render();
    expect(detailed.viewport.times.length).toBeGreaterThan(0);
    expect(detailed.texts).toContain("Δ -8");
    event("gesturechange", { scale: 4 });
    expect(render().viewport).toEqual(detailed.viewport);
  });
  it("double-click focuses a candle and requests grouped executions only for visible times", () => {
    const { render, event } = surface();
    const before = render().viewport;
    event("dblclick", { clientX: 400, clientY: 200 });
    const focused = render().viewport;
    expect(focused.times.length).toBeLessThan(before.times.length);
    expect(focused.step).toBeGreaterThan(0);
    expect(
      focused.times.every((time) => time >= 0 && time <= 19 * 60_000),
    ).toBe(true);
  });
});

it("preserves the visible candles when older footprint history is prepended", () => {
  const { chart, render } = surface();
  const before = render().viewport;
  chart.prepend(
    Array.from({ length: 100 }, (_, i) => ({
      time: (i - 100) * 60_000,
      open: 100,
      close: 102,
      high: 105,
      low: 99,
      volume: 28,
    })),
  );
  expect(render().viewport.times).toEqual(before.times);
});

it("pans prices with the pointer and retains that range across live updates and horizontal pans", () => {
  const { chart, render, event } = surface();
  const before = render();
  event("pointerdown", { clientX: 400, clientY: 200, pointerId: 1 });
  event("pointermove", { clientX: 400, clientY: 280 });
  const moved = render();
  expect(moved.bodies[0].y - before.bodies[0].y).toBeCloseTo(80);
  expect(moved.bodies[0].height).toBeCloseTo(before.bodies[0].height);
  expect(moved.viewport).toEqual(before.viewport);
  event("pointerup", { pointerId: 1 });
  chart.update({ time: 19 * 60_000, open: 100, close: 102, high: 110, low: 99, volume: 30 });
  expect(render().bodies[0].y).toBeCloseTo(moved.bodies[0].y);
  event("pointerdown", { clientX: 400, clientY: 280, pointerId: 2 });
  event("pointermove", { clientX: 540, clientY: 282 });
  expect(render().bodies[0].y).toBeCloseTo(moved.bodies[0].y);
  event("pointerup", { pointerId: 2 });
  event("dblclick", { clientX: 860, clientY: 200 });
  expect(render().bodies[0].y).not.toBeCloseTo(moved.bodies[0].y);
});

it("scales around the manually panned price centre and Fit restores the original view", () => {
  const { chart, render, event } = surface();
  const before = render();
  event("pointerdown", { clientX: 400, clientY: 200, pointerId: 1 });
  event("pointermove", { clientX: 400, clientY: 140 });
  event("pointerup", { pointerId: 1 });
  const moved = render();
  event("pointerdown", { clientX: 860, clientY: 200, pointerId: 2 });
  event("pointermove", { clientX: 860, clientY: 250 });
  event("pointerup", { pointerId: 2 });
  expect(render().bodies[0].height).toBeLessThan(moved.bodies[0].height);
  chart.reset();
  expect(render().bodies).toEqual(before.bodies);
});
