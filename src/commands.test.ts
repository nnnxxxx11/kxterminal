import { describe, expect, it } from "vitest";
import { matchCommands } from "./QuickSwitcher";
import { buildCommands } from "./commands";
import { DEFAULT_STYLE } from "./chart/style";
import { newIndicator } from "./chart/indicators";

const noop = () => {};
const base = {
  style: DEFAULT_STYLE, setStyle: noop, indicators: [], setIndicators: noop, marketPanel: true, setMarketPanel: noop,
  watchlistHidden: false, toggleWatchlist: noop, openSettings: noop, openIndicators: noop,
};

describe("quick switcher commands", () => {
  it("matches every word of the query", () => {
    const cmds = buildCommands(base);
    expect(matchCommands(cmds, "vol")[0].label).toBe("Volume");
    expect(matchCommands(cmds, "hide buy").map((c) => c.id)).toContain("style.showTradeButtons");
    expect(matchCommands(cmds, "")).toEqual([]);
  });

  it("toggles chart style", () => {
    let patch: object | null = null;
    const cmds = buildCommands({ ...base, setStyle: (p) => (patch = p) });
    matchCommands(cmds, "volume")[0].run();
    expect(patch).toEqual({ showVolume: !DEFAULT_STYLE.showVolume });
  });

  it("lists session mark options for a sessions indicator", () => {
    const s = newIndicator("sessions", []);
    let list: unknown = null;
    const cmds = buildCommands({ ...base, indicators: [s], setIndicators: (l) => (list = l) });
    const mid = matchCommands(cmds, "sessions middle")[0];
    expect(mid.checked).toBe(false);
    mid.run();
    expect((list as { params: Record<string, number> }[])[0].params.mid).toBe(1);
    expect(matchCommands(cmds, "sessions border dashed").length).toBe(1);
  });
});
