import { useEffect, useRef, useState } from "react";
import { LAYOUTS, type ChartLayout, type LayoutId } from "./chartLayout";

/** Mini grid icon for a layout. */
export function LayoutIcon({ id }: { id: LayoutId }) {
  const r = (x: number, y: number, w: number, h: number) => (
    <rect key={`${x}${y}${w}${h}`} x={x} y={y} width={w} height={h} rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
  );
  const cells =
    id === "1" ? [r(2, 3, 14, 12)]
      : id === "2v" ? [r(2, 3, 6.5, 12), r(9.5, 3, 6.5, 12)]
        : id === "2h" ? [r(2, 3, 14, 5.5), r(2, 9.5, 14, 5.5)]
          : id === "3" ? [r(2, 3, 8, 12), r(11, 3, 5, 5.5), r(11, 9.5, 5, 5.5)]
            : [r(2, 3, 6.5, 5.5), r(9.5, 3, 6.5, 5.5), r(2, 9.5, 6.5, 5.5), r(9.5, 9.5, 6.5, 5.5)];
  return <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>{cells}</svg>;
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
