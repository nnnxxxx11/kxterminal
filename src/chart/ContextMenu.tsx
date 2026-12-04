import { Check } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export type MenuItem =
  | { label: string; onClick: () => void; checked?: boolean; hint?: string; danger?: boolean; disabled?: boolean }
  | "separator";

/** Small right-click menu at (x, y) inside its positioned parent; closes on Esc or outside click. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  // Keep the menu inside the chart when opened near an edge.
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent) return;
    const left = Math.max(4, Math.min(x, parent.clientWidth - el.offsetWidth - 4));
    const top = Math.max(4, Math.min(y, parent.clientHeight - el.offsetHeight - 4));
    setPos({ left, top });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    // Next tick, so the right-click that opened the menu does not close it.
    const t = setTimeout(() => {
      window.addEventListener("pointerdown", onDown, true);
      window.addEventListener("keydown", onKey, true);
    }, 0);
    ref.current?.focus();
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  return (
    <div ref={ref} className="context-menu" role="menu" tabIndex={-1} style={pos} onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, i) =>
        item === "separator" ? (
          <div key={i} className="context-sep" role="separator" />
        ) : (
          <button
            key={i}
            role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={item.checked}
            disabled={item.disabled}
            className={item.danger ? "danger" : undefined}
            onClick={() => {
              onClose();
              item.onClick();
            }}
          >
            <span className="context-check">{item.checked ? <Check aria-hidden /> : null}</span>
            <span className="context-label">{item.label}</span>
            {item.hint && <span className="context-hint">{item.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}
