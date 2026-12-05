import { useState } from "react";
import { formatPrice } from "../lib/market";
import { DEFAULT_BALANCE, paper, paperPnl, usePaper, type Side } from "./paper";

const usd = (v: number, sign = false) =>
  `${v < 0 ? "−" : sign ? "+" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (ms: number) => {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));

type Props = {
  /** Market on the chart: key (instrumentKey), label and its current price (replay or live). */
  market: { key: string; label: string; price: number | null } | null;
  paperMode: boolean;
  onPaperMode: (on: boolean) => void;
  onSelectMarket?: (key: string) => void;
};

/** Paper account: order form for the chart's market, open positions, closed trades and stats. */
export function PaperPanel({ market, paperMode, onPaperMode, onSelectMarket }: Props) {
  const st = usePaper();
  const [size, setSize] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [resetTo, setResetTo] = useState<string | null>(null);
  const openPnl = paper.openPnl(st);
  const closed = st.history;
  const wins = closed.filter((t) => t.pnl > 0).length;
  const net = st.balance - st.startBalance;
  // While the chart replays this market, trade at the replayed price.
  const replaying = !!market && paper.isReplaying(market.key);
  const price = market ? (replaying ? paper.prices[market.key] ?? null : market.price) : null;
  const shownSize = size || (market && price ? String(st.sizes[market.key] ?? 10 ** Math.floor(Math.log10(10_000 / price))) : "");

  const order = (side: Side) => {
    if (!market || price == null) return;
    const err = paper.open({
      key: market.key, label: market.label, side, size: Number(shownSize), price,
      time: paper.timeFor(market.key), stop: num(stop), target: num(target),
    });
    setNote(err ?? `Filled: ${side === "buy" ? "bought" : "sold"} ${shownSize} ${market.label} at ${formatPrice(price)}`);
    if (!err) {
      setStop("");
      setTarget("");
    }
  };

  return (
    <div className="paper">
      <div className="paper-top">
        <div className="paper-stats">
          <span>Balance <b>{usd(st.balance)}</b></span>
          <span>Equity <b>{usd(st.balance + openPnl)}</b></span>
          <span>Open P&L <b className={openPnl >= 0 ? "up" : "down"}>{usd(openPnl, true)}</b></span>
          <span>Net <b className={net >= 0 ? "up" : "down"}>{usd(net, true)}</b></span>
          <span>Win rate <b>{closed.length ? `${Math.round((wins / closed.length) * 100)}%` : "-"}</b> <span className="muted">({closed.length} trades)</span></span>
        </div>
        <label className="paper-mode">
          <input type="checkbox" checked={paperMode} onChange={(e) => onPaperMode(e.target.checked)} />
          Chart Buy / Sell buttons trade on paper
        </label>
        {resetTo == null ? (
          <button className="row-action" onClick={() => setResetTo(String(st.startBalance))}>Reset account</button>
        ) : (
          <span className="paper-reset">
            Start with $
            <input aria-label="Starting balance" value={resetTo} onChange={(e) => setResetTo(e.target.value)} />
            <button className="row-action armed" onClick={() => {
              paper.reset(Number(resetTo) > 0 ? Number(resetTo) : DEFAULT_BALANCE);
              setResetTo(null);
              setNote("Paper account reset");
            }}>Reset, clear all trades</button>
            <button className="row-action" onClick={() => setResetTo(null)}>Cancel</button>
          </span>
        )}
      </div>

      <div className="paper-body">
        <form className="paper-ticket" onSubmit={(e) => e.preventDefault()}>
          <div className="paper-market">
            <b>{market?.label ?? "No market"}</b>
            <span className="muted">{price != null ? formatPrice(price) : "no price yet"}{replaying ? " · replay" : ""}</span>
          </div>
          <label>Size<input inputMode="decimal" value={shownSize} onChange={(e) => setSize(e.target.value)} /></label>
          <label>Stop loss<input inputMode="decimal" placeholder="optional" value={stop} onChange={(e) => setStop(e.target.value)} /></label>
          <label>Take profit<input inputMode="decimal" placeholder="optional" value={target} onChange={(e) => setTarget(e.target.value)} /></label>
          <div className="paper-buttons">
            <button className="paper-sell" disabled={price == null} onClick={() => order("sell")}>Sell</button>
            <button className="paper-buy" disabled={price == null} onClick={() => order("buy")}>Buy</button>
          </div>
          {note && <div className="muted paper-note">{note}</div>}
          <div className="muted paper-note">Simulated fills at the chart price. No broker, no real money. Drag the paper SL / TP lines on the chart to move them.</div>
        </form>

        <div className="paper-tables">
          <table className="grid">
            <thead>
              <tr><th>Market</th><th>Side</th><th className="r">Size</th><th className="r">Entry</th><th className="r">Price</th><th className="r">Stop</th><th className="r">Target</th><th className="r">P&L</th><th>Opened</th><th /></tr>
            </thead>
            <tbody>
              {!st.positions.length && <tr><td colSpan={10} className="muted">No open paper positions</td></tr>}
              {st.positions.map((p) => {
                const now = paper.prices[p.key];
                const pnl = now ? paperPnl(p.label, p.side, p.size, p.entry, now) : 0;
                return (
                  <tr key={p.id}>
                    <td><button className="link" onClick={() => onSelectMarket?.(p.key)}>{p.label}</button></td>
                    <td className={p.side === "buy" ? "up" : "down"}>{p.side === "buy" ? "Buy" : "Sell"}</td>
                    <td className="r">{p.size}</td>
                    <td className="r">{formatPrice(p.entry)}</td>
                    <td className="r">{now ? formatPrice(now) : "-"}</td>
                    <td className="r">{p.stop != null ? formatPrice(p.stop) : "-"}</td>
                    <td className="r">{p.target != null ? formatPrice(p.target) : "-"}</td>
                    <td className={`r ${pnl >= 0 ? "up" : "down"}`}>{usd(pnl, true)}</td>
                    <td>{when(p.openedAt)}{p.replay ? " · replay" : ""}</td>
                    <td><button className="row-action" disabled={!now} onClick={() => paper.close(p.id)}>Close</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {closed.length > 0 && (
            <table className="grid paper-history">
              <thead>
                <tr><th>Closed</th><th>Market</th><th>Side</th><th className="r">Size</th><th className="r">Entry</th><th className="r">Exit</th><th>By</th><th className="r">P&L</th></tr>
              </thead>
              <tbody>
                {closed.slice(0, 50).map((t) => (
                  <tr key={t.id}>
                    <td>{when(t.closedAt)}{t.replay ? " · replay" : ""}</td>
                    <td>{t.label}</td>
                    <td className={t.side === "buy" ? "up" : "down"}>{t.side === "buy" ? "Buy" : "Sell"}</td>
                    <td className="r">{t.size}</td>
                    <td className="r">{formatPrice(t.entry)}</td>
                    <td className="r">{formatPrice(t.exit)}</td>
                    <td>{t.reason === "stop" ? "Stop loss" : t.reason === "target" ? "Take profit" : "You"}</td>
                    <td className={`r ${t.pnl >= 0 ? "up" : "down"}`}>{usd(t.pnl, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
