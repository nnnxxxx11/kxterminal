import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatPrice } from "../lib/market";
import {
  EMOTIONS,
  type JournalEntry,
  type JournalSettings,
  MISTAKES,
  SETUPS,
  askCoach,
  deleteJournalEntry,
  listJournal,
  newManualEntry,
  reviewTrade,
  saveJournalEntry,
} from "./api";
import { type Summary, breakdown, equityCurve, grade, rMultiple, summarize } from "./stats";
import { JOURNAL_CHANGED } from "./useJournalTracker";

type Props = {
  settings: JournalSettings;
  onOpenSettings: () => void;
  /** Show a trade's market on the candle chart. */
  onShowChart: (e: JournalEntry) => void;
};

type Period = "7d" | "30d" | "90d" | "all";
const PERIOD_MS: Record<Period, number> = { "7d": 7, "30d": 30, "90d": 90, all: 0 };
const BROKER_NAMES: Record<string, string> = { ig: "IG", capital: "Capital.com", manual: "Manual", binance: "Binance" };

const fmtR = (r: number | null) => (r == null ? "–" : `${r >= 0 ? "+" : ""}${r.toFixed(2)}R`);
const fmtMoney = (v: number | null, ccy = "") =>
  v == null ? "–" : `${v >= 0 ? "+" : ""}${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${ccy ? ` ${ccy}` : ""}`;
const fmtDate = (t: number) =>
  new Date(t).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const tone = (v: number | null) => (v == null || v === 0 ? "" : v > 0 ? "up" : "down");
const pct = (v: number | null) => (v == null ? "–" : `${Math.round(v * 100)}%`);

function duration(e: JournalEntry) {
  const ms = (e.closedAt ?? Date.now()) - e.openedAt;
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

/** Number input that allows typing partial values ("1.", "") before committing. */
function NumField({ value, onChange, label }: { value: number | null; onChange: (v: number | null) => void; label: string }) {
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => setText(value == null ? "" : String(value)), [value]);
  return (
    <label className="jfield">
      <span>{label}</span>
      <input
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const v = e.target.value.trim() === "" ? null : Number(e.target.value.replace(",", "."));
          if (v === null || Number.isFinite(v)) onChange(v);
        }}
      />
    </label>
  );
}

function Stat({ label, value, cls = "" }: { label: string; value: string; cls?: string }) {
  return (
    <div className="jstat">
      <span className="muted">{label}</span>
      <b className={cls}>{value}</b>
    </div>
  );
}

function Equity({ list }: { list: JournalEntry[] }) {
  const pts = equityCurve(list);
  if (pts.length < 2) return null;
  const w = 220;
  const h = 44;
  const vs = [0, ...pts.map((p) => p.v)];
  const lo = Math.min(...vs);
  const hi = Math.max(...vs);
  const y = (v: number) => h - 3 - ((v - lo) / (hi - lo || 1)) * (h - 6);
  const x = (i: number) => (i / (pts.length - 1)) * w;
  const d = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  const last = pts[pts.length - 1].v;
  return (
    <svg className="jequity" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-label="Equity curve">
      <line x1="0" x2={w} y1={y(0)} y2={y(0)} className="jequity-zero" />
      <path d={d} className={last >= 0 ? "jequity-line up" : "jequity-line down"} />
    </svg>
  );
}

function StatsStrip({ s, list }: { s: Summary; list: JournalEntry[] }) {
  return (
    <div className="jstats">
      <Stat label="Trades" value={String(s.trades)} />
      <Stat label="Win rate" value={pct(s.winRate)} />
      <Stat label="Avg R" value={fmtR(s.avgR)} cls={tone(s.avgR)} />
      <Stat label="Payoff" value={s.payoff == null ? "–" : s.payoff.toFixed(2)} />
      <Stat label="Profit factor" value={s.profitFactor == null ? "–" : s.profitFactor.toFixed(2)} />
      <Stat label="P&L" value={fmtMoney(s.pnl)} cls={tone(s.pnl)} />
      <Equity list={list} />
    </div>
  );
}

