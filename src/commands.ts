// Options the quick switcher can run: chart toggles, chart types, panels and indicator settings.

import type { Command } from "./QuickSwitcher";
import { CHART_TYPES, type ChartStyle } from "./chart/style";
import { INDICATORS, indicatorDef, newIndicator, type IndicatorConfig } from "./chart/indicators";

type Deps = {
  style: ChartStyle;
  setStyle: (patch: Partial<ChartStyle>) => void;
  indicators: IndicatorConfig[];
  setIndicators: (list: IndicatorConfig[]) => void;
  marketPanel: boolean;
  setMarketPanel: (on: boolean) => void;
  watchlistHidden: boolean;
  toggleWatchlist: () => void;
  openSettings: () => void;
  openIndicators: () => void;
  addAlert?: () => void;
};

export function buildCommands(d: Deps): Command[] {
  const s = d.style;
  const toggle = (key: keyof ChartStyle, label: string, keywords = ""): Command => ({
    id: `style.${key}`, group: "Chart", label, checked: !!s[key], keywords: `show hide toggle ${keywords}`,
    run: () => d.setStyle({ [key]: !s[key] } as Partial<ChartStyle>),
  });
  const out: Command[] = [
    toggle("showVolume", "Volume", "bars"),
    { id: "style.grid", group: "Chart", label: "Grid lines", checked: s.showGridH || s.showGridV, keywords: "show hide toggle",
      run: () => { const on = !(s.showGridH || s.showGridV); d.setStyle({ showGridH: on, showGridV: on }); } },
    toggle("showLastPriceLine", "Last price line"),
    toggle("showCountdown", "Candle close timer", "countdown clock"),
    toggle("showTradeButtons", "Buy and Sell buttons", "trade quick order"),
    toggle("watermark", "Watermark", "symbol background"),
    toggle("invertScale", "Invert scale", "flip upside down"),
    toggle("legendOHLC", "Legend: open, high, low, close", "ohlc"),
    toggle("legendIndicatorValues", "Legend: indicator values"),
    { id: "scale.log", group: "Chart", label: "Logarithmic scale", checked: s.priceScale === "log", keywords: "log price scale",
      run: () => d.setStyle({ priceScale: s.priceScale === "log" ? "linear" : "log" }) },
    { id: "scale.pct", group: "Chart", label: "Percent scale", checked: s.priceScale === "percent", keywords: "% price scale",
      run: () => d.setStyle({ priceScale: s.priceScale === "percent" ? "linear" : "percent" }) },
    ...CHART_TYPES.map((t): Command => ({
      id: `type.${t.id}`, group: "Chart type", label: t.label, checked: s.chartType === t.id ? true : undefined, keywords: "style chart type",
      run: () => d.setStyle({ chartType: t.id }),
    })),
    { id: "panel.market", group: "Panels", label: "Market panel", checked: d.marketPanel, keywords: "right side details show hide",
      run: () => d.setMarketPanel(!d.marketPanel) },
    { id: "panel.watchlist", group: "Panels", label: "Watchlist", checked: !d.watchlistHidden, keywords: "left side sidebar show hide",
      run: d.toggleWatchlist },
    { id: "open.settings", group: "Open", label: "Chart settings", keywords: "preferences colours appearance", run: d.openSettings },
    { id: "open.indicators", group: "Open", label: "Indicators", keywords: "studies", run: d.openIndicators },
    ...(d.addAlert ? [{ id: "open.alert", group: "Open", label: "Add alert", keywords: "price alarm notify", run: d.addAlert }] : []),
  ];

  // Indicators on the chart: show / hide, remove, and every on / off setting (session marks, FVG …).
  for (const cfg of d.indicators) {
    const def = indicatorDef(cfg.type);
    const update = (patch: Partial<IndicatorConfig>) => d.setIndicators(d.indicators.map((x) => (x.id === cfg.id ? { ...x, ...patch } : x)));
    out.push({ id: `ind.${cfg.id}.visible`, group: def.short, label: `Show ${def.short}`, checked: cfg.visible, keywords: `${def.name} hide indicator`,
      run: () => update({ visible: !cfg.visible }) });
    for (const p of def.params) {
      const value = cfg.params[p.key] ?? p.default;
      if (p.bool) {
        out.push({ id: `ind.${cfg.id}.${p.key}`, group: def.short, label: p.label, checked: value >= 0.5, keywords: `${def.name} show hide toggle`,
          run: () => update({ params: { ...cfg.params, [p.key]: value >= 0.5 ? 0 : 1 } }) });
      } else if (p.options) {
        for (const o of p.options)
          out.push({ id: `ind.${cfg.id}.${p.key}.${o.value}`, group: def.short, label: `${p.label}: ${o.label}`, checked: value === o.value ? true : undefined,
            keywords: def.name, run: () => update({ params: { ...cfg.params, [p.key]: o.value } }) });
      }
    }
    out.push({ id: `ind.${cfg.id}.remove`, group: def.short, label: `Remove ${def.short}`, keywords: `${def.name} delete indicator`,
      run: () => d.setIndicators(d.indicators.filter((x) => x.id !== cfg.id)) });
  }
  // Add any indicator by name.
  for (const def of INDICATORS)
    out.push({ id: `add.${def.type}`, group: "Add indicator", label: def.name, keywords: `${def.short} indicator study add`,
      run: () => d.setIndicators([...d.indicators, newIndicator(def.type, d.indicators)]) });
  return out;
}
