import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Candle,
  FeedStatus,
  Ticker,
  formatCompact,
  formatPct,
  formatPrice,
  getCandles,
  getFeedStatus,
  getTickers,
  isTauri,
  onCandles,
  onStatus,
  onTicker,
} from "./lib/market";
import "./App.css";

type AppInfo = { name: string; version: string };

// Crypto symbols are live from Binance. FX, metals and oil arrive in Milestone 3.
const WATCHLIST = [
  { group: "Crypto", live: true, symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"] },
  { group: "Forex", live: false, symbols: ["EUR/USD", "GBP/USD", "USD/JPY"] },
  { group: "Metals", live: false, symbols: ["XAU/USD", "XAG/USD"] },
  { group: "Oil", live: false, symbols: ["WTI", "BRENT"] },
];
const LIVE = new Set(WATCHLIST.filter((g) => g.live).flatMap((g) => g.symbols));

function statusText(s: FeedStatus | null): string {
  if (!isTauri()) return "Web preview: no data feeds";
  if (!s) return "Starting feeds…";
  switch (s.state) {
    case "connecting":
      return "Binance: connecting…";
    case "live":
      return "Binance: live";
    case "reconnecting":
      return `Binance: reconnecting in ${s.retryInSecs}s (${s.reason})`;
  }
}

/** Remembers the previous value so prices can flash up/down on change. */
function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);
  useEffect(() => {
    ref.current = value;
  });
  return ref.current;
}

function PriceCell({ ticker }: { ticker?: Ticker }) {
  const prev = usePrevious(ticker?.last);
  if (!ticker) return <span className="muted">—</span>;
  const tick = prev === undefined || prev === ticker.last ? "" : ticker.last > prev ? "tick-up" : "tick-down";
  return (
    <span className="quote">
      <span key={ticker.last} className={`price ${tick}`}>{formatPrice(ticker.last)}</span>
      <span className={ticker.changePct >= 0 ? "chg up" : "chg down"}>{formatPct(ticker.changePct)}</span>
    </span>
  );
}

function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [active, setActive] = useState("BTCUSDT");
  const [tickers, setTickers] = useState<Record<string, Ticker>>({});
  const [status, setStatus] = useState<FeedStatus | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [candleError, setCandleError] = useState<string | null>(null);

  // App info, feed status and live tickers.
  useEffect(() => {
    if (!isTauri()) return;
    invoke<AppInfo>("app_info").then(setInfo).catch(() => {});
    getFeedStatus().then((s) => s[0] && setStatus(s[0]));
    getTickers().then((ts) =>
      setTickers((prev) => ({ ...Object.fromEntries(ts.map((t) => [t.symbol, t])), ...prev })),
    );
    const subs = [
      onTicker((t) => setTickers((prev) => ({ ...prev, [t.symbol]: t }))),
      onStatus(setStatus),
    ];
    return () => subs.forEach((p) => p.then((un) => un()));
  }, []);

  // 1m candles for the active symbol: history once, then live updates.
  useEffect(() => {
    setCandles([]);
    setCandleError(null);
    if (!isTauri() || !LIVE.has(active)) return;
    let cancelled = false;
    getCandles(active, "1m")
      .then((c) => !cancelled && setCandles(c))
      .catch((e) => !cancelled && setCandleError(String(e)));
    const sub = onCandles((updates) => {
      const u = updates.find((x) => x.symbol === active && x.timeframe === "1m");
      if (!u || cancelled) return;
      setCandles((prev) => {
        if (prev.length === 0) return prev;
        const last = prev[prev.length - 1];
        if (u.candle.time === last.time) return [...prev.slice(0, -1), u.candle];
        if (u.candle.time > last.time) return [...prev, u.candle];
        return prev;
      });
    });
    return () => {
      cancelled = true;
      sub.then((un) => un());
    };
  }, [active]);

  const t = tickers[active];
  const last = candles[candles.length - 1];

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">kxterminal</span>
        <span className="symbol">{active}</span>
      </header>

      <aside className="watchlist">
        <div className="panel-title">Watchlist</div>
        {WATCHLIST.map((g) => (
          <section key={g.group}>
            <div className="group">{g.group}</div>
            {g.symbols.map((s) => (
              <button key={s} className={s === active ? "row active" : "row"} onClick={() => setActive(s)}>
                <span>{s}</span>
                <PriceCell ticker={tickers[s]} />
              </button>
            ))}
          </section>
        ))}
      </aside>

      <main className="chart">
        <div className="chart-empty">
          <div className="chart-symbol">{active}</div>
          {t ? (
            <>
              <div className="hero-price">{formatPrice(t.last)}</div>
              <div className={t.changePct >= 0 ? "chg up" : "chg down"}>{formatPct(t.changePct)} 24h</div>
              <div className="stats">
                <span>H {formatPrice(t.high)}</span>
                <span>L {formatPrice(t.low)}</span>
                <span>Vol {formatCompact(t.quoteVolume)} USDT</span>
              </div>
            </>
          ) : (
            <div className="muted">{LIVE.has(active) ? "Waiting for data…" : "Forex, metals and oil arrive in milestone 3"}</div>
          )}
          {last && (
            <div className="stats muted">
              <span>{candles.length} × 1m candles</span>
              <span>
                O {formatPrice(last.open)} H {formatPrice(last.high)} L {formatPrice(last.low)} C {formatPrice(last.close)}
              </span>
            </div>
          )}
          {candleError && <div className="error">{candleError}</div>}
          <div className="muted hint">Chart engine coming in milestone 2</div>
        </div>
      </main>

      <footer className="statusbar">
        <span className={status?.state === "live" ? "dot live" : "dot"} /> {statusText(status)}
        <span className="spacer" />
        {info ? `${info.name} v${info.version}` : "web preview"}
      </footer>
    </div>
  );
}

export default App;