function Chips({ options, selected, onToggle }: { options: string[]; selected: string[]; onToggle: (v: string) => void }) {
  return (
    <div className="jchips">
      {options.map((o) => (
        <button key={o} className={selected.includes(o) ? "jchip on" : "jchip"} onClick={() => onToggle(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

function Detail({
  entry,
  onChange,
  onDelete,
  onShowChart,
  beforeReview,
}: {
  entry: JournalEntry;
  beforeReview: () => Promise<unknown>;
  onChange: (e: JournalEntry) => void;
  onDelete: () => void;
  onShowChart: () => void;
}) {
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (patch: Partial<JournalEntry>) => onChange({ ...entry, ...patch });
  const manual = entry.broker === "manual";
  const r = rMultiple(entry);
  const g = grade(entry);

  useEffect(() => {
    setReviewError(null);
    setConfirmDelete(false);
  }, [entry.id]);

  const review = async () => {
    setReviewing(true);
    setReviewError(null);
    try {
      // The review reads the saved trade: save notes typed a moment ago first.
      await beforeReview();
      onChange(await reviewTrade(entry.id));
    } catch (e) {
      setReviewError(String(e));
    } finally {
      setReviewing(false);
    }
  };

  return (
    <div className="jdetail">
      <header className="jdetail-head">
        {manual ? (
          <input className="jtitle-input" value={entry.name} placeholder="Market (e.g. EUR/USD)" onChange={(e) => set({ name: e.target.value, epic: e.target.value })} />
        ) : (
          <h2>{entry.name || entry.epic}</h2>
        )}
        <button className={`jside ${entry.side}`} disabled={!manual} onClick={() => set({ side: entry.side === "buy" ? "sell" : "buy" })}>
          {entry.side === "buy" ? "Long" : "Short"}
        </button>
        <span className="muted">
          {BROKER_NAMES[entry.broker] ?? entry.broker} · {fmtDate(entry.openedAt)}
          {entry.closedAt ? ` → ${fmtDate(entry.closedAt)}` : ""} · {duration(entry)}
        </span>
        <span className="spacer" />
        {entry.status === "open" && <span className="jbadge">{entry.closePendingSince ? "Closing…" : "Open"}</span>}
        {g && <span className="jgrade">{g}</span>}
      </header>

      <div className="jnumbers">
        {manual ? (
          <>
            <NumField label="Entry" value={entry.entry || null} onChange={(v) => set({ entry: v ?? 0 })} />
            <NumField label="Exit" value={entry.exit} onChange={(v) => set({ exit: v, status: v == null ? "open" : "closed", closedAt: v == null ? null : (entry.closedAt ?? Date.now()) })} />
            <NumField label="Stop" value={entry.initialStop} onChange={(v) => set({ initialStop: v, stop: v })} />
            <NumField label="Target" value={entry.target} onChange={(v) => set({ target: v })} />
            <NumField label="Size" value={entry.size} onChange={(v) => set({ size: v ?? 0 })} />
            <NumField label="P&L" value={entry.pnl} onChange={(v) => set({ pnl: v })} />
          </>
        ) : (
          <>
            <Stat label="Entry" value={formatPrice(entry.entry)} />
            <Stat label="Exit" value={entry.exit == null ? "–" : formatPrice(entry.exit)} />
            <Stat
              label="Stop"
              value={
                entry.initialStop == null
                  ? "none"
                  : entry.stop != null && entry.stop !== entry.initialStop
                    ? `${formatPrice(entry.initialStop)} → ${formatPrice(entry.stop)}`
                    : formatPrice(entry.initialStop)
              }
            />
            <Stat label="Target" value={entry.target == null ? "none" : formatPrice(entry.target)} />
            <Stat label="Size" value={String(entry.size)} />
            <Stat label="P&L" value={fmtMoney(entry.pnl, entry.currency)} cls={tone(entry.pnl)} />
          </>
        )}
        <Stat label="Result" value={fmtR(r)} cls={tone(r)} />
        {entry.mfe != null && <Stat label="Best / worst while open" value={`${entry.mfe.toFixed(2)} / -${(entry.mae ?? 0).toFixed(2)}${entry.initialStop != null ? "R" : ""}`} />}
      </div>

      <div className="jform">
        <label className="jfield">
          <span>Setup</span>
          <input list="journal-setups" value={entry.setup} placeholder="Breakout, pullback…" onChange={(e) => set({ setup: e.target.value })} />
          <datalist id="journal-setups">
            {SETUPS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        <label className="jfield">
          <span>Tags</span>
          <input
            value={entry.tags.join(", ")}
            placeholder="london open, a+ setup"
            onChange={(e) => set({ tags: e.target.value.split(",").map((t) => t.trimStart()).filter((t, i, all) => t || i === all.length - 1) })}
            onBlur={() => set({ tags: entry.tags.map((t) => t.trim()).filter(Boolean) })}
          />
        </label>
        <div className="jfield">
          <span>Mistakes</span>
          <Chips
            options={MISTAKES}
            selected={entry.mistakes}
            onToggle={(m) => set({ mistakes: entry.mistakes.includes(m) ? entry.mistakes.filter((x) => x !== m) : [...entry.mistakes, m] })}
          />
        </div>
        <div className="jfield">
          <span>Emotion</span>
          <Chips options={EMOTIONS} selected={[entry.emotion]} onToggle={(m) => set({ emotion: entry.emotion === m ? "" : m })} />
        </div>
        <div className="jfield">
          <span>How well did you follow your plan?</span>
          <div className="jrating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} className={entry.rating != null && n <= entry.rating ? "on" : ""} onClick={() => set({ rating: entry.rating === n ? null : n })} aria-label={`${n} of 5`}>
                {n}
              </button>
            ))}
          </div>
        </div>
        <label className="jfield">
          <span>Notes</span>
          <textarea rows={4} value={entry.notes} placeholder="Why you took it, what you saw, how you managed it…" onChange={(e) => set({ notes: e.target.value })} />
        </label>
      </div>

      <section className="jreview">
        <header>
          <h3>AI review</h3>
          {entry.aiReviewedAt && (
            <span className="muted">
              {entry.aiModel} · {fmtDate(entry.aiReviewedAt)}
            </span>
          )}
          <span className="spacer" />
          <button className="position-order" disabled={reviewing || (manual && !entry.entry)} onClick={review}>
            {reviewing ? "Reviewing…" : entry.aiReview ? "Review again" : "Review with AI"}
          </button>
        </header>
        {reviewError && <p className="down jreview-error">{reviewError}</p>}
        {entry.aiReview ? (
          <div className="jreview-text">{entry.aiReview}</div>
        ) : (
          !reviewError && (
            <p className="muted">
              Write your notes first: the review checks the trade against your setup, notes and rules, using the price chart
              around it.
            </p>
          )
        )}
      </section>

      <footer className="jdetail-foot">
        {entry.broker !== "manual" && (
          <button className="row-action" onClick={onShowChart}>
            Show on chart
          </button>
        )}
        <span className="spacer" />
        <button
          className={confirmDelete ? "row-action armed" : "row-action"}
          onClick={() => (confirmDelete ? onDelete() : setConfirmDelete(true))}
          onBlur={() => setConfirmDelete(false)}
        >
          {confirmDelete ? "Click again to delete" : "Delete"}
        </button>
      </footer>
    </div>
  );
}

const BREAKDOWNS = [
  ["setup", "Setup"],
  ["market", "Market"],
  ["weekday", "Weekday"],
  ["hour", "Hour"],
  ["mistake", "Mistake"],
  ["emotion", "Emotion"],
] as const;

function Insights({ list, period }: { list: JournalEntry[]; period: Period }) {
  const [by, setBy] = useState<(typeof BREAKDOWNS)[number][0]>("setup");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = breakdown(list, by);

  const ask = async (q: string) => {
    setBusy(true);
    setError(null);
    try {
      const days = PERIOD_MS[period];
      setAnswer(await askCoach(q, days ? Date.now() - days * 86_400_000 : null, null));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="jdetail">
      <section>
        <div className="jtabs">
          {BREAKDOWNS.map(([k, label]) => (
            <button key={k} aria-pressed={by === k} onClick={() => setBy(k)}>
              {label}
            </button>
          ))}
        </div>
        {rows.length === 0 ? (
          <p className="muted">No closed trades in this period.</p>
        ) : (
          <table className="jtable">
            <thead>
              <tr>
                <th>{BREAKDOWNS.find((b) => b[0] === by)![1]}</th>
                <th>Trades</th>
                <th>Win rate</th>
                <th>Avg R</th>
                <th>P&L</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ key, summary: s }) => (
                <tr key={key}>
                  <td>{key}</td>
                  <td>{s.trades}</td>
                  <td>{pct(s.winRate)}</td>
                  <td className={tone(s.avgR)}>{fmtR(s.avgR)}</td>
                  <td className={tone(s.pnl)}>{fmtMoney(s.pnl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="jreview">
        <header>
          <h3>AI coach</h3>
          <span className="muted">Looks at the trades in the selected period</span>
          <span className="spacer" />
          <button className="position-order" disabled={busy} onClick={() => ask("")}>
            {busy ? "Thinking…" : "Performance report"}
          </button>
        </header>
        <form
          className="jask"
          onSubmit={(e) => {
            e.preventDefault();
            if (question.trim()) ask(question);
          }}
        >
          <input value={question} placeholder="Ask about your trading, e.g. “Why do I lose on Fridays?”" onChange={(e) => setQuestion(e.target.value)} />
          <button className="row-action" disabled={busy || !question.trim()}>
            Ask
          </button>
        </form>
        {error && <p className="down jreview-error">{error}</p>}
        {answer && <div className="jreview-text">{answer}</div>}
      </section>
    </div>
  );
}

/** Trade journal: list of trades, notes and AI review per trade, statistics and coach. */
export function JournalView({ settings, onOpenSettings, onShowChart }: Props) {
  const [list, setList] = useState<JournalEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pane, setPane] = useState<"trade" | "insights">("trade");
  const [status, setStatus] = useState<"all" | "open" | "closed">("all");
  const [period, setPeriod] = useState<Period>("30d");
  const [search, setSearch] = useState("");
  // Unsaved edits, saved shortly after typing stops.
  const draft = useRef<JournalEntry | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const reload = useCallback(() => {
    listJournal()
      .then((l) => {
        // Keep an entry that is being edited as the user sees it.
        const d = draft.current;
        setList(d ? l.map((e) => (e.id === d.id ? d : e)) : l);
        setLoaded(true);
        setError(null);
      })
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    reload();
    window.addEventListener(JOURNAL_CHANGED, reload);
    return () => window.removeEventListener(JOURNAL_CHANGED, reload);
  }, [reload]);

  const flush = useCallback(() => {
    clearTimeout(saveTimer.current);
    const d = draft.current;
    if (!d) return Promise.resolve();
    draft.current = null;
    return saveJournalEntry(d).catch((e) => setError(`Saving failed: ${e}`));
  }, []);
  useEffect(() => () => void flush(), [flush]);

  const update = (e: JournalEntry) => {
    // An AI review comes back saved already; anything else is a local edit.
    const fromReview = e.aiReviewedAt !== list.find((x) => x.id === e.id)?.aiReviewedAt;
    setList((l) => l.map((x) => (x.id === e.id ? e : x)));
    if (fromReview) {
      if (draft.current?.id === e.id) draft.current = { ...draft.current, aiReview: e.aiReview, aiModel: e.aiModel, aiReviewedAt: e.aiReviewedAt, mfe: e.mfe, mae: e.mae };
      return;
    }
    draft.current = e;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, 600);
  };

  const filtered = useMemo(() => {
    const days = PERIOD_MS[period];
    const from = days ? Date.now() - days * 86_400_000 : 0;
    const q = search.trim().toLowerCase();
    return list.filter(
      (e) =>
        e.openedAt >= from &&
        (status === "all" || e.status === status) &&
        (!q || [e.name, e.epic, e.setup, e.notes, ...e.tags, ...e.mistakes].some((s) => s.toLowerCase().includes(q))),
    );
  }, [list, period, status, search]);

  const summary = useMemo(() => summarize(filtered), [filtered]);
  const selected = list.find((e) => e.id === selectedId) ?? null;
  const select = (id: string | null) => {
    flush();
    setSelectedId(id);
    setPane("trade");
  };

  const addManual = () => {
    const e = newManualEntry();
    setList((l) => [e, ...l]);
    saveJournalEntry(e).catch((err) => setError(String(err)));
    setSelectedId(e.id);
    setPane("trade");
  };

  return (
    <div className="journal">
      <header className="journal-head">
        <div className="jtabs">
          {(["all", "open", "closed"] as const).map((s) => (
            <button key={s} aria-pressed={status === s} onClick={() => setStatus(s)}>
              {s[0].toUpperCase() + s.slice(1)}
            </button>
          ))}
        </div>
        <div className="jtabs">
          {(Object.keys(PERIOD_MS) as Period[]).map((p) => (
            <button key={p} aria-pressed={period === p} onClick={() => setPeriod(p)}>
              {p === "all" ? "All time" : p}
            </button>
          ))}
        </div>
        <input className="jsearch" value={search} placeholder="Search notes, tags, markets" onChange={(e) => setSearch(e.target.value)} />
        <span className="spacer" />
        {settings.showStats && (
          <button className={pane === "insights" ? "row-action active" : "row-action"} onClick={() => { flush(); setPane(pane === "insights" ? "trade" : "insights"); }}>
            Insights & coach
          </button>
        )}
        <button className="row-action" onClick={addManual}>
          + Add trade
        </button>
        <button className="icon-button" title="Journal settings" aria-label="Journal settings" onClick={onOpenSettings}>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <circle cx="9" cy="9" r="2.4" />
            <path d="M9 1.8v2M9 14.2v2M1.8 9h2M14.2 9h2M3.9 3.9l1.4 1.4M12.7 12.7l1.4 1.4M3.9 14.1l1.4-1.4M12.7 5.3l1.4-1.4" />
          </svg>
        </button>
      </header>

      {settings.showStats && <StatsStrip s={summary} list={filtered} />}
      {error && <p className="down journal-error">{error}</p>}

      <div className="journal-body">
        <div className="jlist" role="list">
          {loaded && filtered.length === 0 && (
            <p className="muted jempty">
              {list.length === 0
                ? settings.autoLog
                  ? "No trades yet. Trades you place through IG or Capital.com appear here by themselves."
                  : "No trades yet. Turn on auto-logging in settings, or add a trade by hand."
                : "No trades match these filters."}
            </p>
          )}
          {filtered.map((e) => {
            const r = rMultiple(e);
            const g = grade(e);
            return (
              <button key={e.id} role="listitem" className={e.id === selectedId && pane === "trade" ? "jrow active" : "jrow"} onClick={() => select(e.id)}>
                <span className={`jdot ${e.side}`} />
                <span className="jrow-main">
                  <b>{e.name || e.epic || "New trade"}</b>
                  <small className="muted">
                    {fmtDate(e.openedAt)}
                    {e.setup ? ` · ${e.setup}` : ""}
                  </small>
                </span>
                {e.status === "open" ? (
                  <span className="jbadge">{e.closePendingSince ? "Closing" : "Open"}</span>
                ) : (
                  <span className="jrow-result">
                    <b className={tone(r ?? e.pnl)}>{r != null ? fmtR(r) : fmtMoney(e.pnl)}</b>
                    {r != null && e.pnl != null && <small className={tone(e.pnl)}>{fmtMoney(e.pnl)}</small>}
                  </span>
                )}
                <span className={g ? "jgrade small" : "jgrade small empty"}>{g ?? "·"}</span>
              </button>
            );
          })}
        </div>

        {pane === "insights" && settings.showStats ? (
          <Insights list={filtered} period={period} />
        ) : selected ? (
          <Detail
            key={selected.id}
            entry={selected}
            beforeReview={flush}
            onChange={update}
            onShowChart={() => onShowChart(selected)}
            onDelete={() => {
              draft.current = null;
              clearTimeout(saveTimer.current);
              deleteJournalEntry(selected.id).catch((e) => setError(String(e)));
              setList((l) => l.filter((x) => x.id !== selected.id));
              setSelectedId(null);
            }}
          />
        ) : (
          <div className="jdetail jplaceholder muted">
            <p>Pick a trade to write notes and get an AI review.</p>
            {settings.showStats && <p>Or open “Insights & coach” for your statistics and a coach you can ask questions.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
