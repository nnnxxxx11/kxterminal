import { afterEach, describe, expect, it, vi } from "vitest";
import type { Drawing } from "./drawings";
import type { Candle } from "../lib/market";
import { ChartEngine } from "./engine";
import { DEFAULT_STYLE } from "./style";

const TF_MS = 60_000;
const candle = (minute: number, close: number): Candle => ({
  time: minute * TF_MS,
  open: close - 1,
  high: close + 1,
  low: close - 2,
  close,
  volume: 10,
});

const charts: ChartEngine[] = [];
afterEach(() => {
  charts.splice(0).forEach((chart) => chart.destroy());
  vi.unstubAllGlobals();
});

/** Record the canvas output while exercising the real engine and pointer handlers. */
function chartSurface() {
  const texts: string[] = [];
  const bodies: { x: number; y: number; width: number; height: number }[] = [];
  const context = {
    fillStyle: "",
    fillText: (text: string) => texts.push(text),
    measureText: (text: string) => ({ width: text.length * 7 }),
    fillRect: (x: number, y: number, width: number, height: number) => {
      if ([DEFAULT_STYLE.upColor, DEFAULT_STYLE.downColor].includes(context.fillStyle)) {
        bodies.push({ x, y, width, height });
      }
    },
  };
  for (const method of ["setTransform", "beginPath", "moveTo", "lineTo", "stroke", "save", "rect", "clip", "restore", "setLineDash", "roundRect", "fill", "strokeRect"]) {
    Object.assign(context, { [method]: () => {} });
  }
  const listeners = new Map<string, (event: unknown) => void>();
  const bounds = { width: 800, height: 500, left: 0, top: 0 };
  const canvas = {
    style: {},
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    getContext: () => context,
    getBoundingClientRect: () => bounds,
    addEventListener: (type: string, callback: (event: unknown) => void) => listeners.set(type, callback),
    remove: () => {},
  };
  const container = { appendChild: () => {}, getBoundingClientRect: () => bounds };
  let nextFrame = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("document", { createElement: () => canvas, documentElement: container });
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const chart = new ChartEngine(container as unknown as HTMLElement);
  charts.push(chart);
  chart.setStyle({ ...DEFAULT_STYLE, showWicks: false, showBorders: false, showVolume: false });

  const render = () => {
    texts.length = 0;
    bodies.length = 0;
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((frame) => frame(0));
    return { texts: texts.slice(), bodies: bodies.slice() };
  };
  const closesLeftToRight = () => {
    const bars = render().bodies.sort((a, b) => a.x - b.x);
    return bars.map((bar) => {
      listeners.get("pointermove")!({ clientX: bar.x + bar.width / 2, clientY: 100 });
      const { texts } = render();
      return Number(texts[texts.indexOf("C") + 1].replace(/,/g, ""));
    });
  };
  const pointer = (type: string, x: number, y: number, shiftKey = false) => listeners.get(type)!({ clientX: x, clientY: y, pointerId: 1, shiftKey });
  const placeAt = (x: number, y: number, shift = false) => pointer("pointerdown", x, y, shift);
  return { chart, render, closesLeftToRight, placeAt, pointer };
}

describe("live chart candles", () => {
  it("replaces the empty-history message with the first live candle in view", () => {
    const { chart, render } = chartSurface();
    chart.setData([], TF_MS);
    expect(render().texts).toContain("No data");

    chart.update(candle(1, 101));

    const output = render();
    expect(chart.oldestTime).toBe(TF_MS);
    expect(chart.lastPrice).toBe(101);
    expect(output.texts).not.toContain("No data");
    expect(output.texts).toContain("C");
    expect(output.bodies).toHaveLength(1);
    expect(output.bodies[0].x).toBeGreaterThan(0);
    expect(output.bodies[0].x + output.bodies[0].width).toBeLessThan(800);
    expect(output.bodies[0].height).toBeGreaterThan(0);
  });

  it("updates a recovered candle in place and appends newer candles in time order", () => {
    const { chart, closesLeftToRight } = chartSurface();
    chart.setData([], TF_MS);
    chart.update(candle(1, 101));
    chart.update(candle(1, 104));
    chart.update(candle(2, 102));
    chart.update(candle(3, 103));

    expect(closesLeftToRight()).toEqual([104, 102, 103]);
    expect(chart.oldestTime).toBe(TF_MS);
    expect(chart.lastPrice).toBe(103);
  });

  it("corrects loaded history without appending stale candles or changing the latest price", () => {
    const { chart, closesLeftToRight } = chartSurface();
    chart.setData([candle(1, 101), candle(2, 102), candle(3, 103)], TF_MS);
    chart.update(candle(2, 104));
    chart.update(candle(0, 90));
    chart.update(candle(1.5, 95));

    expect(closesLeftToRight()).toEqual([101, 104, 103]);
    expect(chart.oldestTime).toBe(TF_MS);
    expect(chart.lastPrice).toBe(103);
  });
});


