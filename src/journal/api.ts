// Trade journal and AI settings: types and backend calls (src-tauri/src/journal.rs, ai.rs).
// The browser preview has no backend: it keeps a few sample trades in memory instead.

import { invoke } from "@tauri-apps/api/core";
import { isTauri, type Broker, type OpenPosition } from "../lib/market";
import { loadSetting, updateSettings } from "../chart/style";

export type JournalEntry = {
  id: string;
  broker: string;
  epic: string;
  name: string;
  side: "buy" | "sell";
  size: number;
  entry: number;
  exit: number | null;
  initialStop: number | null;
  stop: number | null;
  target: number | null;
  openedAt: number;
  closedAt: number | null;
  pnl: number | null;
  currency: string;
  status: "open" | "closed";
  closePendingSince: number | null;
  closeRef: string | null;
  setup: string;
  tags: string[];
  mistakes: string[];
  emotion: string;
  rating: number | null;
  notes: string;
  aiReview: string | null;
  aiModel: string | null;
  aiReviewedAt: number | null;
  mfe: number | null;
  mae: number | null;
  updatedAt: number;
};

export type AiProvider = "openai" | "anthropic" | "ollama";

export type AiConfig = {
  provider: AiProvider;
  models: Partial<Record<AiProvider, string>>;
  localUrl: string;
  rules: string;
};

export type AiConfigView = AiConfig & { model: string; hasKey: Partial<Record<AiProvider, boolean>> };

export const PROVIDERS: { id: AiProvider; name: string; hint: string; defaultModel: string }[] = [
  { id: "openai", name: "OpenAI (GPT)", hint: "Your OpenAI API key, from platform.openai.com", defaultModel: "gpt-5-mini" },
  { id: "anthropic", name: "Anthropic (Claude)", hint: "Your Anthropic API key, from console.anthropic.com", defaultModel: "claude-sonnet-5-5" },
  { id: "ollama", name: "Local model (Ollama)", hint: "Private and free; needs Ollama running on this Mac", defaultModel: "llama3.1" },
];

/** Journal options, saved in settings.json under "journal". */
export type JournalSettings = {
  /** Log every IG / Capital.com trade automatically. */
  autoLog: boolean;
  /** Ask the AI for a review as soon as a trade closes. */
  autoReview: boolean;
  /** Show statistics and the AI coach. */
  showStats: boolean;
};

export const DEFAULT_JOURNAL_SETTINGS: JournalSettings = { autoLog: true, autoReview: false, showStats: true };

export async function loadJournalSettings(): Promise<JournalSettings> {
  const raw = (await loadSetting("journal")) as Partial<JournalSettings> | undefined;
  return { ...DEFAULT_JOURNAL_SETTINGS, ...(raw && typeof raw === "object" ? raw : {}) };
}

export function saveJournalSettings(s: JournalSettings): Promise<void> {
  return updateSettings({ journal: s });
}

export const SETUPS = ["Breakout", "Pullback", "Reversal", "Range", "Trend continuation", "News"];
export const MISTAKES = [
  "No plan",
  "FOMO entry",
  "Late entry",
  "Moved stop",
  "No stop",
  "Early exit",
  "Held too long",
  "Oversized",
  "Revenge trade",
  "Against trend",
];
export const EMOTIONS = ["Calm", "Confident", "Anxious", "Greedy", "Fearful", "Frustrated", "Bored"];

const tz = () => -new Date().getTimezoneOffset();

// ---- Preview (no backend) ------------------------------------------------------

const DAY = 86_400_000;
const sample = (i: number, e: Partial<JournalEntry>): JournalEntry => ({
  id: `preview:${i}`,
  broker: i % 2 ? "capital" : "ig",
  epic: e.name ?? "EUR/USD",
  name: "EUR/USD",
  side: "buy",
  size: 1,
  entry: 1.1,
  exit: 1.102,
  initialStop: 1.099,
  stop: 1.099,
  target: 1.103,
  openedAt: Date.now() - (i + 1) * DAY * 0.7,
  closedAt: Date.now() - (i + 1) * DAY * 0.7 + 3_600_000,
  pnl: 20,
  currency: "EUR",
  status: "closed",
  closePendingSince: null,
  closeRef: null,
  setup: "",
  tags: [],
  mistakes: [],
  emotion: "",
  rating: null,
  notes: "",
  aiReview: null,
  aiModel: null,
  aiReviewedAt: null,
  mfe: null,
  mae: null,
  updatedAt: Date.now(),
  ...e,
});

