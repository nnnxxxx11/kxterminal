import { X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { FIB_LEVELS, toolDef, type Drawing, type Point } from "./drawings";
import { canExtend, canFill, rememberPositionColors, type DrawingStyle } from "./drawingStyle";
import { ColorSwatches } from "./ColorSwatches";

type Patch = Partial<Pick<Drawing, "style" | "text" | "locked" | "hidden" | "name" | "pts">>;
type Props = {
  selected: Drawing | null;
  drawings: Drawing[];
  onChange: (id: string, patch: Patch) => void;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onReorder: (id: string, front: boolean) => void;
  onHideAll: (hidden: boolean) => void;
  onClose: () => void;
};

/** Commit an edit once, so typing does not create one undo step per character. */
function Field({ value, onCommit, label, type = "text", min, max }: {
  value: string; onCommit: (value: string) => void; label: string; type?: string; min?: number; max?: number;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (type === "number" && (!draft.trim() || !Number.isFinite(Number(draft)) || (min !== undefined && Number(draft) < min) || (max !== undefined && Number(draft) > max))) {
      setDraft(value); return;
    }
    if (type === "datetime-local" && !Number.isFinite(Date.parse(`${draft}Z`))) { setDraft(value); return; }
    if (draft !== value) onCommit(draft);
  };
  return <label className="drawing-field"><span>{label}</span><input aria-label={label} type={type} value={draft} min={min} max={max} step="any"
    onChange={(e) => setDraft(e.target.value)} onBlur={commit}
    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.stopPropagation(); setDraft(value); } }} /></label>;
}

function Palette({ label, value, onChange }: { label: string; value: string; onChange: (color: string) => void }) {
  return <fieldset className="drawing-palette"><legend>{label}</legend><ColorSwatches value={value} label={label} onPick={onChange} /></fieldset>;
}

