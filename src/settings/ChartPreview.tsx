import { useEffect, useRef } from "react";
import { ChartEngine } from "../chart/engine";
import type { ChartStyle } from "../chart/style";
import type { Candle } from "../lib/market";

const TF = 3_600_000;

/** A fixed set of hourly candles so the preview looks the same every time. */
function sampleCandles(): Candle[] {
  const out: Candle[] = [];
  const start = Date.UTC(2026, 0, 5);
  let price = 100;
  for (let i = 0; i < 60; i++) {
    const drift = Math.sin(i / 7) * 0.9 + Math.sin(i * 1.9) * 0.6;
    const open = price;
    const close = open + drift;
    const high = Math.max(open, close) + 0.25 + Math.abs(Math.sin(i * 2.7)) * 0.6;
    const low = Math.min(open, close) - 0.25 - Math.abs(Math.cos(i * 1.3)) * 0.6;
    out.push({ time: start + i * TF, open, high, low, close, volume: 400 + Math.abs(Math.sin(i * 0.8)) * 900 });
    price = close;
  }
  return out;
}

/** Live preview of the chart settings, drawn by the real chart engine. */
export function ChartPreview({ style }: { style: ChartStyle }) {
  const ref = useRef<HTMLDivElement>(null);
  const engine = useRef<ChartEngine | null>(null);

  useEffect(() => {
    const e = new ChartEngine(ref.current!);
    e.setLabel({ symbol: "SAMPLE", timeframe: "1h", source: "" });
    e.setData(sampleCandles(), TF);
    engine.current = e;
    return () => {
      e.destroy();
      engine.current = null;
    };
  }, []);

  useEffect(() => engine.current?.setStyle(style), [style]);

  return <div className="chart-preview" ref={ref} aria-label="Chart preview" role="img" />;
}
