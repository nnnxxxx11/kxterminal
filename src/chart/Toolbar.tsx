import { createPortal } from "react-dom";
import { ArrowSquareOut, ArrowsDownUp, ArrowsLeftRight, CornersIn, CornersOut, DotsSix, DotsSixVertical, Magnet, PushPin, Star, Trash } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { TOOLS, toolDef, hasStraightSegments, type DrawingKind, type Tool, type ToolGroup } from "./drawings";

type Props = {
  tool: Tool;
  magnet: boolean;
  onTool: (t: Tool) => void;
  /** Favourite tools, shown in their own section; the star in the menus toggles them. */
  favourites?: DrawingKind[];
  onFavourite?: (kind: DrawingKind) => void;
  onMagnet: (on: boolean) => void;
  onClear: () => void;
  /** Phone: a horizontal bar docked at the bottom of the chart (no floating controls). */
  phone?: boolean;
};

const S = {
  width: 18,
  height: 18,
  viewBox: "0 0 18 18",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** Line icon from one path, with optional filled anchor dots. */
const ic = (d: string, dots: [number, number][] = [], extra?: ReactNode) => (
  <svg {...S}>
    {extra}
    <path d={d} />
    {dots.map(([x, y], i) => (
      <circle key={i} cx={x} cy={y} r="1.4" fill="currentColor" />
    ))}
  </svg>
);

const position = (top: string, bottom: string) => (
  <svg {...S}>
    <rect x="3" y="2.5" width="12" height="6.5" fill={top} fillOpacity="0.35" stroke="none" />
    <rect x="3" y="9" width="12" height="6.5" fill={bottom} fillOpacity="0.35" stroke="none" />
    <path d="M3 9h12" />
  </svg>
);

// Monochrome line icons, 18×18.
const ICONS: Record<Tool, ReactNode> = {
  cursor: ic("M9 3v12M3 9h12"),
  trendline: ic("M3.5 14.5l11-11", [[3.5, 14.5], [14.5, 3.5]]),
  ray: ic("M3.5 14.5L16 2", [[3.5, 14.5], [9, 9]]),
  infoline: ic("M3 14l8-8M11 6h5v4h-5z", [[3, 14]]),
  extended: ic("M1.5 16.5l15-15", [[6, 12], [12, 6]]),
  trendangle: ic("M3 14L14 4M3 14h11M9 14a6 6 0 00-1.5-4", [[3, 14]]),
  hline: ic("M2 9h14", [[9, 9]]),
  hray: ic("M5 9h11", [[5, 9]]),
  vline: ic("M9 2v14", [[9, 9]]),
  crossline: ic("M2 9h14M9 2v14", [[9, 9]]),
  channel: ic("M2 11l11-7M5 15l11-7", [[2, 11], [13, 4], [16, 8]]),
  flatchannel: ic("M2 12l13-8M2 15h14", [[2, 12], [15, 4]]),
  regression: ic("M2 12l14-6M2 8.5l14-6M2 15.5l14-6"),
  pitchfork: ic("M2 9h6M8 9l8-5M8 9l8 5M8 9h8M5 4l0 10", [[2, 9]]),
  schiff: ic("M2 12l6-3M8 9l8-5M8 9l8 5M8 9h8", [[2, 12]]),
  fib: ic("M2 3.5h14M2 7h14M2 10h14M2 14.5h14"),
  fibext: ic("M2 14l4-8 3 5M9 3h7M9 6.5h7M9 10h7M9 14h7", [[2, 14], [6, 6], [9, 11]]),
  fibchannel: ic("M2 8l14-6M2 11.5l14-6M2 15l14-6"),
  fibtime: ic("M3 2v14M5 2v14M8 2v14M13 2v14"),
  fibfan: ic("M2 16L16 2M2 16l14-6M2 16l14-11M2 16l6-14M2 16l11-14"),
  fibcircles: ic("M9 9m-2.5 0a2.5 2.5 0 105 0a2.5 2.5 0 10-5 0M9 9m-6 0a6 6 0 1012 0a6 6 0 10-12 0"),
  gannbox: ic("M2.5 2.5h13v13h-13zM2.5 2.5l13 13M7 2.5v13M11 2.5v13M2.5 7h13M2.5 11h13"),
  gannfan: ic("M2 16L16 2M2 16l14-5M2 16l5-14M2 16l14-9M2 16l9-14"),
  xabcd: ic("M2 13l3-9 4 6 3-4 4 9", [[2, 13], [5, 4], [9, 10], [12, 6], [16, 15]]),
  cypher: ic("M2 14l3-10 3 6 4-7 4 12", [[2, 14], [5, 4], [8, 10], [12, 3], [16, 15]]),
  abcd: ic("M2 14l4-10 4 6 6-8", [[2, 14], [6, 4], [10, 10], [16, 2]]),
  headshoulders: ic("M1.5 14l3-6 2 3 2.5-8 2.5 8 2-3 3 6"),
  trianglepattern: ic("M2 3l4 12 4-9 4 6M2 3l12 9M6 15l8-3"),
  threedrives: ic("M1.5 13l2-5 2 3 3-7 2 3 3-6 3 12"),
  elliott5: ic("M2 15l3-6 2 3 4-9 2 4 3-5"),
  elliott3: ic("M2 4l5 8 3-4 6 8", [[7, 12], [10, 8], [16, 16]]),
  elliotttriangle: ic("M2 4l3 10 3-8 3 6 3-4 2 3"),
  elliottcombo: ic("M2 4l4 6 3-3 4 7 3-2"),
  cyclic: ic("M3 2v14M7.5 2v14M12 2v14M16.5 2v14"),
  timecycles: ic("M1.5 12a3.5 3.5 0 017 0M8.5 12a3.5 3.5 0 017 0M1 14h16"),
  sine: ic("M1.5 9c2-6 4-6 5 0s3 6 5 0 3-6 5 0"),
  long: position("var(--up)", "var(--down)"),
  short: position("var(--down)", "var(--up)"),
  pricerange: ic("M3 3h12M3 15h12M9 4v10M7 6l2-2 2 2M7 12l2 2 2-2"),
  daterange: ic("M3 3v12M15 3v12M4 9h10M6 7l-2 2 2 2M12 7l2 2-2 2"),
  datepricerange: ic("M3 3h12v12H3zM9 5v8M5 9h8"),
  avwap: ic("M2 13c3-1 4-6 7-6s4 3 7 2", [[2, 13]]),
  volprofile: ic("M3 3h5M3 6h9M3 9h12M3 12h7M3 15h4M3 2v14"),
  anchoredvp: ic("M5 4h5M5 7h9M5 10h6M5 13h3M5 3v13", [[3, 16]]),
  brush: ic("M2 14c3 0 3-4 6-4s2 4 5 3 3-6 3-6"),
  highlighter: (
    <svg {...S}>
      <path d="M3 12c3-2 6-5 12-6" strokeWidth="5" strokeOpacity="0.35" />
      <path d="M3 12c3-2 6-5 12-6" />
    </svg>
  ),
  rect: ic("M3 4.5h12v9H3z"),
  circle: ic("M9 9m-6 0a6 6 0 1012 0a6 6 0 10-12 0"),
  ellipse: ic("M9 9m-7 0a7 4.5 0 1014 0a7 4.5 0 10-14 0"),
  triangle: ic("M9 3l7 12H2z"),
  arc: ic("M2 14C4 4 14 4 16 14", [[2, 14], [16, 14]]),
  polyline: ic("M2 14l4-9 5 6 5-7", [[2, 14], [6, 5], [11, 11], [16, 4]]),
  path: ic("M2 14l4-9 5 6 5-7M13 4h3v3"),
  arrow: ic("M3 15L15 3M8 3h7v7"),
  arrowup: ic("M9 3l5 5h-3v7H7V8H4z"),
  arrowdown: ic("M9 15l5-5h-3V3H7v7H4z"),
  text: ic("M4 4h10M9 4v10"),
  note: ic("M3 3h12v9H9l-3 3v-3H3z"),
  callout: ic("M7 3h9v7H7zM7 10l-5 5", [[2, 15]]),
  pricelabel: ic("M2 9l4-5h10v10H6z"),
  flag: ic("M4 16V2l10 3.5L4 9"),
};

const GROUPS: { group: ToolGroup; title: string; sep?: boolean }[] = [
  { group: "lines", title: "Lines, channels and pitchforks", sep: true },
  { group: "fib", title: "Fibonacci and Gann" },
  { group: "patterns", title: "Patterns, waves and cycles" },
  { group: "measure", title: "Positions, measure and volume" },
  { group: "shapes", title: "Shapes, brushes and arrows" },
  { group: "notes", title: "Text and notes" },
];

const firstOf = (g: ToolGroup) => TOOLS.find((t) => t.group === g)!.kind;
const LAST_KEY = "kx.drawTool.lastByGroup";

function loadLast(): Partial<Record<ToolGroup, DrawingKind>> {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) || "{}");
  } catch {
    return {};
  }
}

