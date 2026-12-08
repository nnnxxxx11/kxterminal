// Canvas candlestick chart. Imperative and framework-free: React only creates it and
// feeds data. Everything is redrawn in one requestAnimationFrame when something changes,
// and only visible bars are drawn, so cost depends on screen size, not history length.

import { normalizeDrawingStyle, positionColorDefaults, type DrawingStyle } from "./drawingStyle";
import { heikinAshi } from "./chartTypes";
import type { Candle } from "../lib/market";
import {
  type ScaleMode,
  formatCountdown,
  setChartTimeZone,
  formatCrosshairTime,
  formatNumber,
  formatPercent,
  fromScale,
  logTicks,
  percentTicks,
  toScale,
  formatTimeLabel,
  formatVolume,
  niceStep,
  pickTimeInterval,
  priceDecimals,
  priceTicks,
  stepDecimals,
} from "./scale";
import { ChartStyle, DEFAULT_STYLE, textOn, withAlpha } from "./style";
import { DOL_DEFAULTS, drawOnLiquidity, liveTarget, type DolLevel, type DolResult } from "./dol";
import { INDICATORS, IndicatorConfig, Series, compute, fvgZones, indicatorDef, indicatorTitle, placementOf, sessionZones } from "./indicators";
import type { Fvg, SessionBox } from "./indicatorMath";
import {
  Drawing,
  DrawingKind,
  Handle,
  Point,
  Tool,
  View,
  constrainLine,
  hasStraightSegments,
  handleAt,
  hitTest,
  newId,
  newPosition,
  render as renderDrawing,
  setTouchTargets,
  toolDef,
} from "./drawings";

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
  /** Raised surface and strong border for chips on the chart (order / position labels). */
  raised?: string;
  borderStrong?: string;
  /** Neutral price-axis tag (order / position levels). */
  tag?: string;
  /** Hover surface; shades the closed-market band. */
  hover?: string;
  font: string;
  /** Mono face for axis numbers and price labels (falls back to `font`). */
  mono?: string;
};

/** Read colors from CSS variables so the chart follows the app theme (src/App.css). */
export function themeFromCss(el: Element): ChartTheme {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    // The chart canvas colour (slightly lighter than the app ground).
    bg: v("--bg-chart", "#0c0d0e"),
    grid: "rgba(255,255,255,0.04)",
    text: v("--text", "#ededef"),
    textMuted: v("--muted", "#5c5c66"),
    border: v("--border", "rgba(255,255,255,0.06)"),
    crosshair: "rgba(255,255,255,0.35)",
    up: v("--up", "#089981"),
    down: v("--down", "#f23645"),
    labelBg: v("--text", "#ececef"),
    labelText: v("--bg", "#09090b"),
    raised: v("--panel-2", "#17191a"),
    borderStrong: v("--border-strong", "#383c3e"),
    tag: v("--panel-3", "#252829"),
    hover: v("--hover", "#1c1e1f"),
    font: v("--font", "-apple-system, sans-serif"),
    mono: v("--mono", "ui-monospace, monospace"),
  };
}

const AXIS_W = 80; // right price axis width
const TIME_H = 26; // bottom time axis height
const PAD_TOP = 36; // room for the legend
const MIN_SPACING = 1;
/** An economic calendar event marked on the chart. */
export type ChartEvent = { time: number; title: string; currency: string; impact: string; forecast: string; previous: string };

/** Pointer travel (px) before a press on a drawing becomes a drag. */
/** Hold time before a touch shows the crosshair instead of panning. */
const LONG_PRESS_MS = 350;
const DRAG_SLOP = 3;
const MAX_SPACING = 80;
const DEFAULT_SPACING = 7;
const LOAD_OLDER_THRESHOLD = 100; // bars from the left edge of data

/**
 * Another market drawn over this chart. "percent": both start at the same point on the first
 * visible bar, so it shows relative performance; "fit": its visible range is stretched over this
 * chart's, so the two shapes lie on top of each other.
 */
export type CompareSeries = { id: string; label: string; color: string; data: Candle[]; scale: "percent" | "fit"; style: "line" | "candles" };
type Mapped = { o: number; h: number; l: number; c: number; raw: Candle };

/** Compare candles mapped onto main bars from..to (null where it has no bar at that time). */
export function mapCompare(main: Candle[], cmp: CompareSeries, byTime: Map<number, Candle>, from: number, to: number, lo: number, hi: number): (Mapped | null)[] {
  const out: (Mapped | null)[] = [];
  let first: Candle | null = null, baseMain = 0;
  let cLo = Infinity, cHi = -Infinity;
  for (let i = from; i <= to; i++) {
    const c = byTime.get(main[i].time);
    if (!c) continue;
    if (!first) {
      first = c;
      baseMain = main[i].close;
    }
    if (c.low < cLo) cLo = c.low;
    if (c.high > cHi) cHi = c.high;
  }
  const f =
    !first ? null
      : cmp.scale === "percent"
        ? (v: number) => (first!.close ? (baseMain * v) / first!.close : v)
        : (v: number) => (cHi > cLo ? lo + ((v - cLo) / (cHi - cLo)) * (hi - lo) : (lo + hi) / 2);
  for (let i = from; i <= to; i++) {
    const c = f ? byTime.get(main[i].time) : undefined;
    out.push(c && f ? { o: f(c.open), h: f(c.high), l: f(c.low), c: f(c.close), raw: c } : null);
  }
  return out;
}

export type ChartLabel = { symbol: string; timeframe: string; source: string };

/** Decimals for indicator values, from the visible range (RSI 2, MACD on EUR/USD 5, …). */
function paneDecimals(range: number): number {
  if (!(range > 0)) return 2;
  return Math.min(8, Math.max(0, 2 - Math.floor(Math.log10(range))));
}

/** A horizontal line for a live trade: position/order entry, stop or take profit. */
export type TradeLine = {
  id: string;
  role: "entry" | "stop" | "target";
  price: number;
  /** Label drawn on the line, e.g. "Long 2.65 · +€12.30". */
  text: string;
  tone: "up" | "down" | "neutral";
  /** Can be dragged to a new price (modifies the trade after confirmation). */
  draggable: boolean;
  /** Waiting for the user to confirm a move: drawn faded. */
  pending?: boolean;
};