describe("drawing magnet", () => {
  it.each([true, false])("snaps a drawing near a candle high only when enabled (%s)", (enabled) => {
    const { chart, render, placeAt } = chartSurface();
    chart.setData([candle(1, 101)], TF_MS);
    const bar = render().bodies[0];
    // Body spans open 100 to close 101; the high is 102 (one body-height above).
    const highY = bar.y - bar.height;
    let saved: Drawing[] = [];
    chart.onDrawingsChange = (drawings) => { saved = drawings; };
    chart.setMagnet(enabled);
    chart.setTool("hline");
    placeAt(bar.x + bar.width / 2, highY + 3);
    expect(saved).toHaveLength(1);
    expect(saved[0].pts[0].t).toBe(TF_MS);
    if (enabled) expect(saved[0].pts[0].p).toBe(102);
    else expect(saved[0].pts[0].p).not.toBe(102);
  });

  it("keeps drawings free when farther than the magnet's 30px range", () => {
    const { chart, render, placeAt } = chartSurface();
    chart.setData([candle(1, 101)], TF_MS);
    const bar = render().bodies[0];
    let saved: Drawing[] = [];
    chart.onDrawingsChange = (drawings) => { saved = drawings; };
    chart.setMagnet(true);
    chart.setTool("hline");
    placeAt(bar.x + bar.width / 2, bar.y - bar.height - 35);
    expect(saved).toHaveLength(1);
    expect(saved[0].pts[0].p).toBeGreaterThan(102);
  });
});


describe("Shift drawing interaction", () => {
  it.each([false, true])("locks a dragged trendline horizontally with Shift, including magnet %s", (magnet) => {
    const { chart, render, pointer } = chartSurface();
    chart.setData([candle(1, 101)], TF_MS);
    render();
    let saved: Drawing[] = [];
    chart.onDrawingsChange = (drawings) => { saved = drawings; };
    chart.setMagnet(magnet);
    chart.setTool("trendline");
    pointer("pointerdown", 400, 200);
    pointer("pointermove", 500, 220, true);
    pointer("pointerup", 500, 220, true);
    expect(saved).toHaveLength(1);
    expect(saved[0].pts[1].p).toBe(saved[0].pts[0].p);
    expect(saved[0].pts[1].t).toBeGreaterThan(saved[0].pts[0].t);

    // Releasing Shift restores free drawing on the next line.
    chart.setTool("trendline");
    pointer("pointerdown", 400, 200);
    pointer("pointermove", 500, 220);
    pointer("pointerup", 500, 220);
    expect(saved[1].pts[1].p).not.toBe(saved[1].pts[0].p);
  });

  it("constrains click-to-place lines vertically at the final click", () => {
    const { chart, render, pointer } = chartSurface();
    chart.setData([candle(1, 101)], TF_MS);
    render();
    let saved: Drawing[] = [];
    chart.onDrawingsChange = (drawings) => { saved = drawings; };
    chart.setTool("trendline");
    pointer("pointerdown", 400, 200);
    pointer("pointerup", 400, 200);
    pointer("pointermove", 410, 300, true);
    pointer("pointerdown", 410, 300, true);
    expect(saved).toHaveLength(1);
    expect(saved[0].pts[1].t).toBe(saved[0].pts[0].t);
    expect(saved[0].pts[1].p).not.toBe(saved[0].pts[0].p);
  });
});


describe("Shift endpoint adjustment", () => {
  it.each([0, 1])("locks endpoint %s relative to its opposite anchor", (index) => {
    const { chart, render, pointer } = chartSurface();
    chart.setData([candle(1, 101)], TF_MS);
    const bar = render().bodies[0];
    let saved: Drawing[] = [];
    chart.onDrawingsChange = (drawings) => { saved = drawings; };
    chart.setTool("trendline");
    pointer("pointerdown", 400, 200);
    pointer("pointermove", 500, 220);
    pointer("pointerup", 500, 220);
    const original = saved[0];
    const pt = original.pts[index];
    const other = original.pts[1 - index];
    const x = bar.x + bar.width / 2 + (pt.t / TF_MS - 1) * 7;
    const y = bar.y - (pt.p - 101) * bar.height;
    const otherX = bar.x + bar.width / 2 + (other.t / TF_MS - 1) * 7;
    const otherY = bar.y - (other.p - 101) * bar.height;
    // Rendering refreshes the frame map used by handle hit tests.
    render();
    pointer("pointerdown", x, y);
    pointer("pointermove", otherX + 100, otherY + 10, true);
    pointer("pointerup", otherX + 100, otherY + 10, true);
    expect(saved[0].pts[index].p).toBe(other.p);
    expect(saved[0].pts[1 - index]).toEqual(other);
  });
});