export function DrawingOptions({ selected: d, drawings, onChange, onSelect, onDuplicate, onDelete, onReorder, onHideAll, onClose }: Props) {
  const [tab, setTab] = useState<"style" | "coordinates" | "objects">(d ? "style" : "objects");
  const style = d?.style ?? {};
  const set = (patch: DrawingStyle) => d && onChange(d.id, { style: patch });
  const annotation = d && toolDef(d.kind).text;
  const setPoint = (i: number, patch: Partial<Point>) => {
    if (d) onChange(d.id, { pts: d.pts.map((p, index) => index === i ? { ...p, ...patch } : p) });
  };
  return <section className="drawing-options" aria-label="Drawing options" onKeyDown={(e) => {
    if (e.key === "Escape") { e.stopPropagation(); onClose(); }
  }}>
    <header><div><strong>{d ? d.name || toolDef(d.kind).label : "Drawings"}</strong></div>
      <button aria-label="Close drawing options" onClick={onClose}><X aria-hidden /></button></header>
    <div className="drawing-tabs" role="tablist" aria-label="Drawing options sections">
      {(["style", "coordinates", "objects"] as const).map((t, i, tabs) => <button key={t} role="tab" tabIndex={tab === t ? 0 : -1}
        onKeyDown={(e) => {
          const next = e.key === "ArrowRight" ? tabs[(i + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(i + tabs.length - 1) % tabs.length] : e.key === "Home" ? tabs[0] : e.key === "End" ? tabs[tabs.length - 1] : null;
          if (next) { e.preventDefault(); e.stopPropagation(); setTab(next); document.getElementById(`drawing-tab-${next}`)?.focus(); }
        }} id={`drawing-tab-${t}`} aria-controls="drawing-options-content" aria-selected={tab === t}
        onClick={() => setTab(t)}>{t === "objects" ? `Objects (${drawings.length})` : t === "style" ? "Style" : "Coordinates"}</button>)}
    </div>
    <div className="drawing-options-content" id="drawing-options-content" role="tabpanel" aria-labelledby={`drawing-tab-${tab}`}>
      {tab === "objects" ? <>
        {!!drawings.length && <div className="drawing-list-actions"><button onClick={() => onHideAll(!drawings.every((item) => item.hidden))}>{drawings.every((item) => item.hidden) ? "Show all drawings" : "Hide all drawings"}</button></div>}
        <p className="drawing-help">Select an object to edit it. Hidden drawings stay in this list.</p>
        {!drawings.length && <p className="drawing-empty">Your drawings will appear here.</p>}
        {drawings.slice().reverse().map((item) => <div key={item.id} className={`drawing-object ${item.id === d?.id ? "selected" : ""}`}>
          <button className="drawing-object-name" onClick={() => { onSelect(item.id); setTab("style"); }}>{item.name || toolDef(item.kind).label}</button>
          <button title={item.hidden ? "Show drawing" : "Hide drawing"} aria-label={`${item.hidden ? "Show" : "Hide"} ${item.name || toolDef(item.kind).label}`} aria-pressed={!!item.hidden}
            onClick={() => onChange(item.id, { hidden: !item.hidden })}>{item.hidden ? "Show" : "Hide"}</button>
          <button title={item.locked ? "Unlock drawing" : "Lock drawing"} aria-label={`${item.locked ? "Unlock" : "Lock"} ${item.name || toolDef(item.kind).label}`} aria-pressed={!!item.locked}
            onClick={() => onChange(item.id, { locked: !item.locked })}>{item.locked ? "Unlock" : "Lock"}</button>
        </div>)}
      </> : !d ? <p className="drawing-empty">Select a drawing on the chart or in Objects to edit its options.</p> : tab === "coordinates" ? <>
        <p className="drawing-help">Exact anchors. Times are shown in UTC.{d.locked ? " Unlock the drawing to edit coordinates." : ""}</p>
        <fieldset className="drawing-coordinates" disabled={d.locked}>
          {d.pts.map((point, i) => <div key={`${d.id}-${i}`}><h4>Point {i + 1}</h4>
            <Field label={`Point ${i + 1} price`} type="number" value={String(point.p)} onCommit={(value) => setPoint(i, { p: Number(value) })} />
            <Field label={`Point ${i + 1} time (UTC)`} type="datetime-local" value={new Date(point.t).toISOString().slice(0, 19)} onCommit={(value) => {
              const t = Date.parse(`${value}Z`); if (Number.isFinite(t)) setPoint(i, { t });
            }} />
          </div>)}
        </fieldset>
      </> : <>
        <Field key={d.id} label="Name" value={d.name ?? ""} onCommit={(name) => onChange(d.id, { name })} />
        <Palette label="Line colour" value={style.color ?? "#ffffff"} onChange={(color) => set({ color })} />
        <div className="drawing-two-col">
          <label className="drawing-field"><span>Line width</span><select aria-label="Line width" value={style.lineWidth ?? "default"} onChange={(e) => set({ lineWidth: Number(e.target.value) })}>
            <option value="default" disabled>Default</option>{[1, 2, 3, 4, 6, 8].map((n) => <option key={n} value={n}>{n} px</option>)}</select></label>
          <label className="drawing-field"><span>Line style</span><select aria-label="Line style" value={style.lineStyle ?? "default"} onChange={(e) => set({ lineStyle: e.target.value as DrawingStyle["lineStyle"] })}>
            <option value="default" disabled>Default</option><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></label>
        </div>
        {canExtend(d.kind) && <div className="drawing-two-col">
          <label className="drawing-check"><input type="checkbox" checked={style.extendLeft ?? d.kind === "extended"} onChange={(e) => set({ extendLeft: e.target.checked })} />Extend left</label>
          <label className="drawing-check"><input type="checkbox" checked={style.extendRight ?? (d.kind === "ray" || d.kind === "extended")} onChange={(e) => set({ extendRight: e.target.checked })} />Extend right</label>
        </div>}
        {(d.kind === "long" || d.kind === "short") && <div className="drawing-section">
          <Palette label="Target zone colour" value={style.targetColor ?? "#089981"} onChange={(targetColor) => { set({ targetColor }); rememberPositionColors({ targetColor }); }} />
          <Palette label="Stop zone colour" value={style.stopColor ?? "#f23645"} onChange={(stopColor) => { set({ stopColor }); rememberPositionColors({ stopColor }); }} />
          <p className="drawing-help">New long and short positions start with the colours you pick here.</p>
        </div>}
        {canFill(d.kind) && <div className="drawing-section">
          <label className="drawing-check"><input type="checkbox" checked={style.showFill !== false} onChange={(e) => set({ showFill: e.target.checked })} />Background fill</label>
          {!["long", "short", "pricerange", "datepricerange"].includes(d.kind) && <Palette label="Fill colour" value={style.fillColor ?? "#ffffff"} onChange={(fillColor) => set({ fillColor })} />}
          <Field label="Fill opacity (%)" type="number" min={0} max={100} value={String(Math.round((style.fillOpacity ?? (["long", "short"].includes(d.kind) ? 0.16 : 0.05)) * 100))} onCommit={(n) => set({ fillOpacity: Number(n) / 100 })} />
        </div>}
        <div className="drawing-section">
          <Field key={`${d.id}-text`} label="Text" value={d.text ?? ""} onCommit={(text) => onChange(d.id, { text })} />
          <Palette label="Text colour" value={style.textColor ?? "#ffffff"} onChange={(textColor) => set({ textColor })} />
          <div className="drawing-two-col">
            <Field label="Font size" type="number" min={10} max={32} value={String(style.fontSize ?? 13)} onCommit={(n) => set({ fontSize: Number(n) })} />
            <div className="drawing-font"><button aria-label="Bold text" aria-pressed={!!style.bold} onClick={() => set({ bold: !style.bold })}><b>B</b></button>
              <button aria-label="Italic text" aria-pressed={!!style.italic} onClick={() => set({ italic: !style.italic })}><i>I</i></button></div>
          </div>
          {!annotation && <label className="drawing-check"><input type="checkbox" checked={style.showLabels !== false} onChange={(e) => set({ showLabels: e.target.checked })} />Show labels</label>}
        </div>
        {["fib", "fibext", "fibchannel"].includes(d.kind) && <div className="drawing-section">
          <Field key={`${d.id}-levels`} label="Fibonacci levels" value={(style.levels ?? (d.kind === "fibext" ? [0, 0.382, 0.618, 1, 1.272, 1.618, 2, 2.618] : d.kind === "fibchannel" ? [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618] : FIB_LEVELS)).join(", ")} onCommit={(value) => {
            const levels = value.split(",").map((n) => Number(n.trim()));
            if (value.trim() && levels.every((n) => Number.isFinite(n) && Math.abs(n) <= 100)) set({ levels });
          }} />
          <p className="drawing-help">Comma-separated ratios, for example 0, 0.5, 0.618, 1.</p>
        </div>}
        <button className="drawing-reset" onClick={() => onChange(d.id, { style: undefined })}>Reset style to defaults</button>
      </>}
    </div>
    {d && <footer><button aria-pressed={!!d.locked} onClick={() => onChange(d.id, { locked: !d.locked })}>{d.locked ? "Unlock" : "Lock"}</button>
      <button aria-pressed={!!d.hidden} onClick={() => onChange(d.id, { hidden: !d.hidden })}>{d.hidden ? "Show" : "Hide"}</button>
      <button onClick={() => onDuplicate(d.id)}>Duplicate</button><button onClick={() => onDelete(d.id)}>Delete</button>
      <button onClick={() => onReorder(d.id, true)}>Bring to front</button><button onClick={() => onReorder(d.id, false)}>Send to back</button></footer>}
  </section>;
}