export class ChartEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly resizeObserver: ResizeObserver;
  private theme: ChartTheme;
  private style: ChartStyle = DEFAULT_STYLE;

  // Indicators: configs from the UI, results cached until data or configs change.
  private indicators: IndicatorConfig[] = [];
  private dataVersion = 0;
  private indicatorCache: { key: string; results: Map<string, Record<string, Series>> } | null = null;
  /** Value mapping of each indicator pane in the last frame (crosshair readout). */
  private paneMaps: { top: number; bottom: number; lo: number; hi: number; innerTop: number; innerH: number }[] = [];
  private width = 0;
  private height = 0;
  private dpr = 1;

  private data: Candle[] = [];
  private tfMs = 60_000;
  private label: ChartLabel = { symbol: "", timeframe: "", source: "" };
  private message: string | null = "Loading…";
  private closed: { opens: string; countdown: string } | null = null;

  /** Pixels per bar. */
  private barSpacing = DEFAULT_SPACING;
  /** Fractional data index at the right edge of the plot. */
  private rightIndex = 0;
  /** Keep the newest bar in view as data arrives. */
  private followLatest = true;
  /**
   * Price scale. Auto fits the visible bars (TradingView "Auto"); dragging the price axis or
   * the chart vertically switches to a manual range that stays put while you scroll.
   */
  private autoScale = true;
  private manualRange: { pMin: number; pMax: number } | null = null;
  /** WebKit reports cumulative gesture scales rather than Ctrl-wheel pinch events. */
  private pinch: { spacing: number; scale: number; anchor: number; x: number } | null = null;

  private mouse: { x: number; y: number } | null = null;
  private drag:
    | {
        mode: "pan" | "price" | "time";
        startX: number;
        startY: number;
        startRight: number;
        startSpacing: number;
        /** Price range when the drag started (for vertical pan / axis scaling). */
        startRange: { pMin: number; pMax: number } | null;
        /** Vertical chart drag has started moving the price (TradingView turns Auto off then). */
        priceMoving: boolean;
      }
    /**
     * Editing a drawing. Nothing changes until the pointer has moved past DRAG_SLOP px, so a
     * click only selects (it never nudges the drawing by a bar or onto a magnet level).
     */
    | { mode: "handle"; handle: Handle; original: Drawing; downX: number; downY: number; active: boolean }
    | { mode: "move"; original: Drawing; downX: number; downY: number; startIndex: number; startP: number; active: boolean }
    | { mode: "trade"; line: TradeLine; startY: number }
    | null = null;

  // Live trades (positions, orders) drawn as lines; set by the UI.
  private trades: TradeLine[] = [];
  /** Price a trade line is being dragged to (shown live while dragging). */
  private tradeDragPrice: number | null = null;
  /** Called when the user drops a draggable trade line at a new price. */
  onTradeLineMoved: ((line: TradeLine, price: number) => void) | null = null;

  // Drawings
  private drawings: Drawing[] = [];
  private committed: Drawing[] = [];
  private undoStack: Drawing[][] = [];
  private redoStack: Drawing[][] = [];
  onCandleHover: ((time: number) => void) | null = null;
  /** Crosshair time for linked charts (null when the pointer leaves). */
  onCrosshairTime: ((time: number | null) => void) | null = null;
  private lastCrosshairTime: number | null = null;
  /** Time shown by a linked chart's crosshair (drawn when the pointer is not over this one). */
  private syncTime: number | null = null;
  private lastHoveredTime: number | null = null;
  onHistoryChange: ((undo: boolean, redo: boolean) => void) | null = null;
  onDrawingSettings: ((d: Drawing) => void) | null = null;
  /** Right-click: where (canvas px), on which area, and the drawing under the pointer (now selected). */
  onContextMenu: ((menu: { x: number; y: number; area: "chart" | "price" | "time"; drawing: Drawing | null }) => void) | null = null;
  private selectedId: string | null = null;
  /** Drawing under the pointer (shows its handles) and the handle under it, if any. */
  private hoverId: string | null = null;
  private hoverHandle: Handle | null = null;
  private countdownTimer: ReturnType<typeof setInterval> | undefined;
  private drawingDefaults: Partial<Record<DrawingKind, DrawingStyle>> = {};
  /** FVG zones per indicator id, cached until the data or settings change. */
  private fvgCache = new Map<string, { key: string; list: Fvg[] }>();
  private dolCache = new Map<string, { key: string; result: DolResult }>();
  /** Last pointer was a finger. */
  private touch = false;
  /** Fingers on the chart now (pointer ids). */
  private touches = new Set<number>();
  /** Touch long press: waiting (timer), showing (active) or left on screen after lifting (pinned). */
  private touchCross: { timer: number; downX: number; downY: number; x: number; y: number; active: boolean; pinned: boolean } | null = null;
  /** Called when a long press shows the crosshair (the UI can give haptic feedback). */
  onLongPress: (() => void) | null = null;
  private compares: (CompareSeries & { byTime: Map<number, Candle> })[] = [];

  /** Markets drawn over this chart (see CompareSeries). */
  setCompares(list: CompareSeries[]) {
    this.compares = list.map((c) => ({ ...c, byTime: new Map(c.data.map((k) => [k.time, k])) }));
    this.requestDraw();
  }

  /** Live candle for a compared market. */
  updateCompare(id: string, candle: Candle) {
    const c = this.compares.find((x) => x.id === id);
    if (!c) return;
    const last = c.data[c.data.length - 1];
    if (!last || candle.time > last.time) c.data.push(candle);
    else if (candle.time === last.time) c.data[c.data.length - 1] = candle;
    c.byTime.set(candle.time, candle);
    this.requestDraw();
  }
  private sessionCache = new Map<string, { key: string; list: SessionBox[] }>();
  /** Economic calendar events shown as markers above the time axis. */
  private events: ChartEvent[] = [];
  private alertLines: { price: number; active: boolean }[] = [];
  private tool: Tool = "cursor";
  /** Snap drawing points to candle open/high/low/close. */
  private magnet = false;
  private shift = false;
  /**
   * Drawing being placed. `d.pts` holds `fixed` clicked points plus one that follows
   * the mouse (for freehand tools every point is fixed).
   */
  private creating: { d: Drawing; downX: number; downY: number; fixed: number } | null = null;
  /** Price mapping of the last frame, so input events use what the user sees. */
  private frameMap: { pMin: number; pMax: number; top: number; plotH: number; mode: ScaleMode; inverted: boolean } | null = null;
  /** Heikin Ashi candles for the current data (rebuilt when the data changes). */
  private haCache: { version: number; bars: Candle[] } | null = null;
  /** Called with the full list whenever drawings change (to save them). */
  onDrawingsChange: ((list: Drawing[]) => void) | null = null;
  /** Called when the engine switches tool by itself (back to cursor after placing). */
  onToolChange: ((tool: Tool) => void) | null = null;
  /** Called to ask the UI for text (new or double-clicked text drawing), at screen position. */
  onEditText: ((d: Drawing, x: number, y: number) => void) | null = null;
  /** Called when the selected drawing (or its points) changes; null when nothing is selected. */
  onSelectionChange: ((d: Drawing | null) => void) | null = null;
  private lastSelectionKey = "";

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

    // Redraw once the bundled font has loaded, otherwise the first frames use a fallback.
    document.fonts?.ready.then(() => {
      this.theme = themeFromCss(container);
      this.applyStyleToTheme();
      this.requestDraw();
    });

    // Tick the candle countdown once a second (live prices redraw more often anyway).
    this.countdownTimer = setInterval(() => {
      if (this.style.showCountdown && this.data.length && this.tfMs >= 60_000) this.requestDraw();
    }, 1000);
    this.resizeObserver = new ResizeObserver(() => this.resize(container));
    this.resizeObserver.observe(container);
    this.resize(container);

    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerUp);
    this.canvas.addEventListener("pointerleave", this.onPointerLeave);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.canvas.addEventListener("contextmenu", this.onContextMenuEvent);
    this.canvas.addEventListener("gesturestart", this.onGestureStart, { passive: false });
    this.canvas.addEventListener("gesturechange", this.onGestureChange, { passive: false });
    this.canvas.addEventListener("gestureend", this.onGestureEnd, { passive: false });
    this.canvas.addEventListener("dblclick", this.onDoubleClick);
    // The canvas never needs focus; without this a click would steal focus from the
    // text box the UI opens for a new text drawing.
    this.canvas.addEventListener("mousedown", (e) => e.preventDefault());
  }

  destroy() {
    clearInterval(this.countdownTimer);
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

  /** Market closed (weekend): shade the time after the last bar and say when it opens. */
  setClosed(info: { opens: string; countdown: string } | null) {
    if (info?.opens === this.closed?.opens && info?.countdown === this.closed?.countdown) return;
    this.closed = info;
    this.requestDraw();
  }

  /** Replace all data and reset the view to the latest bars. */
  setData(candles: Candle[], tfMs: number) {
    this.dataVersion++;
    this.data = candles.slice();
    this.tfMs = tfMs;
    this.olderState = "idle";
    this.message = candles.length ? null : "No data";
    this.resetView();
  }

  /** Apply a live candle: updates the matching bar or appends a new one. */
  update(candle: Candle) {
    this.dataVersion++;
    const n = this.data.length;
    if (n === 0) {
      // Some markets have no backfill yet; their first live candle starts the chart.
      this.data = [candle];
      this.message = null;
      this.resetView();
      return;
    }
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
    this.dataVersion++;
    this.rightIndex += add.length;
    if (this.pinch) this.pinch.anchor += add.length;
    if (this.drag?.mode === "pan" || this.drag?.mode === "price") this.drag.startRight += add.length;
    this.requestDraw();
  }

  /** Mark an older-history request as failed so it can be retried on the next scroll. */
  olderFailed() {
    this.olderState = "idle";
  }

  // ---- Indicators -----------------------------------------------------------

  setIndicators(list: IndicatorConfig[]) {
    this.indicators = list;
    this.requestDraw();
  }

  // Unknown types (settings from a newer version, or old code still running) are skipped.
  private get overlays() {
    return this.indicators.filter((c) => c.visible && INDICATORS.some((d) => d.type === c.type) && placementOf(c) === "overlay");
  }
  private get panes() {
    return this.indicators.filter((c) => c.visible && INDICATORS.some((d) => d.type === c.type) && placementOf(c) === "pane");
  }

  /** Indicator outputs for the current data, recomputed only when data or settings change. */
  private indicatorResults(): Map<string, Record<string, Series>> {
    const key = `${this.dataVersion}|${JSON.stringify(this.indicators)}`;
    if (this.indicatorCache?.key === key) return this.indicatorCache.results;
    const results = new Map<string, Record<string, Series>>();
    for (const c of this.indicators) {
      if (!c.visible) continue;
      // A failing indicator is skipped (and logged); it must never blank the whole chart.
      try {
        results.set(c.id, compute(c, this.data));
      } catch (e) {
        console.error(`indicator ${c.type} failed`, e);
      }
    }
    this.indicatorCache = { key, results };
    return results;
  }

  // ---- Style --------------------------------------------------------------

  /** Apply user chart settings (colours, grid, volume, ...). */
  setStyle(style: ChartStyle) {
    this.style = style;
    setChartTimeZone(style.timeZone);
    this.applyStyleToTheme();
    this.requestDraw();
  }

  /** Colours other parts (labels, drawings, position tool) read from the theme. */
  private applyStyleToTheme() {
    const s = this.style;
    // Trading overlays (trade lines, position tool, last price) use the candle colours only
    // when the user syncs them; otherwise they keep the app's green/red from CSS.
    const css = themeFromCss(this.canvas.parentElement ?? document.documentElement);
    this.theme = {
      ...this.theme,
      bg: s.background,
      up: s.syncAppColors ? (s.upColor === s.background ? s.borderUpColor : s.upColor) : css.up,
      down: s.syncAppColors ? (s.downColor === s.background ? s.borderDownColor : s.downColor) : css.down,
      crosshair: withAlpha(s.crosshairColor, 0.7),
      grid: withAlpha(s.gridColor, s.gridOpacity),
    };
  }

  // ---- Trades API -----------------------------------------------------------

  setTrades(lines: TradeLine[]) {
    this.trades = lines;
    this.requestDraw();
  }

  private tradeLineAt(y: number): TradeLine | null {
    const m = this.frameMap;
    if (!m) return null;
    const yOf = (p: number) => this.yOfPrice(p);
    let best: TradeLine | null = null;
    let bestD = 6;
    for (const l of this.trades) {
      if (!l.draggable) continue;
      const d = Math.abs(yOf(l.price) - y);
      if (d <= bestD) {
        best = l;
        bestD = d;
      }
    }
    return best;
  }

  // ---- Drawings API -------------------------------------------------------

  setDrawings(list: Drawing[]) {
    this.drawings = list.map((d) => ({ ...d, style: normalizeDrawingStyle(d.style) }));
    this.committed = structuredClone(this.drawings);
    this.undoStack = [];
    this.redoStack = [];
    this.onHistoryChange?.(false, false);
    this.selectedId = null;
    this.creating = null;
    this.requestDraw();
  }

  selectDrawing(id: string) {
    if (!this.drawings.some((d) => d.id === id)) return;
    this.selectedId = id;
    this.creating = null;
    this.tool = "cursor";
    this.onToolChange?.("cursor");
    this.requestDraw();
  }

  updateDrawing(id: string, patch: Partial<Pick<Drawing, "style" | "text" | "locked" | "hidden" | "name" | "pts">>) {
    const d = this.drawings.find((item) => item.id === id);
    if (!d) return;
    if (patch.pts && (d.locked || patch.pts.length !== d.pts.length || patch.pts.some((p) => !Number.isFinite(p.t) || Math.abs(p.t) > 8.64e15 || !Number.isFinite(p.p)))) return;
    this.replace({ ...d, ...patch, style: "style" in patch ? (patch.style ? normalizeDrawingStyle({ ...d.style, ...patch.style }) : undefined) : d.style });
    this.changed();
  }

  private crosshairDash(): number[] {
    return this.style.crosshairStyle === "solid" ? [] : this.style.crosshairStyle === "dotted" ? [1, 3] : [3, 3];
  }

  /** Default style per drawing tool (Settings → Drawings / "Save as default"). */
  setDrawingDefaults(defaults: Partial<Record<DrawingKind, DrawingStyle>>) {
    this.drawingDefaults = defaults;
  }

  /** A new drawing with its tool's default style (position colours stay on top). */
  private withDefaults(d: Drawing): Drawing {
    const def = this.drawingDefaults[d.kind];
    return def ? { ...d, style: { ...def, ...d.style } } : d;
  }

  /** Calendar events for this market (see src/calendar). */
  setEvents(events: ChartEvent[]) {
    this.events = events;
    this.requestDraw();
  }

  /** Markers for calendar events above the time axis; a tooltip lists the ones under the pointer. */
  private drawEvents() {
    if (!this.events.length || !this.data.length) return;
    const { ctx, theme: t } = this;
    const y = this.height - TIME_H - 9;
    const first = this.data[0].time;
    const groups = new Map<number, ChartEvent[]>();
    for (const e of this.events) {
      if (e.time < first) continue;
      const x = Math.round(this.xOf(this.indexOfTime(e.time)));
      if (x < 0 || x > this.plotW) continue;
      groups.set(x, [...(groups.get(x) ?? []), e]);
    }
    const now = Date.now();
    let hover: { x: number; list: ChartEvent[] } | null = null;
    ctx.save();
    for (const [x, list] of groups) {
      const high = list.some((e) => e.impact === "high");
      // Upcoming high-impact news: a faint dotted line through the chart.
      if (high && list[0].time > now) {
        ctx.strokeStyle = withAlpha(t.text, 0.25);
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, y - 6);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.fillStyle = high ? t.text : withAlpha(t.text, 0.55);
      ctx.beginPath();
      ctx.roundRect(x - 4, y - 4, 8, 8, 2);
      ctx.fill();
      const m = this.mouse;
      if (m && Math.abs(m.x - x) <= 6 && Math.abs(m.y - y) <= 9) hover = { x, list };
    }
    if (hover) {
      const fmt = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
      const lines = hover.list.slice(0, 8).map((e) =>
        `${fmt.format(e.time)}  ${e.currency}  ${e.title}${e.forecast ? `  F ${e.forecast}` : ""}${e.previous ? `  P ${e.previous}` : ""}`);
      ctx.font = `500 11.5px ${t.font}`;
      const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16;
      const h = lines.length * 17 + 10;
      const bx = Math.max(4, Math.min(this.plotW - w - 4, hover.x - w / 2));
      const by = y - 12 - h;
      ctx.fillStyle = t.labelBg;
      ctx.beginPath();
      ctx.roundRect(bx, by, w, h, 6);
      ctx.fill();
      ctx.fillStyle = t.labelText;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      lines.forEach((l, i) => ctx.fillText(l, bx + 8, by + 13 + i * 17));
    }
    ctx.restore();
  }

  /** Show a linked chart's crosshair time (null to clear). */
  setSyncTime(time: number | null) {
    if (time === this.syncTime) return;
    this.syncTime = time;
    this.requestDraw();
  }

  /** Price alerts to show as lines (level alerts on this market). */
  setAlertLines(lines: { price: number; active: boolean }[]) {
    this.alertLines = lines;
    this.requestDraw();
  }

  /** Price at a y position on the main chart (canvas px), or null outside it. */
  priceAt(y: number): number | null {
    const v = this.view();
    const m = this.frameMap;
    return v && m && y >= m.top - 20 && y <= this.mainH ? v.p(y) : null;
  }

  /** Price under the crosshair, else the last price. */
  get pointerPrice(): number | null {
    const p = this.mouse && this.mouse.x < this.plotW ? this.priceAt(this.mouse.y) : null;
    return p ?? this.lastPrice;
  }

  /** Open the text box for a drawing (its label / note). */
  editDrawingText(id: string) {
    const d = this.drawings.find((x) => x.id === id);
    const v = this.view();
    if (d && v && !d.locked) this.editText(d, v);
  }

  setDrawingsHidden(hidden: boolean) {
    this.drawings = this.drawings.map((d) => ({ ...d, hidden }));
    this.changed();
  }

  reorderDrawing(id: string, front: boolean) {
    const d = this.drawings.find((item) => item.id === id);
    if (!d) return;
    const others = this.drawings.filter((item) => item.id !== id);
    this.drawings = front ? [...others, d] : [d, ...others];
    this.changed();
  }

  duplicateDrawing(id: string) {
    const original = this.drawings.find((d) => d.id === id);
    if (!original) return;
    const v = this.view();
    const copy = v ? { ...original, pts: original.pts.map((p) => ({ t: v.t(v.x(p.t) + 20), p: v.p(v.y(p.p) + 20) })) } : structuredClone(original);
    this.add({ ...structuredClone(copy), id: newId(), locked: false, hidden: false, name: original.name ? `${original.name} copy` : undefined });
  }

  deleteDrawing(id: string) {
    this.drawings = this.drawings.filter((d) => d.id !== id);
    if (this.selectedId === id) this.selectedId = null;
    this.changed();
  }

  undo(): boolean { return this.restoreHistory(this.undoStack, this.redoStack); }
  redo(): boolean { return this.restoreHistory(this.redoStack, this.undoStack); }

  private restoreHistory(from: Drawing[][], to: Drawing[][]): boolean {
    const list = from.pop();
    if (!list) return false;
    to.push(structuredClone(this.committed));
    this.drawings = structuredClone(list);
    this.committed = structuredClone(list);
    this.creating = null;
    this.drag = null;
    if (!this.drawings.some((d) => d.id === this.selectedId)) this.selectedId = null;
    this.requestDraw();
    this.onDrawingsChange?.(this.drawings.slice());
    this.onHistoryChange?.(this.undoStack.length > 0, this.redoStack.length > 0);
    return true;
  }

  setTool(tool: Tool) {
    this.tool = tool;
    this.creating = null;
    if (tool !== "cursor") this.selectedId = null;
    this.canvas.style.cursor = tool === "cursor" ? "crosshair" : "copy";
    this.requestDraw();
  }

  setMagnet(on: boolean) {
    this.magnet = on;
    this.requestDraw();
  }

  /** Refresh the preview immediately when Shift changes, even with a stationary pointer. */
  setShift(on: boolean) {
    if (this.shift === on) return;
    this.shift = on;
    const v = this.view();
    const p = this.mouse;
    if (v && p) this.updateDrawingPoint(p, v);
    this.requestDraw();
  }

  private drawingPoint(p: { x: number; y: number }, v: View, d: Drawing, index: number, anchor?: Point): Point {
    const point = this.pointAt(p.x, p.y, v);
    return this.shift && hasStraightSegments(d.kind) && index > 0 && anchor
      ? constrainLine(anchor, point, v) : point;
  }

  private updateDrawingPoint(p: { x: number; y: number }, v: View) {
    const c = this.creating;
    if (c && toolDef(c.d.kind).points !== "free") {
      const point = this.drawingPoint(p, v, c.d, c.fixed, c.d.pts[c.fixed - 1]);
      c.d = { ...c.d, pts: [...c.d.pts.slice(0, c.fixed), point] };
    } else if (this.drag?.mode === "handle" && this.drag.active) {
      const { original, handle } = this.drag;
      // Shift constrains against the neighbouring point of the segment being edited.
      const i = handle.i ?? -1;
      const anchor = i >= 0 && original.pts.length > 1 ? original.pts[i > 0 ? i - 1 : 1] : undefined;
      const point = this.drawingPoint(p, v, original, anchor ? 1 : 0, anchor);
      this.replace(handle.set(original, point));
    }
  }

  /** Cancel placing / deselect (Esc). */
  cancel() {
    if (this.drag?.mode === "handle" || this.drag?.mode === "move") {
      // Esc while dragging: put the drawing back where it was.
      this.replace(this.drag.original);
      this.drag = null;
    } else if (this.creating || this.tool !== "cursor") {
      this.creating = null;
      this.tool = "cursor";
      this.onToolChange?.("cursor");
    } else {
      this.selectedId = null;
    }
    this.requestDraw();
  }

  deleteSelected(): boolean {
    if (!this.selectedId) return false;
    this.deleteDrawing(this.selectedId);
    return true;
  }

  clearDrawings() {
    this.drawings = [];
    this.selectedId = null;
    this.changed();
  }

  setText(id: string, text: string) {
    const d = this.drawings.find((x) => x.id === id);
    if (!d) return;
    if (!text.trim()) {
      this.drawings = this.drawings.filter((x) => x.id !== id);
      if (this.selectedId === id) this.selectedId = null;
    } else {
      this.replace({ ...d, text });
    }
    this.changed();
  }

  private replace(d: Drawing) {
    this.drawings = this.drawings.map((x) => (x.id === d.id ? d : x));
  }

  private changed() {
    if (JSON.stringify(this.drawings) !== JSON.stringify(this.committed)) {
      this.undoStack.push(structuredClone(this.committed));
      this.redoStack = [];
      this.committed = structuredClone(this.drawings);
      this.onHistoryChange?.(true, false);
    }
    this.requestDraw();
    this.onDrawingsChange?.(this.drawings.slice());
  }

  /** Close of the newest candle (the live price). */
  get lastPrice(): number | null {
    return this.data[this.data.length - 1]?.close ?? null;
  }

  private notifySelection() {
    const sel = this.drawings.find((d) => d.id === this.selectedId) ?? null;
    const key = sel ? JSON.stringify(sel) : "";
    if (key === this.lastSelectionKey) return;
    this.lastSelectionKey = key;
    this.onSelectionChange?.(sel);
  }

  get latestCandle(): { time: number; price: number } | null {
    const candle = this.data[this.data.length - 1];
    return candle ? { time: candle.time, price: candle.close } : null;
  }

  /** Copy of all loaded candles. */
  get candles(): Candle[] {
    return this.data.slice();
  }

  get oldestTime(): number | null {
    return this.data[0]?.time ?? null;
  }

  resetView() {
    this.pinch = null;
    this.barSpacing = DEFAULT_SPACING;
    this.setAutoScale(true);
    this.rightIndex = this.data.length - 1 + this.style.rightBars;
    this.followLatest = true;
    this.requestDraw();
  }

  get isAutoScale() {
    return this.autoScale;
  }

  /** Price scale Auto on (fit visible bars) or off (keep the current range). */
  setAutoScale(on: boolean) {
    this.autoScale = on;
    if (on) this.manualRange = null;
    else if (!this.manualRange && this.frameMap) this.manualRange = { pMin: this.frameMap.pMin, pMax: this.frameMap.pMax };
    this.requestDraw();
  }

  /**
   * Zoom the time axis by `factor` (>1 = zoom in), like TradingView: the right edge stays put,
   * so the newest bar does not move. Pass `anchorX` to zoom around another point instead.
   */
  zoomTime(factor: number, anchorX = this.zoomAnchorX()) {
    if (!this.data.length || this.plotW <= 0) return;
    const anchor = this.indexAt(anchorX);
    this.barSpacing = Math.min(MAX_SPACING, Math.max(MIN_SPACING, this.barSpacing * factor));
    this.rightIndex = anchor + (this.plotW - anchorX) / this.barSpacing;
    this.clampView();
    this.maybeLoadOlder();
    this.requestDraw();
  }

  /**
   * Where zooming is anchored: the newest bar while it is on screen (it stays exactly where it
   * is, TradingView-like), otherwise the right edge of the plot.
   */
  private zoomAnchorX() {
    const x = this.xOf(this.data.length - 1);
    return x >= 0 && x <= this.plotW ? x : this.plotW;
  }

  /** Scroll by a number of bars (positive = towards newer bars). */
  scrollBars(n: number) {
    if (!this.data.length) return;
    this.rightIndex += n;
    this.clampView();
    this.maybeLoadOlder();
    this.requestDraw();
  }

  /** Corner box under the price axis that holds the Auto button. */
  private inAutoButton(p: { x: number; y: number }) {
    return p.x > this.plotW && p.y > this.height - TIME_H;
  }

  // ---- Geometry -----------------------------------------------------------

  private get plotW() {
    return Math.max(0, this.width - AXIS_W);
  }
  /** Height of each indicator pane (RSI, MACD, ...), stacked below the volume. */
  private get paneH() {
    const n = this.panes.length;
    if (!n) return 0;
    const avail = this.height - TIME_H;
    return Math.max(56, Math.min(avail * 0.2, (avail * 0.45) / n));
  }
  private get stackH() {
    return this.panes.length * this.paneH;
  }
  private paneTop(k: number) {
    return this.height - TIME_H - this.stackH + k * this.paneH;
  }
  private get mainH() {
    const volume = this.style.showVolume ? this.style.volumeHeight : 0;
    return Math.max(0, (this.height - TIME_H - this.stackH) * (1 - volume));
  }
  private get volTop() {
    return this.mainH;
  }
  private get volH() {
    return Math.max(0, this.height - TIME_H - this.stackH - this.mainH);
  }

  private xOf(i: number) {
    return this.plotW - (this.rightIndex - i) * this.barSpacing;
  }
  private indexAt(x: number) {
    return this.rightIndex - (this.plotW - x) / this.barSpacing;
  }

  /** Fractional data index for a time, extrapolating by timeframe outside the data. */
  private indexOfTime(t: number): number {
    const n = this.data.length;
    if (n === 0) return 0;
    const first = this.data[0].time;
    const last = this.data[n - 1].time;
    if (t <= first) return (t - first) / this.tfMs;
    if (t >= last) return n - 1 + (t - last) / this.tfMs;
    // findIndex gives the exact match or the insertion point (first bar after t).
    const k = this.findIndex(t);
    const i = Math.max(0, Math.min(n - 2, this.data[k]?.time === t ? k : k - 1));
    const a = this.data[i].time;
    const b = this.data[i + 1].time;
    return i + Math.min(1, (t - a) / Math.max(1, b - a));
  }

  private timeOfIndex(f: number): number {
    const n = this.data.length;
    if (n === 0) return 0;
    if (f <= 0) return this.data[0].time + f * this.tfMs;
    if (f >= n - 1) return this.data[n - 1].time + (f - (n - 1)) * this.tfMs;
    const i = Math.floor(f);
    const a = this.data[i].time;
    const b = this.data[i + 1].time;
    return a + (f - i) * (b - a);
  }

  /** Converters for the current frame (null before the first frame with data). */
  private view(): View | null {
    const m = this.frameMap;
    if (!m) return null;
    return {
      x: (t) => this.xOf(this.indexOfTime(t)),
      y: (p) => this.yOfPrice(p),
      t: (x) => this.timeOfIndex(this.indexAt(x)),
      p: (y) => this.priceOfY(y),
      w: this.plotW,
      h: this.height - TIME_H,
      tfMs: this.tfMs,
      bars: (from, to) => {
        const i = this.findIndex(from);
        let j = to === Infinity ? this.data.length : this.findIndex(to);
        if (j < this.data.length && this.data[j].time === to) j++;
        return this.data.slice(i, j);
      },
    };
  }

  /** Price → y on the main chart for the current frame (log / inverted scales included). */
  private yOfPrice(p: number): number {
    const m = this.frameMap;
    if (!m) return 0;
    const uMin = toScale(m.mode, m.pMin), uMax = toScale(m.mode, m.pMax);
    const f = (uMax - toScale(m.mode, p)) / (uMax - uMin);
    return m.top + (m.inverted ? 1 - f : f) * m.plotH;
  }

  /** y on the main chart → price (inverse of `yOfPrice`). */
  private priceOfY(y: number): number {
    const m = this.frameMap;
    if (!m) return 0;
    const uMin = toScale(m.mode, m.pMin), uMax = toScale(m.mode, m.pMax);
    let f = (y - m.top) / m.plotH;
    if (m.inverted) f = 1 - f;
    return fromScale(m.mode, uMax - f * (uMax - uMin));
  }

  /** Move / scale a price range in the scale's own space (so log charts pan evenly). */
  private shiftRange(r: { pMin: number; pMax: number }, du: number, k = 1): { pMin: number; pMax: number } {
    const mode = this.frameMap?.mode ?? "linear";
    const a = toScale(mode, r.pMin), b = toScale(mode, r.pMax);
    const mid = (a + b) / 2 + du, half = ((b - a) / 2) * k;
    return { pMin: fromScale(mode, mid - half), pMax: fromScale(mode, mid + half) };
  }

  /** Candles as drawn: Heikin Ashi when that chart type is on, else the real candles. */
  private displayBars(): Candle[] {
    if (this.style.chartType !== "heikinashi") return this.data;
    if (this.haCache?.version !== this.dataVersion || this.haCache.bars.length !== this.data.length) {
      this.haCache = { version: this.dataVersion, bars: heikinAshi(this.data) };
    }
    return this.haCache.bars;
  }

  /** Data-space point under the mouse, snapped to whole bars (and OHLC with the magnet). */
  private pointAt(x: number, y: number, v: View): Point {
    const i = Math.round(this.indexAt(x));
    let p = v.p(y);
    const c = this.data[i];
    if (this.magnet && c) {
      const nearest = [c.open, c.high, c.low, c.close].reduce((a, b) => (Math.abs(b - p) < Math.abs(a - p) ? b : a));
      if (Math.abs(v.y(nearest) - y) < 30) p = nearest;
    }
    return { t: this.timeOfIndex(i), p };
  }

  private drawingAt(x: number, y: number, v: View): Drawing | null {
    for (let k = this.drawings.length - 1; k >= 0; k--) {
      if (hitTest(this.drawings[k], v, x, y, this.ctx, this.theme)) return this.drawings[k];
    }
    return null;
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
    // Right / middle button: the context menu handles it (never starts a pan or a drawing).
    if (e.button !== undefined && e.button !== 0) return;
    this.shift = !!e.shiftKey;
    const p = this.localPoint(e);
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* pointer already gone (or synthetic): carry on without capture */
    }
    setTouchTargets(e.pointerType === "touch");
    if (e.pointerType === "touch") {
      this.touch = true;
      this.touches.add(e.pointerId);
      // A second finger (pinch) is never a long press.
      if (this.touches.size > 1 && !this.touchCross?.active) this.cancelTouchCross();
      // A crosshair left after a long press: this tap only puts it away.
      if (this.touchCross?.pinned) {
        this.endTouchCross();
        return;
      }
      // Hold still on a candle (no drawing tool): the crosshair appears; otherwise it is a pan.
      if (this.touches.size === 1 && this.tool === "cursor" && !this.creating && p.x < this.plotW && p.y < this.height - TIME_H) {
        const timer = window.setTimeout(() => {
          const t = this.touchCross;
          if (!t || t.active) return;
          // Only a hold on empty chart: a finger on a drawing or a handle is moving it.
          if (this.drag && this.drag.mode !== "pan") {
            this.cancelTouchCross();
            return;
          }
          t.active = true;
          // Undo any pan or drawing move the finger started before the hold was recognised.
          if (this.drag?.mode === "pan") {
            this.rightIndex = this.drag.startRight;
            this.clampView();
          }
          this.drag = null;
          this.mouse = { x: t.x, y: t.y };
          this.publishCrosshair(this.mouse);
          this.onLongPress?.();
          this.requestDraw();
        }, LONG_PRESS_MS);
        this.touchCross = { timer, downX: p.x, downY: p.y, x: p.x, y: p.y, active: false, pinned: false };
      }
    } else this.touch = false;
    this.mouse = this.touch ? null : p;
    const v = this.view();
    if (v && p.x < this.plotW && p.y < this.height - TIME_H && this.data.length) {
      if (this.placeDrawing(p, v)) return;
      if (this.tool === "cursor") {
        const tl = this.tradeLineAt(p.y);
        if (tl) {
          this.drag = { mode: "trade", line: tl, startY: p.y };
          this.tradeDragPrice = tl.price;
          return;
        }
        const sel = this.drawings.find((d) => d.id === this.selectedId);
        const h = sel && handleAt(sel, v, p.x, p.y);
        if (sel && h) {
          this.drag = { mode: "handle", handle: h, original: sel, downX: p.x, downY: p.y, active: false };
          return;
        }
        // Handles of a hovered (not yet selected) drawing can be grabbed directly too.
        const hovered = this.hoverId ? this.drawings.find((d) => d.id === this.hoverId) : undefined;
        const hh = hovered && handleAt(hovered, v, p.x, p.y);
        if (hovered && hh) {
          this.selectedId = hovered.id;
          this.drag = { mode: "handle", handle: hh, original: hovered, downX: p.x, downY: p.y, active: false };
          this.requestDraw();
          return;
        }
        const hit = this.drawingAt(p.x, p.y, v);
        if (hit) {
          this.selectedId = hit.id;
          if (!hit.locked) {
            this.drag = { mode: "move", original: hit, downX: p.x, downY: p.y, startIndex: this.indexAt(p.x), startP: v.p(p.y), active: false };
          }
          this.requestDraw();
          return;
        }
        if (this.selectedId) {
          this.selectedId = null;
          this.requestDraw();
        }
      }
    }
    if (this.inAutoButton(p)) {
      this.setAutoScale(!this.autoScale);
      return;
    }
    const m = this.frameMap;
    this.drag = {
      mode: p.x > this.plotW ? "price" : p.y > this.height - TIME_H ? "time" : "pan",
      startX: p.x,
      startY: p.y,
      startRight: this.rightIndex,
      startSpacing: this.barSpacing,
      startRange: m ? { pMin: m.pMin, pMax: m.pMax } : null,
      priceMoving: false,
    };
    this.updateCursor(p);
  };

  private onPointerMove = (e: PointerEvent) => {
    this.shift = !!e.shiftKey;
    const p = this.localPoint(e);
    const tc = this.touchCross;
    if (e.pointerType === "touch" && tc) {
      if (tc.active) {
        // Long press held: the finger moves the crosshair, nothing else.
        tc.x = p.x;
        tc.y = p.y;
        this.mouse = p;
        this.publishCrosshair(p);
        this.requestDraw();
        return;
      }
      tc.x = p.x;
      tc.y = p.y;
      if (Math.hypot(p.x - tc.downX, p.y - tc.downY) > 8) this.cancelTouchCross();
    }
    // Touch shows no crosshair while panning or drawing (only a long press does).
    this.mouse = e.pointerType === "touch" && !this.creating ? null : p;
    const v = this.view();
    if (this.creating && v) {
      const c = this.creating;
      if (toolDef(c.d.kind).points === "free") {
        // Freehand: keep every point the mouse passes while the button is down.
        const last = c.d.pts[c.d.pts.length - 1];
        if (e.buttons && Math.hypot(v.x(last.t) - p.x, v.y(last.p) - p.y) > 2) {
          c.d = { ...c.d, pts: [...c.d.pts, { t: v.t(p.x), p: v.p(p.y) }] };
        }
      } else {
        this.updateDrawingPoint(p, v);
      }
    } else if (this.drag?.mode === "trade" && v) {
      this.tradeDragPrice = v.p(p.y);
    } else if (this.drag?.mode === "handle" && v) {
      const d = this.drag;
      if (!d.active && Math.hypot(p.x - d.downX, p.y - d.downY) > DRAG_SLOP) d.active = true;
      this.updateDrawingPoint(p, v);
    } else if (this.drag?.mode === "move" && v) {
      const d = this.drag;
      if (!d.active && Math.hypot(p.x - d.downX, p.y - d.downY) > DRAG_SLOP) d.active = true;
      if (d.active) {
        // Whole bars in time (so every point stays on a candle, even across weekend gaps) and
        // free in price: the body follows the pointer smoothly instead of hopping between
        // magnet levels.
        const bars = Math.round(this.indexAt(p.x) - d.startIndex);
        const dp = v.p(p.y) - d.startP;
        this.replace({
          ...d.original,
          pts: d.original.pts.map((q) => ({ t: this.timeOfIndex(this.indexOfTime(q.t) + bars), p: q.p + dp })),
        });
      }
    } else if (this.drag?.mode === "pan") {
      const d = this.drag;
      this.rightIndex = d.startRight - (p.x - d.startX) / this.barSpacing;
      this.clampView();
      this.maybeLoadOlder();
      // Vertical drag moves the price scale and turns Auto off (TradingView). A few pixels of
      // slack keep plain sideways scrolling from switching Auto off by accident.
      const r = d.startRange;
      const m = this.frameMap;
      if (r && m && (d.priceMoving || Math.abs(p.y - d.startY) > 4)) {
        d.priceMoving = true;
        const span = toScale(m.mode, r.pMax) - toScale(m.mode, r.pMin);
        const du = ((p.y - d.startY) / m.plotH) * span * (m.inverted ? -1 : 1);
        this.autoScale = false;
        this.manualRange = this.shiftRange(r, du);
      }
    } else if (this.drag?.mode === "price" && this.drag.startRange) {
      // Drag down on the price axis to compress, up to expand, around the middle of the scale.
      const r = this.drag.startRange;
      const k = Math.min(50, Math.max(0.02, Math.exp((p.y - this.drag.startY) * 0.006)));
      this.autoScale = false;
      this.manualRange = this.shiftRange(r, 0, k);
    } else if (this.drag?.mode === "time") {
      // Drag right on the time axis to widen bars, left to fit more; the newest bar stays put.
      const d = this.drag;
      this.barSpacing = d.startSpacing;
      this.rightIndex = d.startRight;
      this.zoomTime(Math.exp((p.x - d.startX) * 0.008));
    }
    this.updateCursor(p);
    this.publishCrosshair(p);
    this.requestDraw();
  };

  private onPointerUp = (e: PointerEvent) => {
    this.touches.delete(e.pointerId);
    this.shift = !!e.shiftKey;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    const p = this.localPoint(e);
    if (this.touchCross) {
      if (this.touchCross.active) {
        // Keep the crosshair where the finger left it, so the values can be read; a tap clears it.
        this.touchCross.pinned = true;
        this.drag = null;
        return;
      }
      this.cancelTouchCross();
    }
    if (this.creating) {
      const c = this.creating;
      if (toolDef(c.d.kind).points === "free") this.finishCreating();
      // Drag-to-draw: releasing away from the last click fixes the point there.
      else if (Math.hypot(p.x - c.downX, p.y - c.downY) > 6) {
        const v = this.view();
        if (v) this.commitPoint(p, v);
      }
    }
    if (this.drag?.mode === "handle" && this.drag.active) {
      const v = this.view();
      if (v) this.updateDrawingPoint(p, v);
    }
    if ((this.drag?.mode === "handle" || this.drag?.mode === "move") && this.drag.active) this.changed();
    if (this.drag?.mode === "trade") {
      const { line, startY } = this.drag;
      const price = this.tradeDragPrice;
      this.tradeDragPrice = null;
      if (price != null && Math.abs(p.y - startY) > 2) {
        // Keep it shown at the new price (faded) until the UI confirms or reverts.
        this.trades = this.trades.map((l) => (l.id === line.id ? { ...l, price, pending: true } : l));
        this.onTradeLineMoved?.(line, price);
      }
      this.requestDraw();
    }
    this.drag = null;
    this.updateCursor(this.localPoint(e));
  };

  private cancelTouchCross() {
    if (this.touchCross) window.clearTimeout(this.touchCross.timer);
    this.touchCross = null;
  }

  private endTouchCross() {
    this.cancelTouchCross();
    this.mouse = null;
    this.lastHoveredTime = null;
    this.publishCrosshair(null);
    this.requestDraw();
  }

  /** Tell linked charts which bar the crosshair is on (null = none). */
  private publishCrosshair(p: { x: number; y: number } | null) {
    let time: number | null = null;
    if (p && p.x < this.plotW && p.y < this.height - TIME_H && this.data.length) {
      const i = Math.round(this.indexAt(p.x));
      time = i >= 0 && i < this.data.length ? this.data[i].time : null;
    }
    if (time === this.lastCrosshairTime) return;
    this.lastCrosshairTime = time;
    this.onCrosshairTime?.(time);
  }

  private onPointerLeave = () => {
    // A pinned touch crosshair stays (iOS sends leave when the finger lifts).
    if (this.touchCross?.pinned) return;
    this.publishCrosshair(null);
    if (this.drag) return;
    this.mouse = null;
    this.hoverId = null;
    this.hoverHandle = null;
    this.lastHoveredTime = null;
    this.requestDraw();
  };

  private onGestureStart = (event: Event) => {
    event.preventDefault();
    if (!this.data.length || this.plotW <= 0) return;
    const e = event as Event & { clientX?: number; clientY?: number; scale?: number };
    const rect = this.canvas.getBoundingClientRect();
    const localX = (e.clientX ?? NaN) - rect.left;
    // Some WebKit gesture events omit pointer coordinates. Use the last pointer
    // position, then the plot centre, without anchoring to a bogus screen origin.
    const x = Math.max(0, Math.min(this.plotW,
      Number.isFinite(localX) && localX >= 0 && localX <= this.plotW ? localX : this.mouse?.x ?? this.plotW / 2));
    this.pinch = { spacing: this.barSpacing, scale: e.scale && Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1,
      anchor: this.indexAt(x), x };
  };

  private onGestureChange = (event: Event) => {
    event.preventDefault();
    const scale = (event as Event & { scale?: number }).scale;
    const pinch = this.pinch;
    if (!pinch || scale === undefined || !Number.isFinite(scale) || scale <= 0) return;
    // scale is relative to gesturestart, not the preceding gesturechange.
    this.barSpacing = Math.min(MAX_SPACING, Math.max(MIN_SPACING, pinch.spacing * scale / pinch.scale));
    this.rightIndex = pinch.anchor + (this.plotW - pinch.x) / this.barSpacing;
    this.clampView();
    this.maybeLoadOlder();
    this.requestDraw();
  };

  private onGestureEnd = (event: Event) => {
    this.onGestureChange(event);
    this.pinch = null;
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (this.pinch) return; // WebKit can also emit wheel events during the same pinch.
    const p = this.localPoint(e);
    this.mouse = p;
    const horizontal = !e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (horizontal) {
      // Trackpad sideways swipe: pan.
      this.rightIndex += e.deltaX / this.barSpacing;
    } else if (e.ctrlKey) {
      // Ctrl-wheel is a trackpad pinch: zoom around the fingers, like the native gesture.
      const anchorX = p.x > this.plotW ? this.plotW : p.x;
      const anchor = this.indexAt(anchorX);
      this.barSpacing = Math.min(MAX_SPACING, Math.max(MIN_SPACING, this.barSpacing * Math.exp(-e.deltaY * 0.01)));
      this.rightIndex = anchor + (this.plotW - anchorX) / this.barSpacing;
    } else {
      // Mouse wheel / two-finger vertical swipe: zoom like TradingView, keeping the right
      // edge (and so the newest bar) where it is. Line/page deltas come from mouse wheels.
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      const factor = Math.exp(-Math.max(-300, Math.min(300, dy)) * 0.0022);
      const anchorX = this.zoomAnchorX();
      const anchor = this.indexAt(anchorX);
      this.barSpacing = Math.min(MAX_SPACING, Math.max(MIN_SPACING, this.barSpacing * factor));
      this.rightIndex = anchor + (this.plotW - anchorX) / this.barSpacing;
    }
    this.clampView();
    this.maybeLoadOlder();
    this.requestDraw();
  };

  private onContextMenuEvent = (e: MouseEvent) => {
    e.preventDefault();
    if (this.creating || this.tool !== "cursor") {
      // Right-click while drawing cancels it, like TradingView.
      this.cancel();
      return;
    }
    const p = this.localPoint(e);
    const v = this.view();
    const area = p.x > this.plotW ? "price" : p.y > this.height - TIME_H ? "time" : "chart";
    const hit = v && area === "chart" && this.tool === "cursor" && !this.creating ? this.drawingAt(p.x, p.y, v) : null;
    if (hit) this.selectedId = hit.id;
    this.requestDraw();
    this.onContextMenu?.({ x: p.x, y: p.y, area, drawing: hit });
  };

  private onDoubleClick = (e: MouseEvent) => {
    const p = this.localPoint(e);
    const v = this.view();
    const hit = v && p.x < this.plotW ? this.drawingAt(p.x, p.y, v) : null;
    if (this.creating && toolDef(this.creating.d.kind).points === "multi") {
      this.finishMulti();
      return;
    }
    if (hit) {
      this.selectDrawing(hit.id);
      this.onDrawingSettings?.(hit);
      return;
    }
    // Price axis: back to Auto. Time axis: default bar width. Chart: nothing (TradingView;
    // Alt+R resets the whole chart).
    if (p.x > this.plotW) this.setAutoScale(true);
    else if (p.y > this.height - TIME_H) {
      this.barSpacing = DEFAULT_SPACING;
      this.clampView();
    }
    this.requestDraw();
  };

  private updateCursor(p: { x: number; y: number }) {
    let c = "crosshair";
    const v = this.view();
    if (this.drag?.mode === "pan") c = "grabbing";
    else if (this.drag?.mode === "time" || (!this.drag && p.y > this.height - TIME_H && p.x < this.plotW)) c = "ew-resize";
    else if (this.inAutoButton(p)) c = "pointer";
    else if (this.drag?.mode === "move") c = "move";
    else if (p.x > this.plotW) c = "ns-resize";
    else if (this.tool !== "cursor") c = "copy";
    else if (this.drag?.mode === "trade" || (p.y < this.height - TIME_H && this.tradeLineAt(p.y))) c = "ns-resize";
    else if (v) {
      const sel = this.drawings.find((d) => d.id === this.selectedId);
      const prevHover = this.hoverId;
      const prevHandle = this.hoverHandle;
      this.hoverId = null;
      this.hoverHandle = null;
      const selHandle = sel && handleAt(sel, v, p.x, p.y);
      if (sel && selHandle) {
        c = "pointer";
        this.hoverId = sel.id;
        this.hoverHandle = selHandle;
      } else {
        const hit = this.drawingAt(p.x, p.y, v);
        if (hit) {
          c = hit.locked ? "pointer" : "move";
          this.hoverId = hit.id;
          const h = handleAt(hit, v, p.x, p.y);
          if (h) {
            c = "pointer";
            this.hoverHandle = h;
          }
        } else if (this.hoverId === null && prevHover) {
          // Keep a hovered drawing's handles grabbable while the pointer is on one of them.
          const prev = this.drawings.find((d) => d.id === prevHover);
          const h = prev && handleAt(prev, v, p.x, p.y);
          if (prev && h) {
            c = "pointer";
            this.hoverId = prev.id;
            this.hoverHandle = h;
          }
        }
      }
      const handleKey = (h: Handle | null) => (h ? `${h.x},${h.y}` : "");
      if (prevHover !== this.hoverId || handleKey(prevHandle) !== handleKey(this.hoverHandle)) this.requestDraw();
    }
    if (this.drag || this.tool !== "cursor") {
      // While dragging, the dragged drawing stays highlighted; no hover while placing.
      this.hoverId = this.drag?.mode === "handle" || this.drag?.mode === "move" ? this.drag.original.id : null;
      this.hoverHandle = this.drag?.mode === "handle" ? this.drag.handle : null;
    }
    this.canvas.style.cursor = c;
  }

  /** Handle a click while a drawing tool is active. Returns true if consumed. */
  private placeDrawing(p: { x: number; y: number }, v: View): boolean {
    if (this.creating) {
      this.commitPoint(p, v);
      return true;
    }
    if (this.tool === "cursor") return false;
    const kind = this.tool as DrawingKind;
    const def = toolDef(kind);
    const pt = this.pointAt(p.x, p.y, v);
    if (def.points === 1) {
      let d: Drawing;
      if (kind === "long" || kind === "short") {
        const span = (this.frameMap!.pMax - this.frameMap!.pMin) * 0.06;
        d = newPosition(kind, pt, span, pt.t + 30 * this.tfMs);
        // New positions start with the target / stop colours picked last time.
        const colors = positionColorDefaults();
        if (Object.keys(colors).length) d = { ...d, style: colors };
      } else {
        d = { id: newId(), kind, pts: [pt] };
      }
      this.add(this.withDefaults(d));
      if (def.text) this.editText(d, v);
      return true;
    }
    if (def.points === "free") {
      this.creating = { d: this.withDefaults({ id: newId(), kind, pts: [{ t: v.t(p.x), p: v.p(p.y) }] }), downX: p.x, downY: p.y, fixed: 1 };
    } else {
      this.creating = { d: this.withDefaults({ id: newId(), kind, pts: [pt, pt] }), downX: p.x, downY: p.y, fixed: 1 };
    }
    this.requestDraw();
    return true;
  }

  /** Fix the point following the mouse at `p`; finish when the tool has all its points. */
  private commitPoint(p: { x: number; y: number }, v: View) {
    const c = this.creating;
    if (!c) return;
    const def = toolDef(c.d.kind);
    if (def.points === "free") return;
    const q = this.drawingPoint(p, v, c.d, c.fixed, c.d.pts[c.fixed - 1]);
    const fixed = [...c.d.pts.slice(0, c.fixed), q];
    c.fixed = fixed.length;
    c.downX = p.x;
    c.downY = p.y;
    if (typeof def.points === "number" && c.fixed >= def.points) {
      c.d = { ...c.d, pts: fixed };
      this.finishCreating();
      return;
    }
    c.d = { ...c.d, pts: [...fixed, q] };
    this.requestDraw();
  }

  /** Finish a click-by-click tool (polyline, path): double-click or Enter. */
  finishMulti() {
    const c = this.creating;
    if (!c || toolDef(c.d.kind).points !== "multi") return;
    const v = this.view();
    // Drop the point following the mouse and repeats from the double-click.
    const pts = c.d.pts.slice(0, c.fixed).filter((q, i, all) => {
      if (i === 0 || !v) return true;
      const prev = all[i - 1];
      return Math.hypot(v.x(q.t) - v.x(prev.t), v.y(q.p) - v.y(prev.p)) > 3;
    });
    if (pts.length < 2) {
      this.creating = null;
      this.requestDraw();
      return;
    }
    c.d = { ...c.d, pts };
    this.finishCreating();
  }

  private finishCreating() {
    const c = this.creating;
    if (!c) return;
    this.creating = null;
    this.add(c.d);
    const v = this.view();
    if (v && toolDef(c.d.kind).text) this.editText(c.d, v);
  }

  /** Ask the UI for a drawing's text, with the box at the drawing's text anchor. */
  private editText(d: Drawing, v: View) {
    const at = d.kind === "callout" ? d.pts[1] ?? d.pts[0] : d.pts[0];
    this.onEditText?.(d, v.x(at.t), v.y(at.p));
  }

  private add(d: Drawing) {
    this.drawings.push(d);
    this.selectedId = d.id;
    this.tool = "cursor";
    this.onToolChange?.("cursor");
    this.changed();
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
    this.applyStyleToTheme();
    // Setting the canvas size clears it: paint now (ResizeObserver runs before the browser
    // paints), so dragging a panel splitter never shows an empty chart for a frame.
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.draw();
    this.notifySelection();
  }

  private requestDraw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
      this.notifySelection();
    });
  }

  private draw() {
    const { ctx, theme: t } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = t.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.font = `500 11px ${t.font}`;
    ctx.textBaseline = "middle";

    if (this.message || this.data.length === 0) {
      this.drawLegend(null);
      this.drawState(this.message ?? "No data");
      return;
    }

    const [from, to] = this.visibleRange();
    if (to < from) return;

    // Price range of visible bars (as drawn: Heikin Ashi bars when that type is on).
    const bars = this.displayBars();
    const st0 = this.style;
    const lineType = st0.chartType === "line" || st0.chartType === "area" || st0.chartType === "baseline";
    let lo = Infinity;
    let hi = -Infinity;
    let maxVol = 0;
    for (let i = from; i <= to; i++) {
      const c = bars[i];
      if (lineType) {
        // Line charts fit the closes only, like TradingView.
        if (c.close < lo) lo = c.close;
        if (c.close > hi) hi = c.close;
        if (c.volume > maxVol) maxVol = c.volume;
        continue;
      }
      if (c.low < lo) lo = c.low;
      if (c.high > hi) hi = c.high;
      if (c.volume > maxVol) maxVol = c.volume;
    }
    // Compared markets on the percent scale can leave the main range: make room for them.
    for (const cmp of this.compares) {
      if (cmp.scale !== "percent") continue;
      for (const m of mapCompare(this.data, cmp, cmp.byTime, from, to, lo, hi)) {
        if (!m) continue;
        const a = cmp.style === "line" ? m.c : m.l, b = cmp.style === "line" ? m.c : m.h;
        if (a < lo) lo = a;
        if (b > hi) hi = b;
      }
    }
    const fitLo = lo, fitHi = hi;
    if (hi === lo) {
      hi += Math.abs(hi) * 0.001 || 1;
      lo -= Math.abs(lo) * 0.001 || 1;
    }
    // Auto: fit the visible bars plus margins (TradingView "Margins: top/bottom").
    // Manual: the range the user scaled or dragged to.
    // Log needs positive prices; otherwise fall back to the regular scale.
    const mode: ScaleMode = st0.priceScale === "log" && lo > 0 ? "log" : st0.priceScale === "percent" ? "percent" : "linear";
    let pMax: number;
    let pMin: number;
    if (!this.autoScale && this.manualRange && (mode !== "log" || this.manualRange.pMin > 0)) {
      ({ pMin, pMax } = this.manualRange);
    } else {
      // Margins in the scale's own space, so a log chart keeps even gaps top and bottom.
      const free = Math.max(0.2, 1 - st0.marginTop - st0.marginBottom);
      const uHi = toScale(mode, hi), uLo = toScale(mode, lo);
      const span = (uHi - uLo) / free;
      pMax = fromScale(mode, uHi + span * st0.marginTop);
      pMin = fromScale(mode, uLo - span * st0.marginBottom);
    }
    const mid = (pMax + pMin) / 2;
    // A second legend row lists overlay indicators.
    const top = PAD_TOP + (this.overlays.length ? 20 : 0);
    const plotH = this.mainH - top - 8;
    this.frameMap = { pMin, pMax, top, plotH, mode, inverted: st0.invertScale };
    const yOf = (p: number) => this.yOfPrice(p);
    const priceAt = (y: number) => this.priceOfY(y);

    const step = niceStep((pMax - pMin) / Math.max(2, plotH / 56));
    const decimals = Math.max(stepDecimals(step), Math.min(priceDecimals(mid), stepDecimals(step) + 2));
    // Percent scale: relative to the close of the first visible bar.
    const pctBase = this.data[Math.max(0, from)]?.close ?? mid;
    const tickList: { price: number; text: string }[] =
      mode === "log"
        ? logTicks(pMin, pMax, Math.max(2, plotH / 40)).map((p) => ({ price: p, text: formatNumber(p, Math.max(stepDecimals(step), priceDecimals(p) > 4 ? 4 : 0)) }))
        : mode === "percent"
          ? percentTicks(pMin, pMax, pctBase, Math.max(2, plotH / 56))
          : priceTicks(pMin, pMax, step).map((p) => ({ price: p, text: formatNumber(p, stepDecimals(step)) }));
    const ticks = tickList.map((x) => x.price);
    /** Price shown on the axis (labels for last price, crosshair, lines). */
    const axisText = (p: number) =>
      mode === "percent" ? formatPercent((p / pctBase - 1) * 100, 2) : formatNumber(p, decimals);
    const interval = pickTimeInterval(this.tfMs, this.barSpacing);

    this.drawClosedBand();

    // Watermark: symbol and timeframe, large and faint, behind everything.
    if (this.style.watermark && this.label.symbol) {
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = withAlpha(this.style.scaleTextColor, 0.12);
      const size = Math.max(24, Math.min(96, this.plotW / 8));
      ctx.font = `700 ${size}px ${t.font}`;
      ctx.fillText(this.label.symbol, this.plotW / 2, this.mainH / 2 - size * 0.25);
      ctx.font = `600 ${size * 0.35}px ${t.font}`;
      ctx.fillText(this.label.timeframe, this.plotW / 2, this.mainH / 2 + size * 0.55);
      ctx.restore();
    }

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (this.style.showGridH) {
      for (const p of ticks) {
        const y = Math.round(yOf(p)) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(this.plotW, y);
      }
    }
    const timeLabels: { x: number; text: string }[] = [];
    let prevKey = from > 0 ? interval.key(this.data[from - 1].time) : NaN;
    let lastLabelX = -Infinity;
    for (let i = from; i <= to; i++) {
      const key = interval.key(this.data[i].time);
      if (key !== prevKey) {
        const x = this.xOf(i);
        if (x - lastLabelX >= 60 && x > 0 && x < this.plotW) {
          if (this.style.showGridV) {
            const gx = Math.round(x) + 0.5;
            ctx.moveTo(gx, 0);
            ctx.lineTo(gx, this.height - TIME_H);
          }
          timeLabels.push({ x, text: formatTimeLabel(this.data[i].time, interval) });
          lastLabelX = x;
        }
      }
      prevKey = key;
    }
    ctx.stroke();

    // Pane separator
    if (this.style.showVolume) {
      ctx.strokeStyle = t.border;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(this.volTop) + 0.5);
      ctx.lineTo(this.plotW, Math.round(this.volTop) + 0.5);
      ctx.stroke();
    }

    // Candles and volume, batched by color.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.plotW, this.height - TIME_H);
    ctx.clip();
    // Candles are drawn in device pixels (like TradingView) so wicks stay 1 physical
    // pixel wide and sit exactly in the middle of the body.
    const dpr = this.dpr;
    const wickW = Math.max(1, Math.floor(dpr));
    const st = this.style;
    let bodyW = Math.max(wickW, Math.floor(this.barSpacing * dpr * st.bodyRatio));
    if ((bodyW - wickW) % 2 !== 0) bodyW -= 1; // keep the wick centred
    const volTop = this.volTop + 4;
    const volH = this.volH - 4;
    const dev = (v: number) => Math.round(v * dpr);
    // Borders only when the body is wide enough to show them inside.
    const borders = st.showBorders && bodyW >= wickW * 3;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const type = st.chartType;
    // Heikin Ashi colours by its own open/close; the rest follow the usual up/down rule.
    const isUp = (i: number) => (type === "heikinashi" ? bars[i].close >= bars[i].open : this.isUp(i));
    for (const up of [true, false]) {
      const wickColor = up ? st.wickUpColor : st.wickDownColor;
      const bodyColor = up ? st.upColor : st.downColor;
      const borderColor = up ? st.borderUpColor : st.borderDownColor;
      if (type === "bars") {
        // OHLC bars: high–low stem, open tick left, close tick right.
        const tick = Math.max(wickW, Math.floor((bodyW - wickW) / 2));
        const thick = this.barSpacing >= 12 ? wickW * 2 : wickW;
        ctx.fillStyle = bodyColor === st.background ? borderColor : bodyColor;
        for (let i = from; i <= to; i++) {
          if (isUp(i) !== up) continue;
          const c = bars[i];
          const xw = dev(this.xOf(i)) - Math.floor(thick / 2);
          const yH = dev(yOf(c.high)), yL = dev(yOf(c.low));
          ctx.fillRect(xw, Math.min(yH, yL), thick, Math.max(thick, Math.abs(yL - yH)));
          ctx.fillRect(xw - tick, dev(yOf(c.open)) - Math.floor(thick / 2), tick, thick);
          ctx.fillRect(xw + thick, dev(yOf(c.close)) - Math.floor(thick / 2), tick, thick);
        }
      }
      for (let i = from; i <= to && (type === "candles" || type === "hollow" || type === "heikinashi"); i++) {
        const c = bars[i];
        if (isUp(i) !== up) continue;
        // Hollow candles: rising candles (close above open) are outlined, the rest filled.
        const hollow = type === "hollow" && c.close > c.open;
        const xw = dev(this.xOf(i)) - Math.floor(wickW / 2);
        // Sort by screen position, so an inverted scale (high below low) still draws bodies.
        const yO = dev(yOf(c.open)), yC = dev(yOf(c.close));
        const yTop = Math.min(yO, yC);
        const yBot = Math.max(yTop + wickW, Math.max(yO, yC));
        if (st.showWicks) {
          const yH = Math.min(dev(yOf(c.high)), dev(yOf(c.low)));
          const yL = Math.max(dev(yOf(c.high)), dev(yOf(c.low)));
          ctx.fillStyle = wickColor;
          // Wick above and below the body (not through it, so hollow bodies stay hollow).
          if (yTop > yH) ctx.fillRect(xw, yH, wickW, yTop - yH);
          if (yL > yBot) ctx.fillRect(xw, yBot, wickW, yL - yBot);
          if (bodyW <= wickW) ctx.fillRect(xw, yTop, wickW, yBot - yTop);
        }
        // At minimum spacing a body is only one pixel wide. Keep it visible
        // even when the owner has turned candle wicks off.
        if (bodyW <= wickW && !st.showWicks && (st.showBody || borders)) {
          ctx.fillStyle = borders ? borderColor : bodyColor;
          ctx.fillRect(xw, yTop, wickW, yBot - yTop);
        }
        if (bodyW > wickW) {
          const bx = xw - (bodyW - wickW) / 2;
          const bh = yBot - yTop;
          if (st.showBody && !hollow) {
            ctx.fillStyle = bodyColor;
            ctx.fillRect(bx, yTop, bodyW, bh);
          }
          if (borders || hollow) {
            ctx.fillStyle = hollow && !borders ? bodyColor : borderColor;
            ctx.fillRect(bx, yTop, bodyW, wickW);
            ctx.fillRect(bx, yBot - wickW, bodyW, wickW);
            ctx.fillRect(bx, yTop, wickW, bh);
            ctx.fillRect(bx + bodyW - wickW, yTop, wickW, bh);
          }
        }
      }
      if (maxVol > 0 && st.showVolume) {
        ctx.globalAlpha = st.volumeOpacity;
        ctx.fillStyle = up ? (st.upColor === st.background ? st.borderUpColor : st.upColor) : st.downColor === st.background ? st.borderDownColor : st.downColor;
        const vBase = dev(volTop + volH);
        for (let i = from; i <= to; i++) {
          const c = this.data[i];
          if (isUp(i) !== up) continue;
          const h = Math.max(1, dev((c.volume / maxVol) * volH));
          const xw = dev(this.xOf(i)) - Math.floor(wickW / 2);
          ctx.fillRect(xw - (bodyW - wickW) / 2, vBase - h, bodyW, h);
        }
        ctx.globalAlpha = 1;
      }
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (lineType) this.drawLineChart(from, to, yOf, top, plotH, (hi + lo) / 2);
    ctx.restore();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Indicators: overlays on the price chart, then their own panes.
    const results = this.indicatorResults();
    const hoverIdx = (() => {
      const m = this.mouse;
      if (m && m.x < this.plotW) {
        const i = Math.round(this.indexAt(m.x));
        if (i >= 0 && i < this.data.length) return i;
      }
      return this.data.length - 1;
    })();
    // Series can run past the last candle (Ichimoku's spans are shifted forward).
    const lastIdx = (series: Series) => Math.min(series.length - 1, to + Math.max(0, series.length - this.data.length));
    const linePath = (series: Series, y: (v: number) => number, style: "line" | "histogram" | "dots" | "step" | "zone" | "marker" = "line") => {
      const end = lastIdx(series);
      if (style === "marker") {
        // Signal: a small triangle under the point (formula conditions).
        const s = Math.max(3, Math.min(6, this.barSpacing * 0.35));
        ctx.fillStyle = ctx.strokeStyle;
        for (let i = from; i <= end; i++) {
          const v = series[i];
          if (v == null) continue;
          const x = this.xOf(i), yy = y(v) + 4;
          ctx.beginPath();
          ctx.moveTo(x, yy);
          ctx.lineTo(x - s, yy + s * 1.6);
          ctx.lineTo(x + s, yy + s * 1.6);
          ctx.closePath();
          ctx.fill();
        }
        return;
      }
      if (style === "dots") {
        const r = Math.max(1.2, Math.min(2.5, this.barSpacing * 0.18));
        ctx.fillStyle = ctx.strokeStyle;
        for (let i = from; i <= end; i++) {
          const v = series[i];
          if (v == null) continue;
          ctx.beginPath();
          ctx.arc(this.xOf(i), y(v), r, 0, Math.PI * 2);
          ctx.fill();
        }
        return;
      }
      ctx.beginPath();
      let pen = false;
      for (let i = from; i <= end; i++) {
        const v = series[i];
        // Step lines (pivots) break where the level changes instead of drawing a slope.
        if (v == null || (style === "step" && pen && series[i - 1] !== v)) {
          pen = false;
          if (v == null) continue;
        }
        const x = this.xOf(i);
        if (pen) ctx.lineTo(x, y(v));
        else ctx.moveTo(style === "step" ? x - this.barSpacing / 2 : x, y(v));
        if (style === "step" && !pen) ctx.lineTo(x, y(v));
        pen = true;
      }
      ctx.stroke();
    };
    /** Shade between outputs a and b (bands; Ichimoku cloud in up/down colours). */
    const fillBetween = (a: Series, b: Series, y: (v: number) => number, color: (aAbove: boolean) => string) => {
      const end = Math.min(lastIdx(a), lastIdx(b));
      let i = from;
      while (i <= end) {
        // One polygon per run where both exist and the same one is on top.
        while (i <= end && (a[i] == null || b[i] == null)) i++;
        if (i > end) break;
        const above = a[i]! >= b[i]!;
        const start = i;
        while (i <= end && a[i] != null && b[i] != null && a[i]! >= b[i]! === above) i++;
        const stop = Math.min(end, i); // include the crossing bar so runs meet
        ctx.beginPath();
        for (let k = start; k <= stop; k++) if (a[k] != null) ctx.lineTo(this.xOf(k), y(a[k]!));
        for (let k = stop; k >= start; k--) if (b[k] != null) ctx.lineTo(this.xOf(k), y(b[k]!));
        ctx.closePath();
        ctx.fillStyle = color(above);
        ctx.fill();
      }
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.plotW, this.mainH);
    ctx.clip();
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    for (const c of this.overlays) {
      const r = results.get(c.id);
      if (!r) continue;
      try {
      const def = indicatorDef(c.type);
      if (def.fill && r[def.fill.a] && r[def.fill.b]) {
        const fill = def.fill;
        fillBetween(r[fill.a], r[fill.b], yOf, (above) =>
          withAlpha(fill.updown ? (above ? c.colors[fill.a] : c.colors[fill.b]) : c.colors[fill.a], fill.updown ? 0.14 : 0.07));
      }
      if (c.type === "fvg") this.drawFvgs(c, from, to, yOf);
      if (c.type === "sessions") this.drawSessions(c, from, to, yOf);
      if (c.type === "dol") this.drawDol(c, from, to, yOf);
      for (const o of def.outputs) {
        if (o.style === "zone" || o.style === "histogram" || !r[o.key]) continue;
        ctx.strokeStyle = c.colors[o.key];
        linePath(r[o.key], yOf, o.style);
      }
      } catch (e) {
        console.error(`drawing indicator ${c.type} failed`, e);
      }
    }
    ctx.restore();

    const paneAxis: { y: number; text: string }[] = [];
    this.paneMaps = [];
    this.panes.forEach((c, k) => {
      const r = results.get(c.id);
      const def = indicatorDef(c.type);
      const pTop = this.paneTop(k);
      const pH = this.paneH;
      ctx.strokeStyle = t.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(pTop) + 0.5);
      ctx.lineTo(this.plotW, Math.round(pTop) + 0.5);
      ctx.stroke();
      if (!r) return;
      let lo = Infinity;
      let hi = -Infinity;
      if (def.range) [lo, hi] = def.range;
      else {
        for (const o of def.outputs)
          for (let i = from; i <= to; i++) {
            const v = r[o.key]?.[i];
            if (v == null) continue;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        for (const l of def.levels ?? []) {
          lo = Math.min(lo, l);
          hi = Math.max(hi, l);
        }
        if (!isFinite(lo)) return;
        if (hi === lo) hi = lo + 1;
        const pad = (hi - lo) * 0.1;
        lo -= pad;
        hi += pad;
      }
      const inner = { top: pTop + 18, h: pH - 24 };
      const y = (v: number) => inner.top + ((hi - v) / (hi - lo)) * inner.h;
      this.paneMaps.push({ top: pTop, bottom: pTop + pH, lo, hi, innerTop: inner.top, innerH: inner.h });
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, pTop + 1, this.plotW, pH - 1);
      ctx.clip();
      // Guide levels (RSI 30/70, MACD 0).
      ctx.strokeStyle = withAlpha(this.style.scaleTextColor, 0.35);
      ctx.setLineDash([4, 4]);
      for (const l of def.levels ?? []) {
        const ly = Math.round(y(l)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, ly);
        ctx.lineTo(this.plotW, ly);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const o of def.outputs) {
        const series = r[o.key];
        if (!series) continue;
        if (o.style === "histogram") {
          const w = Math.max(1, Math.floor(this.barSpacing * 0.6));
          const y0 = y(0);
          for (let i = from; i <= to; i++) {
            const v = series[i];
            if (v == null) continue;
            ctx.fillStyle = withAlpha(v >= 0 ? t.up : t.down, 0.55);
            const yv = y(v);
            ctx.fillRect(Math.round(this.xOf(i) - w / 2), Math.min(y0, yv), w, Math.max(1, Math.abs(yv - y0)));
          }
        } else {
          ctx.strokeStyle = c.colors[o.key];
          ctx.lineWidth = 1.5;
          linePath(series, y, o.style);
        }
      }
      ctx.restore();
      // Pane legend: name, settings and values under the cursor.
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = `600 11.5px ${t.font}`;
      let lx = 10;
      const ly = pTop + 11;
      const put = (text: string, color: string, gap = 8) => {
        ctx.fillStyle = color;
        ctx.fillText(text, lx, ly);
        lx += ctx.measureText(text).width + gap;
      };
      put(indicatorTitle(c), this.style.scaleTextColor, 10);
      ctx.font = `500 11.5px ${t.font}`;
      for (const o of def.outputs) {
        const v = r[o.key]?.[hoverIdx];
        if (v == null) continue;
        put(formatNumber(v, paneDecimals(hi - lo)), o.style === "histogram" ? (v >= 0 ? t.up : t.down) : c.colors[o.key]);
      }
      // Two scale ticks per pane (drawn with the axes).
      for (const v of def.levels?.length ? def.levels : [lo + (hi - lo) * 0.25, lo + (hi - lo) * 0.75]) {
        paneAxis.push({ y: y(v), text: formatNumber(v, paneDecimals(hi - lo)) });
      }
    });

    // Drawings, clipped to the plot.
    const v = this.view();
    if (v && (this.drawings.length || this.creating)) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, this.plotW, this.height - TIME_H);
      ctx.clip();
      for (const d of this.drawings) {
        const hover = d.id === this.hoverId;
        renderDrawing(ctx, d, v, t, d.id === this.selectedId, hover, hover ? this.hoverHandle : null);
      }
      if (this.creating) renderDrawing(ctx, this.creating.d, v, t, true);
      ctx.restore();
      ctx.font = `500 11px ${t.font}`;
      ctx.textBaseline = "middle";
    }

    // Trade lines (positions / orders)
    const tradeLabels: { y: number; price: number; color: string }[] = [];
    for (const l of this.trades) {
      const dragging = this.drag?.mode === "trade" && this.drag.line.id === l.id && this.tradeDragPrice != null;
      const price = dragging ? this.tradeDragPrice! : l.price;
      const y = Math.round(yOf(price)) + 0.5;
      if (y < 0 || y > this.mainH) continue;
      // Design: lines are neutral (entry solid, stop / target dashed); only the money is coloured.
      const color = l.role === "entry" ? t.text : t.textMuted;
      const tone = l.tone === "up" ? t.up : l.tone === "down" ? t.down : t.text;
      ctx.save();
      ctx.globalAlpha = l.pending || dragging ? 0.6 : 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash(l.role === "entry" ? [] : [3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      // Chip near the price axis: name in text colour, P&L part in green / red.
      const text = dragging ? `${l.text.split(" · ")[0]} → ${formatNumber(price, decimals)}` : l.text;
      const [head, ...rest] = text.split(" · ");
      const tail = rest.join(" · ");
      ctx.font = `500 11px ${t.mono ?? t.font}`;
      const wHead = ctx.measureText(head).width;
      const wTail = tail ? ctx.measureText(tail).width + 8 : 0;
      const grip = l.draggable ? 14 : 0;
      const w = grip + wHead + wTail + 14;
      const x = Math.max(8, this.plotW - w - 40);
      ctx.fillStyle = t.raised ?? t.bg;
      ctx.strokeStyle = t.borderStrong ?? t.border;
      ctx.beginPath();
      ctx.roundRect(x + 0.5, y - 9.5, w, 19, 4);
      ctx.fill();
      ctx.stroke();
      if (l.draggable) {
        // grip dots: the line can be dragged
        ctx.fillStyle = t.textMuted;
        for (const dy of [-3, 0, 3]) for (const dx of [0, 3]) ctx.fillRect(x + 7 + dx, y + dy - 0.5, 1.5, 1.5);
      }
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = t.text;
      ctx.fillText(head, x + 7 + grip, y);
      if (tail) {
        ctx.fillStyle = tone;
        ctx.fillText(tail, x + 7 + grip + wHead + 8, y);
      }
      ctx.restore();
      tradeLabels.push({ y, price, color: t.tag ?? t.border });
    }

    // Price alerts: dashed line with a bell, label on the axis.
    const alertLabels: { y: number; price: number }[] = [];
    for (const a of this.alertLines) {
      const y = Math.round(yOf(a.price)) + 0.5;
      if (y < top - 2 || y > this.mainH) continue;
      ctx.save();
      ctx.globalAlpha = a.active ? 0.9 : 0.35;
      ctx.strokeStyle = t.text;
      ctx.lineWidth = 1;
      ctx.setLineDash([1, 3]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      this.drawBell(this.plotW - 14, y, t.text, t.bg);
      ctx.restore();
      if (a.active) alertLabels.push({ y, price: a.price });
    }

    this.drawCompares(from, to, fitLo, fitHi, yOf);
    this.drawEvents();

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

    ctx.fillStyle = this.style.scaleTextColor;
    ctx.font = `500 ${this.style.scaleFontSize}px ${t.mono ?? t.font}`;
    ctx.textAlign = "left";
    for (const tk of tickList) {
      const y = yOf(tk.price);
      if (y < top - 6 || y > this.mainH - 4) continue;
      ctx.fillText(tk.text, this.plotW + 8, y);
    }
    for (const pa of paneAxis) ctx.fillText(pa.text, this.plotW + 8, pa.y);
    ctx.textAlign = "center";
    for (const l of timeLabels) ctx.fillText(l.text, l.x, this.height - TIME_H / 2);

    // Auto (price scale) button in the corner under the price axis.
    {
      const bw = 40;
      const bx = this.plotW + (AXIS_W - bw) / 2;
      const by = this.height - TIME_H + 4;
      ctx.fillStyle = this.autoScale ? t.text : "transparent";
      this.roundRect(bx, by, bw, TIME_H - 8, 4);
      ctx.fill();
      if (!this.autoScale) {
        ctx.strokeStyle = t.border;
        ctx.stroke();
      }
      ctx.fillStyle = this.autoScale ? t.bg : this.style.scaleTextColor;
      ctx.font = `600 10.5px ${t.font}`;
      ctx.fillText("auto", bx + bw / 2, this.height - TIME_H / 2);
    }

    // Last price line + label
    const last = this.data[this.data.length - 1];
    const lastColor = this.isUp(this.data.length - 1) ? t.up : t.down;
    const yLast = yOf(last.close);
    if (this.style.showLastPriceLine && yLast >= top - 10 && yLast <= this.mainH) {
      ctx.strokeStyle = lastColor;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(0, Math.round(yLast) + 0.5);
      ctx.lineTo(this.plotW, Math.round(yLast) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const al of alertLabels) this.axisLabel(axisText(al.price), al.y, t.labelBg, t.labelText);
    for (const tl of tradeLabels) this.axisLabel(axisText(tl.price), tl.y, tl.color, t.text);
    const lastY = Math.min(this.mainH - 10, Math.max(top, yLast));
    this.axisLabel(axisText(last.close), lastY, lastColor, t.bg, this.countdownText());

    // Crosshair
    let hovered: Candle | null = null;
    const m = this.mouse;
    if (m && !(this.drag?.mode === "pan") && m.x < this.plotW && m.y < this.height - TIME_H) {
      const i = Math.round(this.indexAt(m.x));
      const inData = i >= 0 && i < this.data.length;
      const x = Math.round(this.xOf(i)) + 0.5;
      const y = Math.round(m.y) + 0.5;
      ctx.strokeStyle = t.crosshair;
      ctx.setLineDash(this.crosshairDash());
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.height - TIME_H);
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (m.y < this.mainH) this.axisLabel(axisText(priceAt(m.y)), m.y, t.labelBg, t.labelText);
      const pane = this.paneMaps.find((p) => m.y >= p.top && m.y < p.bottom);
      if (pane) {
        const v = pane.hi - ((m.y - pane.innerTop) / pane.innerH) * (pane.hi - pane.lo);
        this.axisLabel(formatNumber(v, paneDecimals(pane.hi - pane.lo)), m.y, t.labelBg, t.labelText);
      }
      // Show the exact snapped anchor while placing or editing a drawing.
      const drawingActive = this.tool !== "cursor" || this.drag?.mode === "handle" || this.drag?.mode === "move";
      const freehand = this.tool !== "cursor" && toolDef(this.tool).points === "free";
      const snapView = this.view();
      if (this.magnet && !this.shift && drawingActive && !freehand && inData && m.y >= top && m.y < this.mainH && snapView) {
        const point = this.pointAt(m.x, m.y, snapView);
        const bar = this.data[i];
        if ([bar.open, bar.high, bar.low, bar.close].includes(point.p)) {
          const sy = snapView.y(point.p);
          ctx.strokeStyle = t.text;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x - 4, sy - 4, 8, 8);
        }
      }
      if (inData) {
        hovered = this.data[i];
        if (m.y >= top && m.y < this.mainH && hovered.time !== this.lastHoveredTime) {
          this.lastHoveredTime = hovered.time;
          this.onCandleHover?.(hovered.time);
        }
        const text = formatCrosshairTime(hovered.time, this.tfMs);
        ctx.font = `500 11px ${t.mono ?? t.font}`;
        const w = ctx.measureText(text).width + 14;
        const lx = Math.min(this.plotW - w / 2, Math.max(w / 2, x));
        ctx.fillStyle = t.labelBg;
        this.roundRect(lx - w / 2, this.height - TIME_H + 3, w, TIME_H - 6, 3);
        ctx.fillStyle = t.labelText;
        ctx.textAlign = "center";
        ctx.fillText(text, lx, this.height - TIME_H / 2);
      }
    }

    // Linked crosshair from another chart: vertical line at the same time, legend at that bar.
    if (!hovered && !m && this.syncTime != null) {
      const fi = this.indexOfTime(this.syncTime);
      const si = Math.round(fi);
      // Snap to the bar containing that time (a 1h chart shows a 1m time inside its hour bar).
      const bi = Math.max(0, Math.min(this.data.length - 1, this.data[Math.floor(fi)] && this.data[Math.floor(fi)].time <= this.syncTime ? Math.floor(fi) : si));
      const x = Math.round(this.xOf(fi)) + 0.5;
      if (x >= 0 && x <= this.plotW) {
        ctx.strokeStyle = t.crosshair;
        ctx.setLineDash(this.crosshairDash());
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, this.height - TIME_H);
        ctx.stroke();
        ctx.setLineDash([]);
        if (this.syncTime >= this.data[0].time && this.syncTime <= this.data[this.data.length - 1].time + this.tfMs) hovered = this.data[bi];
      }
    }

    this.drawLegend(hovered ?? last, decimals, hovered ? this.data.indexOf(hovered) : this.data.length - 1);
    // Overlay indicators: second legend row.
    if (this.overlays.length) {
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      let lx = 12;
      const idx = hovered ? this.data.indexOf(hovered) : this.data.length - 1;
      for (const c of this.overlays) {
        const r = results.get(c.id);
        ctx.font = `600 11.5px ${t.font}`;
        ctx.fillStyle = this.style.scaleTextColor;
        const title = indicatorTitle(c);
        ctx.fillText(title, lx, 38);
        lx += ctx.measureText(title).width + 6;
        ctx.font = `500 11.5px ${t.font}`;
        for (const o of this.style.legendIndicatorValues ? indicatorDef(c.type).outputs : []) {
          const v = r?.[o.key]?.[idx];
          if (v == null) continue;
          ctx.fillStyle = c.colors[o.key];
          const txt = formatNumber(v, decimals);
          ctx.fillText(txt, lx, 38);
          lx += ctx.measureText(txt).width + 6;
        }
        lx += 10;
      }
    }
  }

  /** Trading session boxes (Asia / London / New York) with their high and low. */
  private drawSessions(c: IndicatorConfig, from: number, to: number, yOf: (p: number) => number) {
    const { ctx } = this;
    // Sessions follow wall-clock hours, not prices: cache per data version and settings only.
    const key = `${this.dataVersion}|${JSON.stringify(c.params)}`;
    let boxes = this.sessionCache.get(c.id);
    if (boxes?.key !== key) {
      boxes = { key, list: sessionZones(c, this.data) };
      this.sessionCache.set(c.id, boxes);
    }
    const on = (k: string, d = 0) => (c.params[k] ?? d) >= 0.5;
    const range = on("range", 1);
    const labels = on("labels", 1);
    const labelRange = on("labelRange");
    const opacity = Math.min(1, Math.max(0, (c.params.opacity ?? 8) / 100));
    const border = Math.round(c.params.border ?? 0); // 0 solid, 1 dashed, 2 none
    const mid = on("mid"), openLine = on("openLine"), extend = on("extend");
    const days = Math.max(0, Math.round(c.params.days ?? 0));
    const last = this.data[this.data.length - 1];
    const since = days && last ? last.time - days * 86_400_000 : -Infinity;
    const half = this.barSpacing / 2;
    const m = this.frameMap;
    if (!m) return;
    // Newest box per session, for "extend to the right".
    const latest = new Map<string, (typeof boxes.list)[number]>();
    for (const b of boxes.list) if ((latest.get(b.key)?.start ?? -1) < b.start) latest.set(b.key, b);
    const hLine = (x0: number, x1: number, py: number, color: string, dash: number[]) => {
      const yy = Math.round(py) + 0.5;
      ctx.strokeStyle = color;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(x0, yy);
      ctx.lineTo(x1, yy);
      ctx.stroke();
    };
    ctx.save();
    ctx.font = `600 10.5px ${this.theme.font}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.lineWidth = 1;
    for (const b of boxes.list) {
      if (this.data[b.start]?.time < since) continue;
      const isLatest = latest.get(b.key) === b;
      if ((b.end < from || b.start > to) && !(extend && isLatest)) continue;
      const color = c.colors[b.key] ?? "#ffffff";
      const x0 = this.xOf(b.start) - half, x1 = this.xOf(b.end) + half;
      const yA = range ? yOf(b.high) : m.top, yB = range ? yOf(b.low) : m.top + m.plotH;
      const y = Math.min(yA, yB), h = Math.max(1, Math.abs(yB - yA));
      if (opacity > 0) {
        ctx.fillStyle = withAlpha(color, range ? opacity : opacity * 0.6);
        ctx.fillRect(x0, y, x1 - x0, h);
      }
      if (range && border !== 2) {
        ctx.strokeStyle = withAlpha(color, 0.55);
        ctx.setLineDash(border === 1 ? [4, 3] : []);
        ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y) + 0.5, Math.round(x1 - x0), Math.round(h));
      }
      if (mid) hLine(x0, x1, yOf((b.high + b.low) / 2), withAlpha(color, 0.6), [2, 3]);
      if (openLine) hLine(x0, x1, yOf(b.open), withAlpha(color, 0.8), []);
      if (extend && isLatest) {
        hLine(x1, this.plotW, yOf(b.high), withAlpha(color, 0.7), [4, 3]);
        hLine(x1, this.plotW, yOf(b.low), withAlpha(color, 0.7), [4, 3]);
      }
      ctx.setLineDash([]);
      if (labels && x1 - x0 > 34) {
        ctx.fillStyle = withAlpha(color, 0.9);
        const text = labelRange ? `${b.name} ${formatNumber(b.high - b.low, priceDecimals(b.high))}` : b.name;
        ctx.fillText(text, x0 + 4, range ? y - 13 : y + 4);
      }
    }
    ctx.restore();
  }

  /** Compared markets: line or candles in their colour, plus a label with their live price. */
  private drawCompares(from: number, to: number, lo: number, hi: number, yOf: (p: number) => number) {
    if (!this.compares.length || !this.frameMap) return;
    const { ctx } = this;
    const m = this.frameMap;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.plotW, this.mainH);
    ctx.clip();
    const bodyW = Math.max(1, Math.floor(this.barSpacing * 0.6));
    this.compares.forEach((cmp, k) => {
      const pts = mapCompare(this.data, cmp, cmp.byTime, from, to, lo, hi);
      if (cmp.style === "candles") {
        for (let j = 0; j < pts.length; j++) {
          const p = pts[j];
          if (!p) continue;
          const x = Math.round(this.xOf(from + j));
          const up = p.c >= p.o;
          ctx.strokeStyle = withAlpha(cmp.color, 0.9);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x + 0.5, yOf(p.h));
          ctx.lineTo(x + 0.5, yOf(p.l));
          ctx.stroke();
          const yA = yOf(p.o), yB = yOf(p.c);
          const y = Math.min(yA, yB), h = Math.max(1, Math.abs(yB - yA));
          // Up: hollow; down: filled (tells direction without green / red, which mean the main market).
          if (up) {
            ctx.fillStyle = this.theme.bg;
            ctx.fillRect(x - bodyW / 2, y, bodyW, h);
            ctx.strokeRect(Math.round(x - bodyW / 2) + 0.5, Math.round(y) + 0.5, Math.max(1, Math.round(bodyW) - 1), Math.max(1, Math.round(h) - 1));
          } else {
            ctx.fillStyle = withAlpha(cmp.color, 0.85);
            ctx.fillRect(x - bodyW / 2, y, bodyW, h);
          }
        }
      } else {
        ctx.strokeStyle = cmp.color;
        ctx.lineWidth = 1.5;
        ctx.lineJoin = "round";
        ctx.beginPath();
        let pen = false;
        for (let j = 0; j < pts.length; j++) {
          const p = pts[j];
          if (!p) continue;
          const x = this.xOf(from + j), y = yOf(p.c);
          if (pen) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
          pen = true;
        }
        ctx.stroke();
      }
      // Its own price scale on the left. Both scales are linear maps, so two visible bars give it.
      const known = pts.filter((p): p is Mapped => !!p);
      const pA = known[0], pB = known.find((p) => p.raw.close !== pA?.raw.close);
      const lastC = cmp.data[cmp.data.length - 1];
      if (pA && pB && lastC) {
        const a = (pB.c - pA.c) / (pB.raw.close - pA.raw.close), b = pA.c - a * pA.raw.close;
        const toChart = (v: number) => a * v + b;
        ctx.font = `500 10.5px ${this.theme.font}`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        if (k === 0) {
          // Ticks of the first compared market, faint, between the legend rows and the bottom labels.
          const vTop = (m.pMax - b) / a, vBot = (m.pMin - b) / a;
          const vLo = Math.min(vTop, vBot), vHi = Math.max(vTop, vBot);
          const step = niceStep((vHi - vLo) / Math.max(2, m.plotH / 56));
          const dec = stepDecimals(step);
          ctx.fillStyle = withAlpha(cmp.color, 0.75);
          for (let v = Math.ceil(vLo / step) * step; v <= vHi; v += step) {
            const y = yOf(toChart(v));
            if (y < m.top + 10 || y > m.top + m.plotH - 22 - this.compares.length * 22) continue;
            ctx.fillText(formatNumber(v, dec), 6, y);
          }
        }
        // Last price tag on the left edge, in its colour.
        const ly = yOf(toChart(lastC.close));
        if (ly > m.top && ly < m.top + m.plotH) {
          const txt = formatNumber(lastC.close, priceDecimals(lastC.close));
          const w = ctx.measureText(txt).width + 10;
          ctx.fillStyle = cmp.color;
          ctx.fillRect(0, ly - 8, w, 16);
          ctx.fillStyle = textOn(cmp.color);
          ctx.fillText(txt, 5, ly);
        }
      }
      // Label bottom left: name, live price and change over the visible bars.
      const firstPt = pts.find((p) => p);
      if (!lastC) return;
      const chg = firstPt ? ((lastC.close - firstPt.raw.close) / firstPt.raw.close) * 100 : 0;
      const text = `${cmp.label}  ${formatNumber(lastC.close, priceDecimals(lastC.close))}  ${chg >= 0 ? "+" : "−"}${Math.abs(chg).toFixed(2)}%`;
      ctx.font = `500 11px ${this.theme.font}`;
      const w = ctx.measureText(text).width + 22;
      const ly = m.top + m.plotH - 22 - k * 22;
      ctx.fillStyle = withAlpha(this.theme.bg, 0.85);
      ctx.fillRect(6, ly, w, 18);
      ctx.fillStyle = cmp.color;
      ctx.fillRect(12, ly + 6, 6, 6);
      ctx.fillStyle = this.theme.text;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(text, 22, ly + 9);
    });
    ctx.restore();
  }

  /**
   * Draw on Liquidity: the target zone (anchored at the bar it formed), other scored levels, the
   * ghost trail of past targets, inversion FVGs and the bias table. Structure is recomputed only
   * when a bar closes; the live bar only updates the sweep and the probability of touch.
   */
  private drawDol(c: IndicatorConfig, from: number, to: number, yOf: (p: number) => number) {
    const n = this.data.length;
    if (n < 3) return;
    const p = (k: keyof typeof DOL_DEFAULTS) => c.params[k] ?? DOL_DEFAULTS[k];
    const opts = { mode: p("mode"), strength: p("strength"), maxAtr: p("maxAtr"), halfLife: p("halfLife"), pool: p("pool"), candidates: p("candidates"), horizon: p("horizon"), ifvgCloses: p("ifvgCloses"), ifvgMax: p("ifvgMax"), obMax: p("obMax"), lvnBars: (c.params.lvn ?? 0) >= 0.5 ? (c.params.lvnBars ?? 300) : 0, ghosts: p("ghosts") };
    const key = `${n}|${this.data[0].time}|${this.data[n - 2].time}|${this.tfMs}|${JSON.stringify(c.params)}`;
    let cached = this.dolCache.get(c.id);
    if (cached?.key !== key) {
      cached = { key, result: drawOnLiquidity(this.data, this.tfMs, opts) };
      this.dolCache.set(c.id, cached);
    }
    const r = cached.result;
    const live = r.target ? liveTarget(r.target, this.data[n - 1], r.atr, opts.horizon) : null;
    const { ctx, theme: t } = this;
    const half = this.barSpacing / 2;
    const xAt = (i: number) => this.xOf(i) - half;
    const colorOf = (above: boolean) => (above ? c.colors.above : c.colors.below);
    const fmt = (v: number) => formatNumber(v, priceDecimals(v));
    // Zones far from price (beyond the max distance) are left out to keep the chart readable.
    const last = this.data[n - 1].close, reach = opts.maxAtr * r.atr;
    const inReach = (top: number, bottom: number) => (last > top ? last - top : last < bottom ? bottom - last : 0) <= reach;
    /** The price a level is drawn to: its near edge. */
    const edge = (l: DolLevel) => (l.above ? l.bottom : l.top);
    ctx.save();
    ctx.font = `500 10px ${t.font}`;
    ctx.textBaseline = "middle";
    // Clean view: only the target and the best level on the other side (where price goes if wrong).
    const full = (c.params.view ?? 0) >= 0.5;
    const tg = r.target;
    const others = full ? r.candidates : r.opposite ? [r.opposite] : [];

    // Inversion FVGs: boxes from the flip to where they were dropped.
    if (full && (c.params.ifvg ?? 1) >= 0.5) {
      for (const g of r.ifvgs) {
        if (!inReach(g.top, g.bottom)) continue;
        const end = g.end ?? Infinity;
        if (end < from || g.flip > to + 1) continue;
        const x0 = xAt(g.flip), x1 = g.end == null ? this.plotW : this.xOf(g.end) + half;
        const y0 = yOf(g.top), y1 = yOf(g.bottom);
        const y = Math.min(y0, y1), h = Math.max(1, Math.abs(y1 - y0));
        const col = colorOf(g.bull);
        ctx.fillStyle = withAlpha(col, g.end == null ? 0.1 : 0.05);
        ctx.fillRect(x0, y, x1 - x0, h);
        ctx.strokeStyle = withAlpha(col, 0.5);
        ctx.setLineDash([2, 3]);
        ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y) + 0.5, Math.round(x1 - x0), Math.round(h));
        ctx.setLineDash([]);
        if (h >= 10 && x1 - x0 > 30) {
          ctx.fillStyle = withAlpha(col, 0.9);
          ctx.textAlign = "left";
          ctx.fillText("iFVG", x0 + 4, y + h / 2);
        }
      }
    }

    // Low volume nodes: faint bands over the profile's range of bars.
    for (const z of full ? r.lvns : []) {
      const x0 = Math.max(0, xAt(z.from));
      const y0 = yOf(z.top), y1 = yOf(z.bottom);
      const y = Math.min(y0, y1), h = Math.max(1, Math.abs(y1 - y0));
      ctx.fillStyle = withAlpha(t.text, 0.06);
      ctx.fillRect(x0, y, this.plotW - x0, h);
      if (h >= 9) {
        ctx.fillStyle = withAlpha(t.text, 0.45);
        ctx.textAlign = "left";
        ctx.fillText("LVN", x0 + 4, y + h / 2);
      }
    }

    // Order blocks (solid edge) and breakers (dashed), from the candle to the right edge.
    for (const ob of full ? r.blocks : []) {
      if (ob.start > to + 1 || !inReach(ob.top, ob.bottom)) continue;
      const x0 = xAt(ob.start);
      const y0 = yOf(ob.top), y1 = yOf(ob.bottom);
      const y = Math.min(y0, y1), h = Math.max(1, Math.abs(y1 - y0));
      const col = colorOf(ob.bull);
      ctx.fillStyle = withAlpha(col, 0.08);
      ctx.fillRect(x0, y, this.plotW - x0, h);
      ctx.strokeStyle = withAlpha(col, 0.55);
      ctx.setLineDash(ob.flip != null ? [5, 3] : []);
      ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y) + 0.5, Math.round(this.plotW - x0), Math.round(h));
      ctx.setLineDash([]);
      if (h >= 10) {
        ctx.fillStyle = withAlpha(col, 0.9);
        ctx.textAlign = "left";
        ctx.fillText(ob.flip != null ? "Breaker" : "OB", x0 + 4, y + h / 2);
      }
    }

    // Ghost trail: past targets, from where they formed to where they were swept or dropped.
    for (const g of full ? r.ghosts : []) {
      if (g.end < from || g.level.born > to + 1) continue;
      const y = Math.round(yOf(edge(g.level))) + 0.5;
      const x0 = xAt(g.level.born), x1 = this.xOf(g.end);
      ctx.strokeStyle = withAlpha(t.text, 0.28);
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = withAlpha(t.text, 0.4);
      ctx.textAlign = "right";
      ctx.fillText(`${g.level.kind} ${g.why}`, x1 - 2, y - 7);
    }

    // Other scored levels: thin dashed lines with kind and score.
    for (const l of others) {
      if (l.born > to + 1) continue;
      const y = Math.round(yOf(edge(l))) + 0.5;
      const x0 = Math.max(0, xAt(l.born));
      ctx.strokeStyle = withAlpha(colorOf(l.above), 0.4);
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = withAlpha(colorOf(l.above), 0.75);
      ctx.textAlign = "right";
      ctx.fillText(full ? `${l.kind} ${l.score}` : `${l.kind} ${fmt(edge(l))}`, this.plotW - 6, y + (l.above ? -7 : 7));
    }

    // The target: zone from the bar it formed to the right edge, with score and probability.
    if (tg && live && live.pot * 100 >= (c.params.minPot ?? 0)) {
      const col = colorOf(tg.above);
      let y0 = yOf(tg.top), y1 = yOf(tg.bottom);
      if (Math.abs(y1 - y0) < 6) {
        const mid = (y0 + y1) / 2;
        y0 = mid - 3;
        y1 = mid + 3;
      }
      const x0 = Math.max(0, xAt(tg.born));
      const y = Math.min(y0, y1), h = Math.abs(y1 - y0);
      ctx.fillStyle = withAlpha(col, live.sweptLive ? 0.08 : 0.16);
      ctx.fillRect(x0, y, this.plotW - x0, h);
      const ye = Math.round(yOf(edge(tg))) + 0.5;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.setLineDash(live.sweptLive ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(x0, ye);
      ctx.lineTo(this.plotW, ye);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
      const text = live.sweptLive
        ? `DOL ${tg.kind} ${fmt(edge(tg))} swept`
        : full
          ? `DOL ${tg.kind} ${fmt(edge(tg))} · ${tg.score} · PoT ${(live.pot * 100).toFixed(1)}%`
          : `DOL ${tg.kind} ${fmt(edge(tg))} · ${Math.round(live.pot * 100)}%`;
      ctx.font = `600 11px ${t.font}`;
      const w = ctx.measureText(text).width + 14;
      const lx = this.plotW - w - 6, ly = ye + (tg.above ? -13 : 13);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.roundRect(lx, ly - 9, w, 18, 4);
      ctx.fill();
      ctx.fillStyle = textOn(col);
      ctx.textAlign = "left";
      ctx.fillText(text, lx + 7, ly);
    }

    // Bias table: bottom left of the price pane (the newest candles are on the right).
    if (full && (c.params.table ?? 1) >= 0.5 && r.bias.length) {
      ctx.font = `500 11px ${t.font}`;
      const rows = r.bias.map((b) => ({ ...b, text: b.bias === "bull" ? "▲ Bullish" : b.bias === "bear" ? "▼ Bearish" : "– Neutral" }));
      const lw = Math.max(...rows.map((x) => ctx.measureText(x.label).width));
      const vw = Math.max(...rows.map((x) => ctx.measureText(x.text).width));
      const w = lw + vw + 30, rh = 18, h = rows.length * rh + 22;
      const bx = 8, by = this.mainH - h - 10;
      ctx.fillStyle = withAlpha(t.raised ?? t.bg, 0.92);
      ctx.strokeStyle = t.borderStrong ?? t.border;
      ctx.beginPath();
      ctx.roundRect(bx + 0.5, by + 0.5, w, h, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = t.textMuted;
      ctx.textAlign = "left";
      ctx.font = `500 10px ${t.font}`;
      ctx.fillText("Bias", bx + 10, by + 11);
      ctx.font = `500 11px ${t.font}`;
      rows.forEach((row, i) => {
        const yy = by + 22 + i * rh + rh / 2 - 2;
        ctx.fillStyle = t.text;
        ctx.textAlign = "left";
        ctx.fillText(row.label, bx + 10, yy);
        ctx.fillStyle = row.bias === "bull" ? t.up : row.bias === "bear" ? t.down : t.textMuted;
        ctx.textAlign = "right";
        ctx.fillText(row.text, bx + w - 10, yy);
      });
    }
    ctx.restore();
  }

  /** Fair value gaps of an FVG indicator: shaded zones from the gap to where it was filled. */
  private drawFvgs(c: IndicatorConfig, from: number, to: number, yOf: (p: number) => number) {
    const { ctx } = this;
    const key = `${this.dataVersion}|${JSON.stringify(c.params)}`;
    let zones = this.fvgCache.get(c.id);
    if (zones?.key !== key) {
      zones = { key, list: fvgZones(c, this.data) };
      this.fvgCache.set(c.id, zones);
    }
    const showFilled = (c.params.showFilled ?? 0) >= 0.5;
    const max = Math.max(1, Math.round(c.params.max ?? 30));
    // The newest `max` open gaps, plus filled ones when asked for.
    const open = zones.list.filter((z) => z.end == null).slice(-max);
    const shown = showFilled ? [...zones.list.filter((z) => z.end != null), ...open] : open;
    const half = this.barSpacing / 2;
    for (const z of shown) {
      const endIdx = z.end ?? Infinity;
      if (endIdx < from || z.start > to + 1) continue;
      const x0 = this.xOf(z.start) - half;
      const x1 = z.end == null ? this.plotW : this.xOf(z.end) + half;
      const yTop = yOf(z.top), yBot = yOf(z.bottom);
      const y = Math.min(yTop, yBot), h = Math.max(1, Math.abs(yBot - yTop));
      const color = z.bull ? c.colors.bull : c.colors.bear;
      const filled = z.end != null;
      ctx.fillStyle = withAlpha(color, filled ? 0.07 : 0.18);
      ctx.fillRect(x0, y, x1 - x0, h);
      ctx.strokeStyle = withAlpha(color, filled ? 0.25 : 0.6);
      ctx.lineWidth = 1;
      ctx.setLineDash(filled ? [3, 3] : []);
      ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y) + 0.5, Math.round(x1 - x0), Math.round(h));
      ctx.setLineDash([]);
    }
  }

  /** Line, area and baseline charts through the closes (CSS pixel space, clipped by caller). */
  private drawLineChart(from: number, to: number, yOf: (p: number) => number, top: number, plotH: number, baseValue: number) {
    const { ctx } = this;
    const st = this.style;
    const a = Math.max(0, from - 1), b = Math.min(this.data.length - 1, to + 1);
    if (b < a) return;
    const path = () => {
      ctx.beginPath();
      for (let i = a; i <= b; i++) {
        const x = this.xOf(i), y = yOf(this.data[i].close);
        if (i === a) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    };
    const x0 = this.xOf(a), x1 = this.xOf(b);
    ctx.lineJoin = "round";
    ctx.lineWidth = st.lineWidth;
    if (st.chartType === "baseline") {
      // Above the base level in the up colour, below in the down colour (fills and line).
      const yb = Math.min(top + plotH, Math.max(top, yOf(baseValue)));
      for (const above of [true, false]) {
        const color = above ? st.upColor : st.downColor;
        ctx.save();
        ctx.beginPath();
        const inv = this.frameMap?.inverted;
        const upper = above !== !!inv;
        ctx.rect(0, upper ? 0 : yb, this.plotW, upper ? yb : this.height);
        ctx.clip();
        path();
        ctx.lineTo(x1, yb);
        ctx.lineTo(x0, yb);
        ctx.closePath();
        ctx.fillStyle = withAlpha(color, 0.18);
        ctx.fill();
        path();
        ctx.strokeStyle = color;
        ctx.stroke();
        ctx.restore();
      }
      ctx.strokeStyle = this.theme.textMuted;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, Math.round(yb) + 0.5);
      ctx.lineTo(this.plotW, Math.round(yb) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
      return;
    }
    if (st.chartType === "area") {
      const bottom = this.frameMap?.inverted ? top : top + plotH;
      path();
      ctx.lineTo(x1, bottom);
      ctx.lineTo(x0, bottom);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, top, 0, top + plotH);
      g.addColorStop(0, withAlpha(st.lineColor, 0.32));
      g.addColorStop(1, withAlpha(st.lineColor, 0.02));
      ctx.fillStyle = g;
      ctx.fill();
    }
    path();
    ctx.strokeStyle = st.lineColor;
    ctx.stroke();
  }

  /** Small bell icon in a round badge, centred on (x, y). */
  private drawBell(x: number, y: number, fg: string, bg: string) {
    const ctx = this.ctx;
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.arc(x, y, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.moveTo(x - 4, y + 2.5);
    ctx.quadraticCurveTo(x - 3.5, y - 4.5, x, y - 4.5);
    ctx.quadraticCurveTo(x + 3.5, y - 4.5, x + 4, y + 2.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(x - 1, y + 3, 2, 1.6);
  }

  /** Price label on the axis; `sub` adds a second line (the candle countdown). */
  /**
   * Empty / loading / unavailable chart (design "Chart states"): loading shows faint placeholder
   * candles under a small pill; other messages are a title with the reason underneath.
   */
  /**
   * Closed market: the empty time right of the last bar is shaded, with when it opens.
   * Only once prices really stopped (some CFDs, like crypto, also trade at weekends).
   */
  private drawClosedBand() {
    const last = this.data[this.data.length - 1];
    if (!this.closed || !last || Date.now() - (last.time + this.tfMs) < 5 * 60_000) return;
    const { ctx, theme: t } = this;
    const x0 = Math.max(0, Math.round(this.xOf(this.data.length - 1) + this.barSpacing / 2));
    const bottom = this.height - TIME_H;
    if (x0 >= this.plotW) return;
    const w = this.plotW - x0;
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = t.hover ?? t.border;
    ctx.fillRect(x0, 0, w, bottom);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = t.borderStrong ?? t.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0 + 0.5, 0);
    ctx.lineTo(x0 + 0.5, bottom);
    ctx.stroke();
    if (w >= 130) {
      const cx = x0 + w / 2, cy = Math.min(this.mainH / 2, 120);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = t.text;
      ctx.font = `500 12px ${t.font}`;
      ctx.fillText("Market closed", cx, cy - 18);
      ctx.fillStyle = t.textMuted;
      ctx.font = `11px ${t.font}`;
      ctx.fillText(this.closed.opens, cx, cy);
      ctx.fillStyle = t.text;
      ctx.font = `12px ${t.mono ?? t.font}`;
      ctx.fillText(this.closed.countdown, cx, cy + 18);
    }
    ctx.restore();
  }

  private drawState(message: string) {
    const { ctx, theme: t } = this;
    const cx = this.plotW / 2, cy = (this.height - TIME_H) / 2;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (/^loading/i.test(message)) {
      // Placeholder candles: a fixed wave so it doesn't flicker between frames.
      ctx.fillStyle = t.borderStrong ?? t.border;
      ctx.globalAlpha = 0.5;
      const step = 12, n = Math.floor(this.plotW / step);
      for (let i = 0; i < n; i++) {
        const mid = cy + Math.sin(i / 6) * this.height * 0.12 + Math.sin(i * 1.7) * 14;
        const body = 10 + Math.abs(Math.sin(i * 2.3)) * 26;
        ctx.fillRect(i * step + 4, mid - body / 2, 5, body);
        ctx.fillRect(i * step + 6, mid - body / 2 - 8, 1, body + 16);
      }
      ctx.globalAlpha = 1;
      ctx.font = `12px ${t.font}`;
      const w = ctx.measureText(message).width + 28;
      ctx.fillStyle = t.raised ?? t.bg;
      ctx.strokeStyle = t.borderStrong ?? t.border;
      ctx.beginPath();
      ctx.roundRect(cx - w / 2 + 0.5, cy - 14.5, w, 29, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = t.text;
      ctx.fillText(message, cx, cy);
      return;
    }
    // "Title: reason" → title over a muted, wrapped reason.
    const cut = message.indexOf(": ");
    const title = cut > 0 ? message.slice(0, cut) : message;
    const detail = cut > 0 ? message.slice(cut + 2) : "";
    ctx.fillStyle = t.text;
    ctx.font = `600 13px ${t.font}`;
    ctx.fillText(title, cx, detail ? cy - 12 : cy);
    if (detail) {
      ctx.fillStyle = t.textMuted;
      ctx.font = `12px ${t.font}`;
      const max = Math.min(360, this.plotW - 40);
      const words = detail.split(" ");
      const lines: string[] = [];
      let line = "";
      for (const w of words) {
        const next = line ? `${line} ${w}` : w;
        if (ctx.measureText(next).width > max && line) { lines.push(line); line = w; } else line = next;
      }
      if (line) lines.push(line);
      lines.slice(0, 4).forEach((l, i) => ctx.fillText(l, cx, cy + 10 + i * 17));
    }
  }

  private axisLabel(text: string, y: number, bg: string, _fg?: string, sub?: string | null) {
    const fg = textOn(bg);
    const { ctx } = this;
    ctx.font = `500 11px ${this.theme.mono ?? this.theme.font}`;
    ctx.fillStyle = bg;
    this.roundRect(this.plotW + 2, y - 10, AXIS_W - 4, sub ? 34 : 20, 3);
    ctx.fillStyle = fg;
    ctx.textAlign = "left";
    ctx.fillText(text, this.plotW + 8, y);
    if (sub) {
      ctx.globalAlpha = 0.8;
      ctx.fillText(sub, this.plotW + 8, y + 14);
      ctx.globalAlpha = 1;
    }
  }

  /** Time left in the newest candle, or null (off, 1s bars, or no live candle right now). */
  private countdownText(now = Date.now()): string | null {
    const last = this.data[this.data.length - 1];
    if (!this.style.showCountdown || !last || this.tfMs < 60_000) return null;
    const left = last.time + this.tfMs - now;
    // Past the close (quiet or closed market) or far in the future (clock skew): hide it.
    return left > 0 && left <= this.tfMs ? formatCountdown(left) : null;
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }

  /** Up/down for candle i: vs. its open, or vs. the previous close (TradingView option). */
  private isUp(i: number): boolean {
    const c = this.data[i];
    if (this.style.colorByPrevClose && i > 0) return c.close >= this.data[i - 1].close;
    return c.close >= c.open;
  }

  private drawLegend(c: Candle | null, decimals = 2, index = -1) {
    const { ctx, theme: t } = this;
    ctx.textAlign = "left";
    ctx.font = `600 12.5px ${t.font}`;
    let x = 12;
    const y = 18;
    const put = (text: string, color: string, gap = 10) => {
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
      x += ctx.measureText(text).width + gap;
    };
    put(this.label.symbol, t.text, 8);
    ctx.font = `500 12px ${t.font}`;
    const muted = this.style.scaleTextColor;
    put(this.label.timeframe, muted, 8);
    put(this.label.source, muted, 18);
    if (!c) return;
    const s = this.style;
    const upCol = s.upColor === s.background ? s.borderUpColor : s.upColor;
    const downCol = s.downColor === s.background ? s.borderDownColor : s.downColor;
    const color = (index >= 0 ? this.isUp(index) : c.close >= c.open) ? upCol : downCol;
    const f = (v: number) => formatNumber(v, decimals);
    // A touch crosshair is how a phone reads a candle: always show its values then.
    const touchRead = !!this.touchCross && (this.touchCross.active || this.touchCross.pinned);
    if (s.legendOHLC || touchRead) {
      for (const [k, v] of [
        ["O", f(c.open)],
        ["H", f(c.high)],
        ["L", f(c.low)],
        ["C", f(c.close)],
      ] as const) {
        put(k, muted, 4);
        put(v, color, 10);
      }
    }
    if (s.legendChange) {
      const chg = c.open ? ((c.close - c.open) / c.open) * 100 : 0;
      put(`${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`, color, 14);
    }
    if (s.legendVolume || touchRead) {
      put("Vol", muted, 4);
      put(formatVolume(c.volume), t.text, 10);
    }
  }
}

// Dev only: a running chart keeps the engine it was created with, so hot-swapping chart code
// would mix old and new code (e.g. the indicator list knows a type the old engine does not).
// Reload the page instead whenever the engine or the indicator maths change.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());
