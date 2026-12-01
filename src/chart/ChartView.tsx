import { useEffect, useRef } from "react";
import { ChartEngine } from "./engine";
import { demoCandles } from "./demo";
import { Exchange, Timeframe, TIMEFRAME_MS, getCandles, isTauri, loadOlderCandles, onCandles } from "../lib/market";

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

  useEffect(() => {
    const engine = new ChartEngine(containerRef.current!);
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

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

  return <div ref={containerRef} className="chart-canvas" />;
}
