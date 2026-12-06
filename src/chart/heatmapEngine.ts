// Liquidity heatmap canvas: resting order-book size over time (grayscale), best bid/ask and
// executed trades on top, current book profile at the right. All aggregation happens in Rust;
// this only maps the returned grid onto the screen and handles zoom/pan like the other charts.
import { bubbleRadius, cellQuantity, MAX_COLUMNS, MAX_ROWS, type Heatmap, type HeatmapRequest } from "../lib/heatmap";
import { alpha, canvasTheme, ink } from "./canvasTheme";
import { formatVolume, niceStep, priceDecimals, priceTicks, formatNumber, stepDecimals } from "./scale";

export const AXIS = 84;
export const PROFILE = 72;
const TOP = 8;
const BOTTOM = 28;
/** Screen pixels per heatmap cell. Smaller = finer grid, more work in Rust. */
const CELL_PX = 2;
export const MIN_SPAN = 15_000;
export const MAX_SPAN = 24 * 3_600_000;
export const DEFAULT_SPAN = 10 * 60_000;

export type HeatmapViewport = Omit<HeatmapRequest, "contrast">;

const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200].map((s) => s * 1000);
/** Time-axis ticks at a round interval at least `minPx` apart. */
export function timeTicks(start: number, end: number, width: number, minPx = 90): { step: number; ticks: number[] } {
  const span = end - start;
  if (!(span > 0) || !(width > 0)) return { step: 0, ticks: [] };
  const step = TIME_STEPS.find((s) => (s / span) * width >= minPx) ?? TIME_STEPS[TIME_STEPS.length - 1];
  // Align to local wall-clock boundaries, like the candle chart's axis.
  const offset = new Date(start).getTimezoneOffset() * 60_000;
  const ticks: number[] = [];
  for (let t = Math.ceil((start - offset) / step) * step + offset; t <= end && ticks.length < 200; t += step) ticks.push(t);
  return { step, ticks };
}
/** Newest non-empty value of a per-column series. */
export function lastValue(series: (number | null)[]): number | null {
  for (let i = series.length - 1; i >= 0; i--) if (series[i] != null) return series[i];
  return null;
}
const pad = (n: number) => String(n).padStart(2, "0");
export function formatTime(t: number, step: number) {
  const d = new Date(t);
  return step < 60_000 ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export class HeatmapEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private observer: ResizeObserver;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private data: Heatmap | null = null;
  private image: HTMLCanvasElement | null = null;
  /** Ramp the current bitmap was built with (rebuild when the theme changes). */
  private rampKey: unknown = null;
  /** Right edge time and visible span. While following, the right edge tracks the clock. */
  private end = 0;
  private span = DEFAULT_SPAN;
  private follow = true;
  private manual: { lo: number; hi: number } | null = null;
  private mouse: { x: number; y: number } | null = null;
  private drag: { x: number; y: number; end: number; span: number; range: { lo: number; hi: number } | null; area: "plot" | "price" | "time"; vertical: boolean } | null = null;
  private gesture: { span: number; anchor: number; x: number; scale: number } | null = null;
  private frame = 0;
  private timer: ReturnType<typeof setInterval>;
  private lastViewport = "";
  private showTrades = true;
  onViewport: ((viewport: HeatmapViewport) => void) | null = null;
  onFollow: ((follow: boolean) => void) | null = null;
  /** Injectable clock for tests and the synthetic preview. */
  now: () => number = () => Date.now();

  constructor(private container: HTMLElement) {
    this.canvas = document.createElement("canvas");
    this.canvas.style.touchAction = "none";
    this.canvas.style.display = "block";
    container.appendChild(this.canvas);
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    this.ctx = ctx;
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(container);
    this.resize();
    this.canvas.addEventListener("wheel", this.wheel, { passive: false });
    this.canvas.addEventListener("gesturestart", this.gestureStart, { passive: false });
    this.canvas.addEventListener("gesturechange", this.gestureChange, { passive: false });
    this.canvas.addEventListener("gestureend", this.gestureEnd, { passive: false });
    this.canvas.addEventListener("pointerdown", this.down);
    this.canvas.addEventListener("pointermove", this.move);
    this.canvas.addEventListener("pointerup", this.up);
    this.canvas.addEventListener("pointercancel", this.up);
    this.canvas.addEventListener("pointerleave", () => {
      if (!this.drag) {
        this.mouse = null;
        this.drawSoon();
      }
    });
    this.canvas.addEventListener("dblclick", this.doubleClick);
    // Live: move with the clock and ask for fresh data.
    this.timer = setInterval(() => this.follow && this.drawSoon(), 1000);
  }
  destroy() {
    cancelAnimationFrame(this.frame);
    clearInterval(this.timer);
    this.observer.disconnect();
    this.canvas.remove();
  }

  // --- public controls -------------------------------------------------------------------------
  setData(data: Heatmap | null) {
    this.data = data;
    this.image = data ? this.render(data) : null;
    this.drawSoon();
  }
  setTrades(show: boolean) {
    this.showTrades = show;
    this.drawSoon();
  }
  /** Back to live, default span, automatic price. */
  reset() {
    this.span = DEFAULT_SPAN;
    this.manual = null;
    this.gesture = null;
    this.setFollow(true);
    this.drawSoon();
  }
  live() {
    this.setFollow(true);
    this.drawSoon();
  }
  zoom(factor: number) {
    this.zoomAt(factor, this.plotW);
  }
  autoPrice() {
    this.manual = null;
    this.drawSoon();
  }
  get isFollowing() {
    return this.follow;
  }
  /** The time/price window currently on screen. */
  viewport(): HeatmapViewport {
    const end = this.rightEdge();
    const range = this.manual;
    return {
      start: Math.round(end - this.span),
      end: Math.round(end),
      low: range?.lo ?? 0,
      high: range?.hi ?? 0,
      columns: Math.max(1, Math.min(MAX_COLUMNS, Math.ceil(this.plotW / CELL_PX))),
      rows: Math.max(1, Math.min(MAX_ROWS, Math.ceil(this.plotH / CELL_PX))),
    };
  }

  // --- geometry --------------------------------------------------------------------------------
  private get plotW() {
    return Math.max(1, this.width - AXIS - PROFILE);
  }
  private get plotH() {
    return Math.max(1, this.height - TOP - BOTTOM);
  }
  private rightEdge() {
    if (!this.follow) return this.end;
    // A small gap on the right so the newest column is not glued to the profile. Quantised so
    // the requested window only changes a few times per second.
    const quantum = Math.max(250, this.span / 400);
    return Math.ceil((this.now() + this.span * 0.03) / quantum) * quantum;
  }
  private timeAt(x: number) {
    const end = this.rightEdge();
    return end - this.span + (x / this.plotW) * this.span;
  }
  private xOf(t: number, end = this.rightEdge()) {
    return ((t - (end - this.span)) / this.span) * this.plotW;
  }
  private range() {
    if (this.manual) return this.manual;
    if (this.data && this.data.high > this.data.low) return { lo: this.data.low, hi: this.data.high };
    return null;
  }
  private point(e: MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  private setFollow(follow: boolean) {
    if (follow === this.follow) return;
    if (!follow) this.end = this.rightEdge();
    this.follow = follow;
    this.onFollow?.(follow);
  }
  /** Pan by `ms`; reaching the present switches back to following. */
  private moveTo(end: number) {
    const now = this.now();
    if (end >= now + this.span * 0.03) {
      this.setFollow(true);
      return;
    }
    this.setFollow(false);
    this.end = Math.max(now - 30 * 24 * 3_600_000, end);
  }
  private zoomAt(factor: number, x: number) {
    const anchor = this.timeAt(x);
    const span = Math.max(MIN_SPAN, Math.min(MAX_SPAN, this.span / factor));
    const wasFollowing = this.follow;
    this.span = span;
    // Anchored at the right edge while live (newest stays put, like the candle chart's wheel zoom).
    if (!(wasFollowing && x >= this.plotW)) this.moveTo(anchor + ((this.plotW - x) / this.plotW) * span);
    this.drawSoon();
  }
  private scaleRange(range: { lo: number; hi: number }, factor: number) {
    const middle = (range.lo + range.hi) / 2;
    const span = Math.max(Math.abs(middle) * 1e-7, Math.min(Math.abs(middle) * 2 || 1, (range.hi - range.lo) * factor));
    this.manual = { lo: middle - span / 2, hi: middle + span / 2 };
  }

  // --- input -----------------------------------------------------------------------------------
  private resize = () => {
    const r = this.container.getBoundingClientRect();
    this.width = r.width;
    this.height = r.height;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = this.width * this.dpr;
    this.canvas.height = this.height * this.dpr;
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.drawSoon();
  };
  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    if (this.gesture) return;
    this.mouse = this.point(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1;
    const range = this.range();
    if (this.mouse.x >= this.plotW) {
      if (range) this.scaleRange(range, Math.exp(e.deltaY * unit * 0.002));
    } else if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      this.moveTo(this.rightEdge() + (e.deltaX * unit * this.span) / this.plotW);
    } else if (e.ctrlKey) {
      this.zoomAt(Math.exp(-e.deltaY * unit * 0.01), Math.max(0, Math.min(this.plotW, this.mouse.x)));
    } else {
      // Plain wheel / two-finger swipe: zoom with the right edge fixed, as on TradingView.
      this.zoomAt(Math.exp(-e.deltaY * unit * 0.002), this.plotW);
    }
    this.drawSoon();
  };
  private gestureStart = (event: Event) => {
    event.preventDefault();
    const e = event as Event & { scale?: number; clientX?: number };
    const rect = this.canvas.getBoundingClientRect();
    const px = (e.clientX ?? NaN) - rect.left;
    const x = Math.max(0, Math.min(this.plotW, Number.isFinite(px) && px >= 0 && px < this.plotW ? px : (this.mouse?.x ?? this.plotW / 2)));
    this.gesture = { span: this.span, anchor: this.timeAt(x), x, scale: e.scale && e.scale > 0 ? e.scale : 1 };
  };
  private gestureChange = (event: Event) => {
    event.preventDefault();
    const s = (event as Event & { scale?: number }).scale,
      g = this.gesture;
    if (!g || !s || !Number.isFinite(s) || s <= 0) return;
    this.span = Math.max(MIN_SPAN, Math.min(MAX_SPAN, (g.span * g.scale) / s));
    this.moveTo(g.anchor + ((this.plotW - g.x) / this.plotW) * this.span);
    this.drawSoon();
  };
  private gestureEnd = (event: Event) => {
    this.gestureChange(event);
    this.gesture = null;
  };
  private down = (e: PointerEvent) => {
    const p = this.point(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = {
      ...p,
      end: this.rightEdge(),
      span: this.span,
      range: this.range(),
      area: p.x >= this.plotW ? "price" : p.y >= this.height - BOTTOM ? "time" : "plot",
      vertical: false,
    };
  };
  private move = (e: PointerEvent) => {
    this.mouse = this.point(e);
    const d = this.drag;
    if (d) {
      const dx = this.mouse.x - d.x,
        dy = this.mouse.y - d.y;
      if (d.area === "price") {
        if (d.range) this.scaleRange(d.range, Math.exp(dy * 0.006));
      } else if (d.area === "time") {
        // Drag the time axis left to zoom out, right to zoom in, keeping the right edge.
        this.span = Math.max(MIN_SPAN, Math.min(MAX_SPAN, d.span * Math.exp(-dx * 0.006)));
        if (!this.follow) this.end = d.end;
      } else {
        this.moveTo(d.end - (dx / this.plotW) * this.span);
        if (Math.abs(dy) > 4) d.vertical = true;
        if (d.vertical && d.range) {
          const shift = (dy / this.plotH) * (d.range.hi - d.range.lo);
          this.manual = { lo: d.range.lo + shift, hi: d.range.hi + shift };
        }
      }
    }
    this.canvas.style.cursor = this.mouse.x >= this.plotW ? "ns-resize" : this.mouse.y >= this.height - BOTTOM ? "ew-resize" : d ? "grabbing" : "crosshair";
    this.drawSoon();
  };
  private up = (e: PointerEvent) => {
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    this.drag = null;
    this.drawSoon();
  };
  private doubleClick = (e: MouseEvent) => {
    const p = this.point(e);
    if (p.x >= this.plotW) this.manual = null;
    else if (p.y >= this.height - BOTTOM) this.span = DEFAULT_SPAN;
    else this.setFollow(true);
    this.drawSoon();
  };

  // --- drawing ---------------------------------------------------------------------------------
  /** Grayscale bitmap of the grid, one pixel per cell. */
  private render(data: Heatmap): HTMLCanvasElement | null {
    if (!data.columns || !data.rows || data.cells.length !== data.columns * data.rows) return null;
    const image = document.createElement("canvas");
    image.width = data.columns;
    image.height = data.rows;
    const ctx = image.getContext("2d");
    if (!ctx?.createImageData) return null;
    const pixels = ctx.createImageData(data.columns, data.rows);
    // Design ramp (--hm1 … --hm8): thin liquidity near the background, the largest size brightest
    // (darkest on the light theme). Empty cells stay transparent.
    const th = canvasTheme();
    this.rampKey = th.ramp;
    for (let i = 0; i < data.cells.length; i++) {
      const v = data.cells[i];
      if (!v) continue;
      const [r, g, b] = th.ramp[v];
      pixels.data[i * 4] = r;
      pixels.data[i * 4 + 1] = g;
      pixels.data[i * 4 + 2] = b;
      pixels.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    return image;
  }
  private drawSoon() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }
  private emitViewport() {
    const viewport = this.viewport();
    const key = JSON.stringify(viewport);
    if (key !== this.lastViewport) {
      this.lastViewport = key;
      this.onViewport?.(viewport);
    }
  }
  private draw() {
    const ctx = this.ctx;
    const th = canvasTheme();
    // Theme changed (dark / light): rebuild the heat bitmap with the new ramp.
    if (this.data && this.rampKey !== th.ramp) this.image = this.render(this.data);
    const FONT = `10.5px ${th.mono}`;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    if (this.height < TOP + BOTTOM + 30 || this.width < AXIS + PROFILE + 40) return;
    this.emitViewport();
    const end = this.rightEdge();
    const range = this.range();
    const plotW = this.plotW,
      plotH = this.plotH;
    ctx.font = FONT;
    // Time grid and axis.
    const { step: timeStep, ticks } = timeTicks(end - this.span, end, plotW);
    ctx.strokeStyle = ink(th, 0.04);
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const t of ticks) {
      const x = Math.round(this.xOf(t, end)) + 0.5;
      ctx.moveTo(x, TOP);
      ctx.lineTo(x, TOP + plotH);
    }
    ctx.stroke();
    ctx.fillStyle = th.muted;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const t of ticks) ctx.fillText(formatTime(t, timeStep), this.xOf(t, end), this.height - BOTTOM / 2);
    if (!range || !this.data) {
      ctx.textAlign = "left";
      return;
    }
    const { lo, hi } = range;
    const y = (price: number) => TOP + ((hi - price) / (hi - lo)) * plotH;
    const data = this.data;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, TOP, plotW, plotH);
    ctx.clip();
    // The grid is drawn where it belongs in time/price, so panning looks right before new data arrives.
    if (this.image) {
      ctx.imageSmoothingEnabled = false;
      const x0 = this.xOf(data.start, end),
        x1 = this.xOf(data.end, end);
      ctx.drawImage(this.image, x0, y(data.high), x1 - x0, y(data.low) - y(data.high));
    }
    // Price grid on top of the heat, faint.
    const priceStep = niceStep((hi - lo) / Math.max(3, Math.floor(plotH / 56)));
    const decimals = Math.max(stepDecimals(priceStep), Math.min(priceDecimals(hi), stepDecimals(priceStep) + 2));
    ctx.strokeStyle = ink(th, 0.035);
    ctx.beginPath();
    for (const p of priceTicks(lo, hi, priceStep)) {
      ctx.moveTo(0, Math.round(y(p)) + 0.5);
      ctx.lineTo(plotW, Math.round(y(p)) + 0.5);
    }
    ctx.stroke();
    // Best bid / best ask as step lines (design: ask off-white, bid gray; no colour).
    const colW = (data.end - data.start) / Math.max(1, data.columns);
    for (const [series, color] of [[data.bestBid, th.muted], [data.bestAsk, th.text]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      let open = false;
      series.forEach((price, c) => {
        if (price == null) {
          open = false;
          return;
        }
        const x0 = this.xOf(data.start + c * colW, end),
          x1 = this.xOf(data.start + (c + 1) * colW, end),
          py = y(price);
        if (open) ctx.lineTo(x0, py);
        else ctx.moveTo(x0, py);
        ctx.lineTo(x1, py);
        open = true;
      });
      ctx.stroke();
    }
    // Executed trades: green = aggressive buys, red = aggressive sells; size by volume.
    let hoverTrade: { buy: number; sell: number; price: number } | null = null;
    if (this.showTrades && data.trades.length) {
      const maxVolume = Math.max(...data.trades.map((t) => t.buy + t.sell));
      for (const t of data.trades) {
        const volume = t.buy + t.sell;
        const r = bubbleRadius(volume, maxVolume);
        const cx = this.xOf(t.time, end),
          cy = y(t.price);
        if (cx < -r || cx > plotW + r) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        const tone = t.buy >= t.sell ? th.up : th.down;
        ctx.fillStyle = alpha(tone, 0.5);
        ctx.fill();
        ctx.strokeStyle = tone;
        ctx.lineWidth = 1;
        ctx.stroke();
        if (this.mouse && Math.hypot(this.mouse.x - cx, this.mouse.y - cy) <= Math.max(r, 4)) hoverTrade = t;
      }
    }
    ctx.restore();
    // Current book profile between the plot and the price axis.
    const profileMax = Math.max(0, ...data.profile);
    if (profileMax > 0) {
      const rowH = (y(data.low) - y(data.high)) / data.profile.length;
      const lastBid = lastValue(data.bestBid);
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotW, TOP, PROFILE, plotH);
      ctx.clip();
      data.profile.forEach((q, i) => {
        if (q <= 0) return;
        const top = y(data.high) + i * rowH;
        const price = data.high - (i + 0.5) * ((data.high - data.low) / data.profile.length);
        // Bids light, asks mid gray (design book profile).
        ctx.fillStyle = lastBid != null && price <= lastBid ? ink(th, 0.8) : th.muted;
        ctx.fillRect(plotW + 2, top, (q / profileMax) * (PROFILE - 6), Math.max(1, rowH - 0.2));
      });
      ctx.restore();
    }
    ctx.strokeStyle = th.border;
    ctx.beginPath();
    ctx.moveTo(plotW + 0.5, TOP);
    ctx.lineTo(plotW + 0.5, TOP + plotH);
    ctx.moveTo(plotW + PROFILE + 0.5, TOP);
    ctx.lineTo(plotW + PROFILE + 0.5, TOP + plotH);
    ctx.moveTo(0, TOP + plotH + 0.5);
    ctx.lineTo(this.width, TOP + plotH + 0.5);
    ctx.stroke();
    // Price axis.
    ctx.textAlign = "left";
    ctx.fillStyle = th.muted;
    for (const p of priceTicks(lo, hi, priceStep)) {
      const py = y(p);
      if (py > TOP + 6 && py < TOP + plotH - 6) ctx.fillText(formatNumber(p, decimals), plotW + PROFILE + 8, py);
    }
    // Last mid price tag.
    const bid = lastValue(data.bestBid),
      ask = lastValue(data.bestAsk);
    if (bid != null && ask != null) this.tag((bid + ask) / 2, y, decimals, th.text, th.bg);
    // Crosshair.
    const m = this.mouse;
    if (m && m.x < plotW && m.y >= TOP && m.y < TOP + plotH && !this.drag) {
      ctx.strokeStyle = th.muted;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(m.x) + 0.5, TOP);
      ctx.lineTo(Math.round(m.x) + 0.5, TOP + plotH);
      ctx.moveTo(0, Math.round(m.y) + 0.5);
      ctx.lineTo(plotW + PROFILE, Math.round(m.y) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
      const price = hi - ((m.y - TOP) / plotH) * (hi - lo);
      this.tag(price, y, decimals, th.tag, th.text);
      const t = this.timeAt(m.x);
      const label = formatTime(t, 1000);
      const w = ctx.measureText?.(label).width ?? 50;
      ctx.fillStyle = th.tag;
      ctx.fillRect(m.x - w / 2 - 6, this.height - BOTTOM + 3, w + 12, BOTTOM - 6);
      ctx.fillStyle = th.text;
      ctx.textAlign = "center";
      ctx.fillText(label, m.x, this.height - BOTTOM / 2);
      ctx.textAlign = "left";
      // Resting size under the cursor, read back from the grid.
      const c = Math.floor(((t - data.start) / (data.end - data.start)) * data.columns);
      const r = Math.floor(((data.high - price) / (data.high - data.low)) * data.rows);
      const lines: string[] = [];
      if (c >= 0 && c < data.columns && r >= 0 && r < data.rows) {
        const q = cellQuantity(data.cells[r * data.columns + c], data.reference);
        if (q > 0) lines.push(`Resting ≈ ${formatVolume(q)}`);
      }
      if (hoverTrade) lines.push(`Bought ${formatVolume(hoverTrade.buy)} · Sold ${formatVolume(hoverTrade.sell)}`);
      if (lines.length) {
        const width = Math.max(...lines.map((l) => ctx.measureText?.(l).width ?? 120)) + 16;
        const x = Math.min(m.x + 14, plotW - width - 4);
        const top = Math.max(TOP + 4, m.y - 18 - lines.length * 16);
        ctx.fillStyle = th.raised;
        ctx.fillRect(x, top, width, lines.length * 16 + 8);
        ctx.fillStyle = th.text;
        lines.forEach((l, i) => ctx.fillText(l, x + 8, top + 12 + i * 16));
      }
    }
  }
  private tag(price: number, y: (p: number) => number, decimals: number, bg: string, fg: string) {
    const ctx = this.ctx;
    const py = y(price);
    if (py < TOP || py > TOP + this.plotH) return;
    ctx.fillStyle = bg;
    ctx.fillRect(this.plotW + PROFILE + 1, py - 9, AXIS - 2, 18);
    ctx.fillStyle = fg;
    ctx.textAlign = "left";
    ctx.fillText(formatNumber(price, decimals), this.plotW + PROFILE + 8, py);
  }
}
