import { useEffect, useRef, useState } from "react";
import { onDepthStatus, setDepthTarget, type DepthStatus } from "../lib/depth";
import { demoHeatmap, getHeatmap, onDepthSnapshot, type Heatmap } from "../lib/heatmap";
import { formatPrice, isTauri, type Exchange } from "../lib/market";
import { HeatmapEngine, type HeatmapViewport } from "./heatmapEngine";

type Props = { exchange: Exchange; symbol: string | null; label: string };
const clock = (t: number) => new Date(t).toLocaleTimeString("en-GB", { hour12: false });

/** Bookmap-style liquidity heatmap: recorded resting depth over time with trades on top. */
export function HeatmapView({ exchange, symbol, label }: Props) {
  const host = useRef<HTMLDivElement>(null),
    engine = useRef<HeatmapEngine | null>(null);
  const viewport = useRef<HeatmapViewport | null>(null);
  const request = useRef<() => void>(() => {});
  const [info, setInfo] = useState<Heatmap | null>(null);
  const [status, setStatus] = useState<DepthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [following, setFollowing] = useState(true);
  const [contrast, setContrast] = useState(1);
  const contrastRef = useRef(contrast);
  contrastRef.current = contrast;
  const [trades, setTrades] = useState(true);
  const supported = exchange === "binance" && !!symbol;
  const preview = !isTauri();

  useEffect(() => {
    const chart = new HeatmapEngine(host.current!);
    engine.current = chart;
    chart.onViewport = (v) => {
      viewport.current = v;
      request.current();
    };
    chart.onFollow = setFollowing;
    return () => {
      chart.destroy();
      engine.current = null;
    };
  }, []);
  useEffect(() => engine.current?.setTrades(trades), [trades]);

  // Record the book while this tab is open (one symbol at a time, shared with the candle inspector).
  useEffect(() => {
    setStatus(null);
    if (!supported || preview) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    onDepthStatus((next) => {
      if (!cancelled && next.symbol === symbol) setStatus(next);
    })
      .then((un) => {
        if (cancelled) return un();
        unlisten = un;
        setDepthTarget(symbol).catch((e) => !cancelled && setError(String(e)));
      })
      .catch((e) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
      unlisten?.();
      void setDepthTarget(null).catch(() => {});
    };
  }, [symbol, supported, preview]);

  // One request in flight; the newest viewport wins. Live data refreshes once per recorded book.
  useEffect(() => {
    const chart = engine.current!;
    setInfo(null);
    setError(null);
    chart.setData(null);
    chart.reset();
    if (!supported || !symbol) {
      request.current = () => {};
      return;
    }
    let cancelled = false,
      busy = false,
      again = false;
    const run = async () => {
      const v = viewport.current;
      if (!v || cancelled) return;
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        const req = { ...v, contrast: contrastRef.current };
        const data = preview ? demoHeatmap(req, Date.now()) : await getHeatmap(exchange, symbol, req);
        if (cancelled) return;
        chart.setData(data);
        setInfo(data);
        setError(null);
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        busy = false;
      }
      if (again && !cancelled) {
        again = false;
        void run();
      }
    };
    request.current = () => void run();
    void run();
    const live = () => {
      if (engine.current?.isFollowing) void run();
    };
    const timer = preview ? setInterval(live, 1000) : null;
    const sub = preview ? null : onDepthSnapshot(live);
    return () => {
      cancelled = true;
      request.current = () => {};
      if (timer) clearInterval(timer);
      sub?.then((un) => un());
    };
  }, [exchange, symbol, supported, preview]);
  useEffect(() => request.current(), [contrast]);

  const empty = info && info.samples === 0;
  const rows = info?.bucket ? `${formatPrice(info.bucket)} rows` : info ? "top-20 book" : "";
  return (
    <section className="footprint-workspace heatmap-workspace" aria-label="Liquidity heatmap workspace">
      <header className="footprint-toolbar">
        <div className="footprint-title">
          <strong>{label}</strong>
          <span>Liquidity heatmap</span>
        </div>
        <label>
          Contrast
          <select aria-label="Heatmap contrast" value={contrast} onChange={(e) => setContrast(Number(e.target.value))}>
            <option value={0.5}>Low</option>
            <option value={1}>Normal</option>
            <option value={2}>High</option>
            <option value={4}>Very high</option>
          </select>
        </label>
        <label className="footprint-imbalance">
          <input type="checkbox" checked={trades} onChange={(e) => setTrades(e.target.checked)} />
          Trades
        </label>
        <div className="footprint-zoom" role="toolbar" aria-label="Heatmap zoom">
          <button aria-label="Zoom out heatmap" onClick={() => engine.current?.zoom(1 / 1.5)}>−</button>
          <button aria-label="Reset heatmap view" onClick={() => engine.current?.reset()}>Fit</button>
          <button aria-label="Zoom in heatmap" onClick={() => engine.current?.zoom(1.5)}>+</button>
        </div>
        <button className="heatmap-live" aria-pressed={following} onClick={() => engine.current?.live()}>
          {following ? "● Live" : "Go live →"}
        </button>
      </header>
      <div className="footprint-canvas" ref={host} />
      {!supported && (
        <div className="footprint-unavailable">
          <h3>An order-book feed is required</h3>
          <p>Select a Binance spot market. IG and Capital.com quote feeds have no market depth.</p>
        </div>
      )}
      {supported && empty && (
        <div className="heatmap-empty">
          <strong>Nothing recorded for this window yet</strong>
          <p>
            Order-book history can’t be downloaded, so kxterminal records it while this tab is open.
            {info?.firstRecorded ? ` Recorded since ${clock(info.firstRecorded)}.` : " The map fills in from now on."}
          </p>
        </div>
      )}
      <footer className="footprint-status" aria-live="polite">
        <div>
          <span className={preview ? "footprint-demo" : ""}>
            {preview ? "Synthetic preview" : `Binance order book ±1%, ${rows}`}
          </span>
          <span>{error ?? status?.message ?? (preview ? "Demo data, nothing is recorded" : "Starting recorder…")}</span>
        </div>
        <div>
          <span>{info ? `${info.samples} books · ${info.trades.length} trade clusters in view` : ""}</span>
          <span>{info && info.reference > 0 ? `White ≈ ${formatPrice(info.reference)} resting · max ${formatPrice(info.maxQuantity)}` : ""}</span>
        </div>
        <p>
          Brightness = resting size (base asset) · White line = best ask, gray line = best bid · Bubbles = executed buys (green) / sells (red) ·
          Scroll or pinch to zoom · Drag to pan · Drag the price scale to stretch · Double-click the price scale for auto
        </p>
      </footer>
    </section>
  );
}
