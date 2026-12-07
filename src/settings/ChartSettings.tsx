import { ChartPreview } from "./ChartPreview";
import { X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { TIME_ZONES } from "../chart/scale";
import type { Prefs } from "./prefs";
import { AppearanceTab, DrawingsTab, ShortcutsTab } from "./PrefTabs";
import { CHART_TYPES, ChartStyle, ChartType, DEFAULT_STYLE, PRESETS, PriceScale } from "../chart/style";

type Props = {
  style: ChartStyle;
  onChange: (s: ChartStyle) => void;
  onClose: () => void;
  prefs?: Prefs;
  onPrefs?: (p: Prefs) => void;
};

type Tab = "chart" | "appearance" | "drawings" | "shortcuts";

/** Chart tab sections, listed under "Chart" in the side navigation. */
const SECTIONS: [string, string][] = [
  ["set-presets", "Presets"],
  ["set-look", "Look"],
  ["set-type", "Type and scale"],
  ["set-candles", "Candles"],
  ["set-lines", "Lines and labels"],
  ["set-margins", "Margins"],
];

function Color({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <label className="swatch" title={label} aria-label={label}>
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
      <span style={{ background: value }} />
    </label>
  );
}

function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

function Slider({ value, min, max, step, onChange, format }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; format: (v: number) => string }) {
  return (
    <span className="slider">
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="muted">{format(value)}</span>
    </span>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

function NumberInput({ value, suffix, min, max, onChange }: { value: number; suffix: string; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <span className="num-input">
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
        }}
      />
      <span className="muted">{suffix}</span>
    </span>
  );
}

