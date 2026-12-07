import { ArrowUUpLeft, ArrowUUpRight, PencilSimple, X } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { setDepthTarget } from "../lib/depth";
import { DepthInspector } from "./DepthInspector";
import { ChartEngine, type ChartEvent, type TradeLine } from "./engine";
import { demoCandles, demoFor } from "./demo";
import type { Drawing, Tool } from "./drawings";
import { DrawingOptions } from "./DrawingOptions";
import { DrawingBar } from "./DrawingBar";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { canAlertOn, indicatorSources, previewPrice, sameTarget, saveAlert, targetFromDrawing, type Alert, type AlertTarget } from "../alerts/api";
import { toolDef } from "./drawings";
import { Toolbar } from "./Toolbar";
import { ReplayBar, type ReplayState } from "./ReplayBar";
import { TradeSheet } from "../trading/TradeSheet";
import { paper, paperPnl, usePaper } from "../paper/paper";
import { CompareMenu, loadCompares, saveCompares, type CompareConfig } from "./CompareMenu";
import { actionFor } from "../settings/prefs";
import type { DrawingStyle } from "./drawingStyle";
import type { DrawingKind } from "./drawings";
import type { ChartStyle } from "./style";
import type { IndicatorConfig } from "./indicators";
import { positionStats } from "./drawings";
import { OrderTicket, TicketSeed } from "../trading/OrderTicket";
import { LineRef, buildTradeLines, moveProblem, parseLineId } from "../trading/tradeLines";
import { weekendClosure } from "../lib/marketHours";
import { useNow } from "../pro/live";
import {
  Exchange,
  Timeframe,
  TIMEFRAME_MS,
  drawingsKey,
  formatPrice,
  OpenPosition,
  PendingOrder,
  DealResult,
  amendOrder,
  amendPosition,
  isBroker,
  priceDecimals,
  getCandles,
  instrumentKey,
  isTauri,
  type Instrument,
  type WatchItem,
  type Candle,
  loadDrawings,
  loadOlderCandles,
  onCandles,
  saveDrawings,
} from "../lib/market";

type Props = {
  exchange: Exchange;
  /** Provider symbol; null while not resolved / not available. */
  symbol: string | null;
  label: string;
  timeframe: Timeframe;
  /** Shown when `symbol` is null. */
  unavailable: string;
  /** Open positions and pending orders on this market (IG), or null if not connected. */
  trades?: { positions: OpenPosition[]; orders: PendingOrder[]; currency: string } | null;
  chartStyle?: ChartStyle;
  indicators?: IndicatorConfig[];
  /** Quick chart options from the right-click menu (volume, grid, ...). */
  onStyleChange?: (patch: Partial<ChartStyle>) => void;
  onOpenSettings?: () => void;
  /** All alerts (this chart shows and syncs the ones on its market). */
  alerts?: Alert[];
  /** Open the alert dialog for a new alert on this market (or the drawing's existing alert). */
  onCreateAlert?: (target: AlertTarget, drawingId: string | null) => void;
  /** Multi-chart: only the focused chart takes keyboard shortcuts and shows the drawing toolbar. */
  focused?: boolean;
  /** Multi-chart: show other charts' crosshair time and share this one's. */
  linkCrosshair?: boolean;
  /** Identifies this chart for the linked crosshair. */
  paneId?: string;
  /** Favourite drawing tools and per-tool default styles (Settings → Drawings). */
  favourites?: DrawingKind[];
  onFavourite?: (kind: DrawingKind) => void;
  drawingDefaults?: Partial<Record<DrawingKind, DrawingStyle>>;
  onSaveDefault?: (kind: DrawingKind, style: DrawingStyle) => void;
  /** Economic calendar events for this market. */
  events?: ChartEvent[];
  /** Live price of this market (for the Buy / Sell buttons). */
  quote?: number | null;
  /** Markets that can be overlaid with Compare. */
  markets?: Instrument[];
  /** Add a market found by search to the watchlist (so it streams live). */
  onAddMarket?: (item: WatchItem) => void;
  /** Chart Buy / Sell buttons trade the local paper account instead of opening a broker ticket. */
  paperMode?: boolean;
  /** Phone layout: drawing tools behind a button, compact controls. */
  phone?: boolean;
  /** Desktop: where the drawing tools go (one rail at the left of all charts). */
  toolSlot?: HTMLElement | null;
};

/** Linked crosshair between charts: { from: paneId, time }. */
const CROSSHAIR_EVENT = "kx:crosshair";

const CCY: Record<string, string> = { EUR: "€", USD: "$", GBP: "£" };

type PendingMove = { ref: LineRef; from: number; to: number; what: string; problem: string | null };

const SOURCE: Record<Exchange, string> = { binance: "Binance", ig: "IG · mid", capital: "Capital.com · mid" };

