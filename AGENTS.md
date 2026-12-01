# Instructions for AI coding agents

This repo is worked on by more than one AI agent (Claude Code and Codex) taking turns.
Anything you learn or decide must be written down in the repo, not kept in your own memory,
so the next agent can pick up where you stopped.

## Before you start

1. Read `docs/ROADMAP.md`. The **Current status** section says what was done last and what is next.
2. Read `docs/DECISIONS.md` before changing architecture, stack or data providers.
3. Run `git log --oneline -15` to see recent work.

## While you work

- Work on the next unchecked item in `docs/ROADMAP.md` unless the user says otherwise.
- Keep commits small and focused. One logical change per commit, with a clear message.
- Run the checks below before each commit. Never commit a broken build.
- Never commit secrets (API keys, OANDA tokens, `.env` files). Use `.env` locally; document variables in `.env.example`.

## Before you stop (or when you are about to run out of budget)

1. Commit whatever is working, even if the milestone is not finished.
2. Update **Current status** in `docs/ROADMAP.md`: what you finished, what is half-done, the exact next step, any gotchas.
3. Add an entry to `docs/DECISIONS.md` for any non-obvious choice you made.
4. Commit and push.

## Checks

```bash
npm run build                                   # TypeScript + Vite build
npm test                                        # UI unit tests (vitest)
cargo check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

Run the app with `npm run tauri dev`. `npm run dev` opens the UI in a browser with demo chart data
(no Rust backend), which is handy for UI work and screenshots.

## Product rules (do not break these)

- **No paywalls or limits** on drawings, indicators, watchlists, layouts or alerts. Ever.
- **Local-first.** User data (layouts, drawings, watchlists, stored ticks) lives on the user's machine.
- **Speed is a feature.** Heavy work (feeds, storage, indicator math) belongs in Rust, not the UI thread.
- **Monochrome UI.** Black, white and grays only; green/red only for price up/down. See DECISIONS.md.
- **Providers are pluggable.** Charts and UI must never depend on a specific exchange or broker.
  All feeds go through the common data model in the Rust data engine.

## Layout

```
src/            React + TypeScript UI
src-tauri/      Rust backend (Tauri commands, data engine)
docs/           Roadmap and decision log
```
