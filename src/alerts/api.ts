// Price alerts: types and backend calls (src-tauri/src/alerts.rs). Alerts are checked in Rust on
// every live price. The browser preview keeps them in memory and checks the demo price instead.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Drawing } from "../chart/drawings";
import { indicatorDef, indicatorTitle, type IndicatorConfig } from "../chart/indicators";
import { isTauri, type Exchange, type Timeframe } from "../lib/market";

export type AlertOp =
  | "crossing" | "crossingUp" | "crossingDown" | "above" | "below"
  | "entering" | "exiting" | "inside" | "outside";

export type AlertTarget =
  | { kind: "level"; price: number }
  | { kind: "line"; t1: number; p1: number; t2: number; p2: number; extendLeft: boolean; extendRight: boolean }
  | { kind: "range"; low: number; high: number }
  | { kind: "indicator"; timeframe: Timeframe; left: Source; right: Source; barClose: boolean }
  /** Draw on Liquidity events (params as the chart's DOL indicator), checked in Rust on candles. */
  | { kind: "dol"; timeframe: Timeframe; params: Record<string, number>; onTarget: boolean; onSweep: boolean; onIfvg: boolean };

/** One side of an indicator condition (checked in Rust on candles of the alert's timeframe). */
export type Source =
  | { kind: "price" }
  | { kind: "value"; value: number }
  | { kind: "indicator"; indicator: string; params: Record<string, number>; output: string; name: string };

/** Every output of the chart's indicators as an alert source ("RSI 14", "MACD 12 26 9 · Signal"). */
export function indicatorSources(list: IndicatorConfig[]): { key: string; label: string; source: Source }[] {
  return list.flatMap((cfg) => {
    // Formulas run in the UI only; the alert engine (Rust) cannot evaluate them.
    if (cfg.type === "formula") return [];
    const def = indicatorDef(cfg.type);
    return def.outputs.filter((o) => o.style !== "zone").map((o) => {
      const label = def.outputs.length > 1 ? `${indicatorTitle(cfg)} · ${o.label}` : indicatorTitle(cfg);
      return { key: `${cfg.id}:${o.key}`, label, source: { kind: "indicator" as const, indicator: cfg.type, params: { ...cfg.params }, output: o.key, name: label } };
    });
  });
}

/** "New target, reached" for a DOL alert. */
export function dolEvents(t: Extract<AlertTarget, { kind: "dol" }>): string {
  const on = [t.onTarget && "new target", t.onSweep && "target reached", t.onIfvg && "new inversion FVG"].filter(Boolean) as string[];
  return on.length ? on.join(", ") : "no events";
}

export const sourceName = (s: Source) => (s.kind === "price" ? "Price" : s.kind === "value" ? String(s.value) : s.name);

export type Alert = {
  id: string;
  exchange: Exchange;
  symbol: string;
  label: string;
  target: AlertTarget;
  op: AlertOp;
  trigger: "once" | "everyTime";
  message: string;
  active: boolean;
  expiresAt: number | null;
  createdAt: number;
  lastFired: number | null;
  firedCount: number;
  drawingId: string | null;
  expired: boolean;
};

export type Fired = { alertId: string; exchange: Exchange; symbol: string; label: string; text: string; price: number; time: number };
export type AlertsState = { alerts: Alert[]; log: Fired[] };

export const ALERTS_CHANGED = "alerts:changed";
export const ALERT_FIRED = "alerts:fired";

export const OPS: Record<AlertTarget["kind"], { op: AlertOp; label: string }[]> = {
  level: [
    { op: "crossing", label: "Crossing" },
    { op: "crossingUp", label: "Crossing up" },
    { op: "crossingDown", label: "Crossing down" },
    { op: "above", label: "Greater than" },
    { op: "below", label: "Less than" },
  ],
  line: [
    { op: "crossing", label: "Crossing" },
    { op: "crossingUp", label: "Crossing up" },
    { op: "crossingDown", label: "Crossing down" },
    { op: "above", label: "Above the line" },
    { op: "below", label: "Below the line" },
  ],
  indicator: [
    { op: "crossing", label: "Crossing" },
    { op: "crossingUp", label: "Crossing up" },
    { op: "crossingDown", label: "Crossing down" },
    { op: "above", label: "Greater than" },
    { op: "below", label: "Less than" },
  ],
  dol: [{ op: "crossing", label: "Draw on Liquidity" }],
  range: [
    { op: "entering", label: "Entering" },
    { op: "exiting", label: "Exiting" },
    { op: "inside", label: "Inside" },
    { op: "outside", label: "Outside" },
  ],
};

