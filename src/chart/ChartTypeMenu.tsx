import { useEffect, useRef, useState } from "react";
import { CHART_TYPES, type ChartType } from "./style";

/** Small monochrome icon per chart type. */
export function ChartTypeIcon({ type }: { type: ChartType }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
      {type === "candles" || type === "heikinashi" ? (
        <>
          <path d="M5 2.5v3M5 12v3.5M13 2.5v2.5M13 11v4.5" {...p} />
          <rect x="3" y="5.5" width="4" height="6.5" rx="0.8" fill="currentColor" />
          <rect x="11" y="5" width="4" height="6" rx="0.8" {...p} fill={type === "heikinashi" ? "currentColor" : "none"} />
        </>
      ) : type === "hollow" ? (
        <>
          <path d="M5 2.5v3M5 12v3.5M13 2.5v2.5M13 11v4.5" {...p} />
          <rect x="3" y="5.5" width="4" height="6.5" rx="0.8" {...p} />
          <rect x="11" y="5" width="4" height="6" rx="0.8" fill="currentColor" />
        </>
      ) : type === "bars" ? (
        <path d="M6 3v12M3.5 6H6M6 11h2.5M12 2.5v11M9.5 4.5H12M12 10h2.5" {...p} />
      ) : type === "line" ? (
        <path d="M2 13l4-5 3 3 7-8" {...p} />
      ) : type === "area" ? (
        <>
          <path d="M2 13l4-5 3 3 7-8v13H2Z" fill="currentColor" opacity="0.25" />
          <path d="M2 13l4-5 3 3 7-8" {...p} />
        </>
      ) : (
        <>
          <path d="M1.5 9.5h15" {...p} strokeDasharray="2 2" />
          <path d="M2 13l4-6 3 4 7-8" {...p} />
        </>
      )}
    </svg>
  );
}

/** Top-bar dropdown to switch the chart type (candles, bars, line, …). */
export function ChartTypeMenu({ value, onChange, disabled }: { value: ChartType; onChange: (t: ChartType) => void; disabled?: boolean }) {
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
  const current = CHART_TYPES.find((t) => t.id === value) ?? CHART_TYPES[0];
  return (
    <div className="chart-type" ref={ref}>
      <button className="icon-button" title={`Chart type: ${current.label}`} aria-label={`Chart type: ${current.label}`}
        aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        <ChartTypeIcon type={value} />
      </button>
      {open && (
        <div className="chart-type-menu" role="menu">
          {CHART_TYPES.map((t) => (
            <button key={t.id} role="menuitemradio" aria-checked={t.id === value} onClick={() => { onChange(t.id); setOpen(false); }}>
              <ChartTypeIcon type={t.id} />
              {t.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
