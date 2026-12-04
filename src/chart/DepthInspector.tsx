import { X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { demoDepth, heatCells, formatDepthQuantity, inspectDepth, onDepthStatus, setDepthTarget, type DepthInspection, type DepthStatus } from "../lib/depth";
import { formatPrice, isTauri, type Exchange, type Timeframe } from "../lib/market";

type Props = {
  exchange: Exchange; symbol: string | null; label: string; timeframe: Timeframe; selectedTime: number | null;
  latest: () => { time: number; price: number } | null;
  onFollow: () => void; onClose: () => void;
};
const timeText = (t: number) => new Date(t).toLocaleTimeString("en-GB", { hour12: false, timeZone: "UTC" });
export function DepthInspector({ exchange, symbol, label, timeframe, selectedTime, latest, onFollow, onClose }: Props) {
  const [data, setData] = useState<DepthInspection | null>(null);
  const [status, setStatus] = useState<DepthStatus | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clock, setClock] = useState(Date.now());
  const supported = exchange === "binance" && !!symbol;
  const preview = !isTauri();

  useEffect(() => {
    setStatus(null); setRecordError(null);
    if (!supported || preview) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    onDepthStatus((next) => { if (!cancelled && next.symbol === symbol) setStatus(next); }).then((un) => {
      if (cancelled) { un(); return; }
      unlisten = un;
      setDepthTarget(symbol).catch((e) => { if (!cancelled) setRecordError(String(e)); });
    }).catch((e) => { if (!cancelled) setRecordError(String(e)); });
    return () => { cancelled = true; unlisten?.(); void setDepthTarget(null).catch(() => {}); };
  }, [symbol, supported, preview]);

  useEffect(() => {
    setData(null); setError(null);
    if (!supported || !symbol) return;
    let cancelled = false, inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      const current = latest();
      const start = selectedTime ?? current?.time;
      if (start == null) return;
      inFlight = true;
      try {
        const result = preview ? demoDepth(symbol, start, timeframe, current?.price ?? 60_000) : await inspectDepth(exchange, symbol, start, timeframe);
        if (!cancelled) { setData(result); setClock(Date.now()); setError(null); }
      } catch (e) { if (!cancelled) setError(String(e)); }
      finally { inFlight = false; }
    };
    const timeout = setTimeout(refresh, 100);
    const interval = setInterval(refresh, 1000);
    return () => { cancelled = true; clearTimeout(timeout); clearInterval(interval); };
  }, [exchange, symbol, timeframe, selectedTime, supported, preview, latest]);

  const book = data?.book;
  const cells = data ? heatCells(data) : [];
  const quantityMax = book ? Math.max(...book.bids.map((l) => l.quantity), ...book.asks.map((l) => l.quantity)) : 1;
  const stale = !preview && selectedTime == null && book && clock - book.time > 5000;
  return <aside className="depth-inspector" aria-label="Candle depth inspector">
    <header><div><h3>Heatmap & order book</h3></div><button aria-label="Close depth inspector" onClick={onClose}><X aria-hidden /></button></header>
    <div className="depth-content">
      <div className="depth-market"><strong>{label}</strong><span>{supported ? "Binance spot · Top 20" : "Depth unavailable"}</span></div>
      {!supported ? <p className="depth-empty">Order-book depth is currently supported on Binance spot charts. This broker chart provides quotes, not recorded market depth.</p> : <>
        <p className="depth-status" role="status">{preview ? "Synthetic preview · no exchange depth" : recordError ?? error ?? status?.message ?? "Starting local depth recording…"}</p>
        <div className="depth-selection"><span>{selectedTime == null ? "Following latest candle" : "Hovered candle"}</span>
          <button onClick={onFollow} disabled={selectedTime == null}>Follow latest</button></div>
        {data && <div className="depth-range">{new Date(data.start).toLocaleDateString("en-GB", { timeZone: "UTC" })} · {timeText(data.start)}-{timeText(data.end)} UTC · {timeframe}</div>}
        {!data ? <p className="depth-empty">{error ? "Depth could not be loaded." : "Loading candle depth…"}</p> : !book ? <p className="depth-empty">No depth was recorded during this candle. Recording starts while this view is open. Hover a recent candle as new snapshots arrive.</p> : <>
          <div className="depth-section-title"><h4>Resting liquidity</h4><span>{data.count.toLocaleString()} observations</span></div>
          <div className="depth-heatmap">
            <div className="depth-price-range"><span>{formatPrice(data.high)}</span><span>{formatPrice(data.low)}</span></div>
            <svg viewBox="0 0 260 144" role="img" aria-label={`${preview ? "Synthetic" : "Recorded"} liquidity heatmap for candle at ${timeText(data.start)} UTC`} preserveAspectRatio="none">
              <rect width="260" height="144" fill="#090909" />
              {cells.map((cell) => <rect key={`${cell.time}-${cell.row}`} x={cell.x} y={cell.y} width={cell.width} height={4.5} fill="#ffffff" opacity={cell.opacity}>
                <title>{timeText(cell.time)} UTC · {cell.quantity.toFixed(5)} base quantity</title></rect>)}
            </svg>
          </div>
          <div className="depth-heat-legend"><span>{timeText(data.start)}</span><span>Brighter = more resting size</span><span>{timeText(data.end)}</span></div>
          <p className="depth-help">{preview ? "Illustrative data only." : `1s observations · ${data.columns.length < data.count ? "time-sampled view · " : ""}gaps stay empty.`} Depth covers only the nearest 20 prices on each side.</p>
          <div className="depth-section-title"><h4>Last book in candle</h4><span>{timeText(book.time)} UTC</span></div>
          <div className="depth-spread"><span>Spread {formatPrice(book.asks[0].price - book.bids[0].price)}</span><span>{preview ? "Synthetic" : stale ? "Stale · not live" : selectedTime == null ? "Observed locally" : "Recorded"}</span></div>
          <table className="depth-book"><caption>Resting quantities, in base asset units</caption><thead><tr><th>Bid size</th><th>Bid price</th><th>Ask price</th><th>Ask size</th></tr></thead>
            <tbody>{Array.from({ length: Math.max(book.bids.length, book.asks.length) }, (_, i) => {
              const bid = book.bids[i], ask = book.asks[i];
              return <tr key={i}><td className="depth-size"><span style={{ width: `${(bid?.quantity ?? 0) / quantityMax * 100}%` }} />{bid ? formatDepthQuantity(bid.quantity) : "-"}</td>
                <td>{bid ? formatPrice(bid.price) : "-"}</td><td>{ask ? formatPrice(ask.price) : "-"}</td>
                <td className="depth-size"><span style={{ width: `${(ask?.quantity ?? 0) / quantityMax * 100}%` }} />{ask ? formatDepthQuantity(ask.quantity) : "-"}</td></tr>;
            })}</tbody></table>
        </>}
        <p className="depth-help">Hover a candle to inspect it. Missing historical depth is never generated from candle volume. {preview ? "Desktop mode records actual snapshots locally." : "Depth is recorded only while enabled; stored snapshots remain after closing this view."}</p>
      </>}
    </div>
  </aside>;
}
