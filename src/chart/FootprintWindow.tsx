import { useState } from "react";
import { FootprintView } from "./FootprintView";
import {
  TIMEFRAME_MS,
  isTauri,
  type Exchange,
  type Timeframe,
} from "../lib/market";
import "../App.css";
export function FootprintWindow() {
  const query = new URLSearchParams(window.location.search);
  const exchange: Exchange =
    query.get("exchange") === "ig"
      ? "ig"
      : query.get("exchange") === "capital"
        ? "capital"
        : "binance";
  const [symbol, setSymbol] = useState(query.get("symbol") ?? "BTCUSDT"),
    [draft, setDraft] = useState(symbol);
  const requested = query.get("timeframe") as Timeframe;
  const [timeframe, setTimeframe] = useState<Timeframe>(
    requested in TIMEFRAME_MS ? requested : "1m",
  );
  return (
    <main className="footprint-detached">
      <header className="footprint-window-bar">
        <strong>
          kxterminal <span>Footprint</span>
        </strong>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const next = draft.trim().toUpperCase();
            if (/^[A-Z0-9]{2,30}$/.test(next)) setSymbol(next);
          }}
        >
          <input
            aria-label="Footprint symbol"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit">Load market</button>
        </form>
        <select
          aria-label="Footprint timeframe"
          value={timeframe}
          onChange={(e) => setTimeframe(e.target.value as Timeframe)}
        >
          {(
            ["1s", "1m", "5m", "15m", "1h", "4h", "1d", "1w"] as Timeframe[]
          ).map((tf) => (
            <option key={tf}>{tf}</option>
          ))}
        </select>
        <span>{isTauri() ? "Local trade history" : "Synthetic preview"}</span>
      </header>
      <FootprintView
        exchange={exchange}
        symbol={symbol}
        label={symbol}
        timeframe={timeframe}
      />
    </main>
  );
}
