import type { ReactNode } from "react";
import type { Tool } from "./drawings";

type Props = {
  tool: Tool;
  magnet: boolean;
  onTool: (t: Tool) => void;
  onMagnet: (on: boolean) => void;
  onClear: () => void;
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

// Monochrome line icons, 18×18.
const ICONS: Record<Tool, ReactNode> = {
  cursor: (
    <svg {...S}>
      <path d="M9 3v12M3 9h12" />
    </svg>
  ),
  trendline: (
    <svg {...S}>
      <path d="M3.5 14.5l11-11" />
      <circle cx="3.5" cy="14.5" r="1.4" fill="currentColor" />
      <circle cx="14.5" cy="3.5" r="1.4" fill="currentColor" />
    </svg>
  ),
  ray: (
    <svg {...S}>
      <path d="M3.5 14.5L16 2" />
      <circle cx="3.5" cy="14.5" r="1.4" fill="currentColor" />
    </svg>
  ),
  hline: (
    <svg {...S}>
      <path d="M2 9h14" />
    </svg>
  ),
  vline: (
    <svg {...S}>
      <path d="M9 2v14" />
    </svg>
  ),
  rect: (
    <svg {...S}>
      <rect x="3" y="4.5" width="12" height="9" rx="1" />
    </svg>
  ),
  fib: (
    <svg {...S}>
      <path d="M2 3.5h14M2 7h14M2 10h14M2 14.5h14" />
    </svg>
  ),
  text: (
    <svg {...S}>
      <path d="M4 4h10M9 4v10" />
    </svg>
  ),
  long: (
    <svg {...S}>
      <rect x="3" y="2.5" width="12" height="6.5" fill="var(--up)" fillOpacity="0.35" stroke="none" />
      <rect x="3" y="9" width="12" height="6.5" fill="var(--down)" fillOpacity="0.35" stroke="none" />
      <path d="M3 9h12" />
    </svg>
  ),
  short: (
    <svg {...S}>
      <rect x="3" y="2.5" width="12" height="6.5" fill="var(--down)" fillOpacity="0.35" stroke="none" />
      <rect x="3" y="9" width="12" height="6.5" fill="var(--up)" fillOpacity="0.35" stroke="none" />
      <path d="M3 9h12" />
    </svg>
  ),
};

const TOOLS: { tool: Tool; title: string }[] = [
  { tool: "cursor", title: "Cursor (Esc)" },
  { tool: "trendline", title: "Trend line" },
  { tool: "ray", title: "Ray" },
  { tool: "hline", title: "Horizontal line" },
  { tool: "vline", title: "Vertical line" },
  { tool: "rect", title: "Rectangle" },
  { tool: "fib", title: "Fib retracement" },
  { tool: "text", title: "Text" },
  { tool: "long", title: "Long position" },
  { tool: "short", title: "Short position" },
];

export function Toolbar({ tool, magnet, onTool, onMagnet, onClear }: Props) {
  return (
    // preventDefault on mousedown: buttons don't keep keyboard focus, so Enter/Space
    // and Delete keep going to the chart instead of re-clicking a tool.
    <div className="draw-toolbar" onMouseDown={(e) => e.preventDefault()}>
      {TOOLS.map((t, i) => (
        <button
          key={t.tool}
          title={t.title}
          aria-label={t.title}
          className={`draw-tool ${tool === t.tool ? "active" : ""} ${i === 1 || i === 8 ? "sep" : ""}`}
          onClick={() => onTool(t.tool)}
        >
          {ICONS[t.tool]}
        </button>
      ))}
      <button
        title="Magnet: snap to candle open/high/low/close"
        aria-label="Magnet"
        className={`draw-tool sep ${magnet ? "active" : ""}`}
        onClick={() => onMagnet(!magnet)}
      >
        <svg {...S}>
          <path d="M5 3v6a4 4 0 008 0V3M5 6h3M10 6h3" />
        </svg>
      </button>
      <button title="Remove all drawings on this chart" aria-label="Remove all drawings" className="draw-tool" onClick={onClear}>
        <svg {...S}>
          <path d="M4 5h10M7.5 5V3.5h3V5M5.5 5l.7 9.5h5.6l.7-9.5" />
        </svg>
      </button>
    </div>
  );
}
