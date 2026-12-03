import { useEffect, useState } from "react";
import { INDICATORS, IndicatorConfig, IndicatorType, indicatorDef, indicatorTitle, newIndicator } from "../chart/indicators";

type Props = {
  list: IndicatorConfig[];
  onChange: (list: IndicatorConfig[]) => void;
  onClose: () => void;
};

/** Add, edit, hide and remove indicators. Changes apply live. */
export function IndicatorsDialog({ list, onChange, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const add = (type: IndicatorType) => {
    const c = newIndicator(type, list);
    onChange([...list, c]);
    setEditing(c.id);
  };
  const update = (id: string, patch: Partial<IndicatorConfig>) =>
    onChange(list.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const shown = INDICATORS.filter((d) => `${d.name} ${d.short}`.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings indicators" role="dialog" aria-label="Indicators">
        <header className="settings-head">
          <span className="settings-title">Indicators</span>
          <button className="ticket-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <section className="settings-section">
          <h3>On this chart ({list.length})</h3>
          {list.length === 0 && <div className="muted ind-empty">No indicators yet. Add one below.</div>}
          {list.map((c) => {
            const def = indicatorDef(c.type);
            const open = editing === c.id;
            return (
              <div key={c.id} className={open ? "ind-item open" : "ind-item"}>
                <div className="ind-row">
                  <span className="ind-swatches">
                    {def.outputs.map((o) => (
                      <i key={o.key} style={{ background: c.colors[o.key] }} />
                    ))}
                  </span>
                  <button className="ind-name" onClick={() => setEditing(open ? null : c.id)}>
                    {indicatorTitle(c)}
                    <span className="muted"> · {def.placement === "overlay" ? "on price" : "own pane"}</span>
                  </button>
                  <button
                    className="mini-button"
                    title={c.visible ? "Hide" : "Show"}
                    aria-label={c.visible ? `Hide ${indicatorTitle(c)}` : `Show ${indicatorTitle(c)}`}
                    onClick={() => update(c.id, { visible: !c.visible })}
                  >
                    {c.visible ? (
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                        <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8Z" />
                        <circle cx="8" cy="8" r="2" />
                      </svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                        <path d="M2 2l12 12M6.6 3.7A6.9 6.9 0 0 1 8 3.5c4.1 0 6.5 4.5 6.5 4.5a11.6 11.6 0 0 1-1.9 2.4M4.1 5A11.5 11.5 0 0 0 1.5 8s2.4 4.5 6.5 4.5c1 0 1.9-.3 2.7-.7" />
                      </svg>
                    )}
                  </button>
                  <button
                    className="mini-button"
                    title="Remove"
                    aria-label={`Remove ${indicatorTitle(c)}`}
                    onClick={() => onChange(list.filter((x) => x.id !== c.id))}
                  >
                    ×
                  </button>
                </div>
                {open && (
                  <div className="ind-edit">
                    {def.params.map((p) => p.bool ? (
                      <label key={p.key} className="settings-row">
                        <span>{p.label}</span>
                        <input type="checkbox" checked={(c.params[p.key] ?? p.default) >= 0.5}
                          onChange={(e) => update(c.id, { params: { ...c.params, [p.key]: e.target.checked ? 1 : 0 } })} />
                      </label>
                    ) : p.options ? (
                      <label key={p.key} className="settings-row">
                        <span>{p.label}</span>
                        <select value={c.params[p.key] ?? p.default}
                          onChange={(e) => update(c.id, { params: { ...c.params, [p.key]: Number(e.target.value) } })}>
                          {p.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </label>
                    ) : (
                      <label key={p.key} className="settings-row">
                        <span>{p.label}</span>
                        <span className="num-input">
                          <input
                            type="number"
                            min={p.min}
                            max={p.max}
                            step={p.step ?? 1}
                            value={c.params[p.key]}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v) && v >= p.min && v <= p.max) update(c.id, { params: { ...c.params, [p.key]: v } });
                            }}
                          />
                        </span>
                      </label>
                    ))}
                    {def.outputs
                      .filter((o) => o.style === "line" || o.style === "zone" || o.style === "dots" || o.style === "step")
                      .map((o) => (
                        <div key={o.key} className="settings-row">
                          <span>{def.outputs.length > 1 ? `${o.label} colour` : "Colour"}</span>
                          <label className="swatch" aria-label={`${o.label} colour`}>
                            <input
                              type="color"
                              value={c.colors[o.key]}
                              onChange={(e) => update(c.id, { colors: { ...c.colors, [o.key]: e.target.value } })}
                            />
                            <span style={{ background: c.colors[o.key] }} />
                          </label>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            );
          })}
        </section>

        <section className="settings-section">
          <h3>Add</h3>
          <input className="ind-search" placeholder="Search indicators" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="ind-catalog">
            {(["Trend", "Momentum", "Volatility", "Volume"] as const).map((g) => {
              const items = shown.filter((d) => d.group === g);
              return items.length ? (
                <div key={g} className="ind-group">
                  <h4>{g}</h4>
                  {items.map((d) => (
                    <button key={d.type} className="ind-add" onClick={() => add(d.type)}>
                      <span>{d.name}</span>
                      <span className="muted">{d.placement === "overlay" ? "on price" : "own pane"} · +</span>
                    </button>
                  ))}
                </div>
              ) : null;
            })}
          </div>
        </section>

        <footer className="settings-foot">
          <span className="muted">Indicators apply to every chart.</span>
          <button className="position-order" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