/** Where the drawing panel sits: docked on the left, or floating anywhere over the chart. */
export type PanelPlace = { floating: boolean; x: number; y: number; horizontal: boolean; collapsed: boolean };
const PANEL_KEY = "kx.drawPanel";
// Below the Buy / Sell buttons in the top left.
const DEFAULT_PLACE: PanelPlace = { floating: false, x: 12, y: 72, horizontal: false, collapsed: false };

export function loadPlace(): PanelPlace {
  try {
    const r = JSON.parse(localStorage.getItem(PANEL_KEY) ?? "{}") as Partial<PanelPlace>;
    return {
      floating: r.floating === true,
      x: Number.isFinite(r.x) ? Number(r.x) : DEFAULT_PLACE.x,
      y: Number.isFinite(r.y) ? Number(r.y) : DEFAULT_PLACE.y,
      horizontal: r.horizontal === true,
      collapsed: r.collapsed === true,
    };
  } catch {
    return DEFAULT_PLACE;
  }
}

function savePlace(p: PanelPlace) {
  try {
    localStorage.setItem(PANEL_KEY, JSON.stringify(p));
  } catch {
    /* storage unavailable: the place is kept for this session only */
  }
}

/** Keep a w×h panel at (x, y) fully inside a W×H area (4px margin). */
export function clampPlace(x: number, y: number, w: number, h: number, W: number, H: number) {
  return { x: Math.max(4, Math.min(x, W - w - 4)), y: Math.max(4, Math.min(y, H - h - 4)) };
}

