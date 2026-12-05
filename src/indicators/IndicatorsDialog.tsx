import { Eye, EyeSlash, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { INDICATORS, IndicatorConfig, IndicatorType, indicatorDef, indicatorTitle, newIndicator, placementOf } from "../chart/indicators";
import { formulaProblem } from "../formula/formula";
import { FormulaInput } from "../formula/FormulaInput";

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
            <X aria-hidden />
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
                    <span className="muted"> · {placementOf(c) === "overlay" ? "on price" : "own pane"}</span>
                  </button>
                  <button
                    className="mini-button"
                    title={c.visible ? "Hide" : "Show"}
                    aria-label={c.visible ? `Hide ${indicatorTitle(c)}` : `Show ${indicatorTitle(c)}`}
                    onClick={() => update(c.id, { visible: !c.visible })}
                  >
                    {c.visible ? (
                      <Eye aria-hidden />
                    ) : (
                      <EyeSlash aria-hidden />
                    )}
                  </button>
                  <button
                    className="mini-button"
                    title="Remove"
                    aria-label={`Remove ${indicatorTitle(c)}`}
                    onClick={() => onChange(list.filter((x) => x.id !== c.id))}
                  >
                    <X aria-hidden />
                  </button>
                </div>
                {open && (
                  <div className="ind-edit">
                    {c.type === "formula" && <FormulaField value={c.formula ?? ""} onChange={(formula) => update(c.id, { formula })} />}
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
                      .filter((o) => o.style === "line" || o.style === "zone" || o.style === "dots" || o.style === "step" || o.style === "marker")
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
            {(["Custom", "Trend", "Momentum", "Volatility", "Volume"] as const).map((g) => {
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

/** Formula text with live checking (the chart updates as soon as it is valid). */
function FormulaField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const problem = formulaProblem(text);
  return (
    <div className="formula-field">
      <FormulaInput value={text} onChange={(v) => {
        setText(v);
        if (!formulaProblem(v)) onChange(v);
      }} />
      <div className={problem ? "formula-status bad" : "formula-status"}>
        {problem ? problem.message : "A number draws a line; a condition (close > open) marks the bars where it is true."}
      </div>
    </div>
  );
}
