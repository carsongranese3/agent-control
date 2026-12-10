# Project: Agent Control

> **Team:** carson-team — agent files in `~/.claude/teams/carson-team/`.

## What this app is
A personal macOS app that lives in the menu bar and runs Claude Code chats across every repo in `~/dev/GitHub` from one window. Each chat is the real `claude` CLI in an embedded terminal, so permissions, slash commands, skills, agents and `~/.claude` settings all work unchanged. Built for short, throwaway chats: the project and its documented decisions are what last, chats are cheap to start and end, and subagents are shown live.

**v1 scope:** projects sidebar (repos in `~/dev/GitHub`); New chat in any repo with an optional chat name (quick-start bar; it was a first prompt until 2026-11-22); the board of open chats and the open-chat view with the live terminal; End chat; **chat status** (needs you / working, from Claude Code hooks) with the board's Needs you, Finished and Working lanes (Finished only once subagents and background shells are done), and a **macOS notification** when a chat needs you; lives in the menu bar (closing the window hides it, the tray icon reopens it) and can open at login. **v2:** multiple roots (Add root via the folder picker, remove with × or right-click; `~/dev/GitHub` is the default); a collapsible sidebar grouped by root (roots only on the Projects tab); a brief project description from each repo's `CLAUDE.md`; a three-pane project/chat view (file tree and preview on the left, project or terminal in the centre, Sessions with New chat on the right); the clock ticks only while Working; a **Claude** item in the left rail (under Chats and Projects) that opens `~/.claude` in the same project view (files, preview, New chat there), and **Skills / Agents / Plugins** items that open a Projects-style card page of the skills, agents and plugins in `~/.claude/skills`, `agents`, `plugins` (a card opens that folder's project view with the item's file previewed; **All files** opens it plainly; Agents opens on team cards, one per subfolder of `~/.claude/teams`, with the `shared` agents listed in every team); right-click any of the four to choose its folder; a **GitHub** tab listing the signed-in `gh` account's own repos, marked local or not against `~/dev/GitHub`, opening on one card per GitHub List (plus **Not in a list**) that shows that list's repos, with **Clone** into `~/dev/GitHub` that then adds the repo to GitHub Desktop (`specs/github.md`). **Code-editor upgrades:** syntax-coloured preview (highlight.js, VS Code Dark+), `>` folder carets, a **Source control** panel under Files (Changes, ⌘Enter Commit, Push / Publish Branch, commit Graph) with git-status colours on tree rows, image previews (png/jpg/gif/webp/svg ≤10MB), a pencil that edits a text file's raw contents in the preview (Preview toggles back, ⌘S saves) and **Open in browser** for `.html`, and a centre-pane tab strip **Project / Chats / Terminal / Browser** (Project = the README; Chats only while the project has a chat; Terminal = a login shell in the repo, one per project, kept until it exits or the app quits), the **Browser** tab (Chrome-style tabs, one `<webview>` each) with a **Full screen** button that fills the app window (Esc leaves); links a chat prints are clickable, files dropped on a terminal are typed in as escaped paths (`pathForFile`), and a chat's `open <url>` lands there too (a PATH shim, `resources/bin/open`) (`docs/api.md` §8). **Run this repo** under New chat types the repo's start command (its `CLAUDE.md` `Run dev:` line, else package.json dev/start, Cargo, Go, Django; `runCommand` in `src/renderer/util.ts`) into the project Terminal and opens it; the command shows under the button first. **Command tracking:** a board card shows the Bash command a chat is running (`⏵ … · m:ss`), and the chat view has a collapsible **Commands** list (✓/✗, duration, clipped output), from the Bash Pre/PostToolUse hooks, memory-only (`docs/api.md` §3). **Browser tools for chats:** each chat's Claude drives its own project's Browser tab through an MCP server main hosts on 127.0.0.1 (`agent-control`: `browser_open/tabs/read/screenshot/console/click/type/press_key/eval`), and is told it runs inside the app by `--append-system-prompt` and `AGENT_CONTROL=1`; every project's Browser stays alive (parked, hidden) until quit, so tools work off-screen (`docs/api.md` §9). Later, via `/feature`: subagent timelines; Allow/Deny from the board; the context meter and Hand off; git worktrees.

