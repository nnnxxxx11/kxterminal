import { useRef } from "react";

export type Layout = { sideW: number; sideHidden: boolean; panelH: number };
export const LAYOUT_KEY = "kx.layout";
export const DEFAULT_LAYOUT: Layout = { sideW: 280, sideHidden: false, panelH: 250 };

/** Panel sizes are a per-machine UI preference (like window size), kept in localStorage. */
export function loadLayout(): Layout {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}");
    const num = (v: unknown, d: number, lo: number, hi: number) =>
      typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
    return {
      sideW: num(raw.sideW, DEFAULT_LAYOUT.sideW, 180, 560),
      sideHidden: raw.sideHidden === true,
      panelH: num(raw.panelH, DEFAULT_LAYOUT.panelH, 120, 2000),
    };
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

type Props = {
  axis: "x" | "y";
  title: string;
  /** Size when the drag starts; onDrag gets the pointer travel and that start size. */
  startValue: () => number;
  onDrag: (delta: number, start: number) => void;
  onDoubleClick?: () => void;
};

/** Thin drag handle between panels (vertical bar for axis "x", horizontal for "y"). */
export function Splitter({ axis, title, startValue, onDrag, onDoubleClick }: Props) {
  const drag = useRef<{ from: number; start: number } | null>(null);
  return (
    <div
      className={`splitter splitter-${axis}`}
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      title={title}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { from: axis === "x" ? e.clientX : e.clientY, start: startValue() };
        document.body.classList.add(axis === "x" ? "resizing-x" : "resizing-y");
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) onDrag((axis === "x" ? e.clientX : e.clientY) - d.from, d.start);
      }}
      onPointerUp={(e) => {
        drag.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        document.body.classList.remove("resizing-x", "resizing-y");
      }}
      onDoubleClick={onDoubleClick}
    />
  );
}
