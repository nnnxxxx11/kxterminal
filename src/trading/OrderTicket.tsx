import { Check, Info, WarningCircle, X } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import {
  BROKER_NAMES,
  Broker,
  DealResult,
  DealingInfo,
  OrderType,
  Side,
  formatPrice,
  getDealingInfo,
  isTauri,
  placeOrder,
  priceDecimals,
} from "../lib/market";
import { marginFor, maxAffordableSize, moneyPerContract, orderTypeFor, pipsBetween, sizeForRisk, validateOrder } from "./sizing";

/** IG deal-confirmation reason codes in plain words. */
const REASONS: Record<string, string> = {
  INSUFFICIENT_FUNDS: "Not enough funds to margin this size",
  MINIMUM_ORDER_SIZE_ERROR: "Size is below the minimum",
  MAX_AUTO_SIZE_EXCEEDED: "Size is above the maximum",
  MARKET_CLOSED: "Market is closed",
  MARKET_CLOSED_WITH_EDITS: "Market is closed",
  MARKET_OFFLINE: "Market is offline",
  WRONG_SIDE_OF_MARKET: "Order level is on the wrong side of the market",
  ATTACHED_ORDER_LEVEL_ERROR: "Stop or take-profit level is not valid",
  REJECT_SPREADBET_ORDER_ON_CFD_ACCOUNT: "Wrong account type for this market",
  POSITION_NOT_AVAILABLE_TO_CLOSE: "No position to close",
  LEVEL_TOLERANCE_ERROR: "Order level too close to the market",
};
const reasonText = (code: string) =>
  REASONS[code] ?? code.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export type TicketSeed = {
  /** Which broker the order goes to (the chart market's provider). */
  broker: Broker;
  label: string;
  epic: string;
  side: Side;
  entry: number;
  stop: number | null;
  takeProfit: number | null;
};

type Props = TicketSeed & {
  /** Current mid price, for market orders and the Limit/Stop choice. */
  current: number | null;
  onClose: () => void;
};

/** Used in the browser preview, where there is no IG connection. */
const PREVIEW_INFO: DealingInfo = {
  accountId: "preview",
  accountCurrency: "EUR",
  balance: 10000,
  available: 10000,
  demo: true,
  tradingAllowed: false,
  name: "Preview",
  currency: "USD",
  toAccountRate: 0.92,
  pipSize: 1,
  pipValue: 1,
  minSize: 0.01,
  minStopPips: 0,
  marginPct: null,
  sizeStep: 0.01,
  minGuaranteedStopPips: null,
};

/** Capital.com error when the account only allows trades with a guaranteed stop. */
const GSL_REQUIRED = "guaranteed-stop-loss.required";

/** Remembered per broker once the broker said guaranteed stops are required. */
const gslKey = (broker: Broker) => `kx.guaranteedStop.${broker}`;
const readGsl = (broker: Broker) => {
  try {
    return localStorage.getItem(gslKey(broker)) === "1";
  } catch {
    return false;
  }
};
const saveGsl = (broker: Broker, on: boolean) => {
  try {
    localStorage.setItem(gslKey(broker), on ? "1" : "0");
  } catch {
    /* preview only */
  }
};

const TYPES: { type: OrderType; label: string }[] = [
  { type: "market", label: "Market" },
  { type: "limit", label: "Limit" },
  { type: "stop", label: "Stop" },
];

const num = (s: string) => {
  const v = parseFloat(s.replace(",", "."));
  return Number.isFinite(v) ? v : NaN;
};

