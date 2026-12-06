import { formatPct, formatPrice, type Instrument, type Ticker } from "../lib/market";
import { useNow, useTickFlash } from "./live";

const compact = (v: number) => v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
/** No tick for this long while the app is live: treat the market as closed or paused. */
const STALE_MS = 5 * 60_000;

const SOURCE: Record<Instrument["exchange"], string> = { binance: "Binance", ig: "IG", capital: "Capital.com" };

/**
 * Live quote for the active market (design: name over its source, price with the change stacked
 * beside it). A "Closed" tag appears when no price has arrived for 5 minutes while the app is live.
 */
export function SymbolHeader({ inst, ticker, live }: { inst: Instrument; ticker?: Ticker; live: boolean }) {
  const flash = useTickFlash(ticker?.last);
  const now = useNow(5000);
  const id = (
    <span className="sym-id">
      <span className="sym-name">{inst.label}</span>
      <span className="sym-src">{inst.group} · {SOURCE[inst.exchange]}</span>
    </span>
  );
  if (!ticker) {
    return (
      <div className="sym-head">
        {id}
        <span className="muted">{live ? "Waiting for prices" : "No live prices in the preview"}</span>
      </div>
    );
  }
  const change = ticker.last - ticker.open;
  const up = change >= 0;
  const stale = live && now - ticker.time > STALE_MS;
  return (
    <div className="sym-head" aria-label={`${inst.label} quote`}
      title={`Day range ${formatPrice(ticker.low)} to ${formatPrice(ticker.high)}${ticker.quoteVolume > 0 || ticker.volume > 0 ? `, volume ${compact(ticker.quoteVolume || ticker.volume)}` : ""}`}>
      {id}
      <span className={`sym-price${flash ? ` flash-${flash}` : ""}`}>{formatPrice(ticker.last)}</span>
      <span className={up ? "sym-chg up" : "sym-chg down"}>
        <span>{up ? "+" : "−"}{formatPrice(Math.abs(change))}</span>
        <span>{formatPct(ticker.changePct)}</span>
      </span>
      {stale && <span className="sym-state" title="No price for 5 minutes: market closed or paused">Closed</span>}
    </div>
  );
}
