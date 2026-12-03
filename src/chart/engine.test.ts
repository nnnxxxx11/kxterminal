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
  for (const method of ["setTransform", "beginPath", "moveTo", "lineTo", "stroke", "save", "rect", "clip", "restore", "setLineDash", "roundRect", "fill", "strokeRect", "arc"]) {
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
  const wheelAt = (x: number, y: number, deltaX: number) => listeners.get("wheel")!({ clientX: x, clientY: y, deltaX, deltaY: 0, ctrlKey: false, preventDefault() {} });
  const gesture = (type: string, scale: number, x?: number) => listeners.get(type)!({ scale, clientX: x, preventDefault() {} });
  const wheel = (deltaX: number, deltaY: number, ctrlKey = false) => listeners.get("wheel")!({ clientX: 400, clientY: 150, deltaX, deltaY, ctrlKey, preventDefault() {} });
  return { chart, render, closesLeftToRight, placeAt, pointer, wheelAt, gesture, wheel, listeners };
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

describe("editing drawings feels precise", () => {
  function setup() {
    const surface = chartSurface();
    surface.chart.setData([candle(1, 101)], TF_MS);
    const bar = surface.render().bodies[0];
    let saved: Drawing[] = [];
    let changes = 0;
    surface.chart.onDrawingsChange = (next) => { saved = next; changes++; };
    surface.chart.setTool("trendline");
    surface.pointer("pointerdown", 400, 200);
    surface.pointer("pointermove", 500, 220);
    surface.pointer("pointerup", 500, 220);
    surface.render();
    const toScreen = (q: { t: number; p: number }) => ({
      x: bar.x + bar.width / 2 + (q.t / TF_MS - 1) * 7,
      y: bar.y - (q.p - 101) * bar.height,
    });
    const mid = () => {
      const [a, b] = saved[0].pts.map(toScreen);
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    return { ...surface, saved: () => saved, changes: () => changes, mid, toScreen };
  }

  it("a click on a drawing (with a little jitter) selects it without moving it", () => {
    const { pointer, saved, changes, mid } = setup();
    const before = structuredClone(saved()[0]);
    const n = changes();
    const m = mid();
    pointer("pointerdown", m.x, m.y);
    pointer("pointermove", m.x + 2, m.y + 1);
    pointer("pointerup", m.x + 2, m.y + 1);
    expect(saved()[0]).toEqual(before);
    expect(changes()).toBe(n);
  });

  it("dragging the body moves both points by the same whole number of bars, price follows freely", () => {
    const { chart, pointer, saved, mid } = setup();
    chart.setMagnet(true);
    const before = structuredClone(saved()[0]);
    const m = mid();
    pointer("pointerdown", m.x, m.y);
    pointer("pointermove", m.x + 21, m.y - 13);
    pointer("pointerup", m.x + 21, m.y - 13);
    const after = saved()[0];
    const dt = after.pts[0].t - before.pts[0].t;
    expect(dt).toBe(3 * TF_MS);
    expect(after.pts[1].t - before.pts[1].t).toBe(dt);
    const dp = after.pts[0].p - before.pts[0].p;
    expect(dp).toBeGreaterThan(0);
    expect(after.pts[1].p - before.pts[1].p).toBeCloseTo(dp);
  });

  it("Esc while dragging puts the drawing back", () => {
    const { chart, pointer, saved, changes, mid } = setup();
    const before = structuredClone(saved()[0]);
    const n = changes();
    const m = mid();
    pointer("pointerdown", m.x, m.y);
    pointer("pointermove", m.x + 40, m.y + 40);
    chart.cancel();
    pointer("pointerup", m.x + 40, m.y + 40);
    expect(saved()[0]).toEqual(before);
    expect(changes()).toBe(n);
  });
});

describe("linked crosshair", () => {
  it("publishes the bar under the pointer once per bar, and null when it leaves", () => {
    const { chart, render, pointer, listeners } = chartSurface();
    chart.setData([candle(1, 101), candle(2, 102), candle(3, 103)], TF_MS);
    const bars = render().bodies;
    const times: (number | null)[] = [];
    chart.onCrosshairTime = (t) => times.push(t);
    const x = (k: number) => bars[k].x + bars[k].width / 2;
    pointer("pointermove", x(0), 200);
    pointer("pointermove", x(0) + 1, 200);
    pointer("pointermove", x(2), 200);
    listeners.get("pointerleave")!({});
    expect(times).toEqual([TF_MS, 3 * TF_MS, null]);
  });
});

describe("right-click", () => {
  it("reports the drawing under the pointer and never starts a drawing with the right button", () => {
    const { chart, render, pointer, listeners } = chartSurface();
    chart.setData([candle(1, 101)], TF_MS);
    render();
    let saved: Drawing[] = [];
    chart.onDrawingsChange = (d) => { saved = d; };
    let menu: { area: string; drawing: Drawing | null } | null = null;
    chart.onContextMenu = (m) => { menu = m; };
    chart.setTool("hline");
    listeners.get("pointerdown")!({ clientX: 400, clientY: 200, pointerId: 1, button: 2 });
    expect(saved).toHaveLength(0);
    // Right-click while a tool is active cancels it instead of opening a menu.
    listeners.get("contextmenu")!({ clientX: 400, clientY: 200, preventDefault() {} });
    expect(menu).toBeNull();
    chart.setTool("hline");
    pointer("pointerdown", 400, 200);
    render();
    listeners.get("contextmenu")!({ clientX: 300, clientY: 200, preventDefault() {} });
    expect(menu!.area).toBe("chart");
    expect(menu!.drawing?.id).toBe(saved[0].id);
    listeners.get("contextmenu")!({ clientX: 300, clientY: 80, preventDefault() {} });
    expect(menu!.drawing).toBeNull();
  });
});

describe("drawing options and history", () => {
  function setup() {
    const surface = chartSurface();
    surface.chart.setData([candle(1, 101)], TF_MS);
    surface.render();
    let saved: Drawing[] = [];
    surface.chart.onDrawingsChange = (next) => { saved = next; };
    surface.chart.setTool("trendline");
    surface.pointer("pointerdown", 400, 200);
    surface.pointer("pointermove", 500, 220);
    surface.pointer("pointerup", 500, 220);
    return { ...surface, saved: () => saved };
  }

  it("undoes style, visibility, lock and deletion without losing coordinates, and redoes them", () => {
    const { chart, saved } = setup();
    const original = structuredClone(saved()[0]);
    chart.updateDrawing(original.id, { style: { color: "#a3a3a3", lineWidth: 4, lineStyle: "dashed" }, name: "My level" });
    chart.updateDrawing(original.id, { locked: true, hidden: true });
    const customized = structuredClone(saved()[0]);
    chart.deleteDrawing(original.id);
    expect(saved()).toEqual([]);
    expect(chart.undo()).toBe(true);
    expect(saved()).toEqual([customized]);
    chart.undo();
    expect(saved()[0].locked).toBeUndefined();
    expect(saved()[0].style?.lineWidth).toBe(4);
    chart.undo();
    expect(saved()).toEqual([original]);
    chart.redo(); chart.redo(); chart.redo();
    expect(saved()).toEqual([]);
  });

  it("duplicates independently, offsets the copy and resets lock/visibility", () => {
    const { chart, saved } = setup();
    const id = saved()[0].id;
    chart.updateDrawing(id, { locked: true, hidden: true, style: { lineWidth: 3 } });
    chart.duplicateDrawing(id);
    const [original, copy] = saved();
    expect(copy.id).not.toBe(id);
    expect(copy.locked).toBe(false);
    expect(copy.hidden).toBe(false);
    expect(copy.pts[0].t).toBeGreaterThan(original.pts[0].t);
    chart.updateDrawing(copy.id, { style: { lineWidth: 6 } });
    expect(saved()[0].style?.lineWidth).toBe(3);
    expect(saved()[1].style?.lineWidth).toBe(6);
  });

  it("prevents locked coordinate edits and dragging but still allows unlocking", () => {
    const { chart, saved, pointer, render } = setup();
    const original = structuredClone(saved()[0]);
    chart.updateDrawing(original.id, { locked: true });
    chart.updateDrawing(original.id, { pts: original.pts.map((p) => ({ t: p.t + TF_MS, p: p.p + 1 })) });
    render();
    pointer("pointerdown", 450, 210);
    pointer("pointermove", 550, 250);
    pointer("pointerup", 550, 250);
    expect(saved()[0].pts).toEqual(original.pts);
    chart.updateDrawing(original.id, { locked: false });
    chart.updateDrawing(original.id, { pts: original.pts.map((p) => ({ ...p, p: p.p + 1 })) });
    expect(saved()[0].pts[0].p).toBe(original.pts[0].p + 1);
  });

  it("restores style/hidden state from JSON and resets history on symbol change", () => {
    const { chart, saved } = setup();
    chart.updateDrawing(saved()[0].id, { style: { lineWidth: 5 }, hidden: true });
    const json = JSON.stringify(saved());
    chart.setDrawings(JSON.parse(json));
    expect(chart.undo()).toBe(false);
    const id = JSON.parse(json)[0].id;
    chart.updateDrawing(id, { hidden: false });
    expect(saved()[0].style?.lineWidth).toBe(5);
    expect(saved()[0].hidden).toBe(false);
    chart.undo();
    expect(saved()[0].hidden).toBe(true);
  });

  it("hides/shows all, reorders objects and clears redo after a new edit", () => {
    const { chart, saved } = setup();
    const first = saved()[0].id;
    chart.duplicateDrawing(first);
    const second = saved()[1].id;
    chart.setDrawingsHidden(true);
    expect(saved().every((d) => d.hidden)).toBe(true);
    chart.undo();
    expect(saved().every((d) => !d.hidden)).toBe(true);
    chart.reorderDrawing(first, true);
    expect(saved().map((d) => d.id)).toEqual([second, first]);
    expect(chart.redo()).toBe(false);
    chart.undo();
    expect(saved().map((d) => d.id)).toEqual([first, second]);
  });
});

describe("candle depth hover", () => {
  it("publishes candle time only when hover changes and can inspect the same candle after leaving", () => {
    const { chart, render, pointer } = chartSurface();
    chart.setData([candle(1,101),candle(2,102),candle(3,103)],TF_MS);
    const bars = render().bodies.sort((a,b) => a.x-b.x);
    const times: number[] = [];
    chart.onCandleHover = (t) => times.push(t);
    pointer("pointermove",bars[0].x,150); render();
    pointer("pointermove",bars[0].x,160); render();
    pointer("pointermove",bars[1].x,160); render();
    expect(times).toEqual([TF_MS,2*TF_MS]);
    pointer("pointerleave",0,0); render();
    pointer("pointermove",bars[1].x,160); render();
    expect(times).toEqual([TF_MS,2*TF_MS,2*TF_MS]);
    expect(chart.latestCandle).toEqual({ time: 3*TF_MS, price:103 });
  });
});


it("updates candle inspection when scrolling horizontally under a stationary cursor", () => {
  const { chart, render, wheelAt } = chartSurface();
  chart.setData([candle(1,101),candle(2,102),candle(3,103)],TF_MS);
  const bars = render().bodies.sort((a,b) => a.x-b.x);
  const times: number[] = [];
  chart.onCandleHover = (t) => times.push(t);
  wheelAt(bars[0].x,150,7);
  render();
  expect(times).toEqual([2*TF_MS]);
});


describe("trackpad pinch zoom", () => {
  const series = () => Array.from({ length: 300 }, (_, i) => candle(i,100 + i));
  const spacing = (bars: { x: number }[]) => bars[1].x - bars[0].x;
  it("zooms on WebKit gestures, anchors the same candle, and treats scale as cumulative", () => {
    const { chart, render, gesture, pointer } = chartSurface();
    chart.setData(series(),TF_MS);
    const initial = render().bodies;
    const anchorBar = initial[Math.floor(initial.length / 2)];
    const x = anchorBar.x + anchorBar.width / 2;
    pointer("pointermove",x,150);
    const before = render().texts;
    const closeBefore = before[before.indexOf("C") + 1];
    gesture("gesturestart",1,x);
    gesture("gesturechange",2,x);
    const zoomed = render();
    expect(spacing(zoomed.bodies)).toBeCloseTo(spacing(initial) * 2);
    expect(zoomed.texts[zoomed.texts.indexOf("C") + 1]).toBe(closeBefore);
    // A repeated cumulative scale of 2 must not double the zoom again.
    gesture("gesturechange",2,x);
    expect(spacing(render().bodies)).toBeCloseTo(spacing(initial) * 2);
    gesture("gestureend",2,x);
    render();
    gesture("gesturestart",1,x);
    gesture("gesturechange",0.5,x);
    expect(spacing(render().bodies)).toBeCloseTo(spacing(initial));
  });
  it("uses the pointer fallback and suppresses duplicate wheel zoom during a native gesture", () => {
    const { chart, render, gesture, pointer, wheel } = chartSurface();
    chart.setData(series(),TF_MS);
    const initial = render().bodies;
    pointer("pointermove",400,150); render();
    gesture("gesturestart",1);
    gesture("gesturechange",2);
    const zoomed = render().bodies;
    wheel(100,-30,true);
    expect(render().bodies).toEqual([]); // no extra frame or viewport change
    gesture("gestureend",2);
    expect(spacing(render().bodies)).toBe(spacing(zoomed));
    wheel(100,-30,true); // Ctrl-wheel pinch fallback must zoom rather than pan.
    expect(spacing(render().bodies)).toBeGreaterThan(spacing(zoomed));
    expect(spacing(zoomed)).toBe(spacing(initial)*2);
  });
  it("bounds extreme/invalid scales and resets a gesture with the view", () => {
    const { chart, render, gesture } = chartSurface();
    chart.setData(series(),TF_MS); render();
    gesture("gesturestart",1,400);
    gesture("gesturechange",1000,400);
    expect(spacing(render().bodies)).toBe(80);
    gesture("gesturechange",0.00001,400);
    expect(spacing(render().bodies)).toBe(1);
    gesture("gesturechange",NaN,400);
    expect(render().bodies).toEqual([]);
    chart.resetView();
    expect(spacing(render().bodies)).toBe(7);
    gesture("gesturechange",2,400);
    expect(render().bodies).toEqual([]);
  });
});


it("keeps a native pinch anchored when older history loads during the gesture", () => {
  const { chart, render, gesture, pointer } = chartSurface();
  chart.setData(Array.from({ length: 300 }, (_, i) => candle(i,100+i)),TF_MS);
  render();
  pointer("pointermove",400,150);
  const before = render().texts;
  const close = before[before.indexOf("C") + 1];
  gesture("gesturestart",1,400);
  chart.prepend(Array.from({ length: 100 }, (_, i) => candle(i-100,100+i)));
  gesture("gesturechange",1.5,400);
  const after = render().texts;
  expect(after[after.indexOf("C") + 1]).toBe(close);
});

describe("TradingView-style zoom and price scale", () => {
  const series = () => Array.from({ length: 200 }, (_, i) => candle(i, 100 + Math.sin(i / 7) * 10));
  const newest = (bodies: { x: number; width: number }[]) => Math.max(...bodies.map((b) => b.x + b.width));
  const spacing = (bodies: { x: number }[]) => {
    const xs = bodies.map((b) => b.x).sort((a, b) => a - b);
    return xs[xs.length - 1] - xs[xs.length - 2];
  };

  it("mouse wheel zooms with the newest bar staying in place", () => {
    const { chart, render, wheel } = chartSurface();
    chart.setData(series(), TF_MS);
    const before = render().bodies;
    wheel(0, -100);
    const after = render().bodies;
    expect(spacing(after)).toBeGreaterThan(spacing(before));
    expect(Math.abs(newest(after) - newest(before))).toBeLessThanOrEqual(2);
  });

  it("dragging the time axis zooms, keeping the right edge", () => {
    const { chart, render, pointer } = chartSurface();
    chart.setData(series(), TF_MS);
    const before = render().bodies;
    pointer("pointerdown", 300, 490);
    pointer("pointermove", 380, 490);
    pointer("pointerup", 380, 490);
    const after = render().bodies;
    expect(spacing(after)).toBeGreaterThan(spacing(before));
    expect(Math.abs(newest(after) - newest(before))).toBeLessThanOrEqual(2);
  });

  it("vertical chart drag turns Auto off and moves the price; the auto button turns it back on", () => {
    const { chart, render, pointer } = chartSurface();
    chart.setData(series(), TF_MS);
    const before = render().bodies;
    pointer("pointerdown", 300, 200);
    pointer("pointermove", 300, 260);
    pointer("pointerup", 300, 260);
    expect(chart.isAutoScale).toBe(false);
    const moved = render().bodies;
    expect(moved[0].y - before[0].y).toBeCloseTo(60, 0);
    pointer("pointerdown", 760, 490); // corner button under the price axis
    expect(chart.isAutoScale).toBe(true);
    expect(render().bodies[0].y).toBeCloseTo(before[0].y, 0);
  });

  it("small vertical jitter while scrolling sideways keeps Auto on", () => {
    const { chart, pointer } = chartSurface();
    chart.setData(series(), TF_MS);
    pointer("pointerdown", 300, 200);
    pointer("pointermove", 250, 203);
    pointer("pointerup", 250, 203);
    expect(chart.isAutoScale).toBe(true);
  });
});
