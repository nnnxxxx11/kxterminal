// Canvas candlestick chart. Imperative and framework-free: React only creates it and
// feeds data. Everything is redrawn in one requestAnimationFrame when something changes,
// and only visible bars are drawn, so cost depends on screen size, not history length.

import type { Candle } from "../lib/market";
import {
  formatCrosshairTime,
  formatNumber,
  formatTimeLabel,
  formatVolume,
  niceStep,
  pickTimeInterval,
  priceDecimals,
  priceTicks,
  stepDecimals,
} from "./scale";

export type ChartTheme = {
  bg: string;
  grid: string;
  text: string;
  textMuted: string;
  border: string;
  crosshair: string;
  up: string;
  down: string;
  labelBg: string;
  labelText: string;
  font: string;
};

/** Read colors from CSS variables so the chart follows the app theme (src/App.css). */
export function themeFromCss(el: Element): ChartTheme {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    bg: v("--bg", "#08080a"),
    grid: "rgba(255,255,255,0.04)",
    text: v("--text", "#ededef"),
    textMuted: v("--muted", "#5c5c66"),
    border: v("--border", "rgba(255,255,255,0.06)"),
    crosshair: "rgba(255,255,255,0.35)",
    up: v("--up", "#2ee6a6"),
    down: v("--down", "#ff4d6d"),
    labelBg: "#ededef",
    labelText: "#08080a",
    font: v("--mono", "ui-monospace, Menlo, monospace"),
  };
}

const AXIS_W = 80; // right price axis width
const TIME_H = 26; // bottom time axis height
const VOLUME_RATIO = 0.18; // share of chart height for the volume pane
const PAD_TOP = 36; // room for the legend
const MIN_SPACING = 1;
const MAX_SPACING = 80;
const DEFAULT_SPACING = 8;
const RIGHT_MARGIN_BARS = 4;
const LOAD_OLDER_THRESHOLD = 100; // bars from the left edge of data

export type ChartLabel = { symbol: string; timeframe: string; source: string };

