# Agent Control — run Claude Code chats across every repo from one Mac app

[![tests](https://github.com/carsongranese3/agent-control/actions/workflows/tests.yml/badge.svg)](https://github.com/carsongranese3/agent-control/actions/workflows/tests.yml)

A menu-bar app for macOS that starts, watches and switches between Claude Code chats in all of your repos.
Each chat is the real `claude` CLI running in an embedded terminal, so permissions, slash commands, skills,
agents and your `~/.claude` settings all work unchanged. A board shows which chats need you, which are
working and which have finished.

![The board with test data: one chat asking to run a command with Allow and Deny, one Finished at 88% context, two Working with their running command and subagent, one Not started](docs/screenshots/board.png)

![An open chat: files and Source control on the left, the chat's Commands list and terminal in the centre, the repo's sessions and subagents on the right](docs/screenshots/chat-view.png)

![The Context page: every open chat with its project, model and how full its context window is, fullest first](docs/screenshots/context.png)

*Screenshots come from the end-to-end test suite (`tests/e2e/visual.spec.ts`): stub repos and a fake
`claude`, no real projects or chats.*

## Features

**The board**

- **Every open chat in one list**, grouped by whose move it is: **Needs an answer**, **Finished**,
  **Working** and **Not started**. A macOS notification fires when a chat needs an answer or finishes, and
  the Mac stays awake while any chat is working.
- **Answer from the card.** Allow or Deny a permission request (an edit shows its removed and added
  lines) and pick an answer to Claude's multiple-choice questions without opening the chat. **⌘J** jumps
  to the next chat that is waiting, in any project.
- **What each chat is doing.** A card shows the running Bash command or subagent, the memory its
  processes hold (marked **Heavy** from 2 GB), how full its context is, and **stuck** when a working chat
  goes quiet or keeps failing one command.
- **Context page.** One table of every open chat with its model and how full its context window is,
  fullest first, so you know which chat to hand off next.

**Chats**

- **One click to a new chat** in any repo, with an optional name. Unnamed chats pick up the same title
  Claude Code's `/resume` shows.
- **Resume, Pause and Undo.** The chats open when the app last closed are listed for Resume; Pause stops
  an idle chat's process and keeps it in that list; ending a chat by mistake can be undone for 8 seconds.
- **Own copy.** A chat can run in its own git worktree and branch, with Changes, Merge and Discard, so
  two chats in one repo don't step on each other.
- **Hand off.** The chat writes a summary, a fresh chat starts with it, and the old one ends.
- **Subagents live.** The open chat's subagents are listed with type, task and duration; a row opens its
  current command or final report. Every Bash command is listed with ✓/✗, duration and clipped output.
- **Claude can use the Browser tab.** Chats started in the app get browser tools (open, read, screenshot,
  console, click, type, keys, run JS) for their own Browser, served by the app over a local MCP server.
  A Browser stays alive in the background, so the tools work while you look at something else. **Point**
  sends a chat a note about an element or area you click, with a screenshot.

**Projects**

- **Project view.** File tree with a syntax-coloured preview and in-place editing, the README rendered
  like GitHub, a Source control panel (changes, diffs, commit, push, graph), login-shell terminals with
  find, clickable file paths and ✓/✗ per command, and a Browser tab with device emulation.
  **Run this repo** types the repo's start command into its Terminal, and a chat's `open <url>` lands in
  the Browser tab.
- **Multiple repo roots.** `~/dev/GitHub` by default; add or remove others.
- **Your Claude setup.** Browse `~/.claude` and its skills, agents (grouped by team) and plugins as cards.
- **GitHub tab.** Your repos from the `gh` CLI, grouped by your GitHub Lists and marked local or not, with
  a one-click clone that also adds the repo to GitHub Desktop.

**The app**

- **⌘K search** over chats, projects, pages, skills, agents, plugins and settings.
- **Settings**: the coding agent New chat starts (Claude Code; Codex or Gemini CLI as plain terminals),
  the Claude model, whether chats use the in-app Browser or your real Chrome, and a list of every
  keyboard shortcut (**⌘/**).
- Lives in the menu bar: closing the window hides it, and it can open at login.

## Engineering notes

**The real CLI, not a custom chat UI.** Rebuilding Claude Code's chat on the Agent SDK would mean
re-implementing permission prompts, slash commands, skills and settings, and falling behind every
release. Running `claude` itself in a pty (node-pty + xterm.js) keeps all of that and picks up updates
for free. Electron won over Tauri for the same reason: node-pty and xterm.js are Node libraries, while
Tauri would have needed a Rust pty layer and a bridge.

**Status from hooks, without touching `~/.claude`.** Each chat is started with
`claude --settings <app-owned file>`, which merges the app's hooks with the user's own (checked by hand
against the real CLI). The hook runs on every tool call, so it has to cost about nothing. It is a
`/bin/sh` script that pipes the chat id plus Claude Code's raw hook JSON to the app's Unix socket with
`nc -U`, rather than a Node process. The socket caps each message at 1 MiB, because tool output rides
along.

**"Finished" means everything finished.** Claude Code fires `Stop` when the main turn ends, even while
subagents or background shells are still running. The app counts subagents from
`SubagentStart`/`SubagentStop` hooks, reads the list of background work Claude Code sends with `Stop`, and
checks it against the shells under the chat's `claude` process (so a killed command or a dev server
doesn't count). It holds the chat in Working
until both are done.

**A locked-down renderer.** The window runs with context isolation, no Node and the sandbox on. It sends
root ids, never paths. The main process resolves every path with `realpath` and confines it to a
configured root, rejecting `..`, absolute paths, NUL bytes and symlink escapes. `claude`, `git` and `gh`
always run with an args array, never through a shell. Tracked commands and their output may contain
secrets, so they live in memory only and are never written to disk or logged.

**Answering from the board fails closed.** A permission request is held by a second hook script that
waits for the board's Allow or Deny. Only the main agent's requests are offered, one at a time: a
subagent's prompt stays in its terminal, where it can be seen. If the app is gone, the reply is malformed
or the wait times out, the script prints nothing and Claude Code asks in the terminal as usual.

**Context from the transcript, not the status line.** When a turn ends the app reads the tail of the
chat's transcript once, takes the last main-agent answer's input tokens over the context window, and
shows the result on the card, in the chat header and on the Context page. Your status line is never
set or read.

**Browser tools without a debug port.** Giving Claude the app's Browser through Chromium's remote
debugging port would let any local process drive the whole app window. Instead the main process serves
a small MCP server (JSON-RPC over `node:http`, no SDK) on `127.0.0.1`, with one bearer token per chat
in a 0600 file passed by `--mcp-config`. The token alone picks the chat, and so the one Browser whose
tabs it may touch. Requests with an `Origin` header or the wrong `Host` are refused, so a page open in the
Browser tab can't call it.

## Quick start

macOS on Apple Silicon, Node 24, and the `claude` CLI on your `PATH` (`gh` too, for the GitHub tab).

```sh
npm install
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the app in development |
| `npm test` | Vitest unit tests |
| `npm run test:e2e` | Builds the app and runs the Playwright end-to-end tests against a stub `claude` and `gh`, with a temp data dir |
| `npm run typecheck` | TypeScript check |
| `npm run dist` | Builds `release/mac-arm64/Agent Control.app` (unsigned). Copy it to `/Applications` |

## Project layout

```
src/main/       Electron main: window, tray, IPC, pty manager, hook socket, status machine, permission asks,
                repos, git, gh, worktree copies, browser-tools MCP server
src/preload/    the typed bridge (only the functions in docs/api.md)
src/renderer/   React UI: board, sidebar, project view, file tree and preview, terminals, Browser tab,
                GitHub tab, Context and Settings pages
src/shared/     contract types shared by main and renderer
resources/      the hook scripts, the `open` shim for chats, shell-integration startup files, tray icons
tests/          vitest unit tests; Playwright e2e tests with stub `claude` and `gh`
specs/          product specs, one per round of features
docs/           IPC contract, design notes, decisions log, original notes
design/         the Claude Design prototype the UI was built from
```

- [`docs/api.md`](docs/api.md): the IPC contract between main and renderer.
- [`docs/decisions.md`](docs/decisions.md): why things are the way they are.

## How this was built

I designed the product and made the calls: run the real `claude` CLI instead of building a chat UI on
the SDK, Electron with xterm.js and node-pty, status from Claude Code hooks, and every feature after v1
(multiple roots, the project view, command and subagent tracking, browser tools for chats, answering
from the board, own copies, the Context page). My original notes are in [`docs/notes/`](docs/notes/), and the decisions with their reasoning
are in [`docs/decisions.md`](docs/decisions.md).

The code was written with Claude Code, using a team of specialist agents (requirements, backend,
frontend, QA and a security auditor) coordinated through [`CLAUDE.md`](CLAUDE.md). The UI started as a
prototype in Claude Design, saved in `design/`.

## Known limits

- macOS on Apple Silicon only, and the app is unsigned, so macOS will warn the first time you open it.
- Built for one user and one machine. After a restart chats come back only when you click Resume.
- Codex and Gemini CLI chats are plain terminals: no status, context reading, browser tools or Resume.
- The Browser tab keeps your sign-ins across every project and chat, so leave the browser tools'
  open and run-JS calls on Claude Code's permission prompt rather than always-allow.

## License

[MIT](LICENSE)
