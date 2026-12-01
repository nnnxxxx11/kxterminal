import { describe, expect, it } from "vitest";
import { render, type Drawing, type View } from "./drawings";
import type { ChartTheme } from "./engine";

const view: View = { x: (t) => t, y: (p) => 500 - p, t: (x) => x, p: (y) => 500 - y, w: 800, h: 500 };
const theme: ChartTheme = { bg: "#000000", grid: "#333333", text: "#ffffff", textMuted: "#737373", border: "#333333", crosshair: "#ffffff", up: "#089981", down: "#f23645", labelBg: "#333333", labelText: "#ffffff", font: "Inter" };
function surface() {
  const strokes: { color: string; width: number; dash: number[] }[] = [];
  const fills: string[] = [];
  const texts: { text: string; font: string; color: string }[] = [];
  let dash: number[] = [];
  const ctx = {
    strokeStyle: "", fillStyle: "", lineWidth: 1, font: "",
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, roundRect() {}, rect() {}, strokeRect() {},
    setLineDash(value: number[]) { dash = value; },
    stroke() { strokes.push({ color: this.strokeStyle, width: this.lineWidth, dash: [...dash] }); },
    fill() { fills.push(this.fillStyle); },
    measureText(text: string) { return { width: text.length * 7 }; },
    fillText(text: string) { texts.push({ text, font: this.font, color: this.fillStyle }); },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes, fills, texts };
}
const line: Drawing = { id: "line", kind: "trendline", pts: [{ t: 100, p: 100 }, { t: 200, p: 200 }] };

describe("drawing appearance", () => {
  it("renders the selected line options and custom annotation", () => {
    const { ctx, strokes, texts } = surface();
    render(ctx, { ...line, text: "Resistance", style: { color: "#737373", lineWidth: 4, lineStyle: "dashed", textColor: "#d4d4d4", fontSize: 24, bold: true, italic: true } }, view, theme, false);
    expect(strokes[0]).toEqual({ color: "#737373", width: 4, dash: [8, 5] });
    expect(texts).toEqual([{ text: "Resistance", font: "italic 700 24px Inter", color: "#d4d4d4" }]);
  });
  it("applies fill colour/opacity and removes fill when disabled", () => {
    const shape: Drawing = { ...line, kind: "rect", style: { fillColor: "#a3a3a3", fillOpacity: 0.4 } };
    const enabled = surface();
    render(enabled.ctx, shape, view, theme, false);
    expect(enabled.fills).toContain("rgba(163, 163, 163, 0.4)");
    const disabled = surface();
    render(disabled.ctx, { ...shape, style: { ...shape.style, showFill: false } }, view, theme, false);
    expect(disabled.fills).toEqual([]);
    expect(disabled.strokes.length).toBeGreaterThan(0);
  });
  it("keeps position gain/loss colours when changing opacity", () => {
    const { ctx, fills } = surface();
    render(ctx, { id: "pos", kind: "long", pts: [{ t: 100, p: 100 }, { t: 300, p: 120 }, { t: 300, p: 90 }], style: { fillColor: "#ffffff", fillOpacity: 0.3 } }, view, theme, false);
    expect(fills).toContain("rgba(8, 153, 129, 0.3)");
    expect(fills).toContain("rgba(242, 54, 69, 0.3)");
  });
  it("honours note typography and hidden state", () => {
    const note: Drawing = { id: "note", kind: "note", pts: [{ t: 100, p: 100 }], text: "Plan", style: { textColor: "#a3a3a3", fontSize: 20 } };
    const visible = surface();
    render(visible.ctx, note, view, theme, false);
    expect(visible.texts).toEqual([{ text: "Plan", font: "500 20px Inter", color: "#a3a3a3" }]);
    const hidden = surface();
    render(hidden.ctx, { ...note, hidden: true }, view, theme, true);
    expect(hidden.texts).toEqual([]);
    expect(hidden.fills).toEqual([]);
  });
});
