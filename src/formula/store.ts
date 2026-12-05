// Saved formulas and formula alerts, kept on this machine (localStorage).

import { useSyncExternalStore } from "react";
import type { Exchange, Timeframe } from "../lib/market";

export type SavedFormula = { id: string; name: string; text: string };
export type FormulaAlert = {
  id: string;
  text: string;
  exchange: Exchange;
  symbol: string;
  label: string;
  timeframe: Timeframe;
  active: boolean;
  /** Fire once and switch off, or on every closed bar where it turns true. */
  once: boolean;
  /** Bar time it last fired on (so a bar fires at most once). */
  lastBar: number | null;
  firedAt: number | null;
};
type State = { formulas: SavedFormula[]; alerts: FormulaAlert[] };

const KEY = "kx.formulas";
const load = (): State => {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<State> | null;
    return { formulas: Array.isArray(r?.formulas) ? r!.formulas : [], alerts: Array.isArray(r?.alerts) ? r!.alerts : [] };
  } catch {
    return { formulas: [], alerts: [] };
  }
};
let state: State = typeof localStorage === "undefined" ? { formulas: [], alerts: [] } : load();
const listeners = new Set<() => void>();
const set = (next: State) => {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable */
  }
  for (const l of listeners) l();
};
const newId = () => Math.random().toString(36).slice(2, 10);

export const formulaStore = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  saveFormula(name: string, text: string) {
    const existing = state.formulas.find((f) => f.name === name);
    set({
      ...state,
      formulas: existing ? state.formulas.map((f) => (f.id === existing.id ? { ...f, text } : f)) : [...state.formulas, { id: newId(), name, text }],
    });
  },
  removeFormula(id: string) {
    set({ ...state, formulas: state.formulas.filter((f) => f.id !== id) });
  },
  addAlert(a: Omit<FormulaAlert, "id" | "active" | "lastBar" | "firedAt">) {
    set({ ...state, alerts: [...state.alerts, { ...a, id: newId(), active: true, lastBar: null, firedAt: null }] });
  },
  updateAlert(id: string, patch: Partial<FormulaAlert>) {
    set({ ...state, alerts: state.alerts.map((a) => (a.id === id ? { ...a, ...patch } : a)) });
  },
  removeAlert(id: string) {
    set({ ...state, alerts: state.alerts.filter((a) => a.id !== id) });
  },
};

export function useFormulaStore(): State {
  return useSyncExternalStore(formulaStore.subscribe, formulaStore.get);
}
