import { useCallback, useEffect, useState } from "react";
import { AccountHistory, AccountSnapshot, getAccount, getHistory, isTauri, onAccountLive, onAccountTrade } from "../lib/market";
import { PREVIEW_ACCOUNT } from "./preview";

/** Fallback refresh; normally the IG stream triggers refreshes the moment something changes. */
const POLL_MS = 60_000;
export const HISTORY_DAYS = 30;

/**
 * IG account state shared by the chart (trade lines) and the account panel.
 * IG's stream pushes trade events (refresh within ~0.3s) and live balances; a 60s poll is
 * the fallback. History loads on demand.
 * Anything can request a refresh with `window.dispatchEvent(new Event("kx:account-changed"))`.
 */
export function useAccount(igReady: boolean) {
  const [account, setAccount] = useState<AccountSnapshot | null>(isTauri() ? null : PREVIEW_ACCOUNT);
  const [history, setHistory] = useState<AccountHistory | null>(isTauri() ? null : { trades: [], activity: [] });
  const [error, setError] = useState<string | null>(null);
  const [historyWanted, setHistoryWanted] = useState(false);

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

  useEffect(() => {
    refreshAccount();
    const t = setInterval(refreshAccount, POLL_MS);
    return () => clearInterval(t);
  }, [refreshAccount]);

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
    if (!isTauri()) return;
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
  }, [refreshAccount, refreshHistory, historyWanted]);

  // Live balance numbers between refreshes.
  useEffect(() => {
    if (!isTauri()) return;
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
  }, []);

  return { account, history, error, refreshAccount, refreshHistory, setHistoryWanted };
}

export type AccountState = ReturnType<typeof useAccount>;
