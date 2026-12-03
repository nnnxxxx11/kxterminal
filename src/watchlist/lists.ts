// Named watchlists. The backend streams one combined list (every market in any list, so prices
// and alerts work for all of them); each named list is an ordered set of instrument keys on top
// of it, with flags and its own sort. Saved in settings.json ("watchlists").

import { loadSetting, updateSettings } from "../chart/style";

export type SortBy = "manual" | "name" | "change" | "volume";
export type WatchList = {
  id: string;
  name: string;
  /** Instrument keys ("binance:BTCUSDT") in the list's own order. */
  keys: string[];
  /** Colour flag per key. */
  flags: Record<string, string>;
  sort: SortBy;
  desc: boolean;
};
export type Columns = { change: boolean; changeAbs: boolean; volume: boolean };
export type WatchLists = { lists: WatchList[]; active: string; columns: Columns };

/** Flag colours (the trader's own marks, like drawing colours). */
export const FLAG_COLORS = ["#f23645", "#ff9800", "#ffeb3b", "#4caf50", "#2962ff", "#9c27b0"];

const newId = () => Math.random().toString(36).slice(2, 10);

export function newList(name: string, keys: string[] = []): WatchList {
  return { id: newId(), name, keys, flags: {}, sort: "manual", desc: false };
}

/** Saved lists, or one "Main" list with every streamed market (first start / older versions). */
export function normalizeLists(raw: unknown, allKeys: string[]): WatchLists {
  const base: WatchLists = { lists: [newList("Main", allKeys)], active: "", columns: { change: true, changeAbs: false, volume: false } };
  base.active = base.lists[0].id;
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<WatchLists>;
  const lists = (Array.isArray(r.lists) ? r.lists : [])
    .filter((l): l is WatchList => !!l && typeof l.id === "string" && typeof l.name === "string" && Array.isArray(l.keys))
    .map((l) => ({
      id: l.id,
      name: l.name.slice(0, 40) || "List",
      keys: [...new Set(l.keys.filter((k): k is string => typeof k === "string"))],
      flags: l.flags && typeof l.flags === "object" ? Object.fromEntries(Object.entries(l.flags).filter(([, c]) => FLAG_COLORS.includes(c))) : {},
      sort: (["manual", "name", "change", "volume"] as const).includes(l.sort) ? l.sort : "manual",
      desc: l.desc === true,
    }));
  if (!lists.length) return base;
  const c = r.columns ?? base.columns;
  return {
    lists,
    active: lists.some((l) => l.id === r.active) ? (r.active as string) : lists[0].id,
    columns: { change: c.change !== false, changeAbs: c.changeAbs === true, volume: c.volume === true },
  };
}

export const loadLists = async (allKeys: string[]) => normalizeLists(await loadSetting("watchlists"), allKeys);
export const saveLists = (w: WatchLists) => updateSettings({ watchlists: w });

/** Keys that no list uses any more (safe to stop streaming). */
export function unusedKeys(w: WatchLists, keys: string[]): string[] {
  const used = new Set(w.lists.flatMap((l) => l.keys));
  return keys.filter((k) => !used.has(k));
}

/** Add `key` after the last market of the same group (so group sections stay together). */
export function insertByGroup(keys: string[], key: string, group: string, groupOf: (k: string) => string | undefined): string[] {
  if (keys.includes(key)) return keys;
  let at = -1;
  keys.forEach((k, i) => {
    if (groupOf(k) === group) at = i;
  });
  const out = keys.slice();
  out.splice(at < 0 ? out.length : at + 1, 0, key);
  return out;
}

/** Move `key` to just before `before` (or to the end). */
export function moveKey(keys: string[], key: string, before: string | null): string[] {
  const rest = keys.filter((k) => k !== key);
  const at = before == null ? rest.length : rest.indexOf(before);
  rest.splice(at < 0 ? rest.length : at, 0, key);
  return rest;
}
