import { formatPct, formatPrice, type Instrument, type Ticker } from "../lib/market";
import { useNow, useTickFlash } from "./live";

const compact = (v: number) => v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
/** No tick for this long while the app is live: treat the market as closed or paused. */
const STALE_MS = 5 * 60_000;

/**
 * Live quote strip for the active market: price with tick flash, change, day range with a
 * position marker, volume and whether prices are moving.
 */
export function SymbolHeader({ inst, ticker, live }: { inst: Instrument; ticker?: Ticker; live: boolean }) {
  const flash = useTickFlash(ticker?.last);
  const now = useNow(5000);
  if (!ticker) {
    return (
      <div className="sym-head">
        <span className="sym-name">{inst.label}</span>
        <span className="muted">{live ? "Waiting for prices" : "No live prices in the preview"}</span>
      </div>
    );
  }
  const change = ticker.last - ticker.open;
  const up = change >= 0;
  const range = ticker.high - ticker.low;
  const pos = range > 0 ? Math.min(1, Math.max(0, (ticker.last - ticker.low) / range)) : 0.5;
  const stale = live && now - ticker.time > STALE_MS;
  return (
    <div className="sym-head" aria-label={`${inst.label} quote`}>
      <span className="sym-name">{inst.label}</span>
      <span className={`sym-price${flash ? ` flash-${flash}` : ""}`}>{formatPrice(ticker.last)}</span>
      <span className={up ? "sym-chg up" : "sym-chg down"}>
        {up ? "+" : "−"}{formatPrice(Math.abs(change))} {formatPct(ticker.changePct)}
      </span>
      <span className="sym-range" title={`Day range ${formatPrice(ticker.low)} to ${formatPrice(ticker.high)}`}>
        <span className="sym-lh">{formatPrice(ticker.low)}</span>
        <span className="sym-bar"><i style={{ left: `${pos * 100}%` }} /></span>
        <span className="sym-lh">{formatPrice(ticker.high)}</span>
      </span>
      {ticker.quoteVolume > 0 || ticker.volume > 0 ? (
        <span className="sym-meta">Vol {compact(ticker.quoteVolume || ticker.volume)}</span>
      ) : null}
      <span className={stale ? "sym-state" : "sym-state live"} title={stale ? "No price for 5 minutes: market closed or paused" : "Prices are moving"}>
        {stale ? "Closed" : "Live"}
      </span>
    </div>
  );
}
