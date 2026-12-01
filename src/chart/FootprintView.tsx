import { useEffect, useRef, useState } from "react";
import {
  getCandles,
  loadOlderCandles,
  isTauri,
  onCandles,
  TIMEFRAME_MS,
  type Candle,
  type Exchange,
  type Timeframe,
} from "../lib/market";
import {
  demoFootprint,
  footprintNumber,
  getFootprint,
  type FootprintBar,
} from "../lib/footprint";
import { demoFor, demoCandles } from "./demo";
import { FootprintEngine, type FootprintViewport } from "./footprintEngine";
import { formatCrosshairTime } from "./scale";

type Props = {
  exchange: Exchange;
  symbol: string | null;
  label: string;
  timeframe: Timeframe;
  onPopout?: () => void;
};
export function FootprintView({
  exchange,
  symbol,
  label,
  timeframe,
  onPopout,
}: Props) {
  const host = useRef<HTMLDivElement>(null),
    engine = useRef<FootprintEngine | null>(null);
  const candles = useRef<Candle[]>([]),
    cache = useRef(new Map<string, { bar: FootprintBar; updated: number }>());
  const [viewport, setViewport] = useState<FootprintViewport>({
    times: [],
    step: 1,
  });
  const [hover, setHover] = useState<number | null>(null),
    hoverRef = useRef(hover);
  hoverRef.current = hover;
  const [error, setError] = useState<string | null>(null),
    [retry, setRetry] = useState(0),
    [, setRevision] = useState(0);
  const [grouping, setGrouping] = useState(1),
    [imbalance, setImbalance] = useState(true);
  const supported = exchange === "binance" && !!symbol,
    preview = !isTauri();
  useEffect(() => {
    const chart = new FootprintEngine(host.current!);
    engine.current = chart;
    chart.onViewport = setViewport;
    chart.onHover = setHover;
    return () => {
      chart.destroy();
      engine.current = null;
    };
  }, []);
  useEffect(() => engine.current?.setRows(grouping), [grouping]);
  useEffect(() => engine.current?.setImbalance(imbalance), [imbalance]);
  useEffect(() => {
    let cancelled = false;
    const chart = engine.current!;
    setError(null);
    setHover(null);
    setViewport({ times: [], step: 1 });
    cache.current.clear();
    candles.current = [];
    chart.setData([], TIMEFRAME_MS[timeframe]);
    chart.onNeedOlder = null;
    if (!supported || !symbol) return;
    chart.onNeedOlder = () => {
      const oldest = candles.current[0]?.time;
      if (oldest == null) return;
      const page = preview
        ? Promise.resolve(
            demoCandles(
              label,
              TIMEFRAME_MS[timeframe],
              500,
              oldest - TIMEFRAME_MS[timeframe],
              candles.current[0].open,
            ),
          )
        : loadOlderCandles(exchange, symbol, timeframe, oldest);
      page
        .then((older) => {
          if (cancelled) return;
          candles.current = older
            .filter((c) => c.time < oldest)
            .concat(candles.current);
          chart.prepend(older);
        })
        .catch((e) => {
          if (!cancelled) {
            chart.olderFailed();
            setError(String(e));
          }
        });
    };
    const load = preview
      ? Promise.resolve(demoFor(label, TIMEFRAME_MS[timeframe], 250))
      : getCandles(exchange, symbol, timeframe);
    load
      .then((data) => {
        if (!cancelled) {
          candles.current = data;
          chart.setData(data, TIMEFRAME_MS[timeframe]);
        }
      })
      .catch((e) => !cancelled && setError(String(e)));
    const sub = !preview
      ? onCandles((updates) => {
          if (cancelled) return;
          for (const u of updates)
            if (
              u.exchange === exchange &&
              u.symbol === symbol &&
              u.timeframe === timeframe
            ) {
              const i = candles.current.findIndex(
                (c) => c.time === u.candle.time,
              );
              if (i >= 0) candles.current[i] = u.candle;
              else candles.current.push(u.candle);
              chart.update(u.candle);
            }
        })
      : null;
    return () => {
      cancelled = true;
      chart.onNeedOlder = null;
      sub?.then((un) => un());
    };
  }, [exchange, symbol, label, timeframe, supported, preview]);
  useEffect(() => {
    if (!supported || !symbol || !viewport.times.length) return;
    let cancelled = false;
    setError(null);
    const pause = () =>
      new Promise<void>((resolve) => setTimeout(resolve, 300));
    const run = async () => {
      while (!cancelled) {
        const times = viewport.times
          .slice()
          .sort((a, b) =>
            a === hoverRef.current ? -1 : b === hoverRef.current ? 1 : b - a,
          );
        let requested = false;
        for (const time of times) {
          if (cancelled) return;
          const key = `${time}:${viewport.step}`,
            previous = cache.current.get(key);
          if (previous) engine.current?.setBar(previous.bar);
          if (
            previous?.bar.complete ||
            (previous && Date.now() - previous.updated < 1600)
          )
            continue;
          const candle = candles.current.find((c) => c.time === time);
          if (!candle) continue;
          try {
            const bar = preview
              ? demoFootprint(candle, viewport.step)
              : await getFootprint(
                  exchange,
                  symbol,
                  time,
                  timeframe,
                  viewport.step,
                );
            if (cancelled) return;
            cache.current.set(key, { bar, updated: Date.now() });
            engine.current?.setBar(bar);
            setRevision((n) => n + 1);
            requested = true;
          } catch (e) {
            if (!cancelled) setError(String(e));
            return;
          }
          if (!preview) await pause();
        }
        if (!requested || preview) await pause();
      }
    };
    const timer = setTimeout(() => void run(), 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [exchange, symbol, timeframe, viewport, supported, preview, retry]);
  // Responses refresh this summary; the canvas keeps its own viewport and animation loop.
  const loaded = viewport.times.filter((time) =>
    cache.current.has(`${time}:${viewport.step}`),
  ).length;
  const selected = hover ?? viewport.times[viewport.times.length - 1];
  const inspected = cache.current.get(`${selected}:${viewport.step}`)?.bar;
  return (
    <section
      className="footprint-workspace"
      aria-label="Footprint chart workspace"
    >
      <header className="footprint-toolbar">
        <div className="footprint-title">
          <strong>{label}</strong>
          <span>FOOTPRINT · {timeframe}</span>
        </div>
        <label>
          Rows
          <select
            aria-label="Footprint row grouping"
            value={grouping}
            onChange={(e) => setGrouping(Number(e.target.value))}
          >
            <option value={0.5}>Fine</option>
            <option value={1}>Auto</option>
            <option value={2}>Coarse</option>
            <option value={4}>Very coarse</option>
          </select>
        </label>
        <label className="footprint-imbalance">
          <input
            type="checkbox"
            checked={imbalance}
            onChange={(e) => setImbalance(e.target.checked)}
          />
          3× imbalances
        </label>
        <div
          className="footprint-zoom"
          role="toolbar"
          aria-label="Footprint zoom"
        >
          <button
            aria-label="Zoom out footprint"
            onClick={() => engine.current?.zoom(1 / 1.5)}
          >
            −
          </button>
          <button
            aria-label="Reset footprint view"
            onClick={() => engine.current?.reset()}
          >
            Fit
          </button>
          <button
            aria-label="Zoom in footprint"
            onClick={() => engine.current?.zoom(1.5)}
          >
            +
          </button>
        </div>
        {onPopout && (
          <button className="footprint-popout" onClick={onPopout}>
            Open window ↗
          </button>
        )}
      </header>
      <div className="footprint-canvas" ref={host} />
      {!supported && (
        <div className="footprint-unavailable">
          <h3>A trade feed is required</h3>
          <p>
            Select a Binance spot market for executed bid/ask volume. This
            broker’s candles do not include aggressor-side executions.
          </p>
        </div>
      )}
      <footer className="footprint-status" aria-live="polite">
        <div>
          <span className={preview ? "footprint-demo" : ""}>
            {preview ? "SYNTHETIC PREVIEW" : "BINANCE · EXECUTED TRADES"}
          </span>
          <span>
            {error ? (
              <>
                {error}{" "}
                <button
                  onClick={() => {
                    engine.current?.retryOlder();
                    setRetry((n) => n + 1);
                  }}
                >
                  Retry
                </button>
              </>
            ) : viewport.times.length ? (
              `${loaded}/${viewport.times.length} candles loaded · rows ${inspected?.step ?? viewport.step}`
            ) : (
              "Zoom in to load footprint numbers"
            )}
          </span>
        </div>
        <div>
          {selected != null && (
            <span>
              {formatCrosshairTime(selected, TIMEFRAME_MS[timeframe])}
            </span>
          )}
          {inspected && (
            <span>
              Bid {footprintNumber(inspected.totalBid)} · Ask{" "}
              {footprintNumber(inspected.totalAsk)} · Δ{" "}
              {footprintNumber(inspected.delta)} ·{" "}
              {inspected.complete ? "Complete" : "Partial / updating"}
            </span>
          )}
        </div>
        <p>
          Pinch or scroll to zoom · Drag to pan · Double-click a candle to focus
          · Drag the price scale for larger rows · Quantities in base asset
          units
        </p>
      </footer>
    </section>
  );
}
