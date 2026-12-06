// A separate footprint chart: time zoom reveals executed volume inside each candle.
import type { Candle } from "../lib/market";
import { alpha, canvasTheme, ink } from "./canvasTheme";
import { footprintNumber, type FootprintBar } from "../lib/footprint";
import {
  formatNumber,
  formatCrosshairTime,
  niceStep,
  priceTicks,
  stepDecimals,
} from "./scale";

const AXIS = 84,
  TOP = 40,
  BOTTOM = 72;
export type FootprintViewport = { times: number[]; step: number };
export class FootprintEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private observer: ResizeObserver;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private candles: Candle[] = [];
  private bars = new Map<number, FootprintBar>();
  private spacing = 140;
  private right = 0;
  private manualRange: { lo: number; hi: number } | null = null;
  private rowMultiplier = 1;
  private mouse: { x: number; y: number } | null = null;
  private drag: {
    x: number;
    y: number;
    right: number;
    range: { lo: number; hi: number };
    price: boolean;
    vertical: boolean;
  } | null = null;
  private gesture: {
    spacing: number;
    anchor: number;
    x: number;
    scale: number;
  } | null = null;
  private olderBusy = false;
  private olderDone = false;
  private retryOlderAt = 0;
  onNeedOlder: (() => void) | null = null;
  private frame = 0;
  private lastViewport = "";
  private tfMs = 60_000;
  private imbalance = true;
  onViewport: ((viewport: FootprintViewport) => void) | null = null;
  onHover: ((time: number) => void) | null = null;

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
    this.canvas.addEventListener("gesturestart", this.gestureStart, {
      passive: false,
    });
    this.canvas.addEventListener("gesturechange", this.gestureChange, {
      passive: false,
    });
    this.canvas.addEventListener("gestureend", this.gestureEnd, {
      passive: false,
    });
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
    this.canvas.addEventListener("dblclick", this.focusCandle);
  }
  destroy() {
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.canvas.remove();
  }
  setData(candles: Candle[], tfMs: number) {
    this.candles = candles.slice();
    this.olderBusy = false;
    this.olderDone = false;
    this.tfMs = tfMs;
    this.bars.clear();
    this.lastViewport = "";
    this.reset();
  }
  update(candle: Candle) {
    const index = this.candles.findIndex((c) => c.time === candle.time);
    if (index >= 0) this.candles[index] = candle;
    else if (
      !this.candles.length ||
      candle.time > this.candles[this.candles.length - 1].time
    ) {
      const follow = this.right >= this.candles.length - 1;
      this.candles.push(candle);
      if (follow) this.right++;
    }
    this.drawSoon();
  }
  prepend(older: Candle[]) {
    const first = this.candles[0]?.time ?? Infinity;
    const add = older.filter((c) => c.time < first);
    this.candles = add.concat(this.candles);
    this.right += add.length;
    if (this.gesture) this.gesture.anchor += add.length;
    this.olderBusy = false;
    this.olderDone = add.length === 0;
    this.drawSoon();
  }
  olderFailed() {
    this.olderBusy = false;
    this.retryOlderAt = Date.now() + 5000;
  }
  retryOlder() {
    this.retryOlderAt = 0;
    this.maybeOlder();
  }
  private maybeOlder() {
    if (
      this.onNeedOlder &&
      this.candles.length &&
      !this.olderBusy &&
      !this.olderDone &&
      Date.now() >= this.retryOlderAt &&
      this.index(0) < 50
    ) {
      this.olderBusy = true;
      this.onNeedOlder();
    }
  }
  setBar(bar: FootprintBar) {
    if (this.bars.get(bar.time) === bar) return;
    this.bars.set(bar.time, bar);
    this.drawSoon();
  }
  setRows(multiplier: number) {
    this.rowMultiplier = multiplier;
    this.bars.clear();
    this.lastViewport = "";
    this.drawSoon();
  }
  setImbalance(enabled: boolean) {
    this.imbalance = enabled;
    this.drawSoon();
  }
  reset() {
    this.spacing = 140;
    this.right = this.candles.length - 1 + 0.65;
    this.manualRange = null;
    this.gesture = null;
    this.drawSoon();
  }
  zoom(factor: number, x = this.plotW / 2) {
    const anchor = this.index(x);
    this.spacing = Math.max(7, Math.min(520, this.spacing * factor));
    this.right = anchor + (this.plotW - x) / this.spacing;
    this.clamp();
    this.maybeOlder();
    this.drawSoon();
  }
  private get plotW() {
    return Math.max(1, this.width - AXIS);
  }
  private x(index: number) {
    return this.plotW - (this.right - index) * this.spacing;
  }
  private index(x: number) {
    return this.right - (this.plotW - x) / this.spacing;
  }
  private point(e: MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  private clamp() {
    this.right = Math.max(
      0,
      Math.min(
        this.candles.length - 1 + (this.plotW / this.spacing) * 0.8,
        this.right,
      ),
    );
  }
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
    if (this.mouse.x >= this.plotW) {
      const range = this.priceRange();
      this.scaleRange(range, Math.exp(e.deltaY * unit * 0.002));
    } else if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      this.right += (e.deltaX * unit) / this.spacing;
      this.clamp();
    } else
      this.zoom(
        Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.002)),
        Math.max(0, Math.min(this.plotW, this.mouse.x)),
      );
    this.maybeOlder();
    this.drawSoon();
  };
  private gestureStart = (event: Event) => {
    event.preventDefault();
    const e = event as Event & { scale?: number; clientX?: number };
    const rect = this.canvas.getBoundingClientRect();
    const px = (e.clientX ?? NaN) - rect.left;
    const x = Math.max(
      0,
      Math.min(
        this.plotW,
        Number.isFinite(px) && px >= 0 && px < this.plotW
          ? px
          : (this.mouse?.x ?? this.plotW / 2),
      ),
    );
    this.gesture = {
      spacing: this.spacing,
      anchor: this.index(x),
      x,
      scale: e.scale && e.scale > 0 ? e.scale : 1,
    };
  };
  private gestureChange = (event: Event) => {
    event.preventDefault();
    const s = (event as Event & { scale?: number }).scale,
      g = this.gesture;
    if (!g || !s || !Number.isFinite(s) || s <= 0) return;
    this.spacing = Math.max(7, Math.min(520, (g.spacing * s) / g.scale));
    this.right = g.anchor + (this.plotW - g.x) / this.spacing;
    this.clamp();
    this.maybeOlder();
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
      right: this.right,
      range: this.priceRange(),
      price: p.x >= this.plotW,
      vertical: false,
    };
  };
  private move = (e: PointerEvent) => {
    this.mouse = this.point(e);
    if (this.drag) {
      if (this.drag.price)
        this.scaleRange(
          this.drag.range,
          Math.exp((this.mouse.y - this.drag.y) * 0.006),
        );
      else {
        this.right =
          this.drag.right - (this.mouse.x - this.drag.x) / this.spacing;
        this.clamp();
        const dy = this.mouse.y - this.drag.y;
        if (Math.abs(dy) > 4) this.drag.vertical = true;
        if (this.drag.vertical) {
          const { lo, hi } = this.drag.range;
          const shift = (dy / Math.max(1, this.height - TOP - BOTTOM)) * (hi - lo);
          this.manualRange = { lo: lo + shift, hi: hi + shift };
        }
      }
    }
    this.maybeOlder();
    this.canvas.style.cursor =
      this.mouse.x >= this.plotW
        ? "ns-resize"
        : this.drag
          ? "grabbing"
          : "crosshair";
    this.drawSoon();
  };
  private up = (e: PointerEvent) => {
    if (this.canvas.hasPointerCapture(e.pointerId))
      this.canvas.releasePointerCapture(e.pointerId);
    this.drag = null;
    this.drawSoon();
  };
  private focusCandle = (e: MouseEvent) => {
    const p = this.point(e);
    if (p.x >= this.plotW) {
      this.manualRange = null;
      this.drawSoon();
      return;
    }
    const i = Math.round(this.index(p.x));
    this.spacing = 280;
    this.right = i + this.plotW / this.spacing / 2;
    this.manualRange = null;
    this.clamp();
    this.maybeOlder();
    this.drawSoon();
  };
  private priceRange() {
    if (this.manualRange) return this.manualRange;
    const from = Math.max(0, Math.floor(this.index(0)) - 1);
    const to = Math.min(this.candles.length - 1, Math.ceil(this.right) + 1);
    const visible = this.candles.slice(from, to + 1);
    if (!visible.length) return { lo: 0, hi: 1 };
    const lo = Math.min(...visible.map((c) => c.low));
    const hi = Math.max(...visible.map((c) => c.high));
    const span = Math.max(hi - lo, Math.abs(hi) * 0.0001) * 1.35;
    const middle = (hi + lo) / 2;
    return { lo: middle - span / 2, hi: middle + span / 2 };
  }
  private scaleRange(range: { lo: number; hi: number }, factor: number) {
    const middle = (range.lo + range.hi) / 2;
    const span = Math.max(
      Math.max(Math.abs(middle), 1) * 1e-10,
      Math.min(1e15, (range.hi - range.lo) * factor),
    );
    this.manualRange = { lo: middle - span / 2, hi: middle + span / 2 };
  }
  private drawSoon() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }
  private draw() {
    const ctx = this.ctx;
    const th = canvasTheme();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    if (!this.candles.length || this.height < TOP + BOTTOM + 30) {
      ctx.fillStyle = th.muted;
      ctx.font = `12px ${th.font}`;
      ctx.fillText("Loading chart…", 20, 35);
      return;
    }
    const from = Math.max(0, Math.floor(this.index(0)) - 1),
      to = Math.min(this.candles.length - 1, Math.ceil(this.right) + 1);
    const visible = this.candles.slice(from, to + 1);
    if (!visible.length) return;
    const { lo, hi } = this.priceRange();
    const span = hi - lo;
    const plotH = this.height - TOP - BOTTOM,
      y = (price: number) => TOP + ((hi - price) / span) * plotH;
    const step =
      niceStep(span / Math.max(4, Math.floor(plotH / 22))) * this.rowMultiplier;
    const times = (this.spacing < 74 ? [] : visible)
      .filter(
        (_, k) =>
          this.x(from + k) > -this.spacing / 2 &&
          this.x(from + k) < this.plotW + this.spacing / 2,
      )
      .map((c) => c.time);
    const key = JSON.stringify([times, step]);
    if (key !== this.lastViewport) {
      this.lastViewport = key;
      this.onViewport?.({ times, step });
    }
    ctx.strokeStyle = ink(th, 0.045);
    ctx.lineWidth = 1;
    ctx.beginPath();
    const ticks = priceTicks(lo, hi, niceStep(span / 8));
    for (const p of ticks) {
      ctx.moveTo(0, y(p));
      ctx.lineTo(this.plotW, y(p));
    }
    ctx.stroke();
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, TOP, this.plotW, plotH + BOTTOM);
    ctx.clip();
    for (let i = from; i <= to; i++) {
      const candle = this.candles[i],
        x = this.x(i),
        bar = this.bars.get(candle.time);
      const up = candle.close >= candle.open;
      if (this.spacing < 74) {
        ctx.strokeStyle = up ? th.up : th.down;
        ctx.beginPath();
        ctx.moveTo(x, y(candle.high));
        ctx.lineTo(x, y(candle.low));
        ctx.stroke();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fillRect(
          x - this.spacing * 0.28,
          y(Math.max(candle.open, candle.close)),
          Math.max(1, this.spacing * 0.56),
          Math.max(1, Math.abs(y(candle.open) - y(candle.close))),
        );
      } else {
        const half = Math.min(this.spacing * 0.41, 190),
          gap = 5;
        ctx.strokeStyle = up ? th.up : th.down;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, y(candle.high));
        ctx.lineTo(x, y(candle.low));
        ctx.stroke();
        ctx.fillStyle = up ? th.up : th.down;
        ctx.fillRect(
          x - 3,
          y(Math.max(candle.open, candle.close)),
          6,
          Math.max(2, Math.abs(y(candle.open) - y(candle.close))),
        );
        if (bar?.rows.length) {
          const peak = Math.max(...bar.rows.map((r) => r.bid + r.ask));
          const rowH = Math.abs(y(bar.step) - y(0));
          const fontSize = Math.max(8, Math.min(12, this.spacing / 13));
          for (let k = 0; k < bar.rows.length; k++) {
            const row = bar.rows[k],
              cy = y(row.price + bar.step / 2),
              rh = Math.max(1, rowH - 1);
            if (cy < TOP - rh || cy > this.height - BOTTOM + rh) continue;
            const poc = row.bid + row.ask === peak;
            const sellImbalance =
              this.imbalance &&
              k + 1 < bar.rows.length &&
              Math.abs(bar.rows[k + 1].price - row.price - bar.step) <
                bar.step * 0.01 &&
              bar.rows[k + 1].ask > 0 &&
              row.bid >= 3 * bar.rows[k + 1].ask;
            const buyImbalance =
              this.imbalance &&
              k > 0 &&
              Math.abs(row.price - bar.rows[k - 1].price - bar.step) <
                bar.step * 0.01 &&
              bar.rows[k - 1].bid > 0 &&
              row.ask >= 3 * bar.rows[k - 1].bid;
            // Design: volume is a gray intensity per side; colour only marks imbalances.
            ctx.fillStyle = ink(th, 0.03 + (0.23 * row.bid) / peak);
            ctx.fillRect(x - half, cy - rh / 2, half - gap, rh);
            ctx.fillStyle = ink(th, 0.03 + (0.23 * row.ask) / peak);
            ctx.fillRect(x + gap, cy - rh / 2, half - gap, rh);
            if (sellImbalance) {
              ctx.fillStyle = alpha(th.down, 0.16);
              ctx.fillRect(x - half, cy - rh / 2, half - gap, rh);
            }
            if (buyImbalance) {
              ctx.fillStyle = alpha(th.up, 0.16);
              ctx.fillRect(x + gap, cy - rh / 2, half - gap, rh);
            }
            if (poc) {
              ctx.strokeStyle = th.text;
              ctx.lineWidth = 1;
              ctx.strokeRect(x - half, cy - rh / 2, half * 2, rh);
            }
            if (rowH >= fontSize + 3) {
              ctx.font = `${sellImbalance ? 600 : 400} ${fontSize}px ${th.mono}`;
              ctx.textBaseline = "middle";
              ctx.textAlign = "right";
              ctx.fillStyle = sellImbalance ? th.down : poc ? th.text : th.text2;
              ctx.fillText(
                footprintNumber(row.bid),
                x - gap - 4,
                cy,
                half - gap - 6,
              );
              ctx.font = `${buyImbalance ? 600 : 400} ${fontSize}px ${th.mono}`;
              ctx.textAlign = "left";
              ctx.fillStyle = buyImbalance ? th.up : poc ? th.text : th.text2;
              ctx.fillText(
                footprintNumber(row.ask),
                x + gap + 4,
                cy,
                half - gap - 6,
              );
            }
          }
          const summaryY = Math.min(
            this.height - BOTTOM + 3,
            Math.max(TOP + 14, y(Math.min(candle.low, bar.rows[0].price)) + 18),
          );
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.font = `500 10px ${th.mono}`;
          ctx.fillStyle = bar.delta >= 0 ? th.up : th.down;
          ctx.fillText(
            `Δ ${bar.delta > 0 ? "+" : ""}${footprintNumber(bar.delta)}`,
            x,
            summaryY,
            half * 2,
          );
          ctx.fillStyle = th.text2;
          ctx.fillText(
            `Vol ${footprintNumber(bar.totalAsk + bar.totalBid)}${bar.complete ? "" : " · partial"}`,
            x,
            summaryY + 15,
            half * 2,
          );
        } else {
          ctx.font = `10px ${th.font}`;
          ctx.fillStyle = th.muted;
          ctx.textAlign = "center";
          ctx.fillText(
            bar ? "No trades" : "Loading trades…",
            x,
            Math.min(this.height - BOTTOM, y(candle.low) + 18),
          );
        }
        ctx.lineWidth = 1;
      }
      if (this.spacing >= 74) {
        ctx.fillStyle = th.muted;
        ctx.font = `10.5px ${th.mono}`;
        ctx.textAlign = "center";
        ctx.fillText(
          new Date(candle.time).toLocaleTimeString("en-GB", {
            hour: "2-digit",
            minute: "2-digit",
          }),
          x,
          this.height - 20,
        );
      }
    }
    const mouse = this.mouse;
    if (mouse && mouse.x >= 0 && mouse.x < this.plotW) {
      const index = Math.round(this.index(mouse.x));
      const candle = this.candles[index];
      if (candle) {
        this.onHover?.(candle.time);
        ctx.strokeStyle = th.muted;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(this.x(index), TOP);
        ctx.lineTo(this.x(index), this.height - BOTTOM);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = th.text2;
        ctx.font = `11px ${th.mono}`;
        ctx.textAlign = "left";
        ctx.fillText(
          formatCrosshairTime(candle.time, this.tfMs),
          12,
          this.height - 43,
        );
      }
    }
    ctx.restore();
    ctx.fillStyle = th.bg;
    ctx.fillRect(this.plotW, 0, AXIS, this.height);
    ctx.strokeStyle = th.border;
    ctx.beginPath();
    ctx.moveTo(Math.round(this.plotW) + 0.5, 0);
    ctx.lineTo(Math.round(this.plotW) + 0.5, this.height);
    ctx.stroke();
    ctx.fillStyle = th.muted;
    ctx.font = `10.5px ${th.mono}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const p of ticks)
      ctx.fillText(formatNumber(p, stepDecimals(step)), this.plotW + 8, y(p));
    ctx.fillStyle = th.muted;
    ctx.font = `11px ${th.font}`;
    ctx.fillText(
      this.spacing < 74
        ? "Pinch or scroll in to reveal the footprint"
        : "Bid (sells) × ask (buys) · outline marks the highest-volume row",
      12,
      20,
    );
  }
}
