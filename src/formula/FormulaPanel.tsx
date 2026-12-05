import { useEffect, useMemo, useState } from "react";
import { formatPrice, instrumentKey, type Candle, type Instrument, type Timeframe } from "../lib/market";
import { formulaProblem, runFormula } from "./formula";
import { FormulaInput } from "./FormulaInput";
import { backtest, type BacktestResult } from "./backtest";
import { formulaStore, useFormulaStore } from "./store";
import { loadSeries, pool, type MarketRef } from "./series";

type Mode = "scan" | "backtest" | "alerts" | "saved" | "examples";
const EXAMPLES: [string, string][] = [
  ["ema(close, 20) crosses above sma(close, 50)", "Moving average cross"],
  ["rsi(14) < 30", "Oversold"],
  ["close > highest(high, 20)[1]", "Breakout above the last 20 bars"],
  ["close crosses above vwap and volume > sma(volume, 20) * 2", "VWAP reclaim on high volume"],
  ["macd crosses above macd.signal and close > ema(close, 200)", "MACD cross in an uptrend"],
  ["close < bb.lower(20, 2)", "Below the lower Bollinger band"],
  ["atr(14) / close * 100", "ATR in % (a number: plots a line)"],
  ["high - low > 2 * atr(14)", "Unusually big bar"],
  ["hour >= 8 and hour < 12 and close > open", "Rising bars in the morning"],
];
const pct = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}%`;
const WHEN = new Intl.DateTimeFormat(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const show = (v: number | null | undefined, bool: boolean) => (v == null ? "-" : bool ? (v === 1 ? "True" : "False") : formatPrice(v));

/** Bars since the condition was last true (0 = on the last bar), or null. */
const lastTrue = (v: (number | null)[]) => {
  for (let i = v.length - 1; i >= 0; i--) if (v[i] === 1) return v.length - 1 - i;
  return null;
};

type Props = {
  market: (MarketRef & { group: string }) | null;
  timeframe: Timeframe;
  markets: Instrument[];
  onPlot: (text: string) => void;
  onSelectMarket: (key: string) => void;
};

/** Formulas tab: write a rule once, then plot it, scan markets with it, backtest it or alert on it. */
export function FormulaPanel({ market, timeframe, markets, onPlot, onSelectMarket }: Props) {
  const store = useFormulaStore();
  const [text, setText] = useState(() => {
    try { return localStorage.getItem("kx.formulaDraft") ?? EXAMPLES[0][0]; } catch { return EXAMPLES[0][0]; }
  });
  useEffect(() => {
    try { localStorage.setItem("kx.formulaDraft", text); } catch { /* ignore */ }
  }, [text]);
  const [mode, setMode] = useState<Mode>("backtest");
  const problem = formulaProblem(text);

  // The chart's market and timeframe, refreshed every 10 s for the live result.
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    if (!market) return;
    let cancelled = false;
    const load = () =>
      loadSeries(market, timeframe)
        .then((c) => !cancelled && (setCandles(c), setLoadError(null)))
        .catch((e) => !cancelled && setLoadError(String(e)));
    setCandles(null);
    load();
    const t = setInterval(load, 10_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [market?.exchange, market?.symbol, timeframe]);

  const result = useMemo(() => {
    if (problem || !candles?.length) return null;
    try {
      return runFormula(text, candles);
    } catch {
      return null;
    }
  }, [text, candles, problem]);
  const isBool = result?.kind === "bool";
  const now = result?.v[result.v.length - 1];
  const ago = isBool && result ? lastTrue(result.v) : null;

  const [saving, setSaving] = useState<string | null>(null);

  return (
    <div className="formulas">
      <div className="formula-bar">
        <div className="formula-main">
          <FormulaInput value={text} onChange={setText} />
          <div className={problem ? "formula-status bad" : "formula-status"}>
            {problem ? problem.message
              : !market ? "Pick a market to see the result"
                : loadError ? `Could not load ${market.label}: ${loadError}`
                  : !result ? "Loading…"
                    : <>
                      On {market.label} {timeframe} now: <b className={isBool ? (now === 1 ? "up" : "") : ""}>{show(now, isBool)}</b>
                      {isBool && <> · {ago == null ? "not true in the loaded bars" : ago === 0 ? "true on the current bar" : `last true ${ago} bars ago`} · true on {result.v.filter((x) => x === 1).length} of {result.v.length} bars</>}
                    </>}
          </div>
        </div>
        <div className="formula-actions">
          <button className="row-action" disabled={!!problem} title="Add it to the chart as an indicator" onClick={() => onPlot(text)}>Plot on chart</button>
          {saving == null ? (
            <button className="row-action" disabled={!!problem} onClick={() => setSaving(store.formulas.find((f) => f.text === text)?.name ?? "")}>Save</button>
          ) : (
            <span className="formula-save">
              <input autoFocus placeholder="Name" value={saving} onChange={(e) => setSaving(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && saving.trim()) {
                    formulaStore.saveFormula(saving.trim(), text);
                    setSaving(null);
                  } else if (e.key === "Escape") setSaving(null);
                }} />
              <button className="row-action" disabled={!saving.trim()} onClick={() => { formulaStore.saveFormula(saving.trim(), text); setSaving(null); }}>Save</button>
            </span>
          )}
        </div>
      </div>

      <div className="formula-modes" role="tablist">
        {([["backtest", "Backtest"], ["scan", "Scan markets"], ["alerts", `Alerts${store.alerts.filter((a) => a.active).length ? ` ${store.alerts.filter((a) => a.active).length}` : ""}`], ["saved", `Saved${store.formulas.length ? ` ${store.formulas.length}` : ""}`], ["examples", "Examples"]] as [Mode, string][]).map(([m, label]) => (
          <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{label}</button>
        ))}
      </div>

      {mode === "backtest" && <BacktestView text={text} problem={!!problem} isBool={isBool} candles={candles} market={market} timeframe={timeframe} />}
      {mode === "scan" && <ScanView text={text} problem={!!problem} markets={markets} timeframe={timeframe} onSelectMarket={onSelectMarket} />}
      {mode === "alerts" && <AlertsView text={text} problem={!!problem} isBool={isBool} market={market} timeframe={timeframe} />}
      {mode === "saved" && (
        <div className="formula-list">
          {!store.formulas.length && <div className="muted">Nothing saved yet. Write a formula and press Save.</div>}
          {store.formulas.map((f) => (
            <div key={f.id} className="formula-row">
              <button className="link" onClick={() => setText(f.text)}><b>{f.name}</b> <code>{f.text}</code></button>
              <button className="row-action" onClick={() => formulaStore.removeFormula(f.id)}>Delete</button>
            </div>
          ))}
        </div>
      )}
      {mode === "examples" && (
        <div className="formula-list">
          {EXAMPLES.map(([f, what]) => (
            <div key={f} className="formula-row">
              <button className="link" onClick={() => setText(f)}><code>{f}</code> <span className="muted">{what}</span></button>
            </div>
          ))}
          <div className="muted formula-help">
            Prices: open, high, low, close, volume, hl2. Bars back: close[1]. Maths: + − * /. Compare: &lt; &gt; = and crosses above / below.
            Combine: and, or, not. Every indicator by name, e.g. rsi(14), macd.signal(12, 26, 9), bb.upper(20, 2), supertrend(10, 3). Start typing for suggestions.
          </div>
        </div>
      )}
    </div>
  );
}

function BacktestView({ text, problem, isBool, candles, market, timeframe }: {
  text: string; problem: boolean; isBool: boolean; candles: Candle[] | null; market: MarketRef | null; timeframe: Timeframe;
}) {
  const [side, setSide] = useState<"long" | "short">("long");
  const [exit, setExit] = useState("");
  const [stop, setStop] = useState("1");
  const [target, setTarget] = useState("2");
  const [fee, setFee] = useState("0.05");
  const [res, setRes] = useState<{ r: BacktestResult; c: Candle[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const exitProblem = exit.trim() ? formulaProblem(exit) : null;
  const num = (s: string) => (s.trim() === "" || Number(s) <= 0 ? null : Number(s));

  const run = () => {
    if (!candles) return;
    try {
      const entry = runFormula(text, candles);
      if (entry.kind !== "bool") throw new Error("The entry must be a condition, like close > open");
      const ex = exit.trim() ? runFormula(exit, candles) : null;
      if (ex && ex.kind !== "bool") throw new Error("The exit must be a condition");
      if (!ex && !num(stop) && !num(target)) throw new Error("Give an exit: a condition, a stop loss or a take profit");
      setRes({ r: backtest(candles, entry.v, { side, exit: ex?.v ?? null, stopPct: num(stop), targetPct: num(target), feePct: Number(fee) || 0 }), c: candles });
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setRes(null);
    }
  };

  const r = res?.r;
  return (
    <div className="backtest">
      <div className="backtest-form">
        <span className="seg mini">
          <button className={side === "long" ? "on" : ""} onClick={() => setSide("long")}>Long</button>
          <button className={side === "short" ? "on" : ""} onClick={() => setSide("short")}>Short</button>
        </span>
        <span className="muted">when the formula is true, exit</span>
        <div className="backtest-exit"><FormulaInput value={exit} onChange={setExit} placeholder="when this is true (optional), e.g. rsi(14) > 70" /></div>
        <label>SL %<input inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value)} /></label>
        <label>TP %<input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} /></label>
        <label>Fee %<input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} title="Per side (entry and exit)" /></label>
        <button className="row-action primary" disabled={problem || !isBool || !!exitProblem || !candles} onClick={run}>
          Run on {market?.label ?? "-"} {timeframe}{candles ? ` (${candles.length} bars)` : ""}
        </button>
      </div>
      {!problem && !isBool && candles && <div className="muted">The formula is a number. A backtest needs a condition, like close &gt; ema(close, 50).</div>}
      {exitProblem && <div className="formula-status bad">Exit: {exitProblem.message}</div>}
      {err && <div className="formula-status bad">{err}</div>}
      {r && res && (
        <div className="backtest-result">
          <div className="backtest-stats">
            <span>Trades <b>{r.trades.length}</b></span>
            <span>Win rate <b>{r.trades.length ? `${Math.round(r.winRate * 100)}%` : "-"}</b></span>
            <span>Net <b className={r.netPct >= 0 ? "up" : "down"}>{pct(r.netPct)}</b></span>
            <span>Avg trade <b className={r.avgPct >= 0 ? "up" : "down"}>{r.trades.length ? pct(r.avgPct) : "-"}</b></span>
            <span>Profit factor <b>{r.profitFactor == null ? "∞" : r.trades.length ? r.profitFactor.toFixed(2) : "-"}</b></span>
            <span>Max drawdown <b>{r.trades.length ? `${r.maxDrawdownPct.toFixed(2)}%` : "-"}</b></span>
            <span>Buy and hold <b className={r.holdPct >= 0 ? "up" : "down"}>{pct(r.holdPct)}</b></span>
          </div>
          {r.equity.length > 1 && <Equity points={r.equity} />}
          <div className="backtest-trades">
            <table className="grid">
              <thead><tr><th>Entry</th><th className="r">Price</th><th>Exit</th><th className="r">Price</th><th>By</th><th className="r">Result</th></tr></thead>
              <tbody>
                {r.trades.slice(-50).reverse().map((t, i) => (
                  <tr key={i}>
                    <td>{WHEN.format(res.c[t.entryIndex].time)}</td>
                    <td className="r">{formatPrice(t.entry)}</td>
                    <td>{WHEN.format(res.c[t.exitIndex].time)}</td>
                    <td className="r">{formatPrice(t.exit)}</td>
                    <td>{t.reason === "stop" ? "Stop loss" : t.reason === "target" ? "Take profit" : t.reason === "exit" ? "Exit rule" : "Still open"}</td>
                    <td className={`r ${t.pct >= 0 ? "up" : "down"}`}>{pct(t.pct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="muted formula-help">Signals are read on a closed bar and filled at the next bar's open. When stop and target are both inside one bar, the stop counts. Past results on {res.c.length} loaded bars; no guarantee for the future.</div>
        </div>
      )}
    </div>
  );
}

/** Equity curve after each trade. */
function Equity({ points }: { points: number[] }) {
  const all = [1, ...points];
  const lo = Math.min(...all), hi = Math.max(...all);
  const w = 300, h = 48;
  const d = all.map((v, i) => `${i ? "L" : "M"}${((i / (all.length - 1)) * w).toFixed(1)},${(h - ((v - lo) / (hi - lo || 1)) * h).toFixed(1)}`).join("");
  const up = all[all.length - 1] >= 1;
  return (
    <svg className="equity" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-label="Equity curve">
      <path d={d} fill="none" stroke={up ? "var(--up)" : "var(--down)"} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

type ScanRow = { key: string; inst: Instrument; value: number | null; bool: boolean; ago: number | null; price: number | null; error?: string };

function ScanView({ text, problem, markets, timeframe, onSelectMarket }: {
  text: string; problem: boolean; markets: Instrument[]; timeframe: Timeframe; onSelectMarket: (key: string) => void;
}) {
  const [rows, setRows] = useState<ScanRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const list = markets.filter((m) => m.symbol);
  const scan = async () => {
    setBusy(true);
    setRows(null);
    const out = await pool(list, 3, async (inst): Promise<ScanRow> => {
      const key = instrumentKey(inst);
      try {
        const c = await loadSeries({ exchange: inst.exchange, symbol: inst.symbol!, label: inst.label }, timeframe);
        const r = runFormula(text, c);
        const bool = r.kind === "bool";
        return { key, inst, value: r.v[r.v.length - 1] ?? null, bool, ago: bool ? lastTrue(r.v) : null, price: c[c.length - 1]?.close ?? null };
      } catch (e) {
        return { key, inst, value: null, bool: false, ago: null, price: null, error: e instanceof Error ? e.message : String(e) };
      }
    });
    // Matches first (most recent first), then by value.
    out.sort((a, b) => (a.bool && b.bool ? (a.ago ?? 1e9) - (b.ago ?? 1e9) : (b.value ?? -Infinity) - (a.value ?? -Infinity)));
    setRows(out);
    setBusy(false);
  };
  const hits = rows?.filter((r) => r.bool && r.value === 1).length ?? 0;
  return (
    <div className="scan">
      <div className="backtest-form">
        <button className="row-action primary" disabled={problem || busy || !list.length} onClick={scan}>
          {busy ? "Scanning…" : `Scan ${list.length} markets on ${timeframe}`}
        </button>
        {rows && <span className="muted">{rows.some((r) => r.bool) ? `${hits} match now` : "Sorted by value"}</span>}
        <span className="muted">Uses your watchlist. IG markets load history the first time, which counts toward IG's weekly allowance.</span>
      </div>
      {rows && (
        <table className="grid">
          <thead><tr><th>Market</th><th>Group</th><th className="r">Last price</th><th className="r">Now</th><th>Last true</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={r.bool && r.value === 1 ? "scan-hit" : ""}>
                <td><button className="link" onClick={() => onSelectMarket(r.key)}>{r.inst.label}</button></td>
                <td className="muted">{r.inst.group}</td>
                <td className="r">{r.price != null ? formatPrice(r.price) : "-"}</td>
                <td className={`r ${r.bool && r.value === 1 ? "up" : ""}`}>{r.error ? <span className="down" title={r.error}>error</span> : show(r.value, r.bool)}</td>
                <td className="muted">{r.bool ? (r.ago == null ? "not in loaded bars" : r.ago === 0 ? "now" : `${r.ago} bars ago`) : "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function AlertsView({ text, problem, isBool, market, timeframe }: {
  text: string; problem: boolean; isBool: boolean; market: MarketRef | null; timeframe: Timeframe;
}) {
  const { alerts } = useFormulaStore();
  const [once, setOnce] = useState(false);
  return (
    <div className="formula-list">
      <div className="backtest-form">
        <button className="row-action primary" disabled={problem || !isBool || !market}
          onClick={() => market && formulaStore.addAlert({ text, exchange: market.exchange, symbol: market.symbol, label: market.label, timeframe, once })}>
          Alert me on {market?.label ?? "-"} {timeframe}
        </button>
        <label className="paper-mode"><input type="checkbox" checked={once} onChange={(e) => setOnce(e.target.checked)} /> Only once</label>
        <span className="muted">Checked on every closed bar while the app is open. Sends a desktop notification, a toast and the alert sound.</span>
      </div>
      {!problem && !isBool && <div className="muted">Alerts need a condition, like rsi(14) &lt; 30.</div>}
      {!alerts.length && <div className="muted">No formula alerts yet.</div>}
      {alerts.map((a) => (
        <div key={a.id} className="formula-row">
          <label className="paper-mode"><input type="checkbox" checked={a.active} onChange={(e) => formulaStore.updateAlert(a.id, { active: e.target.checked })} /></label>
          <span className="formula-alert-text"><b>{a.label} {a.timeframe}</b> <code>{a.text}</code></span>
          <span className="muted">{a.once ? "once" : "every bar"}{a.firedAt ? ` · last fired ${WHEN.format(a.firedAt)}` : ""}</span>
          <button className="row-action" onClick={() => formulaStore.removeAlert(a.id)}>Delete</button>
        </div>
      ))}
    </div>
  );
}