export class ChartEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly resizeObserver: ResizeObserver;
  private theme: ChartTheme;
  private width = 0;
  private height = 0;
  private dpr = 1;

  private data: Candle[] = [];
  private tfMs = 60_000;
  private label: ChartLabel = { symbol: "", timeframe: "", source: "" };
  private message: string | null = "Loading…";

  /** Pixels per bar. */
  private barSpacing = DEFAULT_SPACING;
  /** Fractional data index at the right edge of the plot. */
  private rightIndex = 0;
  /** Keep the newest bar in view as data arrives. */
  private followLatest = true;
  /** Manual vertical zoom (1 = auto-fit). */
  private priceZoom = 1;

  private mouse: { x: number; y: number } | null = null;
  private drag: { mode: "pan" | "price"; startX: number; startY: number; startRight: number; startZoom: number } | null =
    null;

  private frame = 0;
  private olderState: "idle" | "loading" | "done" = "idle";
  /** Called when the user scrolls near the oldest loaded bar. */
  onNeedOlder: (() => void) | null = null;

  constructor(container: HTMLElement) {
    this.canvas = document.createElement("canvas");
    this.canvas.style.display = "block";
    this.canvas.style.touchAction = "none";
    container.appendChild(this.canvas);
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D not available");
    this.ctx = ctx;
    this.theme = themeFromCss(container);

    this.resizeObserver = new ResizeObserver(() => this.resize(container));
    this.resizeObserver.observe(container);
    this.resize(container);

    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerUp);
    this.canvas.addEventListener("pointerleave", this.onPointerLeave);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.canvas.addEventListener("dblclick", this.onDoubleClick);
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.canvas.remove();
  }

  // ---- Data API -----------------------------------------------------------

  setLabel(label: ChartLabel) {
    this.label = label;
    this.requestDraw();
  }

  /** Show a centered message instead of data (loading, errors, no source). */
  setMessage(message: string | null) {
    this.message = message;
    this.requestDraw();
  }

  /** Replace all data and reset the view to the latest bars. */
  setData(candles: Candle[], tfMs: number) {
    this.data = candles.slice();
    this.tfMs = tfMs;
    this.olderState = "idle";
    this.message = candles.length ? null : "No data";
    this.resetView();
  }

  /** Apply a live candle: updates the matching bar or appends a new one. */
  update(candle: Candle) {
    const n = this.data.length;
    if (n === 0) return;
    const last = this.data[n - 1];
    if (candle.time === last.time) {
      this.data[n - 1] = candle;
    } else if (candle.time > last.time) {
      this.data.push(candle);
      if (this.followLatest) this.rightIndex += 1;
    } else {
      const i = this.findIndex(candle.time);
      if (i >= 0 && this.data[i].time === candle.time) this.data[i] = candle;
    }
    this.requestDraw();
  }

  /** Add older history in front of the loaded data without moving the view. */
  prepend(older: Candle[]) {
    const first = this.data[0]?.time ?? Infinity;
    const add = older.filter((c) => c.time < first);
    this.olderState = add.length ? "idle" : "done";
    if (!add.length) return;
    this.data = add.concat(this.data);
    this.rightIndex += add.length;
    if (this.drag) this.drag.startRight += add.length;
    this.requestDraw();
  }

  /** Mark an older-history request as failed so it can be retried on the next scroll. */
  olderFailed() {
    this.olderState = "idle";
  }

  get oldestTime(): number | null {
    return this.data[0]?.time ?? null;
  }

  resetView() {
    this.barSpacing = DEFAULT_SPACING;
    this.priceZoom = 1;
    this.rightIndex = this.data.length - 1 + RIGHT_MARGIN_BARS;
    this.followLatest = true;
    this.requestDraw();
  }

  // ---- Geometry -----------------------------------------------------------

  private get plotW() {
    return Math.max(0, this.width - AXIS_W);
  }
  private get mainH() {
    return Math.max(0, (this.height - TIME_H) * (1 - VOLUME_RATIO));
  }
  private get volTop() {
    return this.mainH;
  }
  private get volH() {
    return Math.max(0, this.height - TIME_H - this.mainH);
  }

  private xOf(i: number) {
    return this.plotW - (this.rightIndex - i) * this.barSpacing;
  }
  private indexAt(x: number) {
    return this.rightIndex - (this.plotW - x) / this.barSpacing;
  }

  private visibleRange(): [number, number] {
    const n = this.data.length;
    const from = Math.max(0, Math.floor(this.indexAt(0)) - 1);
    const to = Math.min(n - 1, Math.ceil(this.rightIndex) + 1);
    return [from, to];
  }

  private findIndex(time: number): number {
    let lo = 0;
    let hi = this.data.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = this.data[mid].time;
      if (t === time) return mid;
      if (t < time) lo = mid + 1;
      else hi = mid - 1;
    }
    return lo;
  }

  private clampView() {
    const n = this.data.length;
    if (n === 0) return;
    const visibleBars = this.plotW / this.barSpacing;
    // Keep at least a few bars on screen at either end.
    const minRight = Math.min(n - 1, 5);
    const maxRight = n - 1 + visibleBars * 0.8;
    this.rightIndex = Math.min(maxRight, Math.max(minRight, this.rightIndex));
    this.followLatest = this.rightIndex >= n - 1;
  }

  private maybeLoadOlder() {
    if (this.olderState !== "idle" || !this.onNeedOlder || this.data.length === 0) return;
    if (this.indexAt(0) < LOAD_OLDER_THRESHOLD) {
      this.olderState = "loading";
      this.onNeedOlder();
    }
  }

  // ---- Input --------------------------------------------------------------

  private localPoint(e: MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onPointerDown = (e: PointerEvent) => {
    const p = this.localPoint(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = {
      mode: p.x > this.plotW ? "price" : "pan",
      startX: p.x,
      startY: p.y,
      startRight: this.rightIndex,
      startZoom: this.priceZoom,
    };
    this.updateCursor(p);
  };

  private onPointerMove = (e: PointerEvent) => {
    const p = this.localPoint(e);
    this.mouse = p;
    if (this.drag?.mode === "pan") {
      this.rightIndex = this.drag.startRight - (p.x - this.drag.startX) / this.barSpacing;
      this.clampView();
      this.maybeLoadOlder();
    } else if (this.drag?.mode === "price") {
      // Drag down on the price axis to compress, up to expand.
      this.priceZoom = Math.min(20, Math.max(0.05, this.drag.startZoom * Math.exp((p.y - this.drag.startY) * 0.006)));
    }
    this.updateCursor(p);
    this.requestDraw();
  };

  private onPointerUp = (e: PointerEvent) => {
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    this.drag = null;
    this.updateCursor(this.localPoint(e));
  };

  private onPointerLeave = () => {
    if (this.drag) return;
    this.mouse = null;
    this.requestDraw();
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = this.localPoint(e);
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (horizontal) {
      // Trackpad sideways swipe: pan.
      this.rightIndex += e.deltaX / this.barSpacing;
    } else {
      // Wheel / pinch / vertical swipe: zoom around the cursor.
      const anchorX = p.x > this.plotW ? this.plotW : p.x;
      const anchor = this.indexAt(anchorX);
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
      this.barSpacing = Math.min(MAX_SPACING, Math.max(MIN_SPACING, this.barSpacing * factor));
      this.rightIndex = anchor + (this.plotW - anchorX) / this.barSpacing;
    }
    this.clampView();
    this.maybeLoadOlder();
    this.requestDraw();
  };

  private onDoubleClick = (e: MouseEvent) => {
    const p = this.localPoint(e);
    if (p.x > this.plotW) this.priceZoom = 1;
    else this.resetView();
    this.requestDraw();
  };

  private updateCursor(p: { x: number; y: number }) {
    this.canvas.style.cursor = this.drag?.mode === "pan" ? "grabbing" : p.x > this.plotW ? "ns-resize" : "crosshair";
  }

  // ---- Rendering ----------------------------------------------------------

  private resize(container: HTMLElement) {
    const r = container.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = Math.floor(r.width);
    this.height = Math.floor(r.height);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.theme = themeFromCss(container);
    this.requestDraw();
  }

  private requestDraw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw() {
    const { ctx, theme: t } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = t.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.font = `11px ${t.font}`;
    ctx.textBaseline = "middle";

    if (this.message || this.data.length === 0) {
      this.drawLegend(null);
      ctx.fillStyle = t.textMuted;
      ctx.textAlign = "center";
      ctx.font = `13px ${t.font}`;
      ctx.fillText(this.message ?? "No data", this.plotW / 2, this.height / 2);
      return;
    }

    const [from, to] = this.visibleRange();
    if (to < from) return;

    // Price range of visible bars.
    let lo = Infinity;
    let hi = -Infinity;
    let maxVol = 0;
    for (let i = from; i <= to; i++) {
      const c = this.data[i];
      if (c.low < lo) lo = c.low;
      if (c.high > hi) hi = c.high;
      if (c.volume > maxVol) maxVol = c.volume;
    }
    if (hi === lo) {
      hi += Math.abs(hi) * 0.001 || 1;
      lo -= Math.abs(lo) * 0.001 || 1;
    }
    const mid = (hi + lo) / 2;
    const half = ((hi - lo) / 2) * 1.08 * this.priceZoom;
    const pMax = mid + half;
    const pMin = mid - half;
    const top = PAD_TOP;
    const plotH = this.mainH - top - 8;
    const yOf = (p: number) => top + ((pMax - p) / (pMax - pMin)) * plotH;
    const priceAt = (y: number) => pMax - ((y - top) / plotH) * (pMax - pMin);

    const step = niceStep((pMax - pMin) / Math.max(2, plotH / 56));
    const ticks = priceTicks(pMin, pMax, step);
    const decimals = Math.max(stepDecimals(step), Math.min(priceDecimals(mid), stepDecimals(step) + 2));
    const interval = pickTimeInterval(this.tfMs, this.barSpacing);

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const p of ticks) {
      const y = Math.round(yOf(p)) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
    }
    const timeLabels: { x: number; text: string }[] = [];
    let prevKey = from > 0 ? interval.key(this.data[from - 1].time) : NaN;
    let lastLabelX = -Infinity;
    for (let i = from; i <= to; i++) {
      const key = interval.key(this.data[i].time);
      if (key !== prevKey) {
        const x = this.xOf(i);
        if (x - lastLabelX >= 60 && x > 0 && x < this.plotW) {
          const gx = Math.round(x) + 0.5;
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, this.height - TIME_H);
          timeLabels.push({ x, text: formatTimeLabel(this.data[i].time, interval) });
          lastLabelX = x;
        }
      }
      prevKey = key;
    }
    ctx.stroke();

    // Pane separator
    ctx.strokeStyle = t.border;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(this.volTop) + 0.5);
    ctx.lineTo(this.plotW, Math.round(this.volTop) + 0.5);
    ctx.stroke();

    // Candles and volume, batched by color.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.plotW, this.height - TIME_H);
    ctx.clip();
    const bodyW = this.bodyWidth();
    const volTop = this.volTop + 4;
    const volH = this.volH - 4;
    for (const up of [true, false]) {
      const color = up ? t.up : t.down;
      ctx.fillStyle = color;
      for (let i = from; i <= to; i++) {
        const c = this.data[i];
        if (c.close >= c.open !== up) continue;
        const x = Math.round(this.xOf(i));
        const yH = yOf(c.high);
        const yL = yOf(c.low);
        ctx.fillRect(x, Math.round(yH), 1, Math.max(1, Math.round(yL - yH)));
        if (bodyW > 1) {
          const yO = yOf(c.open);
          const yC = yOf(c.close);
          const yTop = Math.round(Math.min(yO, yC));
          const h = Math.max(1, Math.round(Math.abs(yC - yO)));
          ctx.fillRect(x - (bodyW - 1) / 2, yTop, bodyW, h);
        }
      }
      if (maxVol > 0) {
        ctx.globalAlpha = 0.35;
        for (let i = from; i <= to; i++) {
          const c = this.data[i];
          if (c.close >= c.open !== up) continue;
          const h = Math.max(1, (c.volume / maxVol) * volH);
          const x = Math.round(this.xOf(i));
          ctx.fillRect(x - (Math.max(1, bodyW) - 1) / 2, volTop + volH - h, Math.max(1, bodyW), h);
        }
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();

    // Axes
    ctx.fillStyle = t.bg;
    ctx.fillRect(this.plotW, 0, AXIS_W, this.height);
    ctx.fillRect(0, this.height - TIME_H, this.width, TIME_H);
    ctx.strokeStyle = t.border;
    ctx.beginPath();
    ctx.moveTo(Math.round(this.plotW) + 0.5, 0);
    ctx.lineTo(Math.round(this.plotW) + 0.5, this.height);
    ctx.moveTo(0, this.height - TIME_H + 0.5);
    ctx.lineTo(this.width, this.height - TIME_H + 0.5);
    ctx.stroke();

    ctx.fillStyle = t.textMuted;
    ctx.textAlign = "left";
    for (const p of ticks) {
      const y = yOf(p);
      if (y < top - 6 || y > this.mainH - 4) continue;
      ctx.fillText(formatNumber(p, stepDecimals(step)), this.plotW + 8, y);
    }
    ctx.textAlign = "center";
    for (const l of timeLabels) ctx.fillText(l.text, l.x, this.height - TIME_H / 2);

    // Last price line + label
    const last = this.data[this.data.length - 1];
    const lastColor = last.close >= last.open ? t.up : t.down;
    const yLast = yOf(last.close);
    if (yLast >= top - 10 && yLast <= this.mainH) {
      ctx.strokeStyle = lastColor;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(0, Math.round(yLast) + 0.5);
      ctx.lineTo(this.plotW, Math.round(yLast) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    this.axisLabel(formatNumber(last.close, decimals), Math.min(this.mainH - 10, Math.max(top, yLast)), lastColor, t.bg);

    // Crosshair
    let hovered: Candle | null = null;
    const m = this.mouse;
    if (m && !(this.drag?.mode === "pan") && m.x < this.plotW && m.y < this.height - TIME_H) {
      const i = Math.round(this.indexAt(m.x));
      const inData = i >= 0 && i < this.data.length;
      const x = Math.round(this.xOf(i)) + 0.5;
      const y = Math.round(m.y) + 0.5;
      ctx.strokeStyle = t.crosshair;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.height - TIME_H);
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (m.y < this.mainH) this.axisLabel(formatNumber(priceAt(m.y), decimals), m.y, t.labelBg, t.labelText);
      if (inData) {
        hovered = this.data[i];
        const text = formatCrosshairTime(hovered.time, this.tfMs);
        ctx.font = `11px ${t.font}`;
        const w = ctx.measureText(text).width + 14;
        const lx = Math.min(this.plotW - w / 2, Math.max(w / 2, x));
        ctx.fillStyle = t.labelBg;
        this.roundRect(lx - w / 2, this.height - TIME_H + 3, w, TIME_H - 6, 3);
        ctx.fillStyle = t.labelText;
        ctx.textAlign = "center";
        ctx.fillText(text, lx, this.height - TIME_H / 2);
      }
    }

    this.drawLegend(hovered ?? last, decimals);
  }

  private bodyWidth() {
    let w = Math.floor(this.barSpacing * 0.72);
    if (w > 2 && w % 2 === 0) w -= 1;
    return Math.max(1, w);
  }

  private axisLabel(text: string, y: number, bg: string, fg: string) {
    const { ctx } = this;
    ctx.font = `11px ${this.theme.font}`;
    ctx.fillStyle = bg;
    this.roundRect(this.plotW + 2, y - 10, AXIS_W - 4, 20, 3);
    ctx.fillStyle = fg;
    ctx.textAlign = "left";
    ctx.fillText(text, this.plotW + 8, y);
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }

  private drawLegend(c: Candle | null, decimals = 2) {
    const { ctx, theme: t } = this;
    ctx.textAlign = "left";
    ctx.font = `600 12px ${t.font}`;
    let x = 12;
    const y = 18;
    const put = (text: string, color: string, gap = 10) => {
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
      x += ctx.measureText(text).width + gap;
    };
    put(this.label.symbol, t.text, 8);
    ctx.font = `12px ${t.font}`;
    put(this.label.timeframe, t.textMuted, 8);
    put(this.label.source, t.textMuted, 18);
    if (!c) return;
    const color = c.close >= c.open ? t.up : t.down;
    const f = (v: number) => formatNumber(v, decimals);
    for (const [k, v] of [
      ["O", f(c.open)],
      ["H", f(c.high)],
      ["L", f(c.low)],
      ["C", f(c.close)],
    ] as const) {
      put(k, t.textMuted, 4);
      put(v, color, 10);
    }
    const chg = c.open ? ((c.close - c.open) / c.open) * 100 : 0;
    put(`${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`, color, 14);
    put("Vol", t.textMuted, 4);
    put(formatVolume(c.volume), t.text, 10);
  }
}
