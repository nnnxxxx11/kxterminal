# kxterminal

A fast, local-first desktop trading terminal. The goal: far better than TradingView, not just a clone of it.

**Core rule:** drawings, indicators, watchlists and layouts are free and unlimited. Forever. No tiers.

## Markets (current scope)

- **Crypto:** Binance, Bybit, Coinbase, Kraken (free public WebSocket feeds)
- **Forex, metals, oil:** IG API (demo or live account; copy `.env.example` to `.env` and fill in your API key and login)

## Stack

- **Desktop shell:** [Tauri 2](https://tauri.app) (Rust backend, system webview)
- **Backend / data engine:** Rust (`src-tauri/`)
- **UI:** React 19 + TypeScript + Vite (`src/`)

## Run it

Requirements: Node 20+, Rust (stable), Xcode Command Line Tools on macOS.

```bash
npm install
npm run tauri dev
```

Build a release app:

```bash
npm run tauri build
```

## Docs

- [`docs/ROADMAP.md`](docs/ROADMAP.md): milestones, current status, what's next
- [`docs/DECISIONS.md`](docs/DECISIONS.md): why things are built the way they are
- [`AGENTS.md`](AGENTS.md): rules for AI coding agents (Codex, Claude Code) working on this repo
