import { ChartLineUp, GearSix, ListBullets, SidebarSimple, Wallet, ChartLine, WifiSlash } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Allowance,
  Exchange,
  FeedStatus,
  Instrument,
  Ticker,
  Timeframe,
  getFeedStatus,
  getIgAllowance,
  getInstruments,
  getTickers,
  isTauri,
  onInstruments,
  onStatus,
  onTicker,
  symbolKey,
  instrumentKey,
  setWatchlist,
  toWatchItems,
  notify as notifyDesktop,
  type WatchItem,
  onAccountTrade,
  tradeEventText,
  BROKERS,
  Broker,
  isBroker,
  retryFeed,
} from "./lib/market";
import { FootprintView } from "./chart/FootprintView";
import { HeatmapView } from "./chart/HeatmapView";
import { openFootprintWindow } from "./chart/footprintPopout";
import { ChartView } from "./chart/ChartView";
import { demoFor } from "./chart/demo";
import { ChartTypeMenu } from "./chart/ChartTypeMenu";
import { LayoutMenu } from "./chart/LayoutMenu";
import { loadLayout as loadChartLayout, paneCount, saveLayout as saveChartLayout, withPanes, type ChartLayout } from "./chart/chartLayout";
import { Watchlist } from "./watchlist/Watchlist";
import { AccountPanel } from "./trading/AccountPanel";
import { AccountState, useAccount } from "./trading/useAccount";
import { ChartSettings } from "./settings/ChartSettings";
import { ChartStyle, DEFAULT_STYLE, applyAppColors, loadChartStyle, loadSetting, saveChartStyle, updateSettings } from "./chart/style";
import { IndicatorConfig, newIndicator, normalizeIndicators } from "./chart/indicators";
import { FormulaPanel } from "./formula/FormulaPanel";
import { useFormulaAlerts } from "./formula/useFormulaAlerts";
import { useFormulaStore } from "./formula/store";
import { IndicatorsDialog } from "./indicators/IndicatorsDialog";
import { JournalView } from "./journal/JournalView";
import { JournalSettingsDialog } from "./journal/JournalSettingsDialog";
import { useJournalTracker } from "./journal/useJournalTracker";
import { JournalSettings, loadJournalSettings, saveJournalSettings } from "./journal/api";
import { DEFAULT_LAYOUT, LAYOUT_KEY, Splitter, loadLayout } from "./Splitter";
import { insertByGroup, loadLists, normalizeLists, saveLists, type WatchLists } from "./watchlist/lists";
import { QuickSwitcher } from "./QuickSwitcher";
import { buildCommands } from "./commands";
import { usePhone } from "./pro/usePhone";
import { paper, usePaper } from "./paper/paper";
import { PaperPanel } from "./paper/PaperPanel";
import { SymbolHeader } from "./pro/SymbolHeader";
import { MarketSwipe } from "./pro/MarketSwipe";
import { MarketPanel } from "./pro/MarketPanel";
import { StatusBar } from "./pro/StatusBar";
import { currenciesFor, loadCalendar, relevant, type CalEvent, type CalendarView } from "./calendar/api";
import { CalendarList, DEFAULT_CAL_FILTERS, type CalendarFilters } from "./calendar/CalendarList";
import { playAlertSound } from "./alerts/api";
import { DEFAULT_PREFS, actionFor, loadPrefs, savePrefs, setShortcuts, type Prefs } from "./settings/prefs";
import { newAlert, type Alert } from "./alerts/api";
import { useAlerts } from "./alerts/useAlerts";
import { AlertDialog } from "./alerts/AlertDialog";
import { AlertsList } from "./alerts/AlertsList";
import "./App.css";

type AppInfo = { name: string; version: string };

const TIMEFRAMES: Timeframe[] = ["1s", "1m", "5m", "15m", "1h", "4h", "1d", "1w"];
const FEED_NAMES: Record<Exchange, string> = { binance: "Binance", ig: "IG", capital: "Capital.com" };

/** Watchlist used in the browser-only preview (no backend). */
const PREVIEW_INSTRUMENTS: Instrument[] = [
  ...["BTCUSDT", "ETHUSDT", "SOLUSDT"].map((s) => ({ group: "Crypto", label: s, exchange: "binance" as const, symbol: s })),
  ...[
    ["Forex", "EUR/USD"],
    ["Forex", "GBP/USD"],
    ["Forex", "USD/JPY"],
    ["Metals", "Gold"],
    ["Metals", "Silver"],
    ["Oil", "WTI"],
    ["Oil", "Brent"],
  ].map(([group, label]) => ({ group, label, exchange: "ig" as const, symbol: label })),
];

/** localStorage can be unavailable (private mode, blocked); never let that break the app. */
const stored = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  },
};


/** Why an instrument has no data yet, from its feed's status. */
function unavailableReason(i: Instrument, status?: FeedStatus): string {
  const name = FEED_NAMES[i.exchange];
  if (!status) return `Waiting for ${name}…`;
  switch (status.state) {
    case "notConfigured":
      return `${name} is not set up yet: ${status.reason}`;
    case "failed":
      return `${name} stopped: ${status.reason}`;
    case "live":
      return `${name} has no market for ${i.label} on this account`;
    default:
      return `Connecting to ${name}…`;
  }
}


