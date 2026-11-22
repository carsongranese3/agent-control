# Design: Fleet board (direction A, locked 2026-11-21)

- Canvas: https://claude.ai/artifact/1nynYwPjW5wM9xhvzG9WNK (artboard `Main`; B and C were rejected)
- Local copy: `design/main.dc.html`. It's a Claude Design component file: markup inside `<x-dc>`, styles in `<helmet>`, and mock logic in the `DCLogic` script at the bottom. Read it for layout, tokens and behaviour. Don't copy its runtime.

## Who it's for

One user who keeps Claude Code chats **short and throwaway**, writes decisions to `docs/decisions.md` and `CLAUDE.md`, and uses subagents heavily. The **project** is what lasts; a chat is cheap to start and to end. Every screen should make starting, ending and handing off a chat take one click.

## Screens covered

1. **Board** (default): a header ("N chats need you" plus a count of open chats and running subagents), the quick-start bar, a **Needs you** lane, a **Working** lane, and a **Projects** grid.
2. **Open chat**: a back button, End chat / Hand off, a header card with a context meter, the embedded terminal (left), and a side panel (right) with the subagent timeline and "Where the project stands" (the Next line from CLAUDE.md plus recent decisions).
3. Chrome: a 72px icon rail (Chats active; Skills, Agents, Plugins and GitHub are placeholders for later), and a 232px projects sidebar with a status dot and open count per project. Clicking a project starts a new chat there.

## Chat card anatomy

Status and a live clock ("waiting m:ss" in amber for Needs you, elapsed time for Working), title, repo, the pending tool call for a permission ask, subagent timeline rows (name | bar over the last 5 min | duration; running bars have animated stripes), a context meter, and inline actions:
- permission ask: **Deny** / **Allow** (sends the answer to the chat's terminal)
- finished: **End** / **Review**
- working with context at 60% or more: **Hand off**

## Signature interaction

**Card to terminal morph.** A View Transition: `document.startViewTransition(() => setState(...))`. The clicked card's `view-transition-name: card-<id>` matches the open chat's header card. It takes .38s with `cubic-bezier(.2,.8,.2,1)`, and is skipped under `prefers-reduced-motion: reduce`. After `transition.finished`, focus moves to the heading (`tabindex="-1"`). With the React renderer, the update inside the callback must have committed before the callback resolves (use `flushSync`).
It recurs on **Back** (morphs back to the card), **New chat** from a project card (`proj-<name>` morphs into the new chat's header), and **Hand off**.

Small motion elsewhere: running subagent bars march (1s linear), working dots pulse (1.2s), and the terminal caret blinks. All of it is off under reduced motion.

## Tokens

| Token | Value | Use |
|---|---|---|
| bg | `#16171B` | page |
| rail | `#121317` | icon rail |
| sidebar | `#18191D` | projects sidebar |
| surface | `#1E2026` | cards, inputs |
| border | `#2C2F37` (hover `#454956`) | card outlines |
| text | `#E8E6E1` / strong `#F0EEE9` | |
| muted | `#A3A3AD`, `#9C9CA6`, faint `#8E8E98` | secondary text |
| needs (amber) | `#F2B84B`, hover `#FFD27A`; needs-card bg `#2A2418`, border `#5A4720` | needs you, primary buttons, context of 60% or more |
| working (teal) | `#5CC8B8`, stripe `#3FA394` | working, running subagents |
| terminal bg | `#101114` | terminal panel |

- Type: **Geist** (UI) and **Geist Mono** (data: repo names, clocks, the context meter, timelines). Bundle the fonts locally in the app rather than loading them from Google Fonts.
- Sizes: board headline 34/600, card title 17/600, body 13–15, data 11–12 mono.
- Radii: cards 12, buttons and inputs 8–10, pills 5. Spacing: main padding 28/40, card padding 16/18, grid gap 12, sections 26.
- Card grids: `repeat(auto-fill, minmax(340px, 1fr))` for chats, `minmax(260px, 1fr)` for projects.

## What the mockup fakes, and what the real build must do

- **The terminal is drawn by hand.** The real build is xterm.js attached to a node-pty running the real `claude` CLI in the repo folder, so it looks exactly like Claude Code because it is Claude Code. Use a dark xterm theme matching `#101114`.
- **Statuses, clocks and subagents are hard-coded.** They need Claude Code hooks (e.g. Notification, Stop, SubagentStop, PreToolUse for Task) reporting to the app over a local socket. Until those exist, a chat can only show as "open".
- **The context % is invented.** The real source is still to be confirmed (the status line JSON or the transcript in `~/.claude/projects/`). Show nothing rather than a guess.
- **Allow/Deny** must write the matching keystroke to that chat's pty and must never auto-approve.
- **"Where the project stands"** reads the repo's `CLAUDE.md` `## Current run` Next line and the tail of `docs/decisions.md`. When neither exists, show nothing.
- **Hand off** = kill the pty, then start a new chat in the same repo with the first prompt "Pick up from CLAUDE.md, Current run".
- **The esc / ⏎ hints** need real keyboard handling in the app.
- **The rail items other than Chats** are placeholders for later features.
