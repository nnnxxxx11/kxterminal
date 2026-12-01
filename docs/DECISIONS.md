# Decision log

Short entries, newest at the bottom. Record the decision, the reason, and what was rejected.

## 2026-12-01: Product principles

- Far better than TradingView, not a clone. Drawings, indicators, watchlists, layouts: free and unlimited.
- Local-first: user data and market history stored on the user's machine.

## 2026-12-01: Initial markets

- Crypto, forex, metals (gold, silver), oil. Stocks and futures later.
- Crypto data: free public exchange WebSockets (Binance first).
- FX / metals / oil: OANDA v20 (free practice account) for live prices; Dukascopy for free tick history.
  These have no central exchange, so prices are broker quotes and volume is tick volume only.
  OANDA does not offer every instrument in every country (e.g. oil CFDs for US residents).
  Providers must stay pluggable so another source can be added.

## 2026-12-01: Desktop stack: Tauri 2 + Rust + React/TypeScript

- Desktop app for speed, local storage and multi-monitor use.
- Tauri over Electron: much smaller and lighter, and Rust is the right place for the data engine.
- React + TypeScript for the UI: fastest to build panels, and well-known to every coding agent.
- Charts: to be decided in Milestone 2 (custom Canvas/WebGL renderer vs. an existing library).

## 2026-12-01: Visual style: monochrome

- UI is black, white and grays only. White is the accent. No colored accents, gradients or glows.
- Green/red are reserved for price direction (up/down) and nothing else.
- Rejected: blue-gray theme, violet accent theme (owner disliked both).
- All colors live as CSS variables at the top of `src/App.css`.
