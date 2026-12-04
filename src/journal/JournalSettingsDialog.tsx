import { X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import {
  type AiConfigView,
  type AiProvider,
  type JournalSettings,
  PROVIDERS,
  getAiConfig,
  listAiModels,
  saveAiConfig,
  setAiKey,
  testAi,
} from "./api";

type Props = {
  settings: JournalSettings;
  onChange: (s: JournalSettings) => void;
  onClose: () => void;
};

function Toggle({ checked, onChange, title, hint }: { checked: boolean; onChange: (v: boolean) => void; title: string; hint: string }) {
  return (
    <label className="check journal-toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {title}
        <small className="muted">{hint}</small>
      </span>
    </label>
  );
}

/** Journal options and the AI provider (model, key, the trader's rules). */
export function JournalSettingsDialog({ settings, onChange, onClose }: Props) {
  const [ai, setAi] = useState<AiConfigView | null>(null);
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getAiConfig().then(setAi).catch((e) => setStatus({ ok: false, text: String(e) }));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Save AI config shortly after edits (rules are typed).
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!ai || !dirty) return;
    const t = setTimeout(() => {
      saveAiConfig({ provider: ai.provider, models: ai.models, localUrl: ai.localUrl, rules: ai.rules })
        .then((v) => setAi((cur) => (cur ? { ...v, rules: cur.rules } : v)))
        .catch((e) => setStatus({ ok: false, text: String(e) }));
      setDirty(false);
    }, 500);
    return () => clearTimeout(t);
  }, [ai, dirty]);

  const edit = (patch: Partial<AiConfigView>) => {
    setAi((cur) => (cur ? { ...cur, ...patch } : cur));
    setDirty(true);
  };

  const provider = PROVIDERS.find((p) => p.id === ai?.provider) ?? PROVIDERS[0];
  const model = ai ? (ai.models[ai.provider] ?? "") : "";

  const run = async (what: () => Promise<unknown>, done: (r: unknown) => string) => {
    setBusy(true);
    setStatus(null);
    try {
      setStatus({ ok: true, text: done(await what()) });
    } catch (e) {
      setStatus({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings journal-settings" role="dialog" aria-label="Journal settings">
        <header className="settings-head">
          <span className="settings-title">Journal settings</span>
          <button className="ticket-close" onClick={onClose} aria-label="Close">
            <X aria-hidden />
          </button>
        </header>

        <section className="settings-section">
          <h3>Journal</h3>
          <Toggle
            checked={settings.autoLog}
            onChange={(v) => onChange({ ...settings, autoLog: v })}
            title="Log trades automatically"
            hint="Every IG and Capital.com trade is added when you open it and completed when it closes."
          />
          <Toggle
            checked={settings.autoReview}
            onChange={(v) => onChange({ ...settings, autoReview: v })}
            title="AI review when a trade closes"
            hint="Sends the trade to the AI right away (uses your API credits). Off: review by button."
          />
          <Toggle
            checked={settings.showStats}
            onChange={(v) => onChange({ ...settings, showStats: v })}
            title="Statistics and AI coach"
            hint="Win rate, R, breakdowns by setup, market and time, and a coach you can ask questions."
          />
        </section>

        <section className="settings-section">
          <h3>AI</h3>
          {!ai ? (
            <p className="muted">Loading…</p>
          ) : (
            <>
              <div className="settings-row">
                <span>Provider</span>
                <select
                  value={ai.provider}
                  onChange={(e) => {
                    edit({ provider: e.target.value as AiProvider });
                    setModels([]);
                    setStatus(null);
                  }}
                >
                  {PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="settings-row">
                <span>Model</span>
                <span className="journal-model">
                  <input
                    list="ai-models"
                    value={model}
                    placeholder={provider.defaultModel}
                    onChange={(e) => edit({ models: { ...ai.models, [ai.provider]: e.target.value } })}
                  />
                  <datalist id="ai-models">
                    {models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <button
                    className="row-action"
                    disabled={busy}
                    onClick={() => run(listAiModels, (r) => {
                      const list = r as string[];
                      setModels(list);
                      return `${list.length} models found. Pick one in the Model field`;
                    })}
                  >
                    List
                  </button>
                </span>
              </div>
              {ai.provider === "ollama" ? (
                <div className="settings-row">
                  <span>Server</span>
                  <input className="journal-wide" value={ai.localUrl} onChange={(e) => edit({ localUrl: e.target.value })} />
                </div>
              ) : (
                <div className="settings-row">
                  <span>
                    API key{" "}
                    <small className={ai.hasKey[ai.provider] ? "up" : "muted"}>
                      {ai.hasKey[ai.provider] ? "saved" : "not set"}
                    </small>
                  </span>
                  <span className="journal-model">
                    <input
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={key}
                      placeholder={ai.hasKey[ai.provider] ? "•••••••• (paste to replace)" : "Paste your key"}
                      onChange={(e) => setKey(e.target.value)}
                    />
                    <button
                      className="row-action"
                      disabled={busy || !key.trim()}
                      onClick={() =>
                        run(async () => {
                          setAi(await setAiKey(ai.provider, key.trim()));
                          setKey("");
                        }, () => "Key saved on this Mac")
                      }
                    >
                      Save
                    </button>
                    {ai.hasKey[ai.provider] && (
                      <button
                        className="row-action"
                        disabled={busy}
                        onClick={() => run(async () => setAi(await setAiKey(ai.provider, null)), () => "Key removed")}
                      >
                        Remove
                      </button>
                    )}
                  </span>
                </div>
              )}
              <p className="journal-hint muted">{provider.hint}. Trades are only sent to the AI when you ask for a review or the coach (or turn on auto review).</p>
              <div className="journal-rules">
                <span>My trading rules</span>
                <textarea
                  rows={5}
                  value={ai.rules}
                  placeholder={"Every review checks trades against these. For example:\n- Risk max 1% per trade\n- Only trade with the 1h trend\n- No trades in the first 15 min after news"}
                  onChange={(e) => edit({ rules: e.target.value })}
                />
              </div>
              <div className="settings-row">
                <button className="row-action" disabled={busy} onClick={() =>
                    run(async () => {
                      // Test what is on screen, not the last autosave.
                      await saveAiConfig({ provider: ai.provider, models: ai.models, localUrl: ai.localUrl, rules: ai.rules });
                      setDirty(false);
                      return testAi();
                    }, (r) => `Connected to ${provider.name} (${model || provider.defaultModel}): ${String(r).slice(0, 40)}`)
                  }>
                  {busy ? "Working…" : "Test connection"}
                </button>
                {status && <span className={status.ok ? "up journal-status" : "down journal-status"}>{status.text}</span>}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
