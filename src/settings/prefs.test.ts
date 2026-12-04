import { describe, expect, it } from "vitest";
import { actionFor, comboOf, normalizePrefs, setShortcuts } from "./prefs";

const key = (code: string, key: string, mods: Partial<Record<"alt" | "shift" | "ctrl" | "meta", boolean>> = {}) =>
  ({ code, key, altKey: !!mods.alt, shiftKey: !!mods.shift, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta }) as KeyboardEvent;

describe("shortcuts", () => {
  it("reads combos by key position (Alt+R on a Mac types ®)", () => {
    expect(comboOf(key("KeyR", "®", { alt: true }))).toBe("alt+r");
    expect(comboOf(key("KeyZ", "z", { meta: true, shift: true }))).toBe("mod+shift+z");
    expect(comboOf(key("Digit4", "4", { alt: true }))).toBe("alt+4");
    expect(comboOf(key("ShiftLeft", "Shift", { shift: true }))).toBe("");
  });

  it("uses defaults, applies overrides and removals", () => {
    setShortcuts({});
    expect(actionFor(key("KeyR", "®", { alt: true }))).toBe("resetView");
    setShortcuts({ resetView: "alt+shift+x", "tf.15m": "alt+2", magnet: "" });
    expect(actionFor(key("KeyR", "®", { alt: true }))).toBeNull();
    expect(actionFor(key("KeyX", "x", { alt: true, shift: true }))).toBe("resetView");
    expect(actionFor(key("Digit2", "2", { alt: true }))).toBe("tf.15m");
    expect(actionFor(key("KeyM", "µ", { alt: true }))).toBeNull();
    setShortcuts({});
  });
});

describe("preferences", () => {
  it("keeps valid values and drops the rest", () => {
    const p = normalizePrefs({
      appearance: { uiScale: 1.1, density: "compact", shade: "neon" },
      favourites: ["trendline", "nope", "trendline", "fib"],
      drawingDefaults: { hline: { color: "#2962ff", lineWidth: 3 }, bogus: { color: "#fff" } },
      shortcuts: { resetView: "alt+x", nope: "alt+y" },
    });
    expect(p.appearance).toEqual({ uiScale: 1.1, density: "compact", shade: "black" });
    expect(p.favourites).toEqual(["trendline", "fib"]);
    expect(p.drawingDefaults).toEqual({ hline: { color: "#2962ff", lineWidth: 3 } });
    expect(p.shortcuts).toEqual({ resetView: "alt+x" });
  });
});
