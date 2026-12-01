import { useCallback, useEffect, useState } from "react";
import { AccountHistory, AccountSnapshot, Broker, getAccount, getHistory, isTauri, onAccountLive, onAccountTrade } from "../lib/market";
import { PREVIEW_ACCOUNT } from "./preview";

/** IG pushes account events over its stream, so polling is only a fallback there.
 *  Capital.com's stream has prices only, so its account is polled more often. */
const POLL_MS: Record<Broker, number> = { ig: 60_000, capital: 10_000 };
export const HISTORY_DAYS = 30;

/**
 * IG account state shared by the chart (trade lines) and the account panel.
 * IG's stream pushes trade events (refresh within ~0.3s) and live balances; a 60s poll is
 * the fallback. History loads on demand.
 * Anything can request a refresh with `window.dispatchEvent(new Event("kx:account-changed"))`.
 */
export function useAccount(broker: Broker, ready: boolean) {
  const preview = !isTauri() && broker === "ig";
  const [account, setAccount] = useState<AccountSnapshot | null>(preview ? PREVIEW_ACCOUNT : null);
  const [history, setHistory] = useState<AccountHistory | null>(preview ? { trades: [], activity: [] } : null);
  const [error, setError] = useState<string | null>(null);
  const [historyWanted, setHistoryWanted] = useState(false);

  const refreshAccount = useCallback(() => {
    if (!isTauri() || !ready) return;
    getAccount(broker)
      .then((a) => {
        setAccount(a);
        setError(null);
      })
      .catch((e) => setError(String(e)));
  }, [broker, ready]);

  const refreshHistory = useCallback(() => {
    if (!isTauri() || !ready) return;
    getHistory(broker, Date.now() - HISTORY_DAYS * 86_400_000)
      .then(setHistory)
      .catch((e) => setError(String(e)));
  }, [broker, ready]);

  useEffect(() => {
    refreshAccount();
    const t = setInterval(refreshAccount, POLL_MS[broker]);
    return () => clearInterval(t);
  }, [refreshAccount, broker]);

  useEffect(() => {
    if (historyWanted) refreshHistory();
  }, [historyWanted, refreshHistory]);

  useEffect(() => {
    const onChange = () => {
      refreshAccount();
      if (historyWanted) refreshHistory();
    };
    window.addEventListener("kx:account-changed", onChange);
    return () => window.removeEventListener("kx:account-changed", onChange);
  }, [refreshAccount, refreshHistory, historyWanted]);

  // Trade events from the IG stream: refresh positions/orders right away (debounced, since one
  // deal produces several events), and history if it is shown.
  useEffect(() => {
    if (!isTauri() || broker !== "ig") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = onAccountTrade(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        refreshAccount();
        if (historyWanted) refreshHistory();
      }, 300);
    });
    return () => {
      clearTimeout(timer);
      sub.then((un) => un());
    };
  }, [refreshAccount, refreshHistory, historyWanted, broker]);

  // Live balance numbers between refreshes (IG's account stream).
  useEffect(() => {
    if (!isTauri() || broker !== "ig") return;
    const sub = onAccountLive((live) =>
      setAccount((a) =>
        a
          ? {
              ...a,
              balance: live.funds ?? a.balance,
              available: live.available ?? a.available,
              profitLoss: live.pnl ?? a.profitLoss,
            }
          : a,
      ),
    );
    return () => {
      sub.then((un) => un());
    };
  }, [broker]);

  return { broker, ready, account, history, error, refreshAccount, refreshHistory, setHistoryWanted };
}

export type AccountState = ReturnType<typeof useAccount>;