/** React wrapper: owns one ChartEngine and feeds it history + live updates. */
export function ChartView({ exchange, symbol, label, timeframe, unavailable, trades = null, chartStyle, indicators, onStyleChange, onOpenSettings, alerts = [], onCreateAlert, focused = true, linkCrosshair = false, paneId = "main", favourites, onFavourite, drawingDefaults, onSaveDefault, events, quote = null, markets = [], onAddMarket, paperMode = false, phone = false, toolSlot = null }: Props) {
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<ChartEngine | null>(null);
  const [depthOpen, setDepthOpen] = useState(false);
  const [depthTime, setDepthTime] = useState<number | null>(null);
  const latestDepthCandle = useCallback(() => engineRef.current?.latestCandle ?? null, []);
  const [tool, setTool] = useState<Tool>("cursor");
  const [magnet, setMagnet] = useState(() => {
    try { return localStorage.getItem("kx.drawMagnet") === "true"; } catch { return false; }
  });
  const [editing, setEditing] = useState<{ id: string; x: number; y: number; value: string } | null>(null);
  const [selected, setSelected] = useState<Drawing | null>(null);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [history, setHistory] = useState({ undo: false, redo: false });
  const [ticket, setTicket] = useState<TicketSeed | null>(null);
  const [move, setMove] = useState<PendingMove | null>(null);
  const [tradeNotice, setTradeNotice] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const styleRef = useRef(chartStyle);
  styleRef.current = chartStyle;
  const styleChangeRef = useRef(onStyleChange);
  styleChangeRef.current = onStyleChange;
  const [compares, setComparesState] = useState<CompareConfig[]>(() => loadCompares(paneId));
  const setCompares = (list: CompareConfig[]) => {
    setComparesState(list);
    saveCompares(paneId, list);
  };
  const [compareOpen, setCompareOpen] = useState(false);
  // Phone: the drawing tools open from a button and close once a tool is picked.
  const [toolsOpen, setToolsOpen] = useState(false);
  // Phone: Buy / Sell open an order sheet instead of acting at once.
  const [sheet, setSheet] = useState<{ side: "buy" | "sell"; stop?: number | null; target?: number | null; entry?: number | null } | null>(null);
  // Bar replay: the full series is kept aside and bars are shown one by one.
  const mkey = instrumentKey({ exchange, symbol, label });
  const [replay, setReplay] = useState<ReplayState | null>(null);
  const [picking, setPicking] = useState(false);
  const replayRef = useRef<{ full: Candle[]; index: number } | null>(null);
  const hoverRef = useRef<number | null>(null);
  const paperState = usePaper();
  const [menu, setMenu] = useState<{ x: number; y: number; drawing: Drawing | null } | null>(null);
  // Markets from IG or Capital.com can be traded with that broker; Binance is data only.
  const broker = isBroker(exchange) ? exchange : null;
  const tradesRef = useRef(trades);
  tradesRef.current = trades;

  useEffect(() => {
    if (isTauri()) void setDepthTarget(null).catch(() => {});
    const engine = new ChartEngine(containerRef.current!);
    engineRef.current = engine;
    engine.onToolChange = setTool;
    engine.onCandleHover = setDepthTime;
    engine.onSelectionChange = setSelected;
    engine.onDrawingSettings = () => setOptionsOpen(true);
    engine.onHistoryChange = (undo, redo) => setHistory({ undo, redo });
    engine.onContextMenu = ({ x, y, drawing }) => setMenu({ x, y, drawing });
    // Dragging an SL / TP / order line: ask before changing anything at IG.
    engine.onTradeLineMoved = (line, rawPrice) => {
      // Paper SL / TP: local only, moved right away.
      if (line.id.startsWith("paper:")) {
        const [, pid, role] = line.id.split(":");
        const p = paper.state.positions.find((x) => x.id === pid);
        const now = p && paper.prices[p.key];
        if (!p || !now) return;
        const to = Number(rawPrice.toFixed(priceDecimals(rawPrice)));
        const long = p.side === "buy";
        const ok = role === "stop" ? (long ? to < now : to > now) : (long ? to > now : to < now);
        if (ok) paper.setLevels(p.id, role === "stop" ? to : p.stop, role === "target" ? to : p.target);
        return;
      }
      const ref = parseLineId(line.id);
      const t = tradesRef.current;
      if (!ref || !t) return;
      const to = Number(rawPrice.toFixed(priceDecimals(rawPrice)));
      const subject =
        ref.kind === "position"
          ? t.positions.find((p) => p.dealId === ref.dealId)
          : t.orders.find((o) => o.dealId === ref.dealId);
      if (!subject) return;
      const roleName = ref.role === "stop" ? "stop loss" : ref.role === "target" ? "take profit" : "order level";
      const what = `${roleName} of ${subject.side === "buy" ? "Buy" : "Sell"} ${subject.size} ${subject.name}`;
      const current = engine.lastPrice;
      setMove({
        ref,
        from: line.price,
        to,
        what,
        problem: moveProblem(ref, to, { side: subject.side, level: subject.level, current }),
      });
    };
    // Open the editor after the current click has finished, so it keeps focus.
    engine.onEditText = (d, x, y) => setTimeout(() => setEditing({ id: d.id, x, y, value: d.text ?? "" }), 0);
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => engineRef.current?.setTool(tool), [tool]);
  useEffect(() => engineRef.current?.setDrawingDefaults(drawingDefaults ?? {}), [drawingDefaults]);
  useEffect(() => engineRef.current?.setEvents(events ?? []), [events]);
  // Weekend closure band; recomputed every 30 s so the countdown stays current.
  const now = useNow(30_000);
  useEffect(() => engineRef.current?.setClosed(weekendClosure(exchange, now)), [exchange, now]);
  useEffect(() => {
    if (engineRef.current) engineRef.current.onCandleHover = (t) => {
      hoverRef.current = t;
      if (depthOpen) setDepthTime(t);
    };
  }, [depthOpen]);
  useEffect(() => setDepthTime(null), [exchange, symbol, timeframe]);
  useEffect(() => {
    if (chartStyle) engineRef.current?.setStyle(chartStyle);
  }, [chartStyle]);
  useEffect(() => engineRef.current?.setIndicators(indicators ?? []), [indicators]);
  useEffect(() => {
    engineRef.current?.setMagnet(magnet);
    try { localStorage.setItem("kx.drawMagnet", String(magnet)); } catch { /* storage unavailable */ }
  }, [magnet]);

  // Linked crosshair: publish ours, draw the others'.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (!linkCrosshair) {
      engine.onCrosshairTime = null;
      engine.setSyncTime(null);
      return;
    }
    engine.onCrosshairTime = (time) => window.dispatchEvent(new CustomEvent(CROSSHAIR_EVENT, { detail: { from: paneId, time } }));
    const onOther = (e: Event) => {
      const d = (e as CustomEvent<{ from: string; time: number | null }>).detail;
      if (d.from !== paneId) engine.setSyncTime(d.time);
    };
    window.addEventListener(CROSSHAIR_EVENT, onOther);
    return () => {
      window.removeEventListener(CROSSHAIR_EVENT, onOther);
      engine.onCrosshairTime = null;
      engine.setSyncTime(null);
    };
  }, [linkCrosshair, paneId]);

  // Alerts on this market: level alerts are drawn as lines; drawing alerts follow their drawing.
  const marketAlerts = alerts.filter((a) => a.exchange === exchange && a.symbol === symbol);
  const alertLineKey = marketAlerts
    .filter((a) => a.target.kind === "level" && !a.drawingId)
    .map((a) => `${a.target.kind === "level" ? a.target.price : 0}:${a.active}`)
    .join("|");
  useEffect(() => {
    engineRef.current?.setAlertLines(
      marketAlerts.flatMap((a) => (a.target.kind === "level" && !a.drawingId ? [{ price: a.target.price, active: a.active }] : [])),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertLineKey]);
  const alertsRef = useRef(marketAlerts);
  alertsRef.current = marketAlerts;
  useEffect(() => {
    for (const a of alertsRef.current) {
      if (!a.drawingId) continue;
      const d = drawings.find((x) => x.id === a.drawingId);
      const target = d && targetFromDrawing(d);
      if (target && !sameTarget(target, a.target)) void saveAlert({ ...a, target }).catch((e) => console.warn("syncing alert failed", e));
    }
  }, [drawings]);
  const alertAt = (price: number | null) => {
    if (price != null && Number.isFinite(price) && onCreateAlert && symbol) {
      onCreateAlert({ kind: "level", price: Number(price.toPrecision(10)) }, null);
    }
  };
  const alertAtRef = useRef(alertAt);
  alertAtRef.current = alertAt;
  const alertOnDrawing = (d: Drawing) => {
    const target = targetFromDrawing(d);
    if (target && onCreateAlert && symbol) onCreateAlert(target, d.id);
  };

  // Drawings belong to the instrument, not the timeframe: load on symbol change, save on edit.
  const key = symbol ? drawingsKey(exchange, symbol) : null;
  useEffect(() => {
    const engine = engineRef.current!;
    engine.setDrawings([]);
    setDrawings([]);
    setSelected(null);
    setOptionsOpen(false);
    setMenu(null);
    engine.onDrawingsChange = null;
    setEditing(null);
    setTicket(null);
    setMove(null);
    if (!key) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: Drawing[] | null = null;
    const flush = () => {
      clearTimeout(timer);
      if (!pending) return;
      const list = pending;
      pending = null;
      saveDrawings(key, list).catch((e) => console.error("saving drawings failed", e));
    };
    loadDrawings<Drawing>(key).then((list) => {
      if (cancelled) return;
      engine.setDrawings(list);
      setDrawings(list);
      engine.onDrawingsChange = (next) => {
        setDrawings(next);
        pending = next;
        clearTimeout(timer);
        timer = setTimeout(flush, 300);
      };
    });
    return () => {
      cancelled = true;
      flush(); // save edits made just before switching charts
    };
  }, [key]);

  // Trade lines: rebuilt from account data, and every second for live P&L.
  // While a move waits for confirmation, the dragged line stays where it was dropped.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const build = () => {
      if (move) return;
      const paperLines: TradeLine[] = paperState.positions
        .filter((p) => p.key === mkey)
        .flatMap((p) => {
          const now = paper.prices[p.key];
          const pnl = now ? paperPnl(p.label, p.side, p.size, p.entry, now) : 0;
          const lines: TradeLine[] = [{
            id: `paper:${p.id}:entry`, role: "entry", price: p.entry, draggable: false, tone: pnl >= 0 ? "up" : "down",
            text: `Paper ${p.side === "buy" ? "buy" : "sell"} ${p.size} · ${pnl >= 0 ? "+" : "−"}$${Math.abs(pnl).toFixed(2)}`,
          }];
          if (p.stop != null) lines.push({ id: `paper:${p.id}:stop`, role: "stop", price: p.stop, draggable: true, tone: "down", text: "Paper SL" });
          if (p.target != null) lines.push({ id: `paper:${p.id}:target`, role: "target", price: p.target, draggable: true, tone: "up", text: "Paper TP" });
          return lines;
        });
      engine.setTrades([
        ...(trades && !replay ? buildTradeLines(trades.positions, trades.orders, engine.lastPrice, CCY[trades.currency] ?? "") : []),
        ...paperLines,
      ]);
    };
    build();
    const t = setInterval(build, 1000);
    return () => clearInterval(t);
  }, [trades, move, paperState, mkey, replay]);

  const confirmMove = async () => {
    if (!move || !trades) return;
    const { ref, to } = move;
    setMoving(true);
    let result: DealResult | null = null;
    try {
      if (ref.kind === "position") {
        const p = trades.positions.find((x) => x.dealId === ref.dealId);
        if (!p) throw new Error("position is gone (closed?)");
        result = await amendPosition(
          broker!,
          p.dealId,
          p.epic,
          ref.role === "stop" ? to : p.stop,
          ref.role === "target" ? to : p.limit,
        );
      } else {
        const o = trades.orders.find((x) => x.dealId === ref.dealId);
        if (!o) throw new Error("order is gone (filled or cancelled?)");
        result = await amendOrder(broker!, {
          dealId: o.dealId,
          epic: o.epic,
          side: o.side,
          orderType: o.orderType === "stop" ? "stop" : "limit",
          level: ref.role === "entry" ? to : o.level,
          stop: ref.role === "stop" ? to : o.stop,
          limit: ref.role === "target" ? to : o.limit,
        });
      }
      setTradeNotice(
        result.status === "ACCEPTED"
          ? `Moved ${move.what} to ${formatPrice(to)}`
          : `IG rejected the change: ${result.reason.toLowerCase().replace(/_/g, " ")}`,
      );
    } catch (e) {
      setTradeNotice(`Could not change it: ${String(e)}`);
    } finally {
      setMoving(false);
      setMove(null);
      window.dispatchEvent(new Event("kx:account-changed"));
      setTimeout(() => setTradeNotice(null), 6000);
    }
  };

  // Keyboard: Esc cancels/deselects, Delete/Backspace removes the selected drawing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!focusedRef.current) return; // multi-chart: shortcuts go to the focused chart only
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      const engine = engineRef.current;
      if (!engine) return;
      // Customisable shortcuts (Settings → Shortcuts).
      const action = actionFor(e);
      const s = styleRef.current;
      const change = styleChangeRef.current;
      if (action && !e.repeat && (action.startsWith("tool.") || ["undo", "redo", "magnet", "alert", "resetView", "logScale", "percentScale", "invertScale"].includes(action))) {
        e.preventDefault();
        if (action === "undo") engine.undo();
        else if (action === "redo") engine.redo();
        else if (action === "magnet") setMagnet((on) => !on);
        else if (action === "alert") alertAtRef.current(engine.pointerPrice);
        else if (action === "resetView") engine.resetView();
        else if (action === "logScale" && s && change) change({ priceScale: s.priceScale === "log" ? "linear" : "log" });
        else if (action === "percentScale" && s && change) change({ priceScale: s.priceScale === "percent" ? "linear" : "percent" });
        else if (action === "invertScale" && s && change) change({ invertScale: !s.invertScale });
        else if (action.startsWith("tool.")) setTool(action.slice(5) as Tool);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "y") {
        e.preventDefault(); engine.redo();
      } else if (e.key === "Shift") {
        engine.setShift(true);
      } else if (e.key === "Escape") {
        engine.cancel();
        setTool("cursor");
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        engine.zoomTime(e.key === "ArrowUp" ? 1.15 : 1 / 1.15);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        engine.scrollBars((e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 10 : 1));
      } else if (e.key === "Enter") {
        engine.finishMulti();
      } else if ((e.key === "Delete" || e.key === "Backspace") && engine.deleteSelected()) {
        e.preventDefault();
      }
    };
    const releaseShift = (e: KeyboardEvent) => {
      if (e.key === "Shift") engineRef.current?.setShift(false);
    };
    const resetShift = () => engineRef.current?.setShift(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", releaseShift);
    window.addEventListener("blur", resetShift);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", releaseShift);
      window.removeEventListener("blur", resetShift);
    };
  }, []);

  const position = selected && (selected.kind === "long" || selected.kind === "short") ? selected : null;
  const stats = position ? positionStats(position) : null;
  const canTrade = broker != null && !!symbol;
  const openTicket = () => {
    if (!position || !stats || !symbol) return;
    setTicket({
      broker: broker!,
      label,
      epic: symbol,
      side: position.kind === "long" ? "buy" : "sell",
      entry: stats.entry,
      stop: stats.stop,
      takeProfit: stats.target,
    });
  };

  const closeMenu = useCallback(() => setMenu(null), []);
  const menuItems = (): MenuItem[] => {
    const engine = engineRef.current;
    if (!engine || !menu) return [];
    const d = menu.drawing ? drawings.find((x) => x.id === menu.drawing!.id) ?? menu.drawing : null;
    if (d) {
      return [
        ...(canAlertOn(d) && onCreateAlert && symbol
          ? [{ label: alerts.some((a) => a.drawingId === d.id) ? "Edit alert…" : "Add alert…", onClick: () => alertOnDrawing(d) } as MenuItem]
          : []),
        { label: "Settings…", onClick: () => { engine.selectDrawing(d.id); setOptionsOpen(true); } },
        { label: "Edit text", disabled: !!d.locked, onClick: () => engine.editDrawingText(d.id) },
        { label: "Clone", onClick: () => engine.duplicateDrawing(d.id) },
        "separator",
        { label: d.locked ? "Unlock" : "Lock", onClick: () => engine.updateDrawing(d.id, { locked: !d.locked }) },
        { label: d.hidden ? "Show" : "Hide", onClick: () => engine.updateDrawing(d.id, { hidden: !d.hidden }) },
        { label: "Bring to front", onClick: () => engine.reorderDrawing(d.id, true) },
        { label: "Send to back", onClick: () => engine.reorderDrawing(d.id, false) },
        "separator",
        { label: "Delete", hint: "Del", danger: true, onClick: () => engine.deleteDrawing(d.id) },
      ];
    }
    const s = chartStyle;
    const allHidden = drawings.length > 0 && drawings.every((x) => x.hidden);
    const at = engine.priceAt(menu.y);
    return [
      ...(onCreateAlert && symbol && at != null
        ? ([{ label: `Add alert at ${formatPrice(at)}`, hint: "⌥A", onClick: () => alertAt(at) }] as MenuItem[])
        : []),
      ...(onCreateAlert && symbol && indicatorSources((indicators ?? []).filter((i) => i.visible)).length
        ? ([{ label: "Add indicator alert…", onClick: () => {
            const first = indicatorSources((indicators ?? []).filter((i) => i.visible))[0].source;
            const value = first.kind === "indicator" && first.indicator === "rsi" ? 70 : 0;
            // Oscillators against a level (RSI 70); overlays as "price crossing the line".
            const oscillator = first.kind === "indicator" && ["rsi", "macd", "atr"].includes(first.indicator);
            onCreateAlert(oscillator
              ? { kind: "indicator", timeframe, left: first, right: { kind: "value", value }, barClose: true }
              : { kind: "indicator", timeframe, left: { kind: "price" }, right: first, barClose: true }, null);
          } }] as MenuItem[])
        : []),
      ...(onCreateAlert && symbol ? (["separator"] as MenuItem[]) : []),
      { label: compares.length ? `Compare (${compares.length})…` : "Compare with another market…", onClick: () => setCompareOpen(true) },
      ...(compares.length ? [{ label: "Remove compared markets", onClick: () => setCompares([]) } as MenuItem] : []),
      { label: "Reset chart view", hint: "⌥R", onClick: () => engine.resetView() },
      { label: "Auto scale price", checked: engine.isAutoScale, onClick: () => engine.setAutoScale(!engine.isAutoScale) },
      ...(s && onStyleChange
        ? ([
            "separator",
            { label: "Regular scale", checked: s.priceScale === "linear", onClick: () => onStyleChange({ priceScale: "linear" }) },
            { label: "Logarithmic scale", hint: "⌥L", checked: s.priceScale === "log", onClick: () => onStyleChange({ priceScale: s.priceScale === "log" ? "linear" : "log" }) },
            { label: "Percent scale", hint: "⌥P", checked: s.priceScale === "percent", onClick: () => onStyleChange({ priceScale: s.priceScale === "percent" ? "linear" : "percent" }) },
            { label: "Invert scale", hint: "⌥I", checked: s.invertScale, onClick: () => onStyleChange({ invertScale: !s.invertScale }) },
          ] as MenuItem[])
        : []),
      "separator",
      ...(s && onStyleChange
        ? ([
            { label: "Volume", checked: s.showVolume, onClick: () => onStyleChange({ showVolume: !s.showVolume }) },
            { label: "Grid lines", checked: s.showGridH || s.showGridV, onClick: () => {
              const on = !(s.showGridH || s.showGridV);
              onStyleChange({ showGridH: on, showGridV: on });
            } },
            { label: "Last price line", checked: s.showLastPriceLine, onClick: () => onStyleChange({ showLastPriceLine: !s.showLastPriceLine }) },
            { label: "Candle close timer", checked: s.showCountdown, onClick: () => onStyleChange({ showCountdown: !s.showCountdown }) },
            ...(canTrade ? [{ label: "Buy and Sell buttons", checked: s.showTradeButtons, onClick: () => onStyleChange({ showTradeButtons: !s.showTradeButtons }) }] : []),
            "separator",
          ] as MenuItem[])
        : []),
      { label: allHidden ? "Show all drawings" : "Hide all drawings", disabled: !drawings.length, onClick: () => engine.setDrawingsHidden(!allHidden) },
      { label: `Drawings list (${drawings.length})`, onClick: () => setOptionsOpen(true) },
      { label: "Remove all drawings", danger: true, disabled: !drawings.length, onClick: () => {
        if (window.confirm("Remove all drawings on this chart?")) engine.clearDrawings();
      } },
      ...(onOpenSettings ? (["separator", { label: "Chart settings…", onClick: onOpenSettings }] as MenuItem[]) : []),
    ];
  };

  const commitText = () => {
    if (editing) engineRef.current?.setText(editing.id, editing.value);
    setEditing(null);
  };

  useEffect(() => {
    const engine = engineRef.current!;
    const tfMs = TIMEFRAME_MS[timeframe];
    let cancelled = false;
    const live = isTauri();
    engine.setLabel({ symbol: label, timeframe, source: live ? SOURCE[exchange] : "Demo data" });
    engine.onNeedOlder = null;

    // During bar replay live candles go to the stored full series, not the screen.
    const applyLive = (c: Candle) => {
      const r = replayRef.current;
      if (!r) return engine.update(c);
      const f = r.full, last = f[f.length - 1];
      if (!last || c.time > last.time) f.push(c);
      else if (c.time === last.time) f[f.length - 1] = c;
    };

    // Browser preview: synthetic data with a fake live tick.
    if (!live) {
      const data = demoFor(label, tfMs, 1500);
      engine.setData(data, tfMs);
      engine.onNeedOlder = () => {
        const oldest = engine.oldestTime;
        if (oldest == null) return;
        engine.prepend(demoCandles(label, tfMs, 1000, oldest - tfMs, data[0].open));
      };
      const timer = setInterval(() => {
        const last = { ...data[data.length - 1] };
        last.close *= 1 + (Math.random() - 0.5) * 0.0006;
        last.high = Math.max(last.high, last.close);
        last.low = Math.min(last.low, last.close);
        data[data.length - 1] = last;
        applyLive(last);
        previewPrice(exchange, symbol ?? label, last.close);
      }, 250);
      return () => clearInterval(timer);
    }

    if (!symbol) {
      engine.setData([], tfMs);
      engine.setMessage(unavailable);
      return;
    }

    engine.setData([], tfMs);
    engine.setMessage(`Loading candles from ${SOURCE[exchange].split(" · ")[0]}…`);
    getCandles(exchange, symbol, timeframe)
      .then((c) => {
        if (cancelled) return;
        engine.setData(c, tfMs);
        engine.onNeedOlder = () => {
          const oldest = engine.oldestTime;
          if (oldest == null) return;
          loadOlderCandles(exchange, symbol, timeframe, oldest)
            .then((older) => !cancelled && engine.prepend(older))
            .catch(() => engine.olderFailed());
        };
      })
      .catch((e) => !cancelled && engine.setMessage(`Could not load candles: ${e}`));

    const sub = onCandles((updates) => {
      if (cancelled) return;
      for (const u of updates) {
        if (u.exchange === exchange && u.symbol === symbol && u.timeframe === timeframe) applyLive(u.candle);
      }
    });
    return () => {
      cancelled = true;
      sub.then((un) => un());
    };
  }, [exchange, symbol, label, timeframe, unavailable]);

  // ---- Bar replay ---------------------------------------------------------------
  const startReplay = (time: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    const full = replayRef.current?.full ?? engine.candles;
    if (full.length < 3) return;
    let i = full.findIndex((c) => c.time >= time);
    if (i < 0) i = full.length - 1;
    i = Math.max(1, Math.min(i, full.length - 1));
    replayRef.current = { full, index: i };
    engine.setData(full.slice(0, i + 1), TIMEFRAME_MS[timeframe]);
    paper.setReplay(mkey, true);
    const b = full[i];
    paper.feed(mkey, b, "replay");
    setReplay((r) => ({ index: i, total: full.length, time: b.time, price: b.close, playing: false, speed: r?.speed ?? 2 }));
  };
  const stepReplay = (): boolean => {
    const r = replayRef.current, engine = engineRef.current;
    if (!r || !engine) return false;
    if (r.index + 1 >= r.full.length) {
      setReplay((s) => s && { ...s, playing: false, total: r.full.length });
      return false;
    }
    r.index++;
    const b = r.full[r.index];
    engine.update(b);
    paper.feed(mkey, b, "replay");
    setReplay((s) => s && { ...s, index: r.index, total: r.full.length, time: b.time, price: b.close });
    return true;
  };
  const exitReplay = () => {
    const r = replayRef.current, engine = engineRef.current;
    replayRef.current = null;
    setReplay(null);
    setPicking(false);
    paper.setReplay(mkey, false);
    if (r && engine) engine.setData(r.full, TIMEFRAME_MS[timeframe]);
  };
  const stepRef = useRef(stepReplay);
  stepRef.current = stepReplay;
  const exitRef = useRef(exitReplay);
  exitRef.current = exitReplay;
  useEffect(() => {
    if (!replay?.playing) return;
    const t = setInterval(() => {
      if (!stepRef.current()) clearInterval(t);
    }, 1000 / replay.speed);
    return () => clearInterval(t);
  }, [replay?.playing, replay?.speed]);
  // A new market or timeframe ends the replay (its data is reloaded).
  useEffect(() => () => {
    if (replayRef.current) {
      replayRef.current = null;
      setReplay(null);
    }
    setPicking(false);
    paper.setReplay(mkey, false);
  }, [mkey, timeframe]);
  // Keys while replaying or picking: Esc cancels / back to live, Shift+Space play, Shift+Right step.
  useEffect(() => {
    if (!focused || (!replay && !picking)) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "Escape") {
        if (picking) setPicking(false);
        else exitRef.current();
      } else if (replay && e.shiftKey && e.code === "Space") setReplay((s) => s && { ...s, playing: !s.playing });
      else if (replay && e.shiftKey && e.key === "ArrowRight") stepRef.current();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [focused, replay, picking]);

  // Paper orders from the chart buttons: replay price while replaying, else the live quote.
  const tradePrice = replay ? replay.price : quote;
  const paperActive = paperMode || !!replay;
  const defaultSize = (p: number) => paperState.sizes[mkey] ?? 10 ** Math.floor(Math.log10(10_000 / p));
  const paperOrder = (side: "buy" | "sell") => {
    if (tradePrice == null) return;
    const err = paper.open({ key: mkey, label, side, size: defaultSize(tradePrice), price: tradePrice, time: paper.timeFor(mkey) });
    setTradeNotice(err ? `Paper order: ${err}` : `Paper ${side} ${defaultSize(tradePrice)} ${label} at ${formatPrice(tradePrice)}`);
    setTimeout(() => setTradeNotice(null), 4000);
  };

  // Compared markets: load their candles on this timeframe and follow them live.
  const compareKey = JSON.stringify(compares.map((c) => [c.exchange, c.symbol, c.label]));
  const compareStyleKey = JSON.stringify(compares.map((c) => [c.color, c.scale, c.style]));
  const compareData = useRef(new Map<string, Candle[]>());
  useEffect(() => {
    const engine = engineRef.current!;
    const tfMs = TIMEFRAME_MS[timeframe];
    let cancelled = false;
    const id = (c: CompareConfig) => `${c.exchange}:${c.symbol}`;
    const data = compareData.current;
    data.clear();
    const push = () => engine.setCompares(compares.filter((c) => data.has(id(c))).map((c) => ({ id: id(c), label: c.label, color: c.color, scale: c.scale, style: c.style, data: data.get(id(c))! })));
    engine.setCompares([]);
    if (!compares.length) return;
    if (!isTauri()) {
      const timers = compares.map((c) => {
        const d = demoFor(c.label, tfMs, 1500);
        data.set(id(c), d);
        return setInterval(() => {
          const last = { ...d[d.length - 1] };
          last.close *= 1 + (Math.random() - 0.5) * 0.0006;
          last.high = Math.max(last.high, last.close);
          last.low = Math.min(last.low, last.close);
          engine.updateCompare(id(c), last);
        }, 400);
      });
      push();
      return () => timers.forEach(clearInterval);
    }
    for (const c of compares)
      getCandles(c.exchange, c.symbol, timeframe)
        .then((d) => {
          if (cancelled) return;
          data.set(id(c), d);
          push();
        })
        .catch((e) => console.error(`compare ${c.label} failed`, e));
    const sub = onCandles((updates) => {
      if (cancelled) return;
      for (const u of updates)
        if (u.timeframe === timeframe && compares.some((c) => c.exchange === u.exchange && c.symbol === u.symbol)) engine.updateCompare(`${u.exchange}:${u.symbol}`, u.candle);
    });
    return () => {
      cancelled = true;
      sub.then((un) => un());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareKey, timeframe]);
  // Colour / scale / style changes: redraw with the data already loaded.
  useEffect(() => {
    const data = compareData.current;
    const id = (c: CompareConfig) => `${c.exchange}:${c.symbol}`;
    engineRef.current?.setCompares(compares.filter((c) => data.has(id(c))).map((c) => ({ id: id(c), label: c.label, color: c.color, scale: c.scale, style: c.style, data: data.get(id(c))! })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareStyleKey]);

  return (
    <div className={focused ? "chart-view" : "chart-view unfocused"}>
      {focused && (!phone || toolsOpen) && (() => {
        const bar = <Toolbar
        tool={tool}
        magnet={magnet}
        phone={phone}
        onTool={(t) => {
          setTool((cur) => (cur === t && t !== "cursor" ? "cursor" : t));
          if (phone) setToolsOpen(false);
        }}
        onMagnet={setMagnet}
        favourites={favourites}
        onFavourite={onFavourite}
        onClear={() => {
          if (window.confirm("Remove all drawings on this chart?")) engineRef.current?.clearDrawings();
        }}
      />;
        // Desktop: one rail at the left edge of the chart area, whichever chart is focused.
        return toolSlot && !phone ? createPortal(bar, toolSlot) : bar;
      })()}
      <div className={picking ? "chart-host picking" : "chart-host"}
        onPointerDownCapture={(e) => {
          if (!picking || e.button !== 0 || !(e.target as Element).closest(".chart-canvas")) return;
          e.stopPropagation();
          e.preventDefault();
          if (hoverRef.current != null) {
            setPicking(false);
            startReplay(hoverRef.current);
          }
        }}>
        {picking && <div className="replay-hint">Click the bar to start the replay from · Esc to cancel</div>}
        {replay && focused && (
          <ReplayBar replay={replay} onPlay={() => setReplay((s) => s && { ...s, playing: !s.playing })} onStep={stepReplay}
            onSpeed={(speed) => setReplay((s) => s && { ...s, speed })} onPick={() => setPicking(true)} onExit={exitReplay} />
        )}
        <div ref={containerRef} className="chart-canvas" />
        {focused && phone && (
          tool !== "cursor" ? (
            <div className="tool-hint" role="status">
              <span>{toolDef(tool).label}: tap the chart{typeof toolDef(tool).points === "number" && (toolDef(tool).points as number) > 1 ? ` (${toolDef(tool).points} points)` : ""}</span>
              <button aria-label="Cancel drawing" onClick={() => engineRef.current?.cancel()}><X aria-hidden /></button>
            </div>
          ) : (
            <button className={toolsOpen ? "draw-fab on" : "draw-fab"} aria-label={toolsOpen ? "Hide drawing tools" : "Drawing tools"} aria-expanded={toolsOpen}
              onClick={() => setToolsOpen((o) => !o)}>
              {toolsOpen ? <X size={20} aria-hidden /> : <PencilSimple size={20} aria-hidden />}
            </button>
          )
        )}
        {focused && <div className="drawing-controls" role="toolbar" aria-label="Drawing actions">
          <button title="Undo drawing edit (⌘/Ctrl Z)" aria-label="Undo drawing edit" disabled={!history.undo} onClick={() => engineRef.current?.undo()}><ArrowUUpLeft aria-hidden /></button>
          <button title="Redo drawing edit (⌘/Ctrl Shift Z)" aria-label="Redo drawing edit" disabled={!history.redo} onClick={() => engineRef.current?.redo()}><ArrowUUpRight aria-hidden /></button>
          {selected && <button className="drawing-selected" onClick={() => setOptionsOpen(true)}>{selected.name || toolDef(selected.kind).label} · Options</button>}
          <button className={replay || picking ? "replay-toggle on" : "replay-toggle"} aria-pressed={!!replay || picking}
            title={replay ? "Leave replay and go back to live" : "Bar replay: click a bar to start from it"}
            onClick={() => (replay ? exitReplay() : setPicking((p) => !p))}>
            {replay ? "Exit replay" : picking ? "Pick a bar…" : "Replay"}
          </button>
          <button className="compare-toggle" aria-expanded={compareOpen} title="Overlay another market on this chart" onClick={() => setCompareOpen((o) => !o)}>
            Compare{compares.length ? ` (${compares.length})` : ""}
          </button>
          <button className="dc-depth" aria-expanded={depthOpen} onClick={() => { setDepthTime(null); setDepthOpen((open) => !open); }}>Heatmap / Book</button>
          <button className="dc-drawings" aria-expanded={optionsOpen} onClick={() => setOptionsOpen((open) => !open)}>Drawings ({drawings.length})</button>
        </div>}
        {focused && compareOpen && (
          <CompareMenu markets={markets} currentKey={instrumentKey({ exchange, symbol, label })} list={compares} onAddMarket={onAddMarket}
            onChange={setCompares} onClose={() => setCompareOpen(false)} />
        )}
        {/* One-click style entry: opens the order ticket pre-filled; nothing is sent from here. */}
        {focused && phone && !!symbol && tradePrice != null && !ticket && chartStyle?.showTradeButtons !== false && (
          <div className="quick-trade" role="group" aria-label="Trade">
            <button className="qt-sell" onClick={() => setSheet({ side: "sell" })}><span>Sell</span><b>{formatPrice(tradePrice)}</b></button>
            <button className="qt-buy" onClick={() => setSheet({ side: "buy" })}><span>Buy</span><b>{formatPrice(tradePrice)}</b></button>
          </div>
        )}
        {sheet && tradePrice != null && symbol && (
          <TradeSheet
            label={label}
            price={tradePrice}
            side={sheet.side}
            stop={sheet.stop}
            target={sheet.target}
            entry={sheet.entry}
            size={defaultSize(tradePrice)}
            broker={canTrade ? broker : null}
            paperFirst={paperMode}
            replaying={!!replay}
            onPaper={(o) => {
              const err = paper.open({ key: mkey, label, side: o.side, size: o.size, price: tradePrice, time: paper.timeFor(mkey), stop: o.stop, target: o.target });
              if (!err) {
                setTradeNotice(`Paper ${o.side} ${o.size} ${label} at ${formatPrice(tradePrice)}`);
                setTimeout(() => setTradeNotice(null), 4000);
              }
              return err;
            }}
            onBroker={(o) => broker && setTicket({ broker, label, epic: symbol, side: o.side, entry: sheet.entry ?? tradePrice, stop: o.stop, takeProfit: o.target })}
            onClose={() => setSheet(null)}
          />
        )}
        {focused && !phone && paperActive && !!symbol && tradePrice != null && chartStyle?.showTradeButtons !== false && (
          <div className="quick-trade paper" role="group" aria-label="Paper trade">
            <button className="qt-sell" title="Sell on the paper account at this price" onClick={() => paperOrder("sell")}>
              <span>Paper sell {defaultSize(tradePrice)}</span><b>{formatPrice(tradePrice)}</b>
            </button>
            <button className="qt-buy" title="Buy on the paper account at this price" onClick={() => paperOrder("buy")}>
              <span>Paper buy {defaultSize(tradePrice)}</span><b>{formatPrice(tradePrice)}</b>
            </button>
          </div>
        )}
        {focused && !phone && !paperActive && canTrade && quote != null && !ticket && chartStyle?.showTradeButtons !== false && (
          <div className="quick-trade" role="group" aria-label="Open an order ticket">
            <button className="qt-sell" title="Open a sell ticket at the current price" onClick={() =>
              setTicket({ broker: broker!, label, epic: symbol!, side: "sell", entry: quote, stop: null, takeProfit: null })}>
              <span>Sell</span><b>{formatPrice(quote)}</b>
            </button>
            <button className="qt-buy" title="Open a buy ticket at the current price" onClick={() =>
              setTicket({ broker: broker!, label, epic: symbol!, side: "buy", entry: quote, stop: null, takeProfit: null })}>
              <span>Buy</span><b>{formatPrice(quote)}</b>
            </button>
          </div>
        )}
        {focused && selected && !optionsOpen && !editing && (
          <DrawingBar
            drawing={selected}
            onStyle={(patch) => engineRef.current?.updateDrawing(selected.id, { style: { ...selected.style, ...patch } })}
            onToggle={(patch) => engineRef.current?.updateDrawing(selected.id, patch)}
            onEditText={() => engineRef.current?.editDrawingText(selected.id)}
            onSettings={() => setOptionsOpen(true)}
            onDuplicate={() => engineRef.current?.duplicateDrawing(selected.id)}
            onDelete={() => engineRef.current?.deleteDrawing(selected.id)}
            onAlert={canAlertOn(selected) && onCreateAlert && symbol ? () => alertOnDrawing(selected) : undefined}
            onSaveDefault={onSaveDefault && selected.style && Object.keys(selected.style).length ? () => onSaveDefault(selected.kind, selected.style!) : undefined}
            isDefault={!!selected.style && JSON.stringify(drawingDefaults?.[selected.kind] ?? null) === JSON.stringify(selected.style)}
            hasAlert={alerts.some((a) => a.drawingId === selected.id && a.active)}
          />
        )}
        {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={closeMenu} />}
        {optionsOpen && <DrawingOptions selected={selected} drawings={drawings}
          onChange={(id, patch) => engineRef.current?.updateDrawing(id, patch)}
          onSelect={(id) => engineRef.current?.selectDrawing(id)}
          onDuplicate={(id) => engineRef.current?.duplicateDrawing(id)}
          onDelete={(id) => engineRef.current?.deleteDrawing(id)}
          onReorder={(id, front) => engineRef.current?.reorderDrawing(id, front)}
          onHideAll={(hidden) => engineRef.current?.setDrawingsHidden(hidden)}
          onClose={() => setOptionsOpen(false)} />}

        {position && stats && (
          <div className="position-bar">
            <span className={position.kind === "long" ? "chg up" : "chg down"}>
              {position.kind === "long" ? "Long" : "Short"}
            </span>
            <span>Entry {formatPrice(stats.entry)}</span>
            <span className="chg up">TP {formatPrice(stats.target)}</span>
            <span className="chg down">SL {formatPrice(stats.stop)}</span>
            <span>R:R {stats.rr.toFixed(2)}</span>
            {phone ? (
              <button className="position-order" disabled={tradePrice == null || !symbol}
                onClick={() => setSheet({ side: position.kind === "long" ? "buy" : "sell", stop: stats.stop, target: stats.target, entry: stats.entry })}>
                Trade…
              </button>
            ) : canTrade ? (
              <button className="position-order" title="Open the order ticket for this position" onClick={openTicket}>
                Place order…
              </button>
            ) : (
              // Binance is connected for prices only; trading goes through IG.
              <span className="position-note">Orders: IG and Capital.com markets only</span>
            )}
          </div>
        )}
        {move && (
          <div className="position-bar move-bar">
            <span>
              Move {move.what} from {formatPrice(move.from)} to <b>{formatPrice(move.to)}</b>?
            </span>
            {move.problem ? (
              <span className="chg down">{move.problem}</span>
            ) : (
              <button className="position-order" disabled={moving} onClick={confirmMove}>
                {moving ? "Sending…" : "Confirm"}
              </button>
            )}
            <button className="row-action" disabled={moving} onClick={() => setMove(null)}>
              {move.problem ? "OK" : "Keep"}
            </button>
          </div>
        )}
        {tradeNotice && !move && <div className="position-bar move-bar">{tradeNotice}</div>}
        {ticket && (
          <OrderTicket {...ticket} current={engineRef.current?.lastPrice ?? null} onClose={() => setTicket(null)} />
        )}
        {editing && (
          <input
            className="text-edit"
            style={{ left: editing.x - 4, top: editing.y - 20 }}
            autoFocus
            placeholder="Text"
            value={editing.value}
            onChange={(e) => setEditing({ ...editing, value: e.target.value })}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitText();
              if (e.key === "Escape") setEditing(null);
            }}
          />
        )}
      </div>
      {depthOpen && <DepthInspector exchange={exchange} symbol={symbol} label={label} timeframe={timeframe}
        selectedTime={depthTime} latest={latestDepthCandle} onFollow={() => setDepthTime(null)} onClose={() => setDepthOpen(false)} />}
    </div>
  );
}
