import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./App.css";

type AppInfo = { name: string; version: string };

// Placeholder symbols until the data engine (milestone 1) is wired up.
const WATCHLIST = [
  { group: "Crypto", symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"] },
  { group: "Forex", symbols: ["EUR/USD", "GBP/USD", "USD/JPY"] },
  { group: "Metals", symbols: ["XAU/USD", "XAG/USD"] },
  { group: "Oil", symbols: ["WTI", "BRENT"] },
];

function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [active, setActive] = useState("BTCUSDT");

  useEffect(() => {
    invoke<AppInfo>("app_info").then(setInfo).catch(() => setInfo(null));
  }, []);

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
              <button
                key={s}
                className={s === active ? "row active" : "row"}
                onClick={() => setActive(s)}
              >
                <span>{s}</span>
                <span className="muted">—</span>
              </button>
            ))}
          </section>
        ))}
      </aside>

      <main className="chart">
        <div className="chart-empty">
          <div className="chart-symbol">{active}</div>
          <div className="muted">Chart engine coming in milestone 2</div>
        </div>
      </main>

      <footer className="statusbar">
        <span className="dot" /> No data feeds connected
        <span className="spacer" />
        {info ? `${info.name} v${info.version}` : "web preview"}
      </footer>
    </div>
  );
}

export default App;