export const opLabel = (a: Pick<Alert, "op" | "target">) =>
  OPS[a.target.kind].find((o) => o.op === a.op)?.label ?? a.op;

// ---- Drawings → alert targets ----------------------------------------------

const LINES = ["trendline", "ray", "extended", "infoline", "trendangle", "arrow"];
const LEVELS = ["hline", "hray"];
const RANGES = ["rect", "pricerange", "datepricerange"];

export const canAlertOn = (d: Drawing) => [...LINES, ...LEVELS, ...RANGES].includes(d.kind) && d.pts.length >= 1;

/** The price target a drawing stands for, or null for drawings alerts don't support. */
export function targetFromDrawing(d: Drawing): AlertTarget | null {
  if (LEVELS.includes(d.kind) && d.pts[0]) return { kind: "level", price: d.pts[0].p };
  if (RANGES.includes(d.kind) && d.pts.length >= 2) {
    return { kind: "range", low: Math.min(d.pts[0].p, d.pts[1].p), high: Math.max(d.pts[0].p, d.pts[1].p) };
  }
  if (LINES.includes(d.kind) && d.pts.length >= 2) {
    const [a, b] = d.pts;
    return {
      kind: "line",
      t1: Math.round(a.t), p1: a.p, t2: Math.round(b.t), p2: b.p,
      extendLeft: d.style?.extendLeft ?? d.kind === "extended",
      extendRight: d.style?.extendRight ?? (d.kind === "ray" || d.kind === "extended"),
    };
  }
  return null;
}

export const sameTarget = (a: AlertTarget, b: AlertTarget) => JSON.stringify(a) === JSON.stringify(b);

// ---- Condition check (mirrors alerts.rs; used by the browser preview) ------

function lineValue(t: AlertTarget, time: number): number | null {
  if (t.kind === "level") return t.price;
  if (t.kind !== "line") return null;
  const [a, b] = t.t1 <= t.t2 ? [[t.t1, t.p1], [t.t2, t.p2]] : [[t.t2, t.p2], [t.t1, t.p1]];
  if ((time < a[0] && !t.extendLeft) || (time > b[0] && !t.extendRight)) return null;
  return b[0] === a[0] ? b[1] : a[1] + ((b[1] - a[1]) * (time - a[0])) / (b[0] - a[0]);
}

export function met(a: Pick<Alert, "op" | "target">, prev: number | null, price: number, time: number): boolean {
  if (a.target.kind === "indicator" || a.target.kind === "dol") return false; // checked on candles in the backend
  if (a.target.kind === "range") {
    const lo = Math.min(a.target.low, a.target.high), hi = Math.max(a.target.low, a.target.high);
    const inside = (p: number) => p >= lo && p <= hi;
    switch (a.op) {
      case "inside": return inside(price);
      case "outside": return !inside(price);
      case "entering": return prev != null && !inside(prev) && inside(price);
      case "exiting": return prev != null && inside(prev) && !inside(price);
      default: return false;
    }
  }
  const v = lineValue(a.target, time);
  if (v == null) return false;
  const up = prev != null && prev < v && price >= v;
  const down = prev != null && prev > v && price <= v;
  switch (a.op) {
    case "crossing": return up || down;
    case "crossingUp": return up;
    case "crossingDown": return down;
    case "above": return price > v;
    case "below": return price < v;
    default: return false;
  }
}

// ---- Backend calls (with an in-memory stand-in for the browser preview) -----

const preview: AlertsState = { alerts: [], log: [] };
const previewLast = new Map<string, number>();
const emit = (name: string, detail?: unknown) => window.dispatchEvent(new CustomEvent(name, { detail }));

