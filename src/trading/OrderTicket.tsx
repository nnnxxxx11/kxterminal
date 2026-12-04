import { X } from "@phosphor-icons/react";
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
  const typeTag = type === "market" ? "MKT" : type === "limit" ? "LMT" : "STP";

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

  return (
    <div className="ticket-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ticket" role="dialog" aria-label="Order ticket">
        <header className="ticket-head">
          <span className="ticket-symbol">{label}</span>
          {info && (
            <span className={info.demo ? "badge" : "badge live"}>
              {BROKER_NAMES[broker]} · {info.demo ? "DEMO" : "LIVE"}
            </span>
          )}
          <button className="ticket-close" onClick={onClose} aria-label="Close">
            <X aria-hidden />
          </button>
        </header>

        <div className="seg sides">
          <button className={side === "buy" ? "on buy" : ""} onClick={() => setSide("buy")}>
            Buy
          </button>
          <button className={side === "sell" ? "on sell" : ""} onClick={() => setSide("sell")}>
            Sell
          </button>
        </div>

        <div className="seg">
          {TYPES.map((t) => (
            <button key={t.type} className={type === t.type ? "on" : ""} onClick={() => setType(t.type)}>
              {t.label}
            </button>
          ))}
        </div>

        <label className="field">
          <span>Price</span>
          {type === "market" ? (
            <span className="value muted">Market ≈ {current != null ? formatPrice(current) : "-"}</span>
          ) : (
            <input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" />
          )}
        </label>

        <label className="field">
          <span>Risk</span>
          <span className="inline">
            <input
              value={risk}
              onChange={(e) => {
                setRisk(e.target.value);
                setUnitsTouched(false);
              }}
              inputMode="decimal"
            />
            <span className="seg mini">
              <button className={riskMode === "pct" ? "on" : ""} onClick={() => setRiskMode("pct")}>
                %
              </button>
              <button className={riskMode === "money" ? "on" : ""} onClick={() => setRiskMode("money")}>
                {ccy.trim() || "¤"}
              </button>
            </span>
          </span>
        </label>

        <label className="field">
          <span>Units</span>
          <input
            value={unitsTouched ? units : String(autoUnits)}
            onChange={(e) => {
              setUnits(e.target.value);
              setUnitsTouched(true);
            }}
            inputMode="decimal"
          />
        </label>

        <div className="field">
          <label className="check">
            <input type="checkbox" checked={useTp} onChange={(e) => setUseTp(e.target.checked)} />
            <span>Take profit</span>
          </label>
          <span className="inline">
            <input value={tp} disabled={!useTp} onChange={(e) => setTp(e.target.value)} inputMode="decimal" />
            <span className="hint up">
              {useTp && rewardMoney != null ? `${pipsText(tpPrice)} · +${ccy}${rewardMoney.toFixed(2)}` : ""}
            </span>
          </span>
        </div>

        <div className="field">
          <label className="check">
            <input type="checkbox" checked={useSl} onChange={(e) => setUseSl(e.target.checked)} />
            <span>Stop loss</span>
          </label>
          <span className="inline">
            <input value={sl} disabled={!useSl} onChange={(e) => setSl(e.target.value)} inputMode="decimal" />
            <span className="hint down">
              {useSl && riskMoney != null ? `${pipsText(slPrice)} · −${ccy}${riskMoney.toFixed(2)}` : ""}
            </span>
          </span>
        </div>

        {broker === "capital" && (
          <div className="field">
            <label className="check">
              <input
                type="checkbox"
                checked={guaranteed}
                onChange={(e) => {
                  setGuaranteed(e.target.checked);
                  saveGsl(broker, e.target.checked);
                  if (e.target.checked) setUseSl(true);
                }}
              />
              <span>Guaranteed stop</span>
            </label>
            <span className="muted gsl-hint">
              Closes exactly at your stop, even on gaps; premium if triggered
              {info?.minGuaranteedStopPips != null ? ` · min ${info.minGuaranteedStopPips.toFixed(1)} pips` : ""}
            </span>
          </div>
        )}

        {info && (
          <div className="ticket-summary">
            <span>
              Balance {ccy}
              {info.balance.toLocaleString("en-US", { maximumFractionDigits: 2 })}
            </span>
            {riskMoney != null && info.balance > 0 && (
              <span>
                Risk {ccy}
                {riskMoney.toFixed(2)} ({((riskMoney / info.balance) * 100).toFixed(2)}%)
              </span>
            )}
            {riskMoney != null && rewardMoney != null && riskMoney > 0 && (
              <span>R:R {(rewardMoney / riskMoney).toFixed(2)}</span>
            )}
            {Number.isFinite(size) && marginFor(size, entryPrice, info) != null && (
              <span>
                Margin ≈ {ccy}
                {marginFor(size, entryPrice, info)!.toFixed(0)} of {ccy}
                {info.available.toLocaleString("en-US", { maximumFractionDigits: 0 })}
              </span>
            )}
            <span className="muted">
              Min size {info.minSize} · 1 pip = {info.pipSize} · {info.currency}→{info.accountCurrency}
            </span>
            {capped && !unitsTouched && (
              <span className="muted">Size capped at {maxSize} by available margin (risk would need {riskUnits}).</span>
            )}
          </div>
        )}

        {infoError && <div className="ticket-error">Could not load account info: {infoError}</div>}
        {!info && !infoError && <div className="muted ticket-note">Loading account…</div>}
        {info && !info.tradingAllowed && (
          <div className="ticket-note">
            {isTauri()
              ? `Orders on a live account are off. Set ${broker === "ig" ? "IG" : "CAPITAL"}_ALLOW_LIVE_TRADING=true in .env to allow them.`
              : "Browser preview: orders are disabled."}
          </div>
        )}
        {errors.length > 0 && (
          <ul className="ticket-error">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
        {gslNote && <div className="ticket-note gsl-note">{gslNote}</div>}
        {sendError && <div className="ticket-error">{sendError}</div>}
        {result && (
          <div className={result.status === "ACCEPTED" ? "ticket-ok" : "ticket-error"}>
            {result.status === "ACCEPTED" ? "Order accepted" : "Order rejected"}
            {result.reason && result.reason !== "SUCCESS" ? `: ${reasonText(result.reason)}` : ""}
            {result.level != null ? ` · level ${formatPrice(result.level)}` : ""}
            {result.dealId ? ` · deal ${result.dealId}` : ""}
          </div>
        )}

        {result?.status === "ACCEPTED" ? (
          <button className="ticket-send neutral" onClick={onClose}>
            Close
          </button>
        ) : result ? (
          <button className="ticket-send neutral" onClick={() => setResult(null)}>
            Edit and try again
          </button>
        ) : (
          <button className={`ticket-send ${side}`} disabled={!canSend} onClick={send}>
            {sending
              ? "Sending…"
              : `${side === "buy" ? "Buy" : "Sell"} ${Number.isFinite(size) ? size : "?"} ${label} @ ${
                  type === "market" ? "MKT" : `${Number.isFinite(entryPrice) ? fmt(entryPrice) : "?"} ${typeTag}`
                }`}
          </button>
        )}
        <div className="muted ticket-foot">
          {type === "market"
            ? "Fills now at the market price; stop and take profit are attached."
            : `Waits until price reaches ${Number.isFinite(entryPrice) ? fmt(entryPrice) : "the entry"} (good till cancelled).`}
        </div>
      </div>
    </div>
  );
}
