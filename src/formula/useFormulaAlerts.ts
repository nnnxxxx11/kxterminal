// Formula alerts run here in the UI while the app is open: on each closed bar of the alert's
// market and timeframe, the formula is checked; when it is true it fires once for that bar.

import { useEffect, useRef } from "react";
import { onCandles, isTauri, type Candle } from "../lib/market";
import { runFormula } from "./formula";
import { formulaStore, useFormulaStore, type FormulaAlert } from "./store";
import { loadSeries } from "./series";

/** True when the formula holds on the last closed bar (all bars but the forming one). */
export function firesOn(text: string, candles: Candle[]): { fire: boolean; bar: number | null } {
  if (candles.length < 3) return { fire: false, bar: null };
  const closed = candles.slice(0, -1);
  const r = runFormula(text, closed);
  const last = r.v[r.v.length - 1];
  return { fire: r.kind === "bool" ? last === 1 : false, bar: closed[closed.length - 1].time };
}

export function useFormulaAlerts(onFire: (a: FormulaAlert) => void) {
  const { alerts } = useFormulaStore();
  const fireRef = useRef(onFire);
  fireRef.current = onFire;
  const active = alerts.filter((a) => a.active);
  const key = JSON.stringify(active.map((a) => [a.id, a.text, a.exchange, a.symbol, a.timeframe]));

  useEffect(() => {
    let cancelled = false;
    const series = new Map<string, Candle[]>();
    const check = (a: FormulaAlert) => {
      const c = series.get(a.id);
      if (!c) return;
      try {
        const { fire, bar } = firesOn(a.text, c);
        const cur = formulaStore.get().alerts.find((x) => x.id === a.id);
        if (!cur?.active || !fire || bar == null || cur.lastBar === bar) return;
        formulaStore.updateAlert(a.id, { lastBar: bar, firedAt: Date.now(), active: !cur.once });
        fireRef.current(cur);
      } catch (e) {
        console.error(`formula alert ${a.text} failed`, e);
      }
    };
    for (const a of active)
      loadSeries(a, a.timeframe)
        .then((c) => {
          if (cancelled) return;
          series.set(a.id, c.slice());
          // Remember the current bar without firing for the past.
          const cur = formulaStore.get().alerts.find((x) => x.id === a.id);
          if (cur && cur.lastBar == null && c.length > 2) formulaStore.updateAlert(a.id, { lastBar: c[c.length - 2].time });
        })
        .catch((e) => console.error(`formula alert ${a.label} could not load candles`, e));
    if (!isTauri()) {
      // Preview: re-check every few seconds against the demo series.
      const t = setInterval(() => active.forEach(check), 5000);
      return () => {
        cancelled = true;
        clearInterval(t);
      };
    }
    const sub = onCandles((updates) => {
      if (cancelled) return;
      for (const u of updates)
        for (const a of active) {
          if (u.exchange !== a.exchange || u.symbol !== a.symbol || u.timeframe !== a.timeframe) continue;
          const c = series.get(a.id);
          if (!c) continue;
          const last = c[c.length - 1];
          if (!last || u.candle.time > last.time) {
            c.push(u.candle);
            check(a); // a new bar started: the previous one just closed
          } else if (u.candle.time === last.time) c[c.length - 1] = u.candle;
        }
    });
    return () => {
      cancelled = true;
      sub.then((un) => un());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
