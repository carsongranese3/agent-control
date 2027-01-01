# Project: Agent Control

> **Team:** carson-team — agent files in `~/.claude/teams/carson-team/`.

## What this app is
A personal macOS app that lives in the menu bar and runs Claude Code chats across every repo in `~/dev/GitHub` from one window. Each chat is the real `claude` CLI in an embedded terminal, so permissions, slash commands, skills, agents and `~/.claude` settings all work unchanged. Built for short, throwaway chats: the project and its documented decisions are what last, chats are cheap to start and end, and subagents are shown live.

## Tech stack
- Electron + React + TypeScript (electron-vite), plain CSS, macOS on Apple Silicon only. No Node in the renderer: typed IPC through the preload.
- Use Node 24 for npm (`export PATH=~/.nvm/versions/node/v24.16.0/bin:$PATH`); nvm's default v20 is too old for the tooling.

## Conventions
- `docs/api.md` is the **IPC contract** between main and renderer (channel names, payload shapes). Match its names exactly.
- Security: the renderer runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; preload exposes only the contract's functions. Never pass a renderer string to a shell — spawn `claude` with an args array and a repo path validated to sit under a configured root. The renderer sends root ids, never paths; file paths are confined in main (`docs/api.md` §5).
- The app never writes to `~/.claude` or to a repo's files; only the `claude` process it runs does. Its own writes go to `<userData>` (0600, atomic). The exceptions (file preview Save, Files tree operations, Source control, Clone, Own copy) and their exact limits: `docs/overview.md` § What the app writes. Read it before adding any write.
- Tests: find UI elements by role and accessible name. `npm run test:e2e` must run outside the sandbox (ptys, Electron's Mach ports). Read `docs/overview.md` § Testing before writing an e2e spec.
- Under test the app is invisible and takes no focus. Test-only surfaces exist only when `NODE_ENV=test` and the app is unpackaged. Main is single-instance; window navigation and new windows are denied; the only web content is the hardened Browser-tab `<webview>`. Keep all of it that way (`docs/api.md` §8).
- Keyboard: every key the app doesn't claim belongs to `claude`. Add a row to `KEYS` in `src/renderer/Shortcuts.tsx` for any new key.

## Where things live
- `docs/overview.md`: features, stack, data sources, what the app writes, folder map, test env vars, keys. Read the matching section before changing any of them.
- Specs: `specs/`. The IPC contract: `docs/api.md`. Decisions: `docs/decisions.md`. Ideas not built: `docs/ideas.md`.

## Commands
- Install: `npm install`
- Run dev: `npm run dev`
- Test run (isolated): `npm run test:e2e`   <!-- agents use this, never Run dev: Playwright drives the built Electron app with a temp data dir and a stub `claude` on PATH, so it can't reach the user's running app, real chats, or ~/.claude -->
- Test: `npm test`   <!-- vitest; the QA agent uses this -->
- Typecheck: `npm run typecheck`
- Build: `npm run dist`

---

## Orchestration
Run changes through `/feature` (a new repo: `/build-project`).
