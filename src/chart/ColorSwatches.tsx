import { DRAWING_GRAYS, DRAWING_HUES } from "./drawingStyle";

/** Grays row, colours row and a custom colour picker. */
export function ColorSwatches({ value, label, onPick }: { value: string; label: string; onPick: (color: string) => void }) {
  const row = (colors: string[]) => (
    <div className="color-row">
      {colors.map((c) => (
        <button key={c} type="button" title={c} aria-label={`${label} ${c}`} aria-pressed={value.toLowerCase() === c}
          style={{ background: c }} onClick={() => onPick(c)} />
      ))}
    </div>
  );
  const custom = !DRAWING_GRAYS.includes(value.toLowerCase()) && !DRAWING_HUES.includes(value.toLowerCase());
  return (
    <div className="color-swatches">
      {row(DRAWING_GRAYS)}
      {row(DRAWING_HUES)}
      <label className={custom ? "color-custom active" : "color-custom"}>
        <input type="color" aria-label={`${label} custom`} value={value} onChange={(e) => onPick(e.target.value)} />
        <span className="color-custom-dot" style={{ background: custom ? value : undefined }} />
        Custom colour
      </label>
    </div>
  );
}
