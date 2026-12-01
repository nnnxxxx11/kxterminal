// Journal statistics: computed in the UI (a journal holds hundreds of trades, not millions).

import type { JournalEntry } from "./api";

export function riskOf(e: JournalEntry): number | null {
  const stop = e.initialStop ?? e.stop;
  if (stop == null) return null;
  const r = Math.abs(e.entry - stop);
  return r > 0 ? r : null;
}

/** Result in multiples of the initial risk. */
export function rMultiple(e: JournalEntry): number | null {
  const risk = riskOf(e);
  if (e.exit == null || risk == null) return null;
  return ((e.exit - e.entry) * (e.side === "sell" ? -1 : 1)) / risk;
}

export function isWin(e: JournalEntry): boolean | null {
  if (e.pnl != null) return e.pnl > 0;
  const r = rMultiple(e);
  return r == null ? null : r > 0;
}

/** First line of an AI review starting with "Grade: X". */
export function grade(e: JournalEntry): string | null {
  const m = e.aiReview?.match(/grade\s*[:\-]?\s*\**\s*([A-F][+-]?)/i);
  return m ? m[1].toUpperCase() : null;
}

export type Summary = {
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  avgR: number | null;
  /** Average win / average loss (in R, else in money). */
  payoff: number | null;
  profitFactor: number | null;
  pnl: number;
  bestR: number | null;
  worstR: number | null;
};

export function summarize(list: JournalEntry[]): Summary {
  const closed = list.filter((e) => e.status === "closed");
  const rs = closed.map(rMultiple).filter((r): r is number => r != null);
  const wins = closed.filter((e) => isWin(e) === true);
  const losses = closed.filter((e) => isWin(e) === false);
  const gross = (xs: JournalEntry[]) => xs.reduce((s, e) => s + Math.abs(e.pnl ?? 0), 0);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const winRs = rs.filter((r) => r > 0);
  const lossRs = rs.filter((r) => r <= 0).map(Math.abs);
  const avgWin = avg(winRs);
  const avgLoss = avg(lossRs);
  return {
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: wins.length + losses.length ? wins.length / (wins.length + losses.length) : null,
    avgR: avg(rs),
    payoff: avgWin != null && avgLoss ? avgWin / avgLoss : null,
    profitFactor: gross(losses) > 0 ? gross(wins) / gross(losses) : null,
    pnl: closed.reduce((s, e) => s + (e.pnl ?? 0), 0),
    bestR: rs.length ? Math.max(...rs) : null,
    worstR: rs.length ? Math.min(...rs) : null,
  };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export type Breakdown = { key: string; summary: Summary }[];

/** Closed trades grouped by a key (setup, market, weekday, hour, mistake, emotion). */
export function breakdown(list: JournalEntry[], by: "setup" | "market" | "weekday" | "hour" | "mistake" | "emotion"): Breakdown {
  const groups = new Map<string, JournalEntry[]>();
  const put = (k: string, e: JournalEntry) => groups.set(k, [...(groups.get(k) ?? []), e]);
  for (const e of list.filter((x) => x.status === "closed")) {
    const d = new Date(e.openedAt);
    switch (by) {
      case "setup":
        put(e.setup || "(no setup)", e);
        break;
      case "market":
        put(e.name || e.epic || "?", e);
        break;
      case "weekday":
        put(WEEKDAYS[d.getDay()], e);
        break;
      case "hour":
        put(`${String(d.getHours()).padStart(2, "0")}:00`, e);
        break;
      case "mistake":
        (e.mistakes.length ? e.mistakes : ["(none)"]).forEach((m) => put(m, e));
        break;
      case "emotion":
        put(e.emotion || "(not noted)", e);
        break;
    }
  }
  const order = (k: string) => (by === "weekday" ? (WEEKDAYS.indexOf(k) + 6) % 7 : 0);
  return [...groups.entries()]
    .map(([key, xs]) => ({ key, summary: summarize(xs) }))
    .sort((a, b) =>
      by === "weekday" ? order(a.key) - order(b.key) : by === "hour" ? a.key.localeCompare(b.key) : b.summary.trades - a.summary.trades,
    );
}

/** Running total of R (or P&L when R is unknown) for the equity curve, oldest first. */
export function equityCurve(list: JournalEntry[]): { t: number; v: number }[] {
  const closed = list
    .filter((e) => e.status === "closed")
    .sort((a, b) => (a.closedAt ?? a.openedAt) - (b.closedAt ?? b.openedAt));
  const useR = closed.length > 0 && closed.every((e) => rMultiple(e) != null);
  let v = 0;
  return closed.map((e) => {
    v += useR ? rMultiple(e)! : (e.pnl ?? 0);
    return { t: e.closedAt ?? e.openedAt, v };
  });
}