function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [instruments, setInstruments] = useState<Instrument[]>(isTauri() ? [] : PREVIEW_INSTRUMENTS);
  // Selected market, as an instrument key ("binance:BTCUSDT", "ig:CS.D.EURUSD.CFD.IP").
  const [active, setActive] = useState(() => stored.get("kx.active") ?? "binance:BTCUSDT");
  const [tickers, setTickers] = useState<Record<string, Ticker>>({});
  // The drawing tools rail (left of all charts); the focused chart renders its tools into it.
  const [toolSlot, setToolSlot] = useState<HTMLDivElement | null>(null);
  const [statuses, setStatuses] = useState<Partial<Record<Exchange, FeedStatus>>>({});
  const [allowance, setAllowance] = useState<Allowance | null>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>(() => {
    const saved = stored.get("kx.timeframe") as Timeframe | null;
    return saved && TIMEFRAMES.includes(saved) ? saved : "1m";
  });
  useEffect(() => stored.set("kx.timeframe", timeframe), [timeframe]);
  useEffect(() => stored.set("kx.active", active), [active]);

  // Named watchlists on top of the streamed market list (loaded once the markets are known).
  const [watchLists, setWatchLists] = useState<WatchLists | null>(null);
  useEffect(() => {
    if (watchLists || (isTauri() && !instruments.length)) return;
    const keys = instruments.map(instrumentKey);
    loadLists(keys).then((w) => {
      // Markets streamed but in no list (older versions) go into the first list.
      const used = new Set(w.lists.flatMap((l) => l.keys));
      const orphans = keys.filter((k) => !used.has(k));
      if (orphans.length) w = { ...w, lists: w.lists.map((l, i) => (i === 0 ? { ...l, keys: [...l.keys, ...orphans] } : l)) };
      setWatchLists(w);
    });
  }, [instruments, watchLists]);
  useEffect(() => {
    if (!watchLists) return;
    const t = setTimeout(() => saveLists(watchLists).catch((e) => console.error("saving watchlists failed", e)), 300);
    return () => clearTimeout(t);
  }, [watchLists]);
  const [switcher, setSwitcher] = useState<string | null>(null);
  // Right-hand market panel (remembered).
  // Paper trading: chart Buy / Sell trade the local paper account when on.
  const [paperMode, setPaperModeState] = useState(() => stored.get("kx.paperMode") === "true");
  const setPaperMode = (on: boolean) => {
    setPaperModeState(on);
    stored.set("kx.paperMode", String(on));
  };
  const paperState = usePaper();
  const [marketPanel, setMarketPanelState] = useState(() => stored.get("kx.marketPanel") !== "false");
  const setMarketPanel = (on: boolean) => {
    setMarketPanelState(on);
    stored.set("kx.marketPanel", String(on));
  };
  // Typing a letter or digit anywhere (outside text fields and dialogs) opens the quick switcher.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (actionFor(e)) return; // a shortcut, handled elsewhere
      // Cmd/Ctrl+K opens the command palette empty, from anywhere.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSwitcher((s) => (s == null ? "" : s));
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || !/[a-z0-9]/i.test(e.key)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (document.querySelector('[role="dialog"], .context-menu, .watch-menu, .chart-type-menu')) return;
      e.preventDefault();
      setSwitcher(e.key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // App-level shortcuts (timeframes, layouts, panels). Chart actions live in ChartView.
  const appActions = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => appActions.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Multi-chart layout. `active` / `timeframe` above always belong to the focused chart; the
  // other charts keep theirs in `chartLayout.panes`.
  const [chartLayout, setChartLayout] = useState<ChartLayout>(() => loadChartLayout({ active, timeframe }));
  useEffect(() => saveChartLayout(chartLayout), [chartLayout]);

  const [chartTab, setChartTab] = useState<"candles" | "footprint" | "heatmap" | "journal">("candles");
  const workspaces = useRef({
    candles: { active, timeframe },
    footprint: { active: "binance:BTCUSDT", timeframe: "1m" as Timeframe },
    heatmap: { active: "binance:BTCUSDT", timeframe: "1m" as Timeframe },
  });
  const [windowError, setWindowError] = useState<string | null>(null);
  // The journal keeps the chart workspace it was opened from.
  const lastChartTab = useRef<"candles" | "footprint" | "heatmap">("candles");
  const switchChart = (next: "candles" | "footprint" | "heatmap" | "journal") => {
    if (next === chartTab) return;
    if (next === "journal") {
      if (chartTab !== "journal") lastChartTab.current = chartTab;
      setChartTab("journal");
      return;
    }
    const from = chartTab === "journal" ? lastChartTab.current : chartTab;
    if (from !== next) {
      workspaces.current[from] = { active, timeframe };
      const saved = workspaces.current[next];
      setActive(saved.active); setTimeframe(saved.timeframe);
    }
    setChartTab(next);
  };

  // Trade journal options (settings.json "journal").
  const [journalSettings, setJournalSettings] = useState<JournalSettings | null>(null);
  const [journalSettingsOpen, setJournalSettingsOpen] = useState(false);
  useEffect(() => {
    loadJournalSettings().then(setJournalSettings);
  }, []);
  const changeJournalSettings = (s: JournalSettings) => {
    setJournalSettings(s);
    saveJournalSettings(s).catch((e) => console.error("saving journal settings failed", e));
  };

  // Panel sizes: watchlist width and bottom panel height, dragged with the splitters.
  const [layout, setLayout] = useState(loadLayout);
  // Phone layout: one screen at a time, picked in the bottom bar.
  const phone = usePhone();
  const [mobileView, setMobileView] = useState<"chart" | "markets" | "account">("chart");
  useEffect(() => {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* storage unavailable */ }
  }, [layout]);

  // Chart style: loaded from settings.json, applied live, saved shortly after edits.
  const [chartStyle, setChartStyle] = useState<ChartStyle>(DEFAULT_STYLE);
  const [styleLoaded, setStyleLoaded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Preferences: appearance, drawing defaults / favourites, shortcuts (settings.json "prefs").
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  useEffect(() => {
    loadPrefs().then((p) => {
      setPrefs(p);
      setPrefsLoaded(true);
    });
  }, []);
  useEffect(() => {
    setShortcuts(prefs.shortcuts);
    const root = document.documentElement;
    root.dataset.density = prefs.appearance.density;
    root.dataset.shade = prefs.appearance.shade;
    // Zoom the whole web view (the chart's pointer maths stays right, unlike CSS zoom).
    const scale = prefs.appearance.uiScale;
    if (isTauri()) {
      import("@tauri-apps/api/webview")
        .then(({ getCurrentWebview }) => getCurrentWebview().setZoom(scale))
        .catch((e) => console.warn("zoom failed", e));
    } else {
      root.style.zoom = scale === 1 ? "" : String(scale);
    }
    if (!prefsLoaded) return;
    const t = setTimeout(() => savePrefs(prefs).catch((e) => console.error("saving preferences failed", e)), 300);
    return () => clearTimeout(t);
  }, [prefs, prefsLoaded]);
  const toggleFavourite = (kind: Prefs["favourites"][number]) =>
    setPrefs((p) => ({ ...p, favourites: p.favourites.includes(kind) ? p.favourites.filter((k) => k !== kind) : [...p.favourites, kind].slice(0, 12) }));
  const saveDrawingDefault = (kind: Prefs["favourites"][number], style: Prefs["drawingDefaults"][Prefs["favourites"][number]]) =>
    setPrefs((p) => ({ ...p, drawingDefaults: { ...p.drawingDefaults, [kind]: style } }));

  // Indicators: saved in settings.json, applied to every chart.
  const [indicators, setIndicators] = useState<IndicatorConfig[]>([]);
  const [indicatorsLoaded, setIndicatorsLoaded] = useState(false);
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  useEffect(() => {
    loadSetting("indicators").then((raw) => {
      setIndicators(normalizeIndicators(raw));
      setIndicatorsLoaded(true);
    });
  }, []);
  useEffect(() => {
    if (!indicatorsLoaded) return;
    const t = setTimeout(
      () => updateSettings({ indicators }).catch((e) => console.error("saving indicators failed", e)),
      400,
    );
    return () => clearTimeout(t);
  }, [indicators, indicatorsLoaded]);
  useEffect(() => {
    loadChartStyle().then((s) => {
      setChartStyle(s);
      setStyleLoaded(true);
    });
  }, []);
  useEffect(() => {
    applyAppColors(chartStyle);
    document.documentElement.style.setProperty("--chart-bg", chartStyle.background);
    if (!styleLoaded) return;
    const t = setTimeout(() => saveChartStyle(chartStyle).catch((e) => console.error("saving settings failed", e)), 400);
    return () => clearTimeout(t);
  }, [chartStyle, styleLoaded]);

  // Browser preview only: simulated tickers from the demo candles, so live UI can be seen.
  useEffect(() => {
    if (isTauri()) return;
    const base = new Map(instruments.map((i) => {
      const c = demoFor(i.label, 3_600_000, 24);
      const last = c[c.length - 1]?.close ?? 100;
      return [symbolKey(i.exchange, i.symbol ?? i.label), {
        exchange: i.exchange, symbol: i.symbol ?? i.label, last, open: c[0]?.open ?? last,
        high: Math.max(...c.map((x) => x.high)), low: Math.min(...c.map((x) => x.low)),
        changePct: 0, volume: 1_000 + Math.random() * 9_000, quoteVolume: 0, time: Date.now(),
      } as Ticker];
    }));
    const tick = () => {
      for (const [k, t] of base) {
        if (Math.random() < 0.5) continue;
        const last = t.last * (1 + (Math.random() - 0.5) * 0.0008);
        const next = { ...t, last, high: Math.max(t.high, last), low: Math.min(t.low, last), changePct: ((last - t.open) / t.open) * 100, time: Date.now() };
        base.set(k, next);
      }
      setTickers(Object.fromEntries(base));
    };
    tick();
    const timer = setInterval(tick, 900);
    return () => clearInterval(timer);
  }, [instruments]);

  // App info, instruments, feed status and live tickers.
  useEffect(() => {
    if (!isTauri()) return;
    const putStatus = (s: FeedStatus) => setStatuses((prev) => ({ ...prev, [s.exchange]: s }));
    const putTicker = (t: Ticker) => setTickers((prev) => ({ ...prev, [symbolKey(t.exchange, t.symbol)]: t }));
    invoke<AppInfo>("app_info").then(setInfo).catch(() => {});
    getInstruments().then(setInstruments);
    getFeedStatus().then((list) => list.forEach(putStatus));
    getTickers().then((list) => list.forEach(putTicker));
    getIgAllowance().then(setAllowance);
    const subs = [onTicker(putTicker), onStatus(putStatus), onInstruments(setInstruments)];
    return () => subs.forEach((p) => p.then((un) => un()));
  }, []);

  // IG history is rationed weekly; poll the counter (cheap, in-memory on the backend).
  useEffect(() => {
    if (!isTauri()) return;
    const timer = setInterval(() => getIgAllowance().then(setAllowance), 10_000);
    return () => clearInterval(timer);
  }, []);

  // Short notifications for trade events from the IG stream (bottom right, a few seconds).
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const instrumentsRef = useRef(instruments);
  instrumentsRef.current = instruments;
  useEffect(() => {
    if (!isTauri()) return;
    let next = 0;
    const sub = onAccountTrade((t) => {
      const name = (epic: string) => instrumentsRef.current.find((i) => i.symbol === epic)?.label ?? epic;
      const text = tradeEventText(t, name);
      if (!text) return;
      const id = ++next;
      setToasts((list) => [...list.slice(-3), { id, text }]);
      setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), 6000);
    });
    return () => {
      sub.then((un) => un());
    };
  }, []);

  // Alerts: checked in the backend; here we show the list, the dialog and a toast when one fires.
  const [alertDraft, setAlertDraft] = useState<Alert | null>(null);
  const [alertsTabTick, setAlertsTabTick] = useState(0);
  const alerts = useAlerts((f) => {
    const id = Date.now() + Math.random();
    setToasts((list) => [...list.slice(-3), { id, text: `Alert: ${f.text}` }]);
    setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), 10_000);
  });

  // Economic calendar: refreshed every 30 minutes (the backend caches it for an hour).
  const [calendar, setCalendar] = useState<CalendarView | null>(null);
  const [calFilters, setCalFilters] = useState<CalendarFilters>(() => {
    try {
      return { ...DEFAULT_CAL_FILTERS, ...JSON.parse(localStorage.getItem("kx.calendarFilters") ?? "{}") };
    } catch {
      return DEFAULT_CAL_FILTERS;
    }
  });
  useEffect(() => {
    try { localStorage.setItem("kx.calendarFilters", JSON.stringify(calFilters)); } catch { /* storage unavailable */ }
  }, [calFilters]);
  const refreshCalendar = (force = false) =>
    loadCalendar(force).then(setCalendar).catch((e) => setCalendar((c) => ({ events: c?.events ?? [], fetchedAt: c?.fetchedAt ?? 0, error: String(e) })));
  useEffect(() => {
    refreshCalendar();
    const t = setInterval(() => refreshCalendar(), 30 * 60_000);
    return () => clearInterval(t);
  }, []);
  // Events per currency set, memoised so charts only update when the calendar does.
  const eventsFor = useMemo(() => {
    const cache = new Map<string, CalEvent[]>();
    return (currencies: string[]) => {
      const key = currencies.join(",");
      if (!cache.has(key)) {
        cache.set(key, relevant(calendar?.events ?? [], currencies, "low").filter((e) => calFilters.impacts.includes(e.impact)));
      }
      return cache.get(key)!;
    };
  }, [calendar, calFilters.impacts]);

  const igReady = !isTauri() || statuses.ig?.state === "live";
  const capitalReady = isTauri() && statuses.capital?.state === "live";
  const igAccount = useAccount("ig", igReady);
  const capitalAccount = useAccount("capital", capitalReady);
  const accounts: Record<Broker, AccountState> = { ig: igAccount, capital: capitalAccount };
  const readyBrokers = BROKERS.filter((b) => (b === "ig" ? igReady : capitalReady));
  useJournalTracker(accounts, journalSettings, (closed, reviewing) => {
    const text = closed.length === 1
      ? `Journal: ${closed[0].name} closed${reviewing ? ", AI review on the way" : ""}`
      : `Journal: ${closed.length} trades closed${reviewing ? ", AI reviews on the way" : ""}`;
    const id = Date.now();
    setToasts((list) => [...list.slice(-3), { id, text }]);
    setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), 6000);
  });
  // The panel shows one broker at a time: the one you picked, else the chart's, else the first set up.
  const [pickedBroker, setPickedBroker] = useState<Broker | null>(null);

  // Keep the focused pane's entry in step with the candles workspace's market and timeframe.
  useEffect(() => {
    if (chartTab !== "candles") return;
    setChartLayout((l) => {
      const p = l.panes[l.focused];
      if (p && p.active === active && p.timeframe === timeframe) return l;
      const panes = l.panes.slice();
      panes[l.focused] = { active, timeframe };
      return { ...l, panes };
    });
  }, [active, timeframe, chartTab]);
  const focusPane = (i: number) => {
    if (i === chartLayout.focused) return;
    const p = chartLayout.panes[i];
    setChartLayout((l) => ({ ...l, focused: i }));
    if (p) {
      if (!chartLayout.linkSymbol) setActive(p.active);
      if (!chartLayout.linkTimeframe) setTimeframe(p.timeframe);
    }
  };
  const multiChart = chartLayout.layout !== "1";

  // News reminders: 10 and 2 minutes before high-impact events for the markets on screen.
  const reminded = useRef(new Set<string>());
  const remindRef = useRef<() => void>(() => {});
  remindRef.current = () => {
    if (!calFilters.remind || !calendar) return;
    const shown = chartLayout.panes.slice(0, paneCount(chartLayout.layout)).map((p, i) => {
      const key = chartLayout.linkSymbol || i === chartLayout.focused ? active : p.active;
      return instruments.find((x) => instrumentKey(x) === key);
    });
    const currencies = [...new Set(shown.flatMap((i) => (i ? currenciesFor(i) : [])))];
    const now = Date.now();
    for (const e of relevant(calendar.events, currencies, "high")) {
      for (const mins of [10, 2]) {
        const left = e.time - now;
        const id = `${e.time}|${e.title}|${mins}`;
        if (left > 0 && left <= mins * 60_000 && !reminded.current.has(id)) {
          reminded.current.add(id);
          // Started inside the last 2 minutes: one reminder is enough.
          if (mins === 10 && left <= 2 * 60_000) reminded.current.add(`${e.time}|${e.title}|2`);
          const text = `News in ${Math.max(1, Math.round(left / 60_000))} min: ${e.currency} ${e.title}${e.forecast ? ` (forecast ${e.forecast})` : ""}`;
          const tid = now + Math.random();
          setToasts((list) => [...list.slice(-3), { id: tid, text }]);
          setTimeout(() => setToasts((list) => list.filter((x) => x.id !== tid)), 15_000);
          if (alerts.sound) playAlertSound();
          break;
        }
      }
    }
  };
  useEffect(() => {
    const t = setInterval(() => remindRef.current(), 15_000);
    return () => clearInterval(t);
  }, []);
  appActions.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    const action = actionFor(e);
    if (!action || e.repeat) return;
    if (action.startsWith("tf.")) setTimeframe(action.slice(3) as Timeframe);
    else if (action === "layout.1" || action === "layout.2v" || action === "layout.4") {
      const id = action.slice(7) as "1" | "2v" | "4";
      setChartLayout((l) => withPanes(l, id, { active, timeframe }));
    } else if (action === "toggleWatchlist") setLayout((l) => ({ ...l, sideHidden: !l.sideHidden }));
    else if (action === "chartSettings") setSettingsOpen(true);
    else if (action === "indicators") setIndicatorsOpen(true);
    else return;
    e.preventDefault();
  };

  // Formula alerts run in the UI: toast + sound when one fires.
  const formulaState = useFormulaStore();
  useFormulaAlerts((a) => {
    const id = Date.now() + Math.random();
    setToasts((list) => [...list.slice(-3), { id, text: `Formula alert: ${a.label} ${a.timeframe}: ${a.text}` }]);
    if (isTauri()) void notifyDesktop(`Formula alert: ${a.label} ${a.timeframe}`, a.text).catch((e) => console.warn("notification failed", e));
    setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), 15_000);
    if (alerts.sound) playAlertSound();
  });

  // Live prices for open paper positions (stops / targets fill on these; replayed markets ignore them).
  useEffect(() => {
    for (const p of paper.state.positions) {
      const tk = tickers[p.key];
      if (tk) paper.feed(p.key, { time: tk.time, high: tk.last, low: tk.last, close: tk.last }, "live");
    }
  }, [tickers, paperState.positions.length]);

  /** Add a market to the shown watchlist (so its feed runs live); `open` also switches to it. */
  const addMarket = (item: WatchItem, open: boolean) => {
    const key = instrumentKey(item);
    if (instruments.some((i) => instrumentKey(i) === key)) {
      if (open) setActive(key);
      return;
    }
    const items = [...toWatchItems(instruments), item];
    (isTauri() ? setWatchlist(items) : Promise.resolve(setInstruments(items.map((i) => ({ ...i })))))
      .then(() => open && setActive(key))
      .catch((e) => console.error("adding market failed", e));
    setWatchLists((w) => w && {
      ...w,
      lists: w.lists.map((l) => (l.id === w.active
        ? { ...l, keys: insertByGroup(l.keys, key, item.group, (k) => instruments.find((i) => instrumentKey(i) === k)?.group) }
        : l)),
    });
  };

  // Older versions stored the label; still accept it.
  // Phone: swipe through the active watchlist in its shown order (manual or by name; live sorts by
  // change / volume would reshuffle under the finger, so those follow the manual order).
  const swipeKeys = useMemo(() => {
    const w = watchLists ?? normalizeLists(null, instruments.map(instrumentKey));
    const list = w.lists.find((l) => l.id === w.active) ?? w.lists[0];
    const byKey = new Map(instruments.map((i) => [instrumentKey(i), i]));
    const keys = (list?.keys ?? []).filter((k) => byKey.has(k));
    if (list?.sort === "name") {
      keys.sort((a, b) => byKey.get(a)!.label.localeCompare(byKey.get(b)!.label));
      if (list.desc) keys.reverse();
    }
    return keys;
  }, [watchLists, instruments]);
  const stepMarket = (dir: 1 | -1) => {
    if (!swipeKeys.length) return;
    const i = swipeKeys.indexOf(active);
    const next = swipeKeys[((i < 0 ? 0 : i + dir) + swipeKeys.length) % swipeKeys.length];
    setActive(next);
    navigator.vibrate?.(8);
  };
  const current =
    instruments.find((i) => instrumentKey(i) === active) ?? instruments.find((i) => i.label === active) ?? instruments[0];
  const chartBroker = current && isBroker(current.exchange) ? current.exchange : null;
  const panelBroker: Broker =
    pickedBroker && readyBrokers.includes(pickedBroker)
      ? pickedBroker
      : chartBroker && readyBrokers.includes(chartBroker)
        ? chartBroker
        : (readyBrokers[0] ?? "ig");
  const t = current?.symbol ? tickers[symbolKey(current.exchange, current.symbol)] : undefined;

  return (
    <div className={phone ? `shell phone m-${mobileView}` : layout.sideHidden ? "shell side-hidden" : "shell"}
      style={phone ? undefined : { gridTemplateColumns: layout.sideHidden ? "0px 1fr" : `${layout.sideW}px 1fr`, "--panel-h": `${layout.panelH}px` } as React.CSSProperties}>
      <header className="topbar">
        {current && (phone ? (
          <MarketSwipe index={Math.max(0, swipeKeys.indexOf(instrumentKey(current)))} count={swipeKeys.length} onStep={stepMarket}>
            <SymbolHeader inst={current} ticker={t} live={isTauri()} />
          </MarketSwipe>
        ) : <SymbolHeader inst={current} ticker={t} live={isTauri()} />)}
        <nav className="chart-tabs" aria-label="Chart workspaces">
          <button aria-pressed={chartTab === "candles"} onClick={() => switchChart("candles")} title="Price chart">Chart</button>
          <button aria-pressed={chartTab === "footprint"} onClick={() => switchChart("footprint")} title="Bid × ask volume inside each candle">Footprint</button>
          <button aria-pressed={chartTab === "heatmap"} onClick={() => switchChart("heatmap")} title="Resting order-book liquidity over time">Liquidity</button>
          <button aria-pressed={chartTab === "journal"} onClick={() => switchChart("journal")} title="Your trades, notes and AI reviews">Journal</button>
        </nav>
        <span className="top-sep" aria-hidden />
        <nav className="timeframes">
          {TIMEFRAMES.map((tf) => (
            <button key={tf} className={tf === timeframe ? "tf active" : "tf"} onClick={() => setTimeframe(tf)}>
              {tf}
            </button>
          ))}
        </nav>
        <span className="top-sep" aria-hidden />
        <LayoutMenu value={chartLayout} disabled={chartTab !== "candles"}
          onLayout={(id) => setChartLayout((l) => withPanes(l, id, { active, timeframe }))}
          onLink={(patch) => setChartLayout((l) => ({ ...l, ...patch }))} />
        <ChartTypeMenu value={chartStyle.chartType} disabled={chartTab !== "candles"}
          onChange={(chartType) => setChartStyle((s) => ({ ...s, chartType }))} />
        <button
          disabled={chartTab !== "candles"}
          className="text-button"
          title="Indicators"
          onClick={() => setIndicatorsOpen(true)}
        >
          <ChartLineUp aria-hidden />
          Indicators{indicators.length ? ` ${indicators.length}` : ""}
        </button>
        <span className="top-spacer" />
        <button
          className="icon-button"
          title="Chart settings"
          aria-label="Chart settings"
          disabled={chartTab !== "candles"}
          onClick={() => setSettingsOpen(true)}
        >
          <GearSix aria-hidden />
        </button>
        <button className="icon-button" title={marketPanel ? "Hide market panel" : "Show market panel"} aria-label="Market panel"
          aria-pressed={marketPanel} disabled={chartTab !== "candles"} onClick={() => setMarketPanel(!marketPanel)}>
          <SidebarSimple style={{ transform: "scaleX(-1)" }} aria-hidden />
        </button>
      </header>

      <Watchlist
        lists={watchLists ?? normalizeLists(null, instruments.map(instrumentKey))}
        onLists={setWatchLists}
        instruments={instruments}
        tickers={tickers}
        activeKey={current ? instrumentKey(current) : null}
        onSelect={(key) => {
          setActive(key);
          if (phone) setMobileView("chart");
        }}
        onChange={async (items) => {
          if (isTauri()) await setWatchlist(items);
          else setInstruments(items.map((i) => ({ ...i })));
        }}
      />

      <main className="chart">
        <Splitter
          axis="x"
          title={layout.sideHidden ? "Drag or double-click to show the watchlist" : "Drag to resize the watchlist, double-click to hide it"}
          onDrag={(dx, start) => setLayout((l) => {
            const w = (l.sideHidden ? 0 : start) + dx;
            return w < 140 ? { ...l, sideHidden: true } : { ...l, sideHidden: false, sideW: Math.min(560, Math.max(180, w)) };
          })}
          startValue={() => layout.sideW}
          onDoubleClick={() => setLayout((l) => ({ ...l, sideHidden: !l.sideHidden }))}
        />
        {windowError && <p className="footprint-window-error" role="alert">{windowError}</p>}
        <div className="chart-row">
        <div className="chart-area">
        {chartTab === "candles" && current?.symbol && (() => {
          const st = statuses[current.exchange];
          if (!st || (st.state !== "reconnecting" && st.state !== "failed")) return null;
          return (
            <div className="feed-banner" role="status">
              <WifiSlash aria-hidden />
              <span>
                <b>{FEED_NAMES[current.exchange]} feed disconnected</b>
                <small>{st.state === "reconnecting" ? `Retrying in ${st.retryInSecs} s. ` : ""}Prices on screen are stale.{st.reason ? ` ${st.reason}` : ""}</small>
              </span>
              {st.state === "reconnecting" && (
                <button type="button" className="tk-btn" onClick={() => void retryFeed(current.exchange).catch(() => {})}>Retry now</button>
              )}
            </div>
          );
        })()}
        {chartTab === "journal" ? (
          journalSettings && (
            <JournalView
              settings={journalSettings}
              onOpenSettings={() => setJournalSettingsOpen(true)}
              onShowChart={(e) => {
                const i = instruments.find((x) => x.exchange === e.broker && x.symbol === e.epic)
                  ?? instruments.find((x) => x.symbol === e.epic || x.label === e.name);
                switchChart("candles");
                if (i) setActive(instrumentKey(i));
              }}
            />
          )
        ) : current && chartTab === "footprint" ? <FootprintView exchange={current.exchange} symbol={current.symbol} label={current.label} timeframe={timeframe}
          onPopout={() => { setWindowError(null); openFootprintWindow(current, timeframe).catch((e) => setWindowError(String(e))); }} />
        : current && chartTab === "heatmap" ? <HeatmapView exchange={current.exchange} symbol={current.symbol} label={current.label} /> : current && (
          <div className="chart-with-rail">
          {!phone && <div className="tool-rail-slot" ref={setToolSlot} />}
          <div className="chart-grid-wrap">
          <div className={`chart-grid layout-${chartLayout.layout}`}>
            {chartLayout.panes.slice(0, paneCount(chartLayout.layout)).map((pane, i) => {
              const isFocused = i === chartLayout.focused;
              const key = chartLayout.linkSymbol || isFocused ? active : pane.active;
              const inst = isFocused ? current : (instruments.find((x) => instrumentKey(x) === key) ?? current);
              const tf = chartLayout.linkTimeframe || isFocused ? timeframe : pane.timeframe;
              const acct = isBroker(inst.exchange) ? accounts[inst.exchange].account : null;
              return (
                <div key={`pane-${i}`} className={multiChart && isFocused ? "chart-pane focused" : "chart-pane"}
                  onPointerDownCapture={() => focusPane(i)}>
                  <ChartView
                    exchange={inst.exchange}
                    symbol={inst.symbol}
                    label={inst.label}
                    timeframe={tf}
                    // Only computed when needed, so feed status changes don't reload a working chart.
                    unavailable={inst.symbol ? "" : unavailableReason(inst, statuses[inst.exchange])}
                    // Phone: no OHLC / volume in the legend (it would run off the narrow chart).
                    chartStyle={phone ? { ...chartStyle, legendOHLC: false, legendVolume: false } : chartStyle}
                    phone={phone}
                    toolSlot={toolSlot}
                    markets={instruments}
                    onAddMarket={(item) => addMarket(item, false)}
                    paperMode={paperMode}
                    indicators={indicators}
                    onStyleChange={(patch) => setChartStyle((s) => ({ ...s, ...patch }))}
                    alerts={alerts.state.alerts}
                    onCreateAlert={(target, drawingId) => {
                      if (!inst.symbol) return;
                      const existing = drawingId ? alerts.state.alerts.find((a) => a.drawingId === drawingId) : undefined;
                      setAlertDraft(existing ? { ...existing, target } : newAlert({ exchange: inst.exchange, symbol: inst.symbol, label: inst.label }, target, drawingId));
                    }}
                    onOpenSettings={() => setSettingsOpen(true)}
                    focused={!multiChart || isFocused}
                    linkCrosshair={multiChart && chartLayout.linkCrosshair}
                    paneId={`pane-${i}`}
                    favourites={prefs.favourites}
                    onFavourite={toggleFavourite}
                    drawingDefaults={prefs.drawingDefaults}
                    onSaveDefault={saveDrawingDefault}
                    events={eventsFor(currenciesFor(inst))}
                    quote={inst.symbol ? (tickers[symbolKey(inst.exchange, inst.symbol)]?.last ?? null) : null}
                    trades={
                      acct
                        ? {
                            positions: acct.positions.filter((p) => p.epic === inst.symbol),
                            orders: acct.orders.filter((o) => o.epic === inst.symbol),
                            currency: acct.currency,
                          }
                        : null
                    }
                  />
                </div>
              );
            })}
          </div>
          </div>
          </div>
        )}
        </div>
        {chartTab === "candles" && marketPanel && current && (
          <MarketPanel
            inst={current}
            ticker={t}
            positions={chartBroker && accounts[chartBroker].account ? accounts[chartBroker].account!.positions.filter((p) => p.epic === current.symbol) : []}
            currency={chartBroker && accounts[chartBroker].account ? accounts[chartBroker].account!.currency : ""}
            events={eventsFor(currenciesFor(current))}
            alerts={alerts.state.alerts.filter((a) => a.exchange === current.exchange && a.symbol === current.symbol)}
            onAddAlert={() => current.symbol && setAlertDraft(newAlert({ exchange: current.exchange, symbol: current.symbol, label: current.label }, { kind: "level", price: t?.last ?? NaN }))}
            onEditAlert={setAlertDraft}
            onClose={() => setMarketPanel(false)}
          />
        )}
        </div>
        {chartTab === "candles" && <Splitter
          axis="y"
          title="Drag to resize the bottom panel"
          startValue={() => layout.panelH}
          onDrag={(dy, start) => setLayout((l) => ({ ...l, panelH: Math.min(window.innerHeight * 0.7, Math.max(120, start - dy)) }))}
          onDoubleClick={() => setLayout((l) => ({ ...l, panelH: DEFAULT_LAYOUT.panelH }))}
        />}
        {chartTab === "candles" && <AccountPanel
          fullScreen={phone}
          state={accounts[panelBroker]}
          tickers={tickers}
          igReady={readyBrokers.includes(panelBroker) || !isTauri()}
          brokers={readyBrokers}
          onBroker={setPickedBroker}
          onSelectMarket={(epic) => {
            const i = instruments.find((x) => x.symbol === epic || x.label === epic);
            if (i) setActive(instrumentKey(i));
          }}
          paper={{
            label: `Paper${paperState.positions.length ? ` ${paperState.positions.length}` : ""}`,
            content: (
              <PaperPanel
                market={current?.symbol ? { key: instrumentKey(current), label: current.label, price: t?.last ?? null } : null}
                paperMode={paperMode}
                onPaperMode={setPaperMode}
                onSelectMarket={setActive}
              />
            ),
          }}
          formulas={{
            label: `Formulas${formulaState.alerts.some((a) => a.active) ? ` ${formulaState.alerts.filter((a) => a.active).length}` : ""}`,
            content: (
              <FormulaPanel
                market={current?.symbol ? { exchange: current.exchange, symbol: current.symbol, label: current.label, group: current.group } : null}
                timeframe={timeframe}
                markets={instruments}
                onPlot={(formula) => {
                  setIndicators((list) => [...list, { ...newIndicator("formula", list), formula }]);
                  const id = Date.now() + Math.random();
                  setToasts((l) => [...l.slice(-3), { id, text: "Formula added to the chart (edit it under Indicators)" }]);
                  setTimeout(() => setToasts((l) => l.filter((x) => x.id !== id)), 5000);
                }}
                onSelectMarket={setActive}
              />
            ),
          }}
          calendar={
            <CalendarList
              view={calendar}
              marketCurrencies={current ? currenciesFor(current) : ["USD"]}
              marketLabel={current?.label ?? "this market"}
              filters={calFilters}
              onFilters={setCalFilters}
              onRefresh={() => refreshCalendar(true)}
            />
          }
          alerts={{
            active: alerts.state.alerts.filter((a) => a.active).length,
            open: alertsTabTick,
            content: (
              <AlertsList
                state={alerts.state}
                sound={alerts.sound}
                onSound={alerts.setSound}
                onEdit={setAlertDraft}
                onNew={() => {
                  if (!current?.symbol) return;
                  setAlertDraft(newAlert({ exchange: current.exchange, symbol: current.symbol, label: current.label },
                    { kind: "level", price: t?.last ?? NaN }));
                }}
                onSelectMarket={(m) => {
                  const i = instruments.find((x) => x.exchange === m.exchange && x.symbol === m.symbol);
                  if (i) setActive(instrumentKey(i));
                }}
              />
            ),
          }}
        />}
      </main>

      {indicatorsOpen && (
        <IndicatorsDialog list={indicators} onChange={setIndicators} onClose={() => setIndicatorsOpen(false)} />
      )}
      {journalSettingsOpen && journalSettings && (
        <JournalSettingsDialog settings={journalSettings} onChange={changeJournalSettings} onClose={() => setJournalSettingsOpen(false)} />
      )}
      {switcher != null && chartTab !== "journal" && (
        <QuickSwitcher
          initial={switcher}
          instruments={instruments}
          tickers={tickers}
          activeKey={current ? instrumentKey(current) : null}
          timeframe={timeframe}
          onSymbol={setActive}
          onTimeframe={setTimeframe}
          commands={buildCommands({
            style: chartStyle,
            setStyle: (patch) => setChartStyle((s) => ({ ...s, ...patch })),
            indicators,
            setIndicators,
            marketPanel,
            setMarketPanel,
            watchlistHidden: layout.sideHidden,
            toggleWatchlist: () => setLayout((l) => ({ ...l, sideHidden: !l.sideHidden })),
            openSettings: () => setSettingsOpen(true),
            openIndicators: () => setIndicatorsOpen(true),
            addAlert: current?.symbol
              ? () => setAlertDraft(newAlert({ exchange: current.exchange, symbol: current.symbol!, label: current.label }, { kind: "level", price: t?.last ?? NaN }))
              : undefined,
          })}
          onAdd={(item) => addMarket(item, true)}
          onClose={() => setSwitcher(null)}
        />
      )}
      {alertDraft && (
        <AlertDialog alert={alertDraft} indicators={indicators.filter((i) => i.visible)} timeframe={timeframe}
          onClose={() => setAlertDraft(null)} onSaved={() => setAlertsTabTick((n) => n + 1)} />
      )}
      {settingsOpen && <ChartSettings style={chartStyle} onChange={setChartStyle} onClose={() => setSettingsOpen(false)} prefs={prefs} onPrefs={setPrefs} />}

      {toasts.length > 0 && (
        <div className="toasts" role="status">
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              {t.text}
            </div>
          ))}
        </div>
      )}

      <StatusBar
        preview={!isTauri()}
        statuses={statuses}
        tickers={tickers}
        nextEvents={relevant(calendar?.events ?? [], [...new Set(instruments.flatMap((i) => currenciesFor(i)))], "high")}
        activeAlerts={alerts.state.alerts.filter((a) => a.active).length}
        version={info ? `${info.name} v${info.version}` : "web preview"}
        extra={allowance ? (
          <span className="muted" title="IG limits price history downloads per week">
            IG history {allowance.remaining.toLocaleString()} / {allowance.total.toLocaleString()}
          </span>
        ) : null}
      />
      {phone && (
        <nav className="mobile-nav" aria-label="Screens">
          {([["chart", "Chart", ChartLine], ["markets", "Markets", ListBullets], ["account", "Account", Wallet]] as const).map(([v, label, Icon]) => (
            <button key={v} aria-current={mobileView === v ? "page" : undefined} className={mobileView === v ? "on" : ""}
              onClick={() => {
                setMobileView(v);
                if (v === "account" && chartTab !== "candles") switchChart("candles");
              }}>
              <Icon size={22} weight={mobileView === v ? "fill" : "regular"} aria-hidden />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}

export default App;
