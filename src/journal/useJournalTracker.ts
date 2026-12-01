import { useEffect, useRef } from "react";
import type { Broker } from "../lib/market";
import type { AccountState } from "../trading/useAccount";
import { type JournalEntry, type JournalSettings, reviewTrade, trackPositions } from "./api";

/** Fired on window whenever journal entries change in the background. */
export const JOURNAL_CHANGED = "kx:journal-changed";

/** Also checked on a timer, so closes that the broker reports late still get matched. */
const RETRY_MS = 60_000;

/**
 * Auto-log: hands every broker's open positions to the journal when they change (and once a
 * minute). Trades that closed are reported to `onClosed` and, if enabled, reviewed by the AI.
 */
export function useJournalTracker(
  accounts: Record<Broker, AccountState>,
  settings: JournalSettings | null,
  onClosed: (entries: JournalEntry[], reviewed: boolean) => void,
) {
  const latest = useRef(accounts);
  latest.current = accounts;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  const keys = (Object.keys(accounts) as Broker[])
    .map((b) => {
      const a = accounts[b].account;
      return a ? `${b}=${a.positions.map((p) => `${p.dealId}/${p.size}/${p.stop}/${p.limit}`).join(",")}` : `${b}=-`;
    })
    .join("|");

  useEffect(() => {
    if (!settings?.autoLog) return;
    let alive = true;
    const run = () => {
      for (const b of Object.keys(latest.current) as Broker[]) {
        const a = latest.current[b].account;
        if (!a) continue;
        trackPositions(b, a.positions, a.currency)
          .then(async (closed) => {
            if (!alive) return;
            window.dispatchEvent(new Event(JOURNAL_CHANGED));
            if (!closed.length) return;
            const review = !!settingsRef.current?.autoReview;
            onClosedRef.current(closed, review);
            if (!review) return;
            for (const e of closed) {
              await reviewTrade(e.id).catch((err) => console.warn("auto review failed", err));
              window.dispatchEvent(new Event(JOURNAL_CHANGED));
            }
          })
          .catch((e) => console.warn("journal tracking failed", e));
      }
    };
    run();
    const timer = setInterval(run, RETRY_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [keys, settings?.autoLog]);
}
