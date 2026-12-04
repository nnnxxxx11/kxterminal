// Economic calendar: types, backend call (src-tauri/src/calendar.rs) and helpers that decide
// which events matter for a market. The browser preview shows a few sample events.

import { invoke } from "@tauri-apps/api/core";
import { isTauri, type Instrument } from "../lib/market";

export type Impact = "high" | "medium" | "low" | "holiday";
export type CalEvent = { time: number; title: string; currency: string; impact: Impact; forecast: string; previous: string };
export type CalendarView = { events: CalEvent[]; fetchedAt: number; error?: string | null };

const H = 3_600_000;
function previewEvents(): CalEvent[] {
  const base = Math.floor(Date.now() / H) * H;
  return [
    { time: base - 5 * H, title: "German Factory Orders m/m", currency: "EUR", impact: "medium", forecast: "0.4%", previous: "-1.1%" },
    { time: base - 2 * H, title: "Unemployment Claims", currency: "USD", impact: "high", forecast: "221K", previous: "215K" },
    { time: base + H / 2, title: "ISM Services PMI", currency: "USD", impact: "high", forecast: "52.1", previous: "51.4" },
    { time: base + 3 * H, title: "Crude Oil Inventories", currency: "USD", impact: "medium", forecast: "-1.2M", previous: "2.3M" },
    { time: base + 20 * H, title: "BOE Gov Bailey Speaks", currency: "GBP", impact: "high", forecast: "", previous: "" },
    { time: base + 26 * H, title: "Non-Farm Employment Change", currency: "USD", impact: "high", forecast: "180K", previous: "150K" },
    { time: base + 26 * H, title: "Unemployment Rate", currency: "USD", impact: "high", forecast: "4.1%", previous: "4.1%" },
    { time: base + 30 * H, title: "Japanese Bank Holiday", currency: "JPY", impact: "holiday", forecast: "", previous: "" },
  ];
}

export async function loadCalendar(force = false): Promise<CalendarView> {
  if (!isTauri()) return { events: previewEvents(), fetchedAt: Date.now() };
  return invoke<CalendarView>("calendar_events", { force });
}

const FX = ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD", "CNY"];

/**
 * Currencies whose news moves this market: both sides of an FX pair, the index's home currency,
 * else USD (gold, silver, oil, US indices, crypto are priced and driven in dollars).
 */
export function currenciesFor(i: Pick<Instrument, "label" | "symbol" | "group">): string[] {
  const text = `${i.label} ${i.symbol ?? ""}`.toUpperCase();
  const pair = FX.filter((c) => text.includes(c));
  if (pair.length >= 2) return pair.slice(0, 2);
  if (/GERMANY|DAX|DE40|GER|EU ?STOCKS|EURO ?STOXX|FRANCE|CAC/.test(text)) return ["EUR"];
  if (/UK ?100|FTSE|UK100/.test(text)) return ["GBP"];
  if (/JAPAN|NIKKEI|JP225/.test(text)) return ["JPY"];
  if (/AUSTRALIA|ASX|AUS200/.test(text)) return ["AUD"];
  if (/HONG ?KONG|HSI|CHINA/.test(text)) return ["CNY", "USD"];
  if (pair.length === 1 && pair[0] !== "USD") return [pair[0], "USD"];
  return ["USD"];
}

/** Events for these currencies (plus "All", e.g. OPEC meetings) at or above `min` impact. */
export function relevant(events: CalEvent[], currencies: string[], min: Impact = "medium"): CalEvent[] {
  const rank: Record<Impact, number> = { holiday: 0, low: 1, medium: 2, high: 3 };
  return events.filter((e) => (currencies.includes(e.currency) || e.currency === "All") && rank[e.impact] >= rank[min]);
}