/** Chart settings, applied live. Saved by the caller. */
export function ChartSettings({ style, onChange, onClose, prefs, onPrefs }: Props) {
  const [tab, setTab] = useState<Tab>("chart");
  const set = <K extends keyof ChartStyle>(k: K, v: ChartStyle[K]) => onChange({ ...style, [k]: v });

  useEffect(() => {
    // Esc closes, unless the shortcuts tab is waiting for keys (it stops the event itself).
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const applyPreset = (name: string, preset: Partial<ChartStyle>) => {
    // Presets change colours, not the chart type or price scale.
    const next = { ...style, ...preset, chartType: style.chartType, priceScale: style.priceScale, invertScale: style.invertScale };
    // Hollow candles: up bodies take the chart background.
    if (name === "Hollow") next.upColor = next.background;
    onChange(next);
  };

  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`settings app-settings${tab === "chart" ? " with-preview" : ""}`} role="dialog" aria-label="Settings">
        <header className="settings-head">
          <span className="settings-title">Settings</span>
          <button className="ticket-close" onClick={onClose} aria-label="Close">
            <X aria-hidden />
          </button>
        </header>
        <div className="settings-main">
        <nav className="settings-nav" role="tablist" aria-orientation="vertical">
          {(["chart", "appearance", "drawings", "shortcuts"] as const).filter((t) => t === "chart" || (prefs && onPrefs)).map((t) => (
            <div key={t}>
              <button role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
                {t === "chart" ? "Chart" : t === "appearance" ? "Appearance" : t === "drawings" ? "Drawings" : "Shortcuts"}
              </button>
              {t === "chart" && tab === "chart" && SECTIONS.map(([id, name]) => (
                <button key={id} className="settings-sub" onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                  {name}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="settings-content">
        {prefs && onPrefs && tab === "appearance" && <AppearanceTab prefs={prefs} onPrefs={onPrefs} />}
        {prefs && onPrefs && tab === "drawings" && <DrawingsTab prefs={prefs} onPrefs={onPrefs} />}
        {prefs && onPrefs && tab === "shortcuts" && <ShortcutsTab prefs={prefs} onPrefs={onPrefs} />}
        {tab === "chart" && <>

        <div className="settings-presets" id="set-presets">
          {PRESETS.map((p) => (
            <button key={p.name} className="preset" onClick={() => applyPreset(p.name, p.style)}>
              <span className="preset-candles">
                <i style={{ background: p.name === "Hollow" ? "transparent" : (p.style.upColor ?? style.upColor), borderColor: p.style.borderUpColor ?? style.borderUpColor }} />
                <i style={{ background: p.style.downColor ?? style.downColor, borderColor: p.style.borderDownColor ?? style.borderDownColor }} />
              </span>
              {p.name}
            </button>
          ))}
        </div>

        <section className="settings-section" id="set-look">
          <h3>Chart look</h3>
          <div className="settings-row">
            <span>Time zone</span>
            <select aria-label="Time zone" value={style.timeZone} onChange={(e) => set("timeZone", e.target.value)}>
              {TIME_ZONES.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}
            </select>
          </div>
          <div className="settings-row">
            <span>Crosshair</span>
            <select aria-label="Crosshair style" value={style.crosshairStyle} onChange={(e) => set("crosshairStyle", e.target.value as ChartStyle["crosshairStyle"])}>
              <option value="dashed">Dashed</option>
              <option value="dotted">Dotted</option>
              <option value="solid">Solid</option>
            </select>
          </div>
          <div className="settings-row">
            <span>Legend</span>
            <span className="seg-choice">
              {([["legendOHLC", "O H L C"], ["legendChange", "Change %"], ["legendVolume", "Volume"], ["legendIndicatorValues", "Indicator values"]] as const).map(([k, label]) => (
                <button key={k} aria-pressed={style[k]} onClick={() => set(k, !style[k])}>{label}</button>
              ))}
            </span>
          </div>
          <div className="settings-row">
            <Toggle checked={style.watermark} onChange={(v) => set("watermark", v)}>
              Watermark (symbol and timeframe in the background)
            </Toggle>
          </div>
        </section>

        <section className="settings-section" id="set-type">
          <h3>Chart type and scale</h3>
          <div className="settings-row">
            <span>Chart type</span>
            <select aria-label="Chart type" value={style.chartType} onChange={(e) => set("chartType", e.target.value as ChartType)}>
              {CHART_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </div>
          <div className="settings-row">
            <span>Price scale</span>
            <select aria-label="Price scale" value={style.priceScale} onChange={(e) => set("priceScale", e.target.value as PriceScale)}>
              <option value="linear">Regular</option>
              <option value="log">Logarithmic (Alt+L)</option>
              <option value="percent">Percent (Alt+P)</option>
            </select>
          </div>
          <div className="settings-row">
            <Toggle checked={style.invertScale} onChange={(v) => set("invertScale", v)}>
              Invert scale (Alt+I)
            </Toggle>
          </div>
          <div className="settings-row">
            <span>Line / area</span>
            <Color label="Line colour" value={style.lineColor} onChange={(v) => set("lineColor", v)} />
            <Slider value={style.lineWidth} min={1} max={4} step={1} onChange={(v) => set("lineWidth", v)} format={(v) => `${v}px`} />
          </div>
        </section>

        <section className="settings-section" id="set-candles">
          <h3>Candles</h3>
          <div className="settings-row">
            <Toggle checked={style.showBody} onChange={(v) => set("showBody", v)}>
              Body
            </Toggle>
            <span className="pair">
              <Color label="Up body" value={style.upColor} onChange={(v) => set("upColor", v)} />
              <Color label="Down body" value={style.downColor} onChange={(v) => set("downColor", v)} />
            </span>
          </div>
          <div className="settings-row">
            <Toggle checked={style.showBorders} onChange={(v) => set("showBorders", v)}>
              Borders
            </Toggle>
            <span className="pair">
              <Color label="Up border" value={style.borderUpColor} onChange={(v) => set("borderUpColor", v)} />
              <Color label="Down border" value={style.borderDownColor} onChange={(v) => set("borderDownColor", v)} />
            </span>
          </div>
          <div className="settings-row">
            <Toggle checked={style.showWicks} onChange={(v) => set("showWicks", v)}>
              Wicks
            </Toggle>
            <span className="pair">
              <Color label="Up wick" value={style.wickUpColor} onChange={(v) => set("wickUpColor", v)} />
              <Color label="Down wick" value={style.wickDownColor} onChange={(v) => set("wickDownColor", v)} />
            </span>
          </div>
          <div className="settings-row">
            <Toggle checked={style.colorByPrevClose} onChange={(v) => set("colorByPrevClose", v)}>
              Colour bars based on previous close
            </Toggle>
          </div>
          <div className="settings-row">
            <span>Body width</span>
            <Slider value={style.bodyRatio} min={0.3} max={1} step={0.05} onChange={(v) => set("bodyRatio", v)} format={pct} />
          </div>
        </section>

        <section className="settings-section" id="set-lines">
          <h3>Lines and labels</h3>
          <div className="settings-row">
            <span>Background</span>
            <Color label="Background" value={style.background} onChange={(v) => set("background", v)} />
          </div>
          <div className="settings-row">
            <span className="inline-toggles">
              <Toggle checked={style.showGridH} onChange={(v) => set("showGridH", v)}>
                Horizontal grid
              </Toggle>
              <Toggle checked={style.showGridV} onChange={(v) => set("showGridV", v)}>
                Vertical grid
              </Toggle>
            </span>
            <Color label="Grid colour" value={style.gridColor} onChange={(v) => set("gridColor", v)} />
          </div>
          <div className="settings-row">
            <span>Grid opacity</span>
            <Slider value={style.gridOpacity} min={0} max={0.3} step={0.01} onChange={(v) => set("gridOpacity", v)} format={pct} />
          </div>
          <div className="settings-row">
            <Toggle checked={style.showVolume} onChange={(v) => set("showVolume", v)}>
              Volume
            </Toggle>
            <Slider value={style.volumeOpacity} min={0.1} max={1} step={0.05} onChange={(v) => set("volumeOpacity", v)} format={pct} />
          </div>
          <div className="settings-row">
            <span>Volume height</span>
            <Slider value={style.volumeHeight} min={0.05} max={0.5} step={0.01} onChange={(v) => set("volumeHeight", v)} format={pct} />
          </div>
          <div className="settings-row">
            <Toggle checked={style.showLastPriceLine} onChange={(v) => set("showLastPriceLine", v)}>
              Last price line
            </Toggle>
          </div>
          <div className="settings-row">
            <Toggle checked={style.showCountdown} onChange={(v) => set("showCountdown", v)}>
              Candle close timer
            </Toggle>
          </div>
          <div className="settings-row">
            <Toggle checked={style.showTradeButtons} onChange={(v) => set("showTradeButtons", v)}>
              Buy and Sell buttons
            </Toggle>
          </div>
          <div className="settings-row">
            <span>Crosshair</span>
            <Color label="Crosshair colour" value={style.crosshairColor} onChange={(v) => set("crosshairColor", v)} />
          </div>
          <div className="settings-row">
            <span>Scale text</span>
            <span className="pair">
              <Color label="Scale text colour" value={style.scaleTextColor} onChange={(v) => set("scaleTextColor", v)} />
              <select className="select" value={style.scaleFontSize} onChange={(e) => set("scaleFontSize", Number(e.target.value))}>
                {[10, 11, 12, 13, 14].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </span>
          </div>
        </section>

        <section className="settings-section" id="set-margins">
          <h3>Margins</h3>
          <div className="settings-row">
            <span>Top</span>
            <NumberInput value={Math.round(style.marginTop * 100)} suffix="%" min={0} max={40} onChange={(v) => set("marginTop", v / 100)} />
          </div>
          <div className="settings-row">
            <span>Bottom</span>
            <NumberInput value={Math.round(style.marginBottom * 100)} suffix="%" min={0} max={40} onChange={(v) => set("marginBottom", v / 100)} />
          </div>
          <div className="settings-row">
            <span>Right</span>
            <NumberInput value={style.rightBars} suffix="bars" min={0} max={200} onChange={(v) => set("rightBars", v)} />
          </div>
          <div className="settings-row">
            <Toggle checked={style.syncAppColors} onChange={(v) => set("syncAppColors", v)}>
              Use candle colours for P&L, trade lines and price changes
            </Toggle>
          </div>
        </section>

        </>}
        </div>
        {tab === "chart" && (
          <aside className="settings-preview">
            <span className="settings-preview-label">Preview</span>
            <ChartPreview style={style} />
            <small>Changes apply to every chart as you make them.</small>
          </aside>
        )}
        </div>
        <footer className="settings-foot">
          {tab === "chart" ? (
            <button className="tk-btn ghost" onClick={() => onChange(DEFAULT_STYLE)}>
              Reset chart settings
            </button>
          ) : <span />}
          <button className="tk-btn pri" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
