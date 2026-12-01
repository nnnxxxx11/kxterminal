import { useCallback, useEffect, useState } from "react";
import { AccountHistory, AccountSnapshot, getAccount, getHistory, isTauri } from "../lib/market";
import { PREVIEW_ACCOUNT } from "./preview";

const POLL_MS = 10_000;
export const HISTORY_DAYS = 30;

/**
 * IG account state shared by the chart (trade lines) and the account panel.
 * Positions/orders are polled every 10s (IG rate-limits REST); history loads on demand.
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

  return { account, history, error, refreshAccount, refreshHistory, setHistoryWanted };
}

export type AccountState = ReturnType<typeof useAccount>;