export async function loadAlerts(): Promise<AlertsState> {
  if (isTauri()) return invoke<AlertsState>("alerts_list");
  return { alerts: preview.alerts.map((a) => ({ ...a })), log: preview.log.slice() };
}

export async function saveAlert(alert: Alert): Promise<Alert> {
  if (isTauri()) return invoke<Alert>("alert_save", { alert });
  const now = Date.now();
  const saved = alert.id ? { ...alert } : { ...alert, id: `p${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, createdAt: now };
  if (saved.active && saved.expiresAt != null && saved.expiresAt <= now) Object.assign(saved, { active: false, expired: true });
  const i = preview.alerts.findIndex((a) => a.id === saved.id);
  if (i >= 0) preview.alerts[i] = saved; else preview.alerts.push(saved);
  emit(ALERTS_CHANGED);
  return saved;
}

export async function deleteAlert(id: string): Promise<void> {
  if (isTauri()) return invoke("alert_delete", { id });
  preview.alerts = preview.alerts.filter((a) => a.id !== id);
  emit(ALERTS_CHANGED);
}

export async function clearAlertLog(): Promise<void> {
  if (isTauri()) return invoke("alerts_clear_log");
  preview.log = [];
  emit(ALERTS_CHANGED);
}

/** Browser preview only: check alerts against the demo chart's price. */
export function previewPrice(exchange: Exchange, symbol: string, price: number) {
  if (isTauri()) return;
  const key = `${exchange}:${symbol}`;
  const prev = previewLast.get(key) ?? null;
  previewLast.set(key, price);
  const now = Date.now();
  let changed = false;
  for (const a of preview.alerts) {
    if (!a.active || a.exchange !== exchange || a.symbol !== symbol) continue;
    if (a.expiresAt != null && a.expiresAt <= now) { a.active = false; a.expired = true; changed = true; continue; }
    if (a.trigger === "everyTime" && a.lastFired != null && now - a.lastFired < 60_000) continue;
    if (!met(a, prev, price, now)) continue;
    a.lastFired = now;
    a.firedCount += 1;
    if (a.trigger === "once") a.active = false;
    const fired: Fired = { alertId: a.id, exchange, symbol, label: a.label, text: a.message.trim() || `${a.label} ${opLabel(a).toLowerCase()} (at ${price})`, price, time: now };
    preview.log.unshift(fired);
    preview.log.length = Math.min(preview.log.length, 200);
    emit(ALERT_FIRED, fired);
    changed = true;
  }
  if (changed) emit(ALERTS_CHANGED);
}

/** Subscribe to alert changes and firings (backend events, or the preview's window events). */
export function onAlerts(onChanged: () => void, onFired: (f: Fired) => void): () => void {
  if (isTauri()) {
    const subs = [listen(ALERTS_CHANGED, onChanged), listen<Fired>(ALERT_FIRED, (e) => onFired(e.payload))];
    return () => subs.forEach((p) => p.then((un) => un()));
  }
  const changed = () => onChanged();
  const fired = (e: Event) => onFired((e as CustomEvent<Fired>).detail);
  window.addEventListener(ALERTS_CHANGED, changed);
  window.addEventListener(ALERT_FIRED, fired);
  return () => {
    window.removeEventListener(ALERTS_CHANGED, changed);
    window.removeEventListener(ALERT_FIRED, fired);
  };
}

export function newAlert(market: { exchange: Exchange; symbol: string; label: string }, target: AlertTarget, drawingId: string | null = null): Alert {
  return {
    id: "",
    ...market,
    target,
    op: target.kind === "range" ? "entering" : "crossing",
    trigger: "once",
    message: "",
    active: true,
    expiresAt: null,
    createdAt: 0,
    lastFired: null,
    firedCount: 0,
    drawingId,
    expired: false,
  };
}

/** Short alert sound made with Web Audio (no audio file needed). */
export function playAlertSound() {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    [0, 0.18].forEach((at, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = i ? 1175 : 880;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.16);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + at);
      o.stop(ctx.currentTime + at + 0.18);
    });
    setTimeout(() => ctx.close(), 600);
  } catch {
    /* audio unavailable */
  }
}
