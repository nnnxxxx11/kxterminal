import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  FeedStatus,
  Ticker,
  Timeframe,
  formatPct,
  formatPrice,
  getFeedStatus,
  getTickers,
  isTauri,
  onStatus,
  onTicker,
} from "./lib/market";
import { ChartView } from "./chart/ChartView";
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
const TIMEFRAMES: Timeframe[] = ["1s", "1m", "5m", "15m", "1h", "4h", "1d", "1w"];

/** localStorage can be unavailable (private mode, blocked); never let that break the app. */
const stored = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  },
};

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
  const [timeframe, setTimeframe] = useState<Timeframe>(() => {
    const saved = stored.get("kx.timeframe") as Timeframe | null;
    return saved && TIMEFRAMES.includes(saved) ? saved : "1m";
  });
  useEffect(() => stored.set("kx.timeframe", timeframe), [timeframe]);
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

  const t = tickers[active];

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">kxterminal</span>
        <span className="symbol">{active}</span>
        {t && (
          <span className="top-quote">
            <span>{formatPrice(t.last)}</span>
            <span className={t.changePct >= 0 ? "chg up" : "chg down"}>{formatPct(t.changePct)}</span>
          </span>
        )}
        <nav className="timeframes">
          {TIMEFRAMES.map((tf) => (
            <button key={tf} className={tf === timeframe ? "tf active" : "tf"} onClick={() => setTimeframe(tf)}>
              {tf}
            </button>
          ))}
        </nav>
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
        <ChartView symbol={active} timeframe={timeframe} hasFeed={LIVE.has(active)} />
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
