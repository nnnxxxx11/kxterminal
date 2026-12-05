import { useRef, useState } from "react";
import { FORMULA_HELP, type HelpItem } from "./formula";

/** Word being typed at the cursor (letters, digits, dots). */
function wordAt(text: string, pos: number) {
  let s = pos;
  while (s > 0 && /[a-z0-9_.]/i.test(text[s - 1])) s--;
  return { start: s, word: text.slice(s, pos) };
}

/** Suggestions for a partial word: names that start with it first, then ones that contain it. */
export function suggest(word: string, limit = 8): HelpItem[] {
  const w = word.toLowerCase();
  if (!w || /^\d/.test(w)) return [];
  const starts = FORMULA_HELP.filter((h) => h.name.startsWith(w));
  const has = FORMULA_HELP.filter((h) => !h.name.startsWith(w) && (h.name.includes(w) || h.info.toLowerCase().includes(w)));
  return [...starts, ...has].filter((h) => h.name !== w).slice(0, limit);
}

/** One-line formula editor with autocomplete (Tab / Enter to insert, arrows to choose). */
export function FormulaInput({ value, onChange, onSubmit, autoFocus, placeholder }: {
  value: string;
  onChange: (v: string) => void;
  onSubmit?: () => void;
  autoFocus?: boolean;
  placeholder?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState(value.length);
  const [sel, setSel] = useState(0);
  const [focused, setFocused] = useState(false);
  const { start, word } = wordAt(value, cursor);
  const items = focused ? suggest(word) : [];

  const insert = (h: HelpItem) => {
    const next = value.slice(0, start) + h.insert + value.slice(cursor);
    // Put the cursor inside the brackets of a function, else after the insert.
    const paren = h.insert.indexOf("(");
    const at = start + (paren >= 0 && h.insert.endsWith(")") ? (h.insert.endsWith("()") ? paren + 1 : h.insert.length) : h.insert.length);
    onChange(next);
    setCursor(at);
    setSel(0);
    requestAnimationFrame(() => ref.current?.setSelectionRange(at, at));
  };

  return (
    <div className="formula-input">
      <input
        ref={ref}
        value={value}
        autoFocus={autoFocus}
        spellCheck={false}
        autoComplete="off"
        placeholder={placeholder ?? "ema(close, 20) crosses above sma(close, 50) and rsi(14) < 70"}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 120)}
        onChange={(e) => {
          onChange(e.target.value);
          setCursor(e.target.selectionStart ?? e.target.value.length);
          setSel(0);
        }}
        onSelect={(e) => setCursor(e.currentTarget.selectionStart ?? 0)}
        onKeyDown={(e) => {
          if (items.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setSel((s) => (s + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
          } else if (items.length && (e.key === "Tab" || e.key === "Enter")) {
            e.preventDefault();
            insert(items[sel]);
          } else if (e.key === "Enter") {
            e.preventDefault();
            onSubmit?.();
          } else if (e.key === "Escape" && items.length) {
            e.stopPropagation();
            setFocused(false);
          }
        }}
      />
      {items.length > 0 && (
        <div className="formula-suggest" role="listbox">
          {items.map((h, i) => (
            <button key={h.name} role="option" aria-selected={i === sel} className={i === sel ? "on" : ""}
              onMouseDown={(e) => e.preventDefault()} onClick={() => insert(h)}>
              <code>{h.insert}</code>
              <span className="muted">{h.info}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
