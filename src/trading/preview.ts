import type { AccountSnapshot } from "../lib/market";

/** Example account for the browser preview (no IG connection). Epics match the preview watchlist labels. */
export const PREVIEW_ACCOUNT: AccountSnapshot = {
  accountId: "preview",
  currency: "EUR",
  balance: 9010.56,
  available: 6340.1,
  profitLoss: 0,
  demo: true,
  positions: [
    {
      dealId: "P1",
      epic: "EUR/USD",
      name: "EUR/USD",
      side: "buy",
      size: 1,
      level: 1.0905,
      stop: 1.0885,
      limit: 1.095,
      bid: 1.09186,
      offer: 1.09196,
      createdUtc: Date.now() - 3_600_000,
      valuePerUnit: 91_580,
    },
  ],
  orders: [
    {
      dealId: "O1",
      epic: "Gold",
      name: "Spot Gold",
      side: "sell",
      size: 0.5,
      orderType: "limit",
      level: 3700,
      stop: 3720,
      limit: 3650,
      bid: 3663.4,
      offer: 3663.7,
      createdUtc: Date.now() - 600_000,
      goodTill: null,
    },
  ],
};
