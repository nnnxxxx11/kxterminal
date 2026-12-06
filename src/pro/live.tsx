// Small live-data building blocks: tick flash, rolling numbers, session clock.

import { useEffect, useRef, useState } from "react";
import { zoneOffsetMinutes } from "../chart/scale";

/** "up" / "down" for ~600ms after `value` changes (TradingView-style tick flash). */
export function useTickFlash(value: number | null | undefined): "" | "up" | "down" {
  const prev = useRef(value);
  const [flash, setFlash] = useState<"" | "up" | "down">("");
  useEffect(() => {
    const p = prev.current;
    prev.current = value;
    if (p == null || value == null || p === value) return;
    setFlash(value > p ? "up" : "down");
    const t = setTimeout(() => setFlash(""), 600);
    return () => clearTimeout(t);
  }, [value]);
  return flash;
}

/**
 * A number that rolls to its new value (account figures). Prices are never tweened: they must
 * always show the exact last value, so use `useTickFlash` for those.
 */
export function RollingNumber({ value, format }: { value: number; format: (v: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    const a = from.current;
    if (reduce || a === value) {
      from.current = value;
      setShown(value);
      return;
    }
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / 420);
      const eased = 1 - Math.pow(1 - k, 3);
      const v = a + (value - a) * eased;
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(shown)}</>;
}

/** Current time, ticking once a second (only components that show a clock use this). */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export type MarketSession = { key: string; name: string; zone: string; from: number; to: number };

/** FX market sessions in their own cities' time (same defaults as the Sessions indicator). */
export const SESSIONS: MarketSession[] = [
  { key: "asia", name: "Tokyo", zone: "Asia/Tokyo", from: 9, to: 18 },
  { key: "london", name: "London", zone: "Europe/London", from: 8, to: 16.5 },
  { key: "ny", name: "New York", zone: "America/New_York", from: 8, to: 17 },
];

/** Sessions open at `now` with minutes left, and the next one to open with minutes until. */
export function sessionState(now: number) {
  const open: { name: string; left: number }[] = [];
  let next: { name: string; in: number } | null = null;
  for (const s of SESSIONS) {
    const local = now + zoneOffsetMinutes(s.zone, now) * 60_000;
    const day = new Date(local).getUTCDay(); // 0 Sun, 6 Sat
    const minute = Math.floor(local / 60_000) % 1440;
    const from = Math.round(s.from * 60), to = Math.round(s.to * 60);
    const weekday = day >= 1 && day <= 5;
    if (weekday && minute >= from && minute < to) open.push({ name: s.name, left: to - minute });
    else {
      // Minutes until it next opens on a weekday.
      let wait = minute < from ? from - minute : 1440 - minute + from;
      let d = minute < from ? day : (day + 1) % 7;
      while (d === 0 || d === 6) {
        wait += 1440;
        d = (d + 1) % 7;
      }
      if (!next || wait < next.in) next = { name: s.name, in: wait };
    }
  }
  return { open, next };
}

const HM = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * Every session with its hours in the viewer's own time, whether it is open, how far through it
 * is (0 to 1) and minutes until it closes or next opens. Used by the details panel.
 */
export function sessionRows(now: number) {
  return SESSIONS.map((s) => {
    const off = zoneOffsetMinutes(s.zone, now);
    const local = now + off * 60_000;
    const day = new Date(local).getUTCDay();
    const minute = Math.floor(local / 60_000) % 1440;
    const from = Math.round(s.from * 60), to = Math.round(s.to * 60);
    const dayStart = Math.floor(local / 86_400_000) * 86_400_000 - off * 60_000;
    const hours = `${HM.format(dayStart + from * 60_000)} to ${HM.format(dayStart + to * 60_000)}`;
    const weekday = day >= 1 && day <= 5;
    if (weekday && minute >= from && minute < to) {
      return { key: s.key, name: s.name, hours, open: true, progress: (minute - from) / (to - from), minutes: to - minute };
    }
    let wait = minute < from ? from - minute : 1440 - minute + from;
    let d = minute < from ? day : (day + 1) % 7;
    while (d === 0 || d === 6) {
      wait += 1440;
      d = (d + 1) % 7;
    }
    return { key: s.key, name: s.name, hours, open: false, progress: 0, minutes: wait };
  });
}

export const fmtMinutes = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`);