export function Toolbar({ tool, magnet, onTool, onMagnet, onClear, favourites = [], onFavourite, phone = false }: Props) {
  const [savedPlace, setPlaceState] = useState(loadPlace);
  // The phone bar never floats; the desktop place stays saved for the desktop.
  const place = phone ? { ...savedPlace, floating: false, collapsed: false, horizontal: true } : savedPlace;
  const setPlace = (patch: Partial<PanelPlace>) =>
    setPlaceState((p) => {
      const next = { ...p, ...patch };
      savePlace(next);
      return next;
    });
  const barRef = useRef<HTMLDivElement>(null);

  // Keep a floating panel inside the chart when the chart or panel changes size.
  useLayoutEffect(() => {
    const el = barRef.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!place.floating || !el || !parent) return;
    const fit = () => {
      const c = clampPlace(place.x, place.y, el.offsetWidth, el.offsetHeight, parent.clientWidth, parent.clientHeight);
      if (c.x !== place.x || c.y !== place.y) setPlace(c);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(parent);
    ro.observe(el);
    return () => ro.disconnect();
  }, [place]);

  const startDrag = (e: React.PointerEvent) => {
    const el = barRef.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent || e.button !== 0) return;
    e.preventDefault();
    const box = parent.getBoundingClientRect();
    const dx = e.clientX - box.left - el.offsetLeft, dy = e.clientY - box.top - el.offsetTop;
    const move = (ev: PointerEvent) => {
      const c = clampPlace(ev.clientX - box.left - dx, ev.clientY - box.top - dy, el.offsetWidth, el.offsetHeight, parent.clientWidth, parent.clientHeight);
      setPlaceState((p) => ({ ...p, ...c }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setPlaceState((p) => (savePlace(p), p));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // Each group button shows the tool last picked from it, like TradingView.
  const [last, setLast] = useState(loadLast);
  const [open, setOpen] = useState<{ group: ToolGroup; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Remember the group's tool when it gets picked from anywhere (also the engine).
  useEffect(() => {
    if (tool === "cursor") return;
    const g = toolDef(tool).group;
    setLast((cur) => {
      if (cur[g] === tool) return cur;
      const next = { ...cur, [g]: tool };
      try {
        localStorage.setItem(LAST_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable: only the in-memory choice is kept */
      }
      return next;
    });
  }, [tool]);

  useEffect(() => {
    // Phone: the tool sheet closes itself (backdrop / Close); no window listeners.
    if (!open || phone) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e instanceof MouseEvent && menuRef.current?.contains(e.target as Node)) return;
      // The group's arrow toggles the menu itself.
      if (e instanceof MouseEvent && (e.target as Element).closest?.(".draw-more")) return;
      setOpen(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open, phone]);

  const openMenu = (group: ToolGroup, el: HTMLElement) => {
    if (open?.group === group) return setOpen(null);
    const r = el.getBoundingClientRect();
    setOpen(phone ? { group, x: Math.max(8, Math.min(r.left, window.innerWidth - 268)), y: -(window.innerHeight - r.top + 8) }
      : place.floating && place.horizontal ? { group, x: r.left, y: r.bottom + 8 } : { group, x: r.right + 8, y: r.top });
  };

  return (
    // preventDefault on mousedown: buttons don't keep keyboard focus, so Enter/Space
    // and Delete keep going to the chart instead of re-clicking a tool.
    <div
      ref={barRef}
      className={`draw-toolbar${phone ? " horizontal phone-bar" : place.floating ? " floating" : ""}${!phone && place.floating && place.horizontal ? " horizontal" : ""}`}
      style={place.floating ? { left: place.x, top: place.y } : undefined}
      role="toolbar"
      aria-label="Drawing tools"
      aria-orientation={place.floating && place.horizontal ? "horizontal" : "vertical"}
      onMouseDown={(e) => e.preventDefault()}
    >
      {place.floating && (
        <div className="draw-grip" title="Drag to move the drawing panel" onPointerDown={startDrag}
          onDoubleClick={() => setPlace({ collapsed: !place.collapsed })}>
          {place.horizontal ? <DotsSixVertical size={16} aria-hidden /> : <DotsSix size={16} aria-hidden />}
        </div>
      )}
      {!(place.floating && place.collapsed) && <>
      <button
        title="Cursor (Esc)"
        aria-label="Cursor"
        className={`draw-tool ${tool === "cursor" ? "active" : ""}`}
        onClick={() => onTool("cursor")}
      >
        {ICONS.cursor}
      </button>
      {/* Phone: long / short are the most used tools; one tap each, with a word under the icon. */}
      {phone && (["long", "short"] as const).map((k) => (
        <button key={k} className={`draw-tool draw-labeled ${tool === k ? "active" : ""}`} aria-label={k === "long" ? "Long position" : "Short position"}
          onClick={() => onTool(k)}>
          {ICONS[k]}
          <span>{k === "long" ? "Long" : "Short"}</span>
        </button>
      ))}
      {GROUPS.map(({ group, title, sep }) => {
        const shown = last[group] ?? firstOf(group);
        const active = tool !== "cursor" && toolDef(tool).group === group;
        const current = active ? (tool as DrawingKind) : shown;
        return (
          <button
            key={group}
            title={`${toolDef(current).label}: ${title} (open the arrow for more)${hasStraightSegments(current) ? " · Hold Shift for straight lines" : ""}`}
            aria-label={toolDef(current).label}
            className={`draw-tool ${active ? "active" : ""} ${sep ? "sep" : ""} ${open?.group === group ? "open" : ""}`}
            // Phone: always show the group's tools by name (the icon alone is too easy to misread).
            onClick={(e) => (phone ? openMenu(group, e.currentTarget) : onTool(current))}
            onContextMenu={(e) => {
              e.preventDefault();
              openMenu(group, e.currentTarget);
            }}
          >
            {ICONS[current]}
            <span
              className="draw-more"
              aria-label={`More ${title.toLowerCase()}`}
              onClick={(e) => {
                e.stopPropagation();
                openMenu(group, e.currentTarget.parentElement!);
              }}
            />
          </button>
        );
      })}
      {favourites.map((k, i) => (
        <button
          key={`fav-${k}`}
          title={`${toolDef(k).label} (favourite)`}
          aria-label={`${toolDef(k).label} (favourite)`}
          className={`draw-tool ${tool === k ? "active" : ""} ${i === 0 ? "sep" : ""}`}
          onClick={() => onTool(k)}
        >
          {ICONS[k]}
        </button>
      ))}
      <button
        title={`Magnet ${magnet ? "on" : "off"} (Alt+M): snap drawings to candle open/high/low/close`}
        aria-label="Magnet"
        aria-pressed={magnet}
        aria-keyshortcuts="M"
        className={`draw-tool draw-magnet sep ${magnet ? "active" : ""}`}
        onClick={() => onMagnet(!magnet)}
      >
        <Magnet size={18} aria-hidden />
      </button>
      <span className="magnet-state" aria-hidden="true">{magnet ? "On" : "Off"}</span>
      <button title="Remove all drawings on this chart" aria-label="Remove all drawings" className="draw-tool" onClick={onClear}>
        <Trash size={18} aria-hidden />
      </button>
      </>}
      {phone ? null : place.floating ? (
        <>
          {!place.collapsed && (
            <button className="draw-tool sep" title={place.horizontal ? "Make the panel vertical" : "Make the panel horizontal"}
              aria-label="Change panel direction" onClick={() => setPlace({ horizontal: !place.horizontal })}>
              {place.horizontal ? <ArrowsDownUp size={18} aria-hidden /> : <ArrowsLeftRight size={18} aria-hidden />}
            </button>
          )}
          <button className={place.collapsed ? "draw-tool" : "draw-tool"} title={place.collapsed ? "Show the tools" : "Collapse the panel"}
            aria-label={place.collapsed ? "Expand drawing panel" : "Collapse drawing panel"} onClick={() => setPlace({ collapsed: !place.collapsed })}>
            {place.collapsed ? <CornersOut size={18} aria-hidden /> : <CornersIn size={18} aria-hidden />}
          </button>
          {!place.collapsed && (
            <button className="draw-tool" title="Dock the panel on the left" aria-label="Dock drawing panel"
              onClick={() => setPlace({ floating: false, collapsed: false })}>
              <PushPin size={18} aria-hidden />
            </button>
          )}
        </>
      ) : (
        <button className="draw-tool sep" title="Float the panel: drag it anywhere over the chart" aria-label="Float drawing panel"
          onClick={() => setPlace({ floating: true })}>
          <ArrowSquareOut size={18} aria-hidden />
        </button>
      )}

      {open && phone && createPortal(
        // Phone: a bottom sheet outside the swipeable tool row (taps inside a horizontally
        // scrolling row are easily taken as swipes by iOS).
        <div className="tool-sheet-backdrop" onClick={(e) => e.target === e.currentTarget && setOpen(null)}>
          <div className="tool-sheet" role="menu" aria-label={GROUPS.find((g) => g.group === open.group)!.title}>
            <div className="tool-sheet-head">
              <span>{GROUPS.find((g) => g.group === open.group)!.title}</span>
              <button aria-label="Close" onClick={() => setOpen(null)}>Close</button>
            </div>
            <div className="tool-sheet-list">
              {TOOLS.filter((t) => t.group === open.group).map((t) => (
                <button
                  key={t.kind}
                  role="menuitem"
                  className={`tool-sheet-item ${tool === t.kind ? "active" : ""}`}
                  onClick={() => {
                    setOpen(null);
                    onTool(t.kind);
                  }}
                >
                  {ICONS[t.kind]}
                  <span>{t.label}</span>
                  {t.points === "multi" && <span className="draw-menu-hint">double-tap to end</span>}
                  {typeof t.points === "number" && t.points > 2 && <span className="draw-menu-hint">{t.points} taps</span>}
                </button>
              ))}
            </div>
          </div>
        </div>,
        document.body,
      )}
      {open && !phone && (
        <div
          ref={menuRef}
          className="draw-menu"
          role="menu"
          // Negative y: anchored above the phone bar (its distance from the bottom of the window).
          style={open.y < 0 ? { left: open.x, bottom: -open.y, maxHeight: window.innerHeight + open.y - 60 } : { left: open.x, top: Math.min(open.y, window.innerHeight - 40 - TOOLS.filter((t) => t.group === open.group).length * 32) }}
        >
          <div className="draw-menu-title">{GROUPS.find((g) => g.group === open.group)!.title}</div>
          {TOOLS.filter((t) => t.group === open.group).map((t) => (
            <button
              key={t.kind}
              role="menuitem"
              className={`draw-menu-item ${tool === t.kind ? "active" : ""}`}
              onClick={() => {
                onTool(t.kind);
                setOpen(null);
              }}
            >
              {ICONS[t.kind]}
              <span>{t.label}</span>
              {t.points === "multi" && <span className="draw-menu-hint">double-click to end</span>}
              {typeof t.points === "number" && t.points > 2 && <span className="draw-menu-hint">{t.points} clicks</span>}
              {onFavourite && (
                <span
                  role="button"
                  className={favourites.includes(t.kind) ? "draw-fav on" : "draw-fav"}
                  title={favourites.includes(t.kind) ? "Remove from favourites" : "Add to favourites (shown in the toolbar)"}
                  aria-label={`${favourites.includes(t.kind) ? "Remove" : "Add"} ${t.label} ${favourites.includes(t.kind) ? "from" : "to"} favourites`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onFavourite(t.kind);
                  }}
                >
                  <Star size={14} weight={favourites.includes(t.kind) ? "fill" : "regular"} aria-hidden />
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