let preview: JournalEntry[] = [
  sample(0, { name: "Gold", epic: "Gold", entry: 2650, exit: null, initialStop: 2640, stop: 2645, target: 2680, status: "open", closedAt: null, pnl: null, setup: "Breakout" }),
  sample(1, { setup: "Pullback", emotion: "Calm", rating: 4, notes: "Waited for the retest of 1.0990, entered on the engulfing candle.",
    aiReview: "Grade: B — clean entry at the level, exit a bit early.\n\nWhat went well\n- Entry at the retest, stop below structure\n\nWhat to improve\n- Price reached 2.6R after you closed at 2R\n\nLesson: let the runner reach the target you planned.", aiModel: "gpt-5-mini", aiReviewedAt: Date.now() - DAY }),
  sample(2, { name: "BTCUSDT", epic: "BTCUSDT", entry: 97000, exit: 96500, initialStop: 96500, stop: 96500, target: 98500, pnl: -50, setup: "Breakout", mistakes: ["FOMO entry"], emotion: "Greedy", rating: 2 }),
  sample(3, { side: "sell", entry: 1.105, exit: 1.101, initialStop: 1.107, stop: 1.107, target: 1.1, pnl: 40, setup: "Reversal", emotion: "Confident", rating: 5 }),
  sample(4, { name: "WTI", epic: "WTI", entry: 70, exit: 69.4, initialStop: 69.4, stop: 69.4, target: 71.5, pnl: -60, setup: "Pullback", mistakes: ["Moved stop", "Revenge trade"], emotion: "Frustrated", rating: 1 }),
  sample(5, { name: "Gold", epic: "Gold", entry: 2600, exit: 2618, initialStop: 2594, stop: 2600, target: 2620, pnl: 90, setup: "Breakout", emotion: "Calm", rating: 4 }),
];

const previewAi = () =>
  Promise.reject("AI needs the desktop app (this is the browser preview). Open kxterminal to use it.");

// ---- Calls ------------------------------------------------------------------

export function listJournal(): Promise<JournalEntry[]> {
  if (!isTauri()) return Promise.resolve(preview.slice().sort((a, b) => b.openedAt - a.openedAt));
  return invoke("journal_list");
}

export function saveJournalEntry(entry: JournalEntry): Promise<JournalEntry> {
  if (!isTauri()) {
    const saved = { ...entry, updatedAt: Date.now() };
    preview = [...preview.filter((e) => e.id !== entry.id), saved];
    return Promise.resolve(saved);
  }
  return invoke("journal_save", { entry });
}

export function deleteJournalEntry(id: string): Promise<void> {
  if (!isTauri()) {
    preview = preview.filter((e) => e.id !== id);
    return Promise.resolve();
  }
  return invoke("journal_delete", { id });
}

/** Auto-log: hand the account's open positions to the journal; returns trades that closed. */
export function trackPositions(broker: Broker, positions: OpenPosition[], currency: string): Promise<JournalEntry[]> {
  if (!isTauri()) return Promise.resolve([]);
  const list = positions.map((p) => ({
    dealId: p.dealId,
    epic: p.epic,
    name: p.name,
    side: p.side,
    size: p.size,
    level: p.level,
    stop: p.stop,
    limit: p.limit,
    createdUtc: p.createdUtc,
  }));
  return invoke("journal_track", { broker, positions: list, currency });
}

export function reviewTrade(id: string): Promise<JournalEntry> {
  if (!isTauri()) return previewAi();
  return invoke("journal_review", { id, tzOffsetMin: tz() });
}

export function askCoach(question: string, from: number | null, to: number | null): Promise<string> {
  if (!isTauri()) return previewAi();
  return invoke("journal_coach", { question, from, to, tzOffsetMin: tz() });
}

const PREVIEW_AI: AiConfigView = {
  provider: "openai",
  models: {},
  localUrl: "http://localhost:11434/v1",
  rules: "",
  model: "gpt-5-mini",
  hasKey: {},
};

export function getAiConfig(): Promise<AiConfigView> {
  if (!isTauri()) return Promise.resolve(PREVIEW_AI);
  return invoke("ai_config");
}

export function saveAiConfig(config: AiConfig): Promise<AiConfigView> {
  if (!isTauri()) return Promise.resolve({ ...PREVIEW_AI, ...config });
  return invoke("ai_save_config", { config });
}

export function setAiKey(provider: AiProvider, key: string | null): Promise<AiConfigView> {
  if (!isTauri()) return previewAi();
  return invoke("ai_set_key", { provider, key });
}

export function listAiModels(): Promise<string[]> {
  if (!isTauri()) return previewAi();
  return invoke("ai_models");
}

export function testAi(): Promise<string> {
  if (!isTauri()) return previewAi();
  return invoke("ai_test");
}

export function newManualEntry(): JournalEntry {
  const now = Date.now();
  return {
    ...sample(0, {}),
    id: `manual:${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    broker: "manual",
    epic: "",
    name: "",
    entry: 0,
    exit: null,
    initialStop: null,
    stop: null,
    target: null,
    openedAt: now,
    closedAt: null,
    pnl: null,
    currency: "",
    status: "open",
    updatedAt: now,
  };
}
