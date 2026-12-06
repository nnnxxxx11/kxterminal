import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { useRef, useState, type ReactNode } from "react";

type Props = {
  /** Position of the current market in the watchlist (0-based), and how many there are. */
  index: number;
  count: number;
  onStep: (dir: 1 | -1) => void;
  children: ReactNode;
};

/** Distance (px) or fling speed (px/ms) that changes market. */
const SWIPE_PX = 56;
const FLING = 0.45;

/**
 * Phone: swipe the market row left / right for the next / previous market in the watchlist.
 * The row follows the finger; the arrows do the same on a tap.
 */
export function MarketSwipe({ index, count, onStep, children }: Props) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number; t: number; id: number; horizontal: boolean | null } | null>(null);
  const can = count > 1;

  const end = (x: number) => {
    const s = start.current;
    start.current = null;
    if (!s || !s.horizontal) return setDx(0);
    const d = x - s.x;
    const speed = Math.abs(d) / Math.max(1, performance.now() - s.t);
    setDx(0);
    if (Math.abs(d) > SWIPE_PX || (Math.abs(d) > 20 && speed > FLING)) onStep(d < 0 ? 1 : -1);
  };

  return (
    <div className="market-swipe">
      {can && <button className="ms-arrow" aria-label="Previous market" onClick={() => onStep(-1)}><CaretLeft aria-hidden /></button>}
      <div
        className="ms-track"
        style={dx ? { transform: `translateX(${dx}px)`, opacity: 1 - Math.min(0.5, Math.abs(dx) / 300), transition: "none" } : undefined}
        onPointerDown={(e) => {
          if (!can || e.pointerType === "mouse") return;
          start.current = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, horizontal: null };
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s || s.id !== e.pointerId) return;
          const ddx = e.clientX - s.x, ddy = e.clientY - s.y;
          // Decide once: a mostly-sideways move is a swipe, anything else is left alone.
          if (s.horizontal == null && Math.hypot(ddx, ddy) > 8) s.horizontal = Math.abs(ddx) > Math.abs(ddy);
          if (s.horizontal) setDx(ddx * 0.6);
        }}
        onPointerUp={(e) => end(e.clientX)}
        onPointerCancel={() => {
          start.current = null;
          setDx(0);
        }}
      >
        {children}
      </div>
      {can && (
        <>
          <span className="ms-count" aria-label={`Market ${index + 1} of ${count}`}>{index + 1}/{count}</span>
          <button className="ms-arrow" aria-label="Next market" onClick={() => onStep(1)}><CaretRight aria-hidden /></button>
        </>
      )}
    </div>
  );
}
