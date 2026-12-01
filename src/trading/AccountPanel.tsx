import { useCallback, useEffect, useState } from "react";
import {
  AccountHistory,
  AccountSnapshot,
  DealResult,
  Ticker,
  cancelOrder,
  closePosition,
  formatPrice,
  getAccount,
  getHistory,
  isTauri,
  positionPnl,
  symbolKey,
} from "../lib/market";

type Tab = "positions" | "orders" | "history" | "activity";

type Props = {
  /** Live tickers keyed by symbolKey, for live P&L. */
  tickers: Record<string, Ticker>;
  /** Whether IG is configured; the panel shows a hint otherwise. */
  igReady: boolean;
  /** Jump the chart to a market. */
  onSelectMarket?: (epic: string) => void;
};

const POLL_MS = 10_000;
const HISTORY_DAYS = 30;

const money = (v: number, ccy: string) =>
  `${v < 0 ? "−" : ""}${ccy}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ccySymbol = (c: string) => ({ EUR: "€", USD: "$", GBP: "£", E: "€", $: "$" })[c] ?? (c ? `${c} ` : "");
const time = (ms: number | null) => {
  if (ms == null) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const px = (v: number | null) => (v == null ? "—" : formatPrice(v));

/** Preview data so the panel can be designed without an IG connection. */
const PREVIEW: AccountSnapshot = {
  accountId: "PREVIEW",
  currency: "EUR",
  balance: 9010.56,
  available: 6340.1,
  profitLoss: 0,
  demo: true,
  positions: [
    {
      dealId: "P1",
      epic: "EUR/USD",
      name: "EUR/USD",
      side: "buy",
      size: 1,
      level: 1.0912,
      stop: 1.0895,
      limit: 1.095,
      bid: 1.09187,
      offer: 1.09196,
      createdUtc: Date.now() - 3_600_000,
      valuePerUnit: 91_580,
    },
  ],
  orders: [
    {
      dealId: "O1",
      epic: "Gold",
      name: "Spot Gold",
      side: "sell",
      size: 0.5,
      orderType: "limit",
      level: 3700,
      stop: 3720,
      limit: 3650,
      bid: 3663.4,
      offer: 3663.7,
      createdUtc: Date.now() - 600_000,
      goodTill: null,
    },
  ],
};

/** Button that needs a second click within a few seconds, so nothing closes by accident. */
function ConfirmButton({ label, confirm, onConfirm, disabled }: { label: string; confirm: string; onConfirm: () => void; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      className={armed ? "row-action armed" : "row-action"}
      disabled={disabled}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    >
      {armed ? confirm : label}
    </button>
  );
}

export function AccountPanel({ tickers, igReady, onSelectMarket }: Props) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem("kx.panel") !== "closed";
    } catch {
      return true;
    }
  });
  const [tab, setTab] = useState<Tab>("positions");
  const [account, setAccount] = useState<AccountSnapshot | null>(isTauri() ? null : PREVIEW);
  const [history, setHistory] = useState<AccountHistory | null>(isTauri() ? null : { trades: [], activity: [] });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem("kx.panel", open ? "open" : "closed");
    } catch {
      /* ignore */
    }
  }, [open]);

  const refreshAccount = useCallback(() => {
    if (!isTauri() || !igReady) return;
    getAccount()
      .then((a) => {
        setAccount(a);
        setError(null);
      })
      .catch((e) => setError(String(e)));
  }, [igReady]);

  const refreshHistory = useCallback(() => {
    if (!isTauri() || !igReady) return;
    getHistory(Date.now() - HISTORY_DAYS * 86_400_000)
      .then(setHistory)
      .catch((e) => setError(String(e)));
  }, [igReady]);

  // Positions/orders: poll while the panel is open (IG rate-limits REST, so not too often).
  useEffect(() => {
    if (!open) return;
    refreshAccount();
    const t = setInterval(refreshAccount, POLL_MS);
    return () => clearInterval(t);
  }, [open, refreshAccount]);

  // Refresh right after the order ticket placed something.
  useEffect(() => {
    const onChange = () => {
      refreshAccount();
      refreshHistory();
    };
    window.addEventListener("kx:account-changed", onChange);
    return () => window.removeEventListener("kx:account-changed", onChange);
  }, [refreshAccount, refreshHistory]);

  // History: load when its tab is opened.
  useEffect(() => {
    if (open && (tab === "history" || tab === "activity")) refreshHistory();
  }, [open, tab, refreshHistory]);

  const report = (what: string, r: DealResult) => {
    setNotice(
      r.status === "ACCEPTED"
        ? `${what}: done${r.level != null ? ` at ${formatPrice(r.level)}` : ""}`
        : `${what}: rejected (${r.reason.toLowerCase().replace(/_/g, " ")})`,
    );
    setTimeout(() => setNotice(null), 8000);
  };

  const act = async (id: string, what: string, fn: () => Promise<DealResult>) => {
    setBusy(id);
    try {
      report(what, await fn());
    } catch (e) {
      setNotice(`${what}: ${String(e)}`);
    } finally {
      setBusy(null);
      refreshAccount();
      refreshHistory();
    }
  };

  const ccy = ccySymbol(account?.currency ?? "");
  const live = (epic: string) => tickers[symbolKey("ig", epic)]?.last ?? null;
  const openPnl = account?.positions.reduce((sum, p) => sum + positionPnl(p, live(p.epic)), 0) ?? 0;

  const TABS: { id: Tab; label: string }[] = [
    { id: "positions", label: `Positions${account ? ` ${account.positions.length}` : ""}` },
    { id: "orders", label: `Orders${account ? ` ${account.orders.length}` : ""}` },
    { id: "history", label: "History" },
    { id: "activity", label: "Activity" },
  ];

  return (
    <section className={open ? "account-panel open" : "account-panel"}>
      <header className="panel-head">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={open && tab === t.id ? "panel-tab on" : "panel-tab"}
            onClick={() => {
              if (open && tab === t.id) setOpen(false);
              else {
                setTab(t.id);
                setOpen(true);
              }
            }}
          >
            {t.label}
          </button>
        ))}
        <span className="spacer" />
        {account && (
          <span className="account-stats">
            <span className={account.demo ? "badge" : "badge live"}>
              {account.demo ? "DEMO" : "LIVE"} · {account.accountId}
            </span>
            <span>Balance {money(account.balance, ccy)}</span>
            <span>Equity {money(account.balance + openPnl, ccy)}</span>
            <span>Available {money(account.available, ccy)}</span>
            <span className={openPnl >= 0 ? "chg up" : "chg down"}>P&L {money(openPnl, ccy)}</span>
          </span>
        )}
        <button className="panel-tab" title={open ? "Hide panel" : "Show panel"} onClick={() => setOpen(!open)}>
          {open ? "▾" : "▴"}
        </button>
      </header>

      {open && (
        <div className="panel-body">
          {notice && <div className="panel-notice">{notice}</div>}
          {!igReady && isTauri() && <div className="panel-empty">Connect IG in .env to see your account.</div>}
          {error && <div className="panel-error">{error}</div>}

          {tab === "positions" && account && (
            <table className="grid">
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Side</th>
                  <th className="r">Size</th>
                  <th className="r">Entry</th>
                  <th className="r">Price</th>
                  <th className="r">Stop</th>
                  <th className="r">Target</th>
                  <th className="r">P&L</th>
                  <th>Opened</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {account.positions.length === 0 && (
                  <tr>
                    <td colSpan={10} className="panel-empty">
                      No open positions
                    </td>
                  </tr>
                )}
                {account.positions.map((p) => {
                  const pnl = positionPnl(p, live(p.epic));
                  const mid = live(p.epic) ?? (p.bid != null && p.offer != null ? (p.bid + p.offer) / 2 : null);
                  return (
                    <tr key={p.dealId}>
                      <td>
                        <button className="link" onClick={() => onSelectMarket?.(p.epic)}>
                          {p.name}
                        </button>
                      </td>
                      <td className={p.side === "buy" ? "chg up" : "chg down"}>{p.side === "buy" ? "Buy" : "Sell"}</td>
                      <td className="r">{p.size}</td>
                      <td className="r">{px(p.level)}</td>
                      <td className="r">{px(mid)}</td>
                      <td className="r">{px(p.stop)}</td>
                      <td className="r">{px(p.limit)}</td>
                      <td className={`r ${pnl >= 0 ? "chg up" : "chg down"}`}>{money(pnl, ccy)}</td>
                      <td>{time(p.createdUtc)}</td>
                      <td className="r">
                        <ConfirmButton
                          label={busy === p.dealId ? "Closing…" : "Close"}
                          confirm="Confirm close"
                          disabled={!isTauri() || busy != null}
                          onConfirm={() => act(p.dealId, `Close ${p.name}`, () => closePosition(p.dealId))}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {tab === "orders" && account && (
            <table className="grid">
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Side</th>
                  <th>Type</th>
                  <th className="r">Size</th>
                  <th className="r">Level</th>
                  <th className="r">Price</th>
                  <th className="r">Stop</th>
                  <th className="r">Target</th>
                  <th>Placed</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {account.orders.length === 0 && (
                  <tr>
                    <td colSpan={10} className="panel-empty">
                      No pending orders
                    </td>
                  </tr>
                )}
                {account.orders.map((o) => {
                  const mid = live(o.epic) ?? (o.bid != null && o.offer != null ? (o.bid + o.offer) / 2 : null);
                  return (
                    <tr key={o.dealId}>
                      <td>
                        <button className="link" onClick={() => onSelectMarket?.(o.epic)}>
                          {o.name}
                        </button>
                      </td>
                      <td className={o.side === "buy" ? "chg up" : "chg down"}>{o.side === "buy" ? "Buy" : "Sell"}</td>
                      <td>{o.orderType === "limit" ? "Limit" : o.orderType === "stop" ? "Stop" : o.orderType}</td>
                      <td className="r">{o.size}</td>
                      <td className="r">{px(o.level)}</td>
                      <td className="r">{px(mid)}</td>
                      <td className="r">{px(o.stop)}</td>
                      <td className="r">{px(o.limit)}</td>
                      <td>{time(o.createdUtc)}</td>
                      <td className="r">
                        <ConfirmButton
                          label={busy === o.dealId ? "Cancelling…" : "Cancel"}
                          confirm="Confirm cancel"
                          disabled={!isTauri() || busy != null}
                          onConfirm={() => act(o.dealId, `Cancel ${o.name} order`, () => cancelOrder(o.dealId))}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {tab === "history" && history && (
            <table className="grid">
              <thead>
                <tr>
                  <th>Closed</th>
                  <th>Market</th>
                  <th className="r">Size</th>
                  <th className="r">Open</th>
                  <th className="r">Close</th>
                  <th className="r">P&L</th>
                  <th>Opened</th>
                </tr>
              </thead>
              <tbody>
                {history.trades.length === 0 && (
                  <tr>
                    <td colSpan={7} className="panel-empty">
                      No closed trades in the last {HISTORY_DAYS} days
                    </td>
                  </tr>
                )}
                {history.trades.map((t) => (
                  <tr key={t.reference + t.time}>
                    <td>{time(t.time)}</td>
                    <td>{t.name}</td>
                    <td className="r">{t.size}</td>
                    <td className="r">{px(t.openLevel)}</td>
                    <td className="r">{px(t.closeLevel)}</td>
                    <td className={`r ${(t.profitLoss ?? 0) >= 0 ? "chg up" : "chg down"}`}>
                      {t.profitLoss == null ? "—" : money(t.profitLoss, ccySymbol(t.currency))}
                    </td>
                    <td>{time(t.opened)}</td>
                  </tr>
                ))}
              </tbody>
              {history.trades.length > 0 && (
                <tfoot>
                  <tr>
                    <td colSpan={5}>Total</td>
                    <td className={`r ${history.trades.reduce((s, t) => s + (t.profitLoss ?? 0), 0) >= 0 ? "chg up" : "chg down"}`}>
                      {money(
                        history.trades.reduce((s, t) => s + (t.profitLoss ?? 0), 0),
                        ccySymbol(history.trades[0].currency),
                      )}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          )}

          {tab === "activity" && history && (
            <table className="grid">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Market</th>
                  <th>What</th>
                  <th>Side</th>
                  <th className="r">Size</th>
                  <th className="r">Level</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {history.activity.length === 0 && (
                  <tr>
                    <td colSpan={7} className="panel-empty">
                      No activity in the last {HISTORY_DAYS} days
                    </td>
                  </tr>
                )}
                {history.activity.map((a, i) => (
                  <tr key={a.dealId + a.time + i}>
                    <td>{time(a.time)}</td>
                    <td>{a.name}</td>
                    <td>{a.description}</td>
                    <td className={a.side === "buy" ? "chg up" : a.side === "sell" ? "chg down" : ""}>
                      {a.side === "buy" ? "Buy" : a.side === "sell" ? "Sell" : "—"}
                    </td>
                    <td className="r">{a.size ?? "—"}</td>
                    <td className="r">{px(a.level)}</td>
                    <td className={a.status === "REJECTED" ? "chg down" : "muted"}>{a.status.toLowerCase()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!account && !error && igReady && <div className="panel-empty">Loading account…</div>}
        </div>
      )}
    </section>
  );
}