/** TradingView-style order panel, prefilled from a Long/Short position drawing. */
export function OrderTicket({ broker, label, epic, side: seedSide, entry, stop, takeProfit, current, onClose }: Props) {
  // Preview: pip size by price level (FX majors 0.0001, everything else 0.01).
  const [info, setInfo] = useState<DealingInfo | null>(
    isTauri() ? null : { ...PREVIEW_INFO, pipSize: entry < 50 ? 0.0001 : 0.01, pipValue: 10, minSize: 0.1, marginPct: 3.33 },
  );
  const [infoError, setInfoError] = useState<string | null>(null);
  const [side, setSide] = useState<Side>(seedSide);
  const dec = priceDecimals(entry);
  const fmt = (p: number) => p.toFixed(dec);
  const [type, setType] = useState<OrderType>(() =>
    current == null ? "limit" : orderTypeFor(seedSide, entry, current, Math.abs(entry) * 1e-6),
  );
  const [price, setPrice] = useState(fmt(entry));
  const [useTp, setUseTp] = useState(takeProfit != null);
  const [tp, setTp] = useState(takeProfit != null ? fmt(takeProfit) : "");
  const [useSl, setUseSl] = useState(stop != null);
  const [sl, setSl] = useState(stop != null ? fmt(stop) : "");
  const [riskMode, setRiskMode] = useState<"pct" | "money">("pct");
  const [risk, setRisk] = useState("1");
  const [units, setUnits] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<DealResult | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [guaranteed, setGuaranteed] = useState(() => broker === "capital" && readGsl(broker));
  const [gslNote, setGslNote] = useState<string | null>(null);
  /** Two steps: fill in the order, then review it. Nothing is sent before "Confirm". */
  const [step, setStep] = useState<"form" | "review">("form");

  useEffect(() => {
    if (!isTauri()) return;
    getDealingInfo(broker, epic)
      .then(setInfo)
      .catch((e) => setInfoError(String(e)));
  }, [broker, epic]);

  // Close on Esc.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const entryPrice = type === "market" ? (current ?? entry) : num(price);
  const slPrice = useSl ? num(sl) : null;
  const tpPrice = useTp ? num(tp) : null;
  const riskAmount = info ? (riskMode === "pct" ? (info.balance * num(risk)) / 100 : num(risk)) : NaN;

  // Units follow the risk setting until the user types units themselves.
  const [unitsTouched, setUnitsTouched] = useState(false);
  const maxSize = info ? maxAffordableSize(entryPrice, info) : null;
  const riskUnits = useMemo(() => {
    if (!info || slPrice == null || !Number.isFinite(slPrice)) return info?.minSize ?? 1;
    return sizeForRisk(riskAmount, entryPrice, slPrice, info);
  }, [info, riskAmount, entryPrice, slPrice]);
  // A tight stop can make the risk-based size bigger than the account can margin.
  const capped = maxSize != null && riskUnits > maxSize && info != null && maxSize >= info.minSize;
  const autoUnits = capped ? maxSize! : riskUnits;
  const size = unitsTouched ? num(units) : autoUnits;

  const errors = info
    ? validateOrder({ side, type, entry: entryPrice, current, stop: slPrice, takeProfit: tpPrice, size, info }).concat(
        Number.isFinite(entryPrice) ? [] : ["Enter a price"],
        guaranteed && slPrice == null ? ["A guaranteed stop needs a stop loss"] : [],
        guaranteed && slPrice != null && info.minGuaranteedStopPips != null && pipsBetween(entryPrice, slPrice, info) < info.minGuaranteedStopPips
          ? [`A guaranteed stop must be at least ${info.minGuaranteedStopPips.toFixed(1)} pips away`]
          : [],
      )
    : [];

  const money = (distance: number) => (info ? moneyPerContract(distance, info) * (Number.isFinite(size) ? size : 0) : 0);
  const ccy = info?.accountCurrency === "EUR" ? "€" : info?.accountCurrency === "USD" ? "$" : (info?.accountCurrency ?? "") + " ";
  const riskMoney = slPrice != null && Number.isFinite(slPrice) ? money(entryPrice - slPrice) : null;
  const rewardMoney = tpPrice != null && Number.isFinite(tpPrice) ? money(tpPrice - entryPrice) : null;
  const pipsText = (a: number | null) =>
    a != null && Number.isFinite(a) && info ? `${pipsBetween(entryPrice, a, info).toFixed(1)} pips` : "";

  const canSend = !!info && info.tradingAllowed && errors.length === 0 && !sending && !result;

  async function send() {
    if (!canSend) return;
    setSending(true);
    setSendError(null);
    try {
      const r = await placeOrder(broker, {
        epic,
        side,
        orderType: type,
        size,
        level: type === "market" ? null : entryPrice,
        stop: slPrice,
        takeProfit: tpPrice,
        guaranteedStop: guaranteed,
      });
      setResult(r);
      window.dispatchEvent(new Event("kx:account-changed"));
    } catch (e) {
      const msg = String(e);
      if (msg.includes(GSL_REQUIRED)) {
        // The account only accepts guaranteed stops: switch it on and explain, don't just fail.
        setGuaranteed(true);
        saveGsl(broker, true);
        setStep("form");
        setGslNote(
          `This ${BROKER_NAMES[broker]} account requires a guaranteed stop on every trade. It is now switched on` +
            (info?.minGuaranteedStopPips != null ? ` (minimum ${info.minGuaranteedStopPips.toFixed(1)} pips away)` : "") +
            ". A small premium is charged if it is triggered. Check the stop, then send again.",
        );
      } else {
        setSendError(msg);
      }
    } finally {
      setSending(false);
    }
  }

  const sideWord = side === "buy" ? "Buy" : "Sell";
  const typeWord = type === "market" ? "Market" : type === "limit" ? "Limit" : "Stop";
  const margin = info && Number.isFinite(size) ? marginFor(size, entryPrice, info) : null;
  const rr = riskMoney != null && rewardMoney != null && riskMoney > 0 ? rewardMoney / riskMoney : null;
  const money2 = (v: number) => `${ccy}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const priceText = (v: number | null) => (v != null && Number.isFinite(v) ? fmt(v) : "-");
  const account = info ? `${BROKER_NAMES[broker]} · ${info.demo ? "Demo" : "Live"}` : BROKER_NAMES[broker];
  const footNote = type === "market"
    ? "Fills now at the market price; stop and take profit are attached."
    : `Waits until price reaches ${Number.isFinite(entryPrice) ? fmt(entryPrice) : "the entry"} (good till cancelled).`;

  return (
    <div className="ticket-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={step === "review" ? "ticket ticket-confirm" : "ticket"} role="dialog" aria-label="Order ticket">
        <header className="ticket-head">
          <span className="ticket-title">{step === "review" ? "Confirm order" : "New order"}</span>
          {step === "form" && <span className="ticket-sub">{label} · {current != null ? formatPrice(current) : "-"}</span>}
          <span className="ticket-step">Step {step === "review" ? 2 : 1} of 2</span>
          <button className="ticket-close" onClick={onClose} aria-label="Close">
            <X aria-hidden />
          </button>
        </header>

        {step === "form" ? (
          <div className="ticket-body">
            <div className="ticket-form">
              <div className="ticket-account">
                <span className={info && !info.demo ? "badge live" : "badge"}>{account}</span>
                {info && <span className="muted">Balance {money2(info.balance)}</span>}
              </div>

              <div className="seg sides">
                <button className={side === "buy" ? "on buy" : ""} onClick={() => setSide("buy")}>Buy</button>
                <button className={side === "sell" ? "on sell" : ""} onClick={() => setSide("sell")}>Sell</button>
              </div>

              <div className="tk-group">
                <span className="tk-label">Order type</span>
                <div className="seg">
                  {TYPES.map((t) => (
                    <button key={t.type} className={type === t.type ? "on" : ""} onClick={() => setType(t.type)}>{t.label}</button>
                  ))}
                </div>
              </div>

              <label className="tk-group">
                <span className="tk-label">{type === "market" ? "Price" : `${typeWord} price`}</span>
                {type === "market" ? (
                  <span className="tk-input dis"><span className="mono">≈ {current != null ? formatPrice(current) : "-"}</span><span className="tk-unit">{info?.currency ?? ""}</span></span>
                ) : (
                  <span className="tk-input"><input className="mono" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" /><span className="tk-unit">{info?.currency ?? ""}</span></span>
                )}
                <span className="tk-hint">Last {current != null ? formatPrice(current) : "-"}</span>
              </label>

              <div className="tk-group">
                <span className="tk-label">Position size <span className="tk-hint">sized from your stop loss</span></span>
                <div className="seg">
                  <button className={riskMode === "pct" ? "on" : ""} onClick={() => setRiskMode("pct")}>Risk %</button>
                  <button className={riskMode === "money" ? "on" : ""} onClick={() => setRiskMode("money")}>Risk amount</button>
                </div>
              </div>
              <div className="tk-pair">
                <label className="tk-group">
                  <span className="tk-label">Risk</span>
                  <span className="tk-input">
                    <input className="mono" value={risk} inputMode="decimal"
                      onChange={(e) => { setRisk(e.target.value); setUnitsTouched(false); }} />
                    <span className="tk-unit">{riskMode === "pct" ? "%" : ccy.trim() || "¤"}</span>
                  </span>
                  {info && <span className="tk-hint">of balance {money2(info.balance)}</span>}
                </label>
                <label className="tk-group">
                  <span className="tk-label">Size</span>
                  <span className="tk-input">
                    <input className="mono" value={unitsTouched ? units : String(autoUnits)} inputMode="decimal"
                      onChange={(e) => { setUnits(e.target.value); setUnitsTouched(true); }} />
                    <span className="tk-unit">units</span>
                  </span>
                  {capped && !unitsTouched && <span className="tk-hint">Capped at {maxSize} by margin (risk wants {riskUnits})</span>}
                </label>
              </div>

              <div className="tk-pair">
                <div className="tk-group">
                  <label className="tk-label tk-check">
                    <input type="checkbox" checked={useSl} onChange={(e) => setUseSl(e.target.checked)} /> Stop loss
                  </label>
                  <span className={useSl ? "tk-input" : "tk-input dis"}>
                    <input className="mono" value={sl} disabled={!useSl} onChange={(e) => setSl(e.target.value)} inputMode="decimal" />
                  </span>
                  <span className="tk-hint down">{useSl && riskMoney != null ? `−${money2(Math.abs(riskMoney))} · ${pipsText(slPrice)}` : " "}</span>
                </div>
                <div className="tk-group">
                  <label className="tk-label tk-check">
                    <input type="checkbox" checked={useTp} onChange={(e) => setUseTp(e.target.checked)} /> Take profit
                  </label>
                  <span className={useTp ? "tk-input" : "tk-input dis"}>
                    <input className="mono" value={tp} disabled={!useTp} onChange={(e) => setTp(e.target.value)} inputMode="decimal" />
                  </span>
                  <span className="tk-hint up">{useTp && rewardMoney != null ? `+${money2(Math.abs(rewardMoney))} · ${pipsText(tpPrice)}` : " "}</span>
                </div>
              </div>

              {broker === "capital" && (
                <label className="tk-check tk-gsl">
                  <input type="checkbox" checked={guaranteed}
                    onChange={(e) => {
                      setGuaranteed(e.target.checked);
                      saveGsl(broker, e.target.checked);
                      if (e.target.checked) setUseSl(true);
                    }} />
                  <span>Guaranteed stop <span className="tk-hint">closes exactly at your stop, even on gaps; premium if triggered
                    {info?.minGuaranteedStopPips != null ? ` · min ${info.minGuaranteedStopPips.toFixed(1)} pips` : ""}</span></span>
                </label>
              )}
            </div>

            <aside className="ticket-side">
              <span className="tk-label">Order summary</span>
              <dl className="tk-kv">
                <dt>Entry ({typeWord.toLowerCase()})</dt><dd>{type === "market" ? `≈ ${priceText(current)}` : priceText(entryPrice)}</dd>
                <dt>Size</dt><dd>{Number.isFinite(size) ? size : "-"} {label}</dd>
                {margin != null && <><dt>Margin</dt><dd>{money2(margin)}</dd></>}
                {info && <><dt>Available</dt><dd>{money2(info.available)}</dd></>}
                {info && <><dt>Pip</dt><dd>{info.pipSize} · min size {info.minSize}</dd></>}
              </dl>
              {rr != null && riskMoney != null && rewardMoney != null && (
                <div className="tk-rr">
                  <div className="tk-rr-head"><span className="tk-label">Risk to reward</span><b className="mono">1 : {rr.toFixed(2)}</b></div>
                  <div className="tk-rr-bar">
                    <i className="dn-bar" style={{ flex: Math.abs(riskMoney) }} />
                    <i className="up-bar" style={{ flex: Math.abs(rewardMoney) }} />
                  </div>
                  <div className="tk-rr-head mono"><span className="down">{"−"}{money2(Math.abs(riskMoney))}</span><span className="up">+{money2(Math.abs(rewardMoney))}</span></div>
                </div>
              )}
              <span className="tk-label">Checks</span>
              <ul className="tk-checks">
                {!info && !infoError && <li className="muted"><Info aria-hidden /> Loading account…</li>}
                {infoError && <li className="bad"><WarningCircle aria-hidden /> Could not load account info: {infoError}</li>}
                {errors.map((e) => <li key={e} className="bad"><WarningCircle aria-hidden /> {e}</li>)}
                {info && errors.length === 0 && riskMoney != null && info.balance > 0 && (
                  <li><Check aria-hidden /> Risk {((Math.abs(riskMoney) / info.balance) * 100).toFixed(2)}% of balance</li>
                )}
                {info && margin != null && margin <= info.available && <li><Check aria-hidden /> Margin fits, {money2(info.available - margin)} left</li>}
                {info && errors.length === 0 && (slPrice != null || tpPrice != null) && <li><Check aria-hidden /> {slPrice != null && tpPrice != null ? "Stop and target" : slPrice != null ? "Stop" : "Target"} on the right side</li>}
                {info && !info.tradingAllowed && (
                  <li className="bad"><WarningCircle aria-hidden /> {isTauri()
                    ? `Orders on a live account are off. Set ${broker === "ig" ? "IG" : "CAPITAL"}_ALLOW_LIVE_TRADING=true in .env to allow them.`
                    : "Browser preview: orders are disabled."}</li>
                )}
              </ul>
              {gslNote && <div className="ticket-note gsl-note">{gslNote}</div>}
            </aside>
          </div>
        ) : (
          <div className="ticket-review">
            <span className="muted">{sideWord} {typeWord.toLowerCase()}{type === "market" ? "" : " · good till cancelled"}</span>
            <div className="tk-review-main">
              <b className="mono">{Number.isFinite(size) ? size : "?"} {label}</b>
              <span className="mono">{type === "market" ? `at market ≈ ${priceText(current)}` : `at ${priceText(entryPrice)}`}</span>
            </div>
            <dl className="tk-kv">
              <dt>Stop loss</dt><dd>{slPrice != null ? <>{priceText(slPrice)} {riskMoney != null && <span className="down">{"−"}{money2(Math.abs(riskMoney))}</span>}</> : "None"}{guaranteed && slPrice != null ? " (guaranteed)" : ""}</dd>
              <dt>Take profit</dt><dd>{tpPrice != null ? <>{priceText(tpPrice)} {rewardMoney != null && <span className="up">+{money2(Math.abs(rewardMoney))}</span>}</> : "None"}</dd>
              {rr != null && <><dt>Risk to reward</dt><dd>1 : {rr.toFixed(2)}</dd></>}
              {margin != null && <><dt>Margin required</dt><dd>{money2(margin)}</dd></>}
              <dt>Account</dt><dd>{account}</dd>
            </dl>
            <div className="tk-callout"><Info aria-hidden />
              <span>{info && !info.demo ? "This is a live account. " : ""}{footNote}</span>
            </div>
            {sendError && <div className="ticket-error">{sendError}</div>}
            {result && (
              <div className={result.status === "ACCEPTED" ? "ticket-ok" : "ticket-error"}>
                {result.status === "ACCEPTED" ? "Order accepted" : "Order rejected"}
                {result.reason && result.reason !== "SUCCESS" ? `: ${reasonText(result.reason)}` : ""}
                {result.level != null ? ` · level ${formatPrice(result.level)}` : ""}
                {result.dealId ? ` · deal ${result.dealId}` : ""}
              </div>
            )}
          </div>
        )}

        <footer className="ticket-foot">
          {step === "form" ? (
            <>
              <span className="muted tk-foot-note">{footNote}</span>
              <button className="tk-btn ghost" onClick={onClose}>Cancel <kbd>Esc</kbd></button>
              <button className="tk-btn pri" disabled={!canSend} onClick={() => setStep("review")}>Review {sideWord.toLowerCase()} order</button>
            </>
          ) : result?.status === "ACCEPTED" ? (
            <button className="tk-btn pri" onClick={onClose}>Close</button>
          ) : result ? (
            <button className="tk-btn" onClick={() => { setResult(null); setStep("form"); }}>Edit and try again</button>
          ) : (
            <>
              <button className="tk-btn ghost" disabled={sending} onClick={() => setStep("form")}>Back</button>
              <button className="tk-btn pri" disabled={!canSend} onClick={send}>
                {sending ? "Sending…" : `Confirm ${sideWord.toLowerCase()} order`}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
