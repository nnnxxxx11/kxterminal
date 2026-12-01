import { useEffect, useRef, useState } from "react";
import { ChartEngine } from "./engine";
import { demoCandles } from "./demo";
import type { Drawing, Tool } from "./drawings";
import { Toolbar } from "./Toolbar";
import { positionStats } from "./drawings";
import { OrderTicket, TicketSeed } from "../trading/OrderTicket";
import {
  Exchange,
  Timeframe,
  TIMEFRAME_MS,
  drawingsKey,
  formatPrice,
  getCandles,
  isTauri,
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
};

const SOURCE: Record<Exchange, string> = { binance: "Binance", ig: "IG · mid" };

/** React wrapper: owns one ChartEngine and feeds it history + live updates. */
export function ChartView({ exchange, symbol, label, timeframe, unavailable }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<ChartEngine | null>(null);
  const [tool, setTool] = useState<Tool>("cursor");
  const [magnet, setMagnet] = useState(false);
  const [editing, setEditing] = useState<{ id: string; x: number; y: number; value: string } | null>(null);
  const [selected, setSelected] = useState<Drawing | null>(null);
  const [ticket, setTicket] = useState<TicketSeed | null>(null);

  useEffect(() => {
    const engine = new ChartEngine(containerRef.current!);
    engineRef.current = engine;
    engine.onToolChange = setTool;
    engine.onSelectionChange = setSelected;
    // Open the editor after the current click has finished, so it keeps focus.
    engine.onEditText = (d, x, y) => setTimeout(() => setEditing({ id: d.id, x, y, value: d.text ?? "" }), 0);
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => engineRef.current?.setTool(tool), [tool]);
  useEffect(() => engineRef.current?.setMagnet(magnet), [magnet]);

  // Drawings belong to the instrument, not the timeframe: load on symbol change, save on edit.
  const key = symbol ? drawingsKey(exchange, symbol) : null;
  useEffect(() => {
    const engine = engineRef.current!;
    engine.setDrawings([]);
    engine.onDrawingsChange = null;
    setEditing(null);
    setTicket(null);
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
      engine.onDrawingsChange = (next) => {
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

  // Keyboard: Esc cancels/deselects, Delete/Backspace removes the selected drawing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const engine = engineRef.current;
      if (!engine) return;
      if (e.key === "Escape") {
        engine.cancel();
        setTool("cursor");
      } else if ((e.key === "Delete" || e.key === "Backspace") && engine.deleteSelected()) {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const position = selected && (selected.kind === "long" || selected.kind === "short") ? selected : null;
  const stats = position ? positionStats(position) : null;
  const canTrade = exchange === "ig" && !!symbol;
  const openTicket = () => {
    if (!position || !stats || !symbol) return;
    setTicket({
      label,
      epic: symbol,
      side: position.kind === "long" ? "buy" : "sell",
      entry: stats.entry,
      stop: stats.stop,
      takeProfit: stats.target,
    });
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

    // Browser preview: synthetic data with a fake live tick.
    if (!live) {
      const data = demoCandles(label, tfMs, 1500);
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
        engine.update(last);
      }, 250);
      return () => clearInterval(timer);
    }

    if (!symbol) {
      engine.setData([], tfMs);
      engine.setMessage(unavailable);
      return;
    }

    engine.setData([], tfMs);
    engine.setMessage("Loading…");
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
        if (u.exchange === exchange && u.symbol === symbol && u.timeframe === timeframe) engine.update(u.candle);
      }
    });
    return () => {
      cancelled = true;
      sub.then((un) => un());
    };
  }, [exchange, symbol, label, timeframe, unavailable]);

  return (
    <div className="chart-view">
      <Toolbar
        tool={tool}
        magnet={magnet}
        onTool={(t) => setTool((cur) => (cur === t && t !== "cursor" ? "cursor" : t))}
        onMagnet={setMagnet}
        onClear={() => {
          if (window.confirm("Remove all drawings on this chart?")) engineRef.current?.clearDrawings();
        }}
      />
      <div className="chart-host">
        <div ref={containerRef} className="chart-canvas" />
        {position && stats && (
          <div className="position-bar">
            <span className={position.kind === "long" ? "chg up" : "chg down"}>
              {position.kind === "long" ? "Long" : "Short"}
            </span>
            <span>Entry {formatPrice(stats.entry)}</span>
            <span className="chg up">TP {formatPrice(stats.target)}</span>
            <span className="chg down">SL {formatPrice(stats.stop)}</span>
            <span>R:R {stats.rr.toFixed(2)}</span>
            {canTrade ? (
              <button className="position-order" title="Open the order ticket for this position" onClick={openTicket}>
                Place order…
              </button>
            ) : (
              // Binance is connected for prices only; trading goes through IG.
              <span className="position-note">Orders: IG markets only (Forex, Metals, Oil)</span>
            )}
          </div>
        )}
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
    </div>
  );
}