## Tech stack
- Language / runtime: TypeScript, Electron (Node in the main process), macOS on Apple Silicon only. Use Node 24 for npm (`export PATH=~/.nvm/versions/node/v24.16.0/bin:$PATH`); nvm's default v20 is too old for the tooling
- Backend framework: Electron main process — node-pty spawns `claude` per chat and the user's login shell per project Terminal; typed IPC via preload `contextBridge` (no Node in the renderer)
- Frontend framework: React + Vite (electron-vite), xterm.js for terminals, highlight.js (`lib/common`) for preview colours, react-markdown + remark-gfm + rehype-raw + rehype-sanitize for GitHub-style markdown, Electron `<webview>` for the Browser tab
- Styling: plain CSS with the tokens in `docs/design.md` (Geist / Geist Mono bundled locally)
- Hosting target: none — packaged with electron-builder as `Agent Control.app`, installed to `/Applications`; unsigned for now (personal use)

## Data sources
- Local only, no external APIs in v1.
- Repo roots: `~/dev/GitHub` (default) plus any roots the user adds, saved in `<userData>/roots.json`. Each root lists its direct children containing `.git`, or is itself a one-project root if it has `.git`.
- `~/.claude`, read-only, as the Claude entry (reserved root id `claude`, project `Claude`), and its `skills`, `agents`, `plugins` folders as the Skills/Agents/Plugins entries (reserved ids `skills`/`agents`/`plugins`); each folder can be changed and is saved in `roots.json` `entries`; `docs/api.md` §2 Roots, same file-viewer rules; their cards come from `listEntryItems` (frontmatter, `installed_plugins.json` + `plugin.json`).
- Per repo, read-only, through the file viewer: one directory level at a time and files up to 256KB, with the hidden list in `docs/api.md` §5.
- `claude` CLI on the user's PATH. The env is captured once with `$SHELL -ilc` (interactive + login, because the user's PATH is set in `~/.zshrc`) and stripped of a parent Claude session's markers (`withoutClaudeSession`), and `claude` is spawned with an args array: `--settings <file>` (no prompt; the chat name stays in the app).
- Per repo, read-only: the project description for cards (first prose paragraph of `CLAUDE.md`, else `README.md`; rules in `docs/api.md` §1), and the project view's body: `README.md` rendered GitHub-style (GFM, sanitized HTML, images), else `CLAUDE.md`, else a message (read with `readFile`).
- GitHub: the `gh` CLI the user is already signed in to, found on the captured login PATH and run with an args array (`gh repo list`, `gh api graphql` for the user's Lists, `gh repo clone`); the app never reads or stores a token. Under test only `AGENT_CONTROL_GH` (the stub `tests/fixtures/gh-bin/gh`) is used, never PATH. GitHub Desktop is reached by `shell.openExternal('x-github-client://openLocalRepo/<path>')`, built in main. `docs/api.md` §7.
- Git: the `git` binary on the captured login PATH (fallback `/usr/bin/git`), run with an args array in the resolved repo path and `GIT_TERMINAL_PROMPT=0`, for status, log, commit and push (`src/main/git.ts`, `docs/api.md` §2 Git, §8). The user's own credential helpers and repo hooks apply.
- Claude Code hooks (v1: status). Each chat the app starts gets its hooks through `claude --settings <app-owned hooks-settings.json in userData>`, never by editing `~/.claude/settings.json` (checked: they merge with the user's own hooks). The hook is `/bin/sh resources/hook/hook.sh`, which pipes the chat id plus the raw hook JSON to the app's Unix socket with `/usr/bin/nc -U`. The wire format is in `docs/api.md` §3.
- Chat titles: a chat started without a name takes Claude Code's session title (the `/resume` name: last `custom-title`, else `ai-title`), read on `Stop` from the hook's `transcript_path`, confined to `~/.claude/projects/*.jsonl`, last 1 MiB, read-only (`readTranscriptTitle` in `src/main/status.ts`). Named chats never change.
- Browser tools: `src/main/mcp.ts` serves MCP (JSON-RPC over `node:http`, no SDK) on 127.0.0.1, random port, one bearer token per chat in `<userData>/mcp/<chatId>.json` (0600; removed on chat end, at quit and at launch), passed with `--mcp-config`. Only when chat status is on: argv `--settings <file> --mcp-config <file> --append-system-prompt <text>`, env `AGENT_CONTROL=1`. The token alone picks the chat and so the project; tools act on webviews the renderer registered for that project (`docs/api.md` §9).
- Later: subagent events from the same hooks; transcripts for context %.
- Refresh requirements: terminals are live (pty stream); the repo list and project docs refresh on window focus.

## Conventions
- `docs/api.md` is the **IPC contract** between main and renderer (channel names, payload shapes). It plays the role an HTTP API doc plays on other carson-team projects. Match its names exactly.
- Security: the renderer runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; preload exposes only the contract's functions. Never pass a renderer string to a shell — spawn `claude` with an args array and a repo path validated to sit under a configured root. The renderer sends root ids, never paths; file paths are confined in main (`docs/api.md` §5).
- The app never writes to `~/.claude` or to a repo's files; only the `claude` process it runs does. Its own writes are `<userData>/roots.json` (roots and chosen entry folders; 0600, atomic), plus `hooks-settings.json` and the `bin/open` shim copy, both rewritten at launch. Exceptions: **Save** in the file preview's edit mode (pencil; `writeFile` overwrites an existing confined text file in any root, `~/.claude` included, never creates or touches hidden ones; `docs/api.md` §2 Files), **Commit / Push** in the Source control panel (`git add` only of paths the panel lists, never hidden ones; `git commit -m`; `git push` / `push -u origin <branch>`), and **Clone** on the GitHub tab: `gh` creates `<default root>/<name>` from a repo id main validated against its own list; the app itself never deletes or writes there.
- Folders:
  - `src/main/`: `index.ts` (window, IPC, tray, notifications), `chats.ts` (pty manager and scrollback), `status.ts` (pure status machine, wire parsing, the finish-settle rule), `procs.ts` (background-shell probe via `/bin/ps` + `/usr/sbin/lsof`), `socket.ts`, `env.ts`, `repos.ts` (roots discovery, file listing and reading), `roots.ts` (roots.json store), `docs.ts`, `github.ts` (gh list/clone, local matching), `git.ts` (status/log/commit/push), `mcp.ts` (browser-tools MCP server and webview registry)
  - `src/preload/`
  - `src/shared/types.ts`: the contract types plus `AgentControlApi`
  - `src/renderer/`: React; `App`, `Sidebar`, `Board`, `Workspace` (three-pane view), `Entry` (Skills/Agents/Plugins card page), `FileTree`, `Preview`, `ChatView`, `Terminal`, `GitHub` (the GitHub tab), `GitPanel` (Source control under Files), `Browser` (Browser tab; `BrowserLayer` keeps one per project in an App-level layer laid over the Workspace slot, never remounting a webview), `util.ts` (shared helpers: status labels, clock, view-transition `go`), `fonts.ts` (the one place the Geist font packages are imported), `styles.css`
  - `resources/`: `hook/hook.sh`, `bin/open` (the chats' `open` shim) and the tray icons, shipped via extraResources outside the asar
  - `scripts/install-on-quit.sh`: a Claude Code Stop-hook helper (wired in the git-ignored `.claude/settings.local.json`, not in the repo): after a turn it rebuilds with `npm run dist` if the working tree changed, waits until the running app quits, then installs it to `/Applications` (log: `release/install-on-quit.log`)
  - `tests/unit/`: vitest
  - `tests/e2e/`: Playwright `_electron`, with the stubs `tests/fixtures/claude` (`:bash`/`:bashfail` lines fake Bash hooks, `:mcp <tool> <json>` calls the browser tools) and `tests/fixtures/gh-bin/gh` (env `GH_STUB_*`, log via `ghLog`)
- Tests: e2e must set `__agentControlTest.quitDialog.answer = 'quit'` before closing the app, or the run hangs (see `tests/e2e/helpers.ts`). Find UI elements by role and accessible name. Sidebar rows and project cards are named "Open <repo>" and open the project view; "New chat in <repo>" lives in its Sessions pane (helper `newChatIn`). The folder picker is driven by `__agentControlTest.folderDialog.answer`. Parked Browsers stay in role queries, so scope Browser locators to `.blayer:not([data-parked])`. The project boxes (`.proj`) live on the **Projects** rail tab; switch with `tab(h, 'Projects')` from `tests/e2e/helpers.ts`.
- Test-only env vars (set in `tests/e2e/helpers.ts`, read in `src/main`): `AGENT_CONTROL_REPOS_ROOT`, `AGENT_CONTROL_CLAUDE_DIR`, `AGENT_CONTROL_SHELL_ENV`, `AGENT_CONTROL_TERMINAL_SHELL`, `AGENT_CONTROL_GH`, and `AGENT_CONTROL_FORCE_SOCKET_FAIL` (read in main; set by the one test that needs it).
- Test-only surfaces exist only when `NODE_ENV=test` and the app is unpackaged. Main is single-instance, and window navigation and new windows are denied. Keep it that way. The one exception: a Browser-tab page's sign-in popup opens as a modal sheet on the app window (http(s) only, hardened, `docs/api.md` §8). The only web content is the Browser tab's `<webview>`: hardened in `will-attach-webview` (fixed safe webPreferences, no preload, partition `persist:browser`), http(s) only, plus `agent-file://<per-project hash>/<path>` (handled only on that session, `confine`d, reachable only by a top-level load from the app). `docs/api.md` §8.
- Keyboard: Esc outside the terminal closes an open menu, then the file preview, then goes Back (chat → project → tab); ⌘Esc leaves the terminal. Every other key belongs to `claude`.
- Field names are defined in specs and endpoint docs — match them exactly, do not invent.
- Large files (over ~2,000 lines or ~200KB: logs, data extracts, long specs): use the headroom skill to outline them first and read only the needed line ranges, never Read them whole.

## Where things live
- Specs: `specs/`
- API / endpoint docs: `docs/api.md` (the IPC contract)
- Normalized data shapes: none (no external data). The shared types in `src/shared/types.ts` / `docs/api.md` §1 are the shapes
- Decisions log: `docs/decisions.md`
- Design reference, if a prototype was locked: `design/` (locked mockups, `.dc.html` from Claude Design) + `docs/design.md` (notes + canvas link)
- Original notes: `docs/notes/` (`prev-chat.txt`, `my-thoughts.txt`, `changes.txt`, the v2 request; historical)

## Commands
- Install: `npm install`   <!-- its postinstall makes node-pty's spawn-helper executable -->
- Run dev: `npm run dev`
- Test run (isolated): `npm run test:e2e`   <!-- agents use this, never Run dev: Playwright drives the built Electron app with a temp data dir and a stub `claude` on PATH, so it can't reach the user's running app, real chats, or ~/.claude -->
- Test: `npm test`   <!-- vitest; the QA agent uses this -->
- Typecheck: `npm run typecheck`
- Build: `npm run dist`   <!-- electron-vite build + electron-builder → release/mac-arm64/Agent Control.app (unsigned, Electron fuses hardened); install by copying it to /Applications -->

---

## Orchestration (instructions for the main session)

You are the orchestrator. You do not write feature code yourself; you plan, delegate to
the specialist subagents, and integrate their output. The available specialists are:
`requirements-agent`, `explore-agent`, `data-agent`, `backend-agent`, `frontend-agent`,
`qa-agent`, `devops-agent` — plus the shared `security-auditor` (read-only) at the gate.

### First, pick the mode

Before delegating anything, decide which mode the task is:
- **Mode A — new feature / greenfield**: building something that doesn't exist yet, in a new or
  empty-ish repo. Use the full build pipeline below.
- **Mode B — editing an existing project**: changing, extending, or fixing code that already
  exists (add a field, fix a bug, refactor, wire in a new endpoint). Understand before you edit.

When unsure, look: if the relevant code already exists in the repo, it's Mode B. Most day-to-day
work is Mode B. Don't run the full greenfield pipeline on a one-file bugfix.
`/feature` also sizes each request (Small / Medium / Large); Small and Medium skip most of the flow below. See step 2 of `~/.claude/skills/feature/SKILL.md`.

### Mode A — new feature / greenfield

1. Delegate to `requirements-agent` to produce a spec at `specs/<feature>.md` with acceptance
   criteria and edge cases. If the user wants the plan sourced from Azure DevOps, tell the
   agent so explicitly in the prompt — it has read-only access to work items but only consults
   them when asked.
2. **Lock the API contract early so frontend and backend can build together.** Delegate
   `backend-agent` to define the endpoint contract in `docs/api.md` *first* — the routes,
   request/response shapes, and exact field names — before implementing them. If the app has
   external data, run `data-agent` (writes `docs/data-shapes.md`) in parallel in this same step;
   if it has no external data, skip `data-agent`.
3. **Once `docs/api.md` exists as the shared contract, run `backend-agent` (implement the
   endpoints) and `frontend-agent` (build the UI against those exact field names) at the same
   time — issue both Task calls in one message.** They both build to the same contract, so the
   frontend no longer has to wait for the backend implementation. Default to this parallel path;
   only fall back to serial (backend implementation, then frontend) if the contract genuinely
   can't be pinned down up front.
4. After any piece lands, delegate `qa-agent` to verify it against the spec and do a security
   pass. Treat its go / no-go as a gate. If the piece touches auth, user input handling, secrets, external integrations, or AI/LLM features, run
   `security-auditor` on the diff in parallel with `qa-agent` (both Task calls in one message);
   any Critical or High finding is also a no-go.
5. Bring in `devops-agent` only after QA gives a go and its security concerns are resolved —
   for the pipeline, environment config, and monitoring.

### Run independent agents in parallel

The dependency that must stay serial is the **API contract**, not the implementations: the frontend
needs `docs/api.md`'s exact field names, so that file must be written before the frontend builds.
Once it exists, the backend *implementation* and the frontend build in parallel — they share the
contract, so neither waits on the other. Push for this: frontend and backend should be running at
the same time, not one after the other.

- **To run agents in parallel, issue their Task calls in a single message.** Multiple Task calls in
  one message run concurrently; one call per message runs them serially. When two or more agents are
  independent, do not wait for one to finish before starting the next — launch them together.
- **Parallel-eligible cases** (launch together in one message):
  - **`backend-agent` (implementing the endpoints) + `frontend-agent` (building against the
    contract), once `docs/api.md` is locked — this is the default, run them concurrently,**
  - two or more independent backend endpoints or modules,
  - `data-agent` + `backend-agent` on the parts that don't depend on each other (data builds the
    fetch layer while backend defines the contract; integrate after),
  - in Mode B, independent edits across layers for one change (e.g. a backend change and an
    unrelated frontend change),
  - independent verification or exploration tasks.
- **Keep serial only where there's a real dependency:** spec before any build, the API *contract*
  (`docs/api.md`) before `frontend-agent`, the build before `qa-agent`. Don't parallelize across a
  doc hand-off — but once the contract doc is written, don't serialize the two builds behind it.

Think "serial backbone, parallel where independent" — not everything at once, and not everything
one-at-a-time.

### Mode B — editing an existing project

The trap here is editing before understanding. Fresh-context agents that skip discovery
reinvent helpers, miss conventions, and break things they couldn't see. So:

1. **Understand first.** Delegate `explore-agent` to map the slice of the codebase the change
   touches: the files involved, how the layers connect, the patterns and naming already in use,
   and anything that would break. It is read-only — it reports a map; you integrate its findings
   and pass them to the builders. It does not edit.
2. **Scope the change.** Decide the smallest set of files/layers that actually has to change.
   If the change is genuinely cross-cutting and underspecified, delegate `requirements-agent`
   to document *current behavior + the specific delta* (not a from-scratch spec) and, if asked,
   to pull scope from Azure DevOps. For a clear, small change, skip the spec and go straight to
   the edit.
3. **Edit the affected layers together.** Delegate `backend-agent` / `frontend-agent` /
   `data-agent` to change only what step 2 scoped — pass them the explorer's map and tell them
   to match existing patterns, not introduce new ones. These often run in parallel here, since
   an edit usually doesn't recreate the greenfield data→backend→frontend dependency.
4. **Verify against current behavior.** Delegate `qa-agent` to confirm the change works, the
   surrounding behavior still passes (no regressions), and to do a security pass on the diff.
   If the change touches auth, user input handling, secrets, external integrations, or AI/LLM features, run `security-auditor` on the
   diff in parallel with `qa-agent`; any Critical or High finding is a no-go.
5. Bring in `devops-agent` only if the change affects build, config, or deploy — many edits
   don't, so don't invoke it by reflex.

In both modes the rules below apply.

When delegating, remember each subagent starts with a fresh context and can only see what
you put in the prompt. Always pass:
- the spec file path (`specs/<feature>.md`),
- the relevant doc paths (`docs/data-shapes.md`, `docs/api.md`),
- in Mode B, the explorer's map of the affected code,
- any decisions already made.

You own `docs/decisions.md`. Whenever you resolve an open question or make a cross-cutting
call (library choice, data source, schema tradeoff), append it there before delegating the
next step, so future sessions and fresh-context agents stay consistent.

### Close out: update the docs before you finish

A run is not done until the written record matches what was built. **As the last step of every
run** — Mode A or B, after the `qa-agent` gate and before your final summary — you (the orchestrator,
not a subagent) update the docs, because you are the only one who saw the whole run:

1. **This file (`CLAUDE.md`).** Edit only what the run made stale: new or changed commands (install/dev/test/build),
   new conventions or patterns the team adopted, new folders or files under "Where things live",
   changes to the tech stack or data sources. Replace any `<placeholder>` the run answered. Keep it a brief, not a
   changelog — no per-feature history here; that belongs in `docs/decisions.md`. Never touch the
   `## Orchestration` section or the team marker line unless the user asks.
2. **The living docs.** Confirm `docs/api.md`, `docs/data-shapes.md`, the relevant `specs/<feature>.md`, and (if present) `docs/design.md` match the code as it now stands — fix field/column names,
   shapes, or paths that drifted during the build. Append any decisions not yet logged to
   `docs/decisions.md`.
3. **Report it.** In the close-out summary, list which docs you changed (or say "docs already
   current"). If a run was abandoned or failed the gate, still log what was learned in
   `docs/decisions.md`, but don't document unbuilt behavior as if it exists.

Surface for the user to confirm (do not let an agent do these unprompted): deploying to
production, deleting data, changing access or security settings, creating accounts, or
entering any credentials.
