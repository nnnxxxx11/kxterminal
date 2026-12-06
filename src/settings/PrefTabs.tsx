import { useEffect, useState } from "react";
import { TOOLS, toolDef, type DrawingKind } from "../chart/drawings";
import {
  ACTIONS,
  UI_SCALES,
  bindingFor,
  comboLabel,
  comboOf,
  type ActionId,
  type Appearance,
  type Prefs,
} from "./prefs";

type Props = { prefs: Prefs; onPrefs: (p: Prefs) => void };

function Choice<T extends string | number>({ value, options, onChange }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <span className="seg-choice">
      {options.map((o) => (
        <button key={String(o.v)} aria-pressed={o.v === value} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </span>
  );
}

/** Settings → Appearance: app size, density, background shade. */
export function AppearanceTab({ prefs, onPrefs }: Props) {
  const a = prefs.appearance;
  const set = (patch: Partial<Appearance>) => onPrefs({ ...prefs, appearance: { ...a, ...patch } });
  return (
    <section className="settings-section">
      <h3>App</h3>
      <div className="settings-row">
        <span>Size</span>
        <Choice value={a.uiScale} onChange={(uiScale) => set({ uiScale })}
          options={UI_SCALES.map((v) => ({ v, label: `${Math.round(v * 100)}%` }))} />
      </div>
      <div className="settings-row">
        <span>Density</span>
        <Choice value={a.density} onChange={(density) => set({ density })}
          options={[{ v: "compact", label: "Compact" }, { v: "normal", label: "Normal" }, { v: "roomy", label: "Roomy" }]} />
      </div>
      <div className="settings-row">
        <span>Theme</span>
        <Choice value={a.shade} onChange={(shade) => set({ shade })}
          options={[{ v: "black", label: "Black" }, { v: "graphite", label: "Graphite" }, { v: "dim", label: "Dim" }, { v: "light", label: "Light" }]} />
      </div>
      <p className="muted journal-hint">Size zooms the whole app. Density changes the height of watchlist and table rows. The chart's own colours are in the Chart tab (pick the Light preset there to match the light theme).</p>
    </section>
  );
}

/** Settings → Drawings: favourite tools and saved default styles per tool. */
export function DrawingsTab({ prefs, onPrefs }: Props) {
  const toggle = (k: DrawingKind) =>
    onPrefs({ ...prefs, favourites: prefs.favourites.includes(k) ? prefs.favourites.filter((x) => x !== k) : [...prefs.favourites, k].slice(0, 12) });
  const defaults = Object.entries(prefs.drawingDefaults) as [DrawingKind, NonNullable<Prefs["drawingDefaults"][DrawingKind]>][];
  return (
    <>
      <section className="settings-section">
        <h3>Favourite tools</h3>
        <p className="muted journal-hint">Shown at the bottom of the drawing toolbar (up to 12). You can also click the star next to a tool in the toolbar's menus.</p>
        <div className="fav-grid">
          {TOOLS.map((t) => (
            <label key={t.kind}>
              <input type="checkbox" checked={prefs.favourites.includes(t.kind)} onChange={() => toggle(t.kind)} />
              {t.label}
            </label>
          ))}
        </div>
      </section>
      <section className="settings-section">
        <h3>Default styles</h3>
        <p className="muted journal-hint">Style a drawing the way you like, then click the star in its edit bar. New drawings of that tool start with it.</p>
        {!defaults.length && <p className="muted">No defaults saved yet.</p>}
        {defaults.map(([k, s]) => (
          <div key={k} className="settings-row">
            <span>{toolDef(k).label}</span>
            <span className="seg-choice">
              {s.color && <i className="ind-swatch-inline" style={{ background: s.color }} />}
              <span className="muted">{[s.lineWidth && `${s.lineWidth}px`, s.lineStyle, s.fillColor && "fill"].filter(Boolean).join(" · ")}</span>
              <button onClick={() => {
                const next = { ...prefs.drawingDefaults };
                delete next[k];
                onPrefs({ ...prefs, drawingDefaults: next });
              }}>Reset</button>
            </span>
          </div>
        ))}
      </section>
    </>
  );
}

/** Settings → Shortcuts: rebind any action by pressing the new keys. */
export function ShortcutsTab({ prefs, onPrefs }: Props) {
  const [listening, setListening] = useState<ActionId | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setListening(null);
      const combo = e.key === "Backspace" || e.key === "Delete" ? "" : comboOf(e);
      if (e.key !== "Backspace" && e.key !== "Delete" && !combo) return; // only a modifier so far
      // Plain letters and digits open the quick switcher; require a modifier for those.
      if (/^[a-z0-9]$/.test(combo)) {
        setNotice("Letters and digits alone open the market search; add ⌥, ⇧ or ⌘.");
        return;
      }
      const shortcuts = { ...prefs.shortcuts, [listening]: combo };
      // One action per combo: take it away from any other action.
      const clash = ACTIONS.find((a) => a.id !== listening && combo && bindingFor(a.id, shortcuts) === combo);
      if (clash) shortcuts[clash.id] = "";
      setNotice(clash ? `${comboLabel(combo)} was used by “${clash.label}”, which now has no shortcut.` : null);
      onPrefs({ ...prefs, shortcuts });
      setListening(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [listening, prefs, onPrefs]);

  const groups = [...new Set(ACTIONS.map((a) => a.group))];
  return (
    <>
      <p className="muted journal-hint" style={{ margin: "12px 18px 0" }}>
        Click a shortcut, then press the new keys. Delete or Backspace removes it, Esc cancels.
      </p>
      {notice && <p className="journal-hint" style={{ margin: "6px 18px 0" }}>{notice}</p>}
      {groups.map((g) => (
        <section key={g} className="settings-section">
          <h3>{g}</h3>
          {ACTIONS.filter((a) => a.group === g).map((a) => {
            const combo = bindingFor(a.id, prefs.shortcuts);
            const changed = prefs.shortcuts[a.id] !== undefined && prefs.shortcuts[a.id] !== a.combo;
            return (
              <div key={a.id} className="shortcut-row">
                <span>{a.label}</span>
                <button className={`shortcut-key${listening === a.id ? " listening" : ""}${combo ? "" : " empty"}`}
                  onClick={() => { setNotice(null); setListening(listening === a.id ? null : a.id); }}>
                  {listening === a.id ? "Press keys…" : combo ? comboLabel(combo) : "-"}
                </button>
                <button className="row-action" disabled={!changed} onClick={() => {
                  const next = { ...prefs.shortcuts };
                  delete next[a.id];
                  onPrefs({ ...prefs, shortcuts: next });
                }}>Reset</button>
              </div>
            );
          })}
        </section>
      ))}
      <div className="settings-row" style={{ padding: "0 18px 12px" }}>
        <button className="row-action" onClick={() => onPrefs({ ...prefs, shortcuts: {} })}>Reset all shortcuts</button>
      </div>
    </>
  );
}
