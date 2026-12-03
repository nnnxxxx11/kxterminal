import { useState } from "react";
import { toolDef, type Drawing } from "./drawings";
import { canFill, DRAWING_COLORS, type DrawingStyle } from "./drawingStyle";

type Props = {
  drawing: Drawing;
  onStyle: (patch: DrawingStyle) => void;
  onToggle: (patch: { locked?: boolean; hidden?: boolean }) => void;
  onEditText: () => void;
  onSettings: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
};

const WIDTHS = [1, 2, 3, 4];
const DASHES: NonNullable<DrawingStyle["lineStyle"]>[] = ["solid", "dashed", "dotted"];

function DashIcon({ style }: { style: NonNullable<DrawingStyle["lineStyle"]> }) {
  return (
    <svg width="22" height="10" viewBox="0 0 22 10" aria-hidden>
      <line x1="2" y1="5" x2="20" y2="5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
        strokeDasharray={style === "dashed" ? "5 3" : style === "dotted" ? "0.5 3.5" : undefined} />
    </svg>
  );
}

/**
 * Floating quick-edit bar for the selected drawing (TradingView-style): colour, width, line style,
 * fill, text, settings, lock, hide, clone, delete.
 */
export function DrawingBar({ drawing: d, onStyle, onToggle, onEditText, onSettings, onDuplicate, onDelete }: Props) {
  const [open, setOpen] = useState<null | "color" | "fill" | "width" | "dash">(null);
  const style = d.style ?? {};
  const def = toolDef(d.kind);
  const color = style.color ?? "#ffffff";
  const width = style.lineWidth ?? 1;
  const dash = style.lineStyle ?? "solid";
  const fillable = canFill(d.kind) && !["long", "short", "pricerange", "datepricerange"].includes(d.kind);
  const pick = (k: typeof open) => setOpen((cur) => (cur === k ? null : k));

  const swatches = (value: string, set: (c: string) => void, label: string) => (
    <div className="dbar-pop dbar-swatches" role="listbox" aria-label={label}>
      {DRAWING_COLORS.map((c) => (
        <button key={c} role="option" aria-selected={value === c} title={c} style={{ background: c }}
          onClick={() => { set(c); setOpen(null); }} />
      ))}
    </div>
  );

  return (
    <div className="drawing-bar" role="toolbar" aria-label={`Edit ${d.name || def.label}`} onPointerDown={(e) => e.stopPropagation()}>
      <span className="dbar-name">{d.name || def.label}</span>
      <span className="dbar-sep" />
      <div className="dbar-group">
        <button title="Line colour" aria-label="Line colour" aria-expanded={open === "color"} disabled={d.locked} onClick={() => pick("color")}>
          <span className="dbar-swatch" style={{ background: color }} />
        </button>
        {open === "color" && swatches(color, (c) => onStyle({ color: c }), "Line colour")}
      </div>
      {fillable && (
        <div className="dbar-group">
          <button title="Background" aria-label="Background" aria-expanded={open === "fill"} disabled={d.locked} onClick={() => pick("fill")}>
            <span className="dbar-swatch dbar-fill" style={{ background: style.showFill === false ? "transparent" : (style.fillColor ?? "#ffffff") }} />
          </button>
          {open === "fill" && (
            <div className="dbar-pop">
              <div className="dbar-swatches">
                {DRAWING_COLORS.map((c) => (
                  <button key={c} title={c} aria-label={`Background ${c}`} style={{ background: c }}
                    onClick={() => { onStyle({ fillColor: c, showFill: true }); setOpen(null); }} />
                ))}
              </div>
              <label className="dbar-row">
                Opacity
                <input type="range" min={0} max={60} value={Math.round((style.fillOpacity ?? 0.05) * 100)}
                  onChange={(e) => onStyle({ fillOpacity: Number(e.target.value) / 100, showFill: true })} />
              </label>
              <button className="dbar-text" onClick={() => { onStyle({ showFill: style.showFill === false }); setOpen(null); }}>
                {style.showFill === false ? "Show background" : "No background"}
              </button>
            </div>
          )}
        </div>
      )}
      <div className="dbar-group">
        <button title="Line width" aria-label="Line width" aria-expanded={open === "width"} disabled={d.locked} onClick={() => pick("width")}>
          <span className="dbar-width" style={{ height: width }} />
          <span className="dbar-num">{width}px</span>
        </button>
        {open === "width" && (
          <div className="dbar-pop dbar-list">
            {WIDTHS.map((w) => (
              <button key={w} aria-pressed={w === width} onClick={() => { onStyle({ lineWidth: w }); setOpen(null); }}>
                <span className="dbar-width" style={{ height: w }} /> {w}px
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="dbar-group">
        <button title="Line style" aria-label="Line style" aria-expanded={open === "dash"} disabled={d.locked} onClick={() => pick("dash")}>
          <DashIcon style={dash} />
        </button>
        {open === "dash" && (
          <div className="dbar-pop dbar-list">
            {DASHES.map((s) => (
              <button key={s} aria-pressed={s === dash} onClick={() => { onStyle({ lineStyle: s }); setOpen(null); }}>
                <DashIcon style={s} /> {s[0].toUpperCase() + s.slice(1)}
              </button>
            ))}
          </div>
        )}
      </div>
      <button title="Text" aria-label="Edit text" disabled={d.locked} onClick={onEditText}>T</button>
      <span className="dbar-sep" />
      <button title="Settings (double-click the drawing)" aria-label="Drawing settings" onClick={onSettings}>
        <svg width="15" height="15" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
          <circle cx="9" cy="9" r="2.4" />
          <path d="M9 1.8v2M9 14.2v2M1.8 9h2M14.2 9h2M3.9 3.9l1.4 1.4M12.7 12.7l1.4 1.4M3.9 14.1l1.4-1.4M12.7 5.3l1.4-1.4" />
        </svg>
      </button>
      <button title={d.locked ? "Unlock" : "Lock"} aria-label={d.locked ? "Unlock drawing" : "Lock drawing"} aria-pressed={!!d.locked} onClick={() => onToggle({ locked: !d.locked })}>
        <svg width="14" height="15" viewBox="0 0 14 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <rect x="1.5" y="7" width="11" height="7.5" rx="1.5" />
          <path d={d.locked ? "M4 7V4.8a3 3 0 0 1 6 0V7" : "M4 7V4.8a3 3 0 0 1 5.8-1"} />
        </svg>
      </button>
      <button title={d.hidden ? "Show" : "Hide"} aria-label={d.hidden ? "Show drawing" : "Hide drawing"} aria-pressed={!!d.hidden} onClick={() => onToggle({ hidden: !d.hidden })}>
        <svg width="16" height="14" viewBox="0 0 18 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <path d="M1.5 7S4.2 2 9 2s7.5 5 7.5 5-2.7 5-7.5 5-7.5-5-7.5-5Z" />
          <circle cx="9" cy="7" r="2.2" />
          {d.hidden && <path d="M2.5 12.5 15.5 1.5" />}
        </svg>
      </button>
      <button title="Clone" aria-label="Clone drawing" onClick={onDuplicate}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
          <rect x="5" y="5" width="9" height="9" rx="1.5" />
          <path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" />
        </svg>
      </button>
      <button title="Delete (Del)" aria-label="Delete drawing" onClick={onDelete}>
        <svg width="14" height="15" viewBox="0 0 14 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
          <path d="M1.5 3.5h11M5 3.5V2h4v1.5M3 3.5l.7 10.5h6.6L11 3.5" />
        </svg>
      </button>
    </div>
  );
}
