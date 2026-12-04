import { useEffect, useRef, useState } from "react";
import { Columns, GridFour, Layout, Rows, Square } from "@phosphor-icons/react";
import { LAYOUTS, type ChartLayout, type LayoutId } from "./chartLayout";

/** Icon for a layout. */
export function LayoutIcon({ id }: { id: LayoutId }) {
  const Icon = id === "1" ? Square : id === "2v" ? Columns : id === "2h" ? Rows : id === "3" ? Layout : GridFour;
  return <Icon size={18} aria-hidden />;
}

type Props = {
  value: ChartLayout;
  onLayout: (id: LayoutId) => void;
  onLink: (patch: Partial<Pick<ChartLayout, "linkSymbol" | "linkTimeframe" | "linkCrosshair">>) => void;
  disabled?: boolean;
};

/** Top-bar dropdown: chart layout (1–4 charts) and what the charts share. */
export function LayoutMenu({ value, onLayout, onLink, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  const multi = value.layout !== "1";
  return (
    <div className="chart-type" ref={ref}>
      <button className="icon-button" title="Chart layout" aria-label="Chart layout" aria-haspopup="menu" aria-expanded={open}
        disabled={disabled} onClick={() => setOpen((o) => !o)}>
        <LayoutIcon id={value.layout} />
      </button>
      {open && (
        <div className="chart-type-menu layout-menu" role="menu">
          <div className="layout-grid">
            {LAYOUTS.map((l) => (
              <button key={l.id} role="menuitemradio" aria-checked={value.layout === l.id} title={l.label} aria-label={l.label}
                onClick={() => onLayout(l.id)}>
                <LayoutIcon id={l.id} />
              </button>
            ))}
          </div>
          <div className="layout-sep" />
          <span className="layout-head">Link charts</span>
          {([
            ["linkSymbol", "Same market"],
            ["linkTimeframe", "Same timeframe"],
            ["linkCrosshair", "Crosshair"],
          ] as const).map(([k, label]) => (
            <label key={k} className={multi ? "layout-check" : "layout-check muted"}>
              <input type="checkbox" checked={value[k]} disabled={!multi} onChange={(e) => onLink({ [k]: e.target.checked })} />
              {label}
            </label>
          ))}
          {multi && <p className="layout-hint">Click a chart to make it active; the watchlist and timeframes change the active chart.</p>}
        </div>
      )}
    </div>
  );
}
