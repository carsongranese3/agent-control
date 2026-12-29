# Design: Fleet board (direction A, locked 2026-11-21)

- Canvas: https://claude.ai/artifact/1nynYwPjW5wM9xhvzG9WNK (artboard `Main`; B and C were rejected)
- Local copy: `design/main.dc.html`. It's a Claude Design component file: markup inside `<x-dc>`, styles in `<helmet>`, and mock logic in the `DCLogic` script at the bottom. Read it for layout, tokens and behaviour. Don't copy its runtime.

## Who it's for

One user who keeps Claude Code chats **short and throwaway**, writes decisions to `docs/decisions.md` and `CLAUDE.md`, and uses subagents heavily. The **project** is what lasts; a chat is cheap to start and to end. Every screen should make starting, ending and handing off a chat take one click.

## Screens covered

1. **Board** (default; redone 2026-12-27, locked mockup `design/chats-page.dc.html`): the headline ("N chats need an answer", 26/600) with project, name and **Start chat** on the same line, then the groups that have chats: **Needs an answer** (amber box), **Finished**, **Working**, **Not started**, and **Pick back up** (the resume list, two per row). A group is one bordered `--surface` box, radius 12, one `.crow` per chat: title and repo | what is happening | clock | buttons; under 680px of box width a row stacks. The **Projects** grid moved to its own rail tab on 2026-11-21 (see `docs/decisions.md`).
2. **Open chat** (v1, superseded 2026-11-22 by 4): a back button, End chat / Hand off, a header card with a context meter, the embedded terminal, and a side panel with the subagent timeline and "Where the project stands".
3. Chrome: a 72px icon rail (**Chats** and **Projects** tabs, the active one marked; a **Claude** item under them that opens `~/.claude` in the project view; handled like the other entries, a missing folder reads "Choose Claude folder"; Skills, Agents and Plugins open a Projects-style card grid (name and description) of `~/.claude/skills`, `agents`, `plugins`: a card opens that folder's project view with the item previewed, and **All files** opens it plainly. Agents opens on team cards (one per subfolder, `shared` agents listed in every team) and a team card lists its agents; GitHub opens on **All repos**, then one card per GitHub List (plus **Not in a list**) and a list card shows its repos, with **All lists** / Esc back; right-click any of the four for a small menu (the folder, Choose folder…, Use default), and an entry whose folder is missing reads "Choose <Name> folder"; **GitHub** is a tab like Projects: a `.proj`-style card grid of the user's repos with `local`/`private`/`fork`/`archived` pills and an amber **Clone** button, no sidebar; `specs/github.md`), and a 232px sidebar. On Chats it shows projects grouped under their roots (per-root collapse), and on Projects it shows only the roots, where the selected root filters the grid. **Add root** sits above the roots; each extra root has a hover × and a right-click in-app menu ("Remove root", disabled for the default). Clicking a project opens the project view. A round arrow on the sidebar's right edge (**Toggle sidebar**, `aria-expanded`) collapses it to the left; collapsed, the arrow flips and sits on the rail's edge. The sidebar and arrow are hidden in the project/chat view.
4. **Project / chat view (v2)**: three panes (`.ws`: 240px Files tree / 1fr centre / 280px Sessions; one column under 900px). Left is the read-only file tree (HQ expands folders in place like any project since 2026-12-28), with Files and Source control as independent sections that both start collapsed and stack with Source control always directly under Files, never pinned to the bottom (the tree takes its natural height and scrolls if taller than the pane, leaving the Source control header visible); both open gives Files a fixed `--files-h` (280px) and Source control the rest; Files closed with Source control open puts Source control directly under the Files header; each scrolls on its own. The centre is the project (its `README.md` rendered GitHub-style (`.md` styles mirror github-markdown-css dark), else `CLAUDE.md`, else "No README.md or CLAUDE.md in this project."; since 2026-11-25) or the chat (Back, End chat, header card, terminal). A file preview (rendered markdown or `<pre>` text, with a Close preview button) replaces the centre, and the terminal stays mounted behind it. Right is split in two halves (since 2026-12-16): the Sessions list ("Open <title>") with the New chat box ("New chat in <repo>", optional chat name), and below it the open chat's **Subagents** (rows ⏵/✓/■, type, duration, task; a row opens its status or report in the centre like a file preview) with the **New subagent** box (agent select, task, "New subagent in <chat>"); **Run this repo** sits in the centre top row, left of End chat ("Where the project stands" was removed 2026-11-25). Since 2026-11-25: folder carets are a `>` rotated when open; a **Source control** panel (Changes, message + Commit/Push/Publish Branch, Graph) sits under the Files tree (both headers collapse; a collapsed Files keeps its open folders and gives the panel the height) and tree names take git colours; the centre has a **Project / Chats / Terminal / Browser** tab strip (all bodies stay mounted; since 2026-12-09 the Browser body is a slot that the Browser on screen, kept alive in an App-level `.blayer`, is laid over, while the others are parked invisible underneath; since 2026-12-26 each chat has its own, named at the right of the tab strip, and the toolbar has **Point** with a one-line note bar under it (`docs/api.md` §9); Chats shows only while the project has a chat, opening a chat selects it, leaving it falls back to Project); the preview syntax-colours `pre.code`, shows images, and offers **Open in browser** for `.html` (`docs/api.md` §8).
   Sticky scroll (VS Code style): the Files and Source control headers pin to the top of their own scroll area, and open folder rows pin under the Files header stacked by depth (`top: calc(var(--hdr-h) + depth * var(--row-h))`, 22px each, opaque `--sidebar` background); the tree is nested so a folder row is released when its subtree has scrolled past.
   Files tree (2026-12-28, `specs/file-explorer.md`): laid out like VS Code's Explorer in the app's own colours. Rows are 22px, 13px Geist; 8px a level after an 8px base; a folder has a 16px chevron (down when open) and no icon, a file a 16px Seti icon (`src/renderer/seti/`, MIT), each followed by 6px so names line up. The selected row is filled (`#24262D`, `#30333C` while the tree has the keyboard; git colours stay) and the focused row has a 1px amber outline. Indent guides are 1px `--border` lines at 16 + 8k px, shown while the mouse is over the tree; the focused row's folder keeps its guide lit (`#5A5E6B`). A changed file shows its git letter at the right, a folder with changes a dot. **Refresh files** and **Collapse folders** are 24px icon buttons in the Files header, shown while the mouse or keyboard is in the section. The section headers use the same chevron. File operations (2026-12-29): **New file** and **New folder** join the header buttons; the name box replaces a row's name (20px, `--term` fill, 1px amber outline) while every other row dims to 30%, with its message in a box under it (amber for a warning, `--git-del` for an error); cut rows show at 50%; a drop target and its rows take `#2A2D36`; the right-click menu is a `.ctxmenu` with groups split by rules and key hints at the right; delete and move ask in the app's own question dialog.

## Chat card anatomy

This is the mockup's anatomy. Built so far: status, clock, title, repo, Open/End and Dismiss (exited chats), and since 2026-12-16 a running-subagent line (`⎇ type · m:ss +N`) plus the Sessions pane's **Subagents** half; subagent timeline bars and the context meter are "Later" (see `CLAUDE.md`). Allow/Deny shipped 2026-12-26, Hand off 2026-12-28 (in the open chat's top row, not on the card).

Status and a live clock (elapsed time, shown only while Working; v2), title, repo, the pending tool call for a permission ask, subagent timeline rows (name | bar over the last 5 min | duration; running bars have animated stripes), a context meter, and inline actions:
- permission ask: **Deny** / **Allow** (sends the answer to the chat's terminal)
- finished: **End** / **Review**
- working with context at 60% or more: **Hand off**

**Permission request (2026-12-26):** in the row: what it wants ("Wants to run"), the whole request in a `--term` box that never scrolls, and Allow then Deny as ghost buttons, level with the request's end (neither is the default; Deny sits where Open was). **Resume list:** last on the page, ghost buttons. **⌘K search:** a 560px modal at 12vh, `--surface` with a `#3A3D46` border, radius 14; results in groups, chats first with their lane's dot; the selected row is `#2C2F37` with amber text. No open or close animation.

**Top ten (2026-12-28):** existing parts only, no new colours. Questions sit in the amber row like a permission request, with radios or checkboxes and one ghost **Send**. The **Undo bar** (`.undobar`) floats at the bottom centre for 8 s, and `.flash` messages sit just above it. A copy's branch is a mono pill in the chat header beside ghost **Changes** and **Merge**. A button that is busy uses `aria-disabled`, not `disabled`, so it keeps the keyboard focus.

## Usage and Settings pages (picked 2026-12-28; canvas pages "Usage page", "Settings page")

- **Usage** (`design/usage.dc.html`, replaces Context): two plan-limit boxes (40/600 number, 8px bar; amber from 70, red from 85), then **Tokens by model**: total, a model dropdown, Today / 7 days / 30 days, a model table (400px) beside a stacked daily chart; then the open-chats table. Model colours reuse `--needs`, `--working`, `--done` and `#C9C7C1`.
- **Settings** (`design/settings.dc.html`): a 170px left column (Find a setting, section list, **Keyboard shortcuts ⌘/**) and grouped `--surface` boxes (New chats, Alerts, Look, Folders), one-line hints, 36×20 switches. The shortcuts list is a popup styled like ⌘K search, not a section.

## Logo

"Front of the stack" (picked 2026-12-27; canvas page "App logo"): `design/logo.svg`, `logo-small.svg` for 64px and under, `logo-tray.svg` for the one-colour menu bar icon. Built into `build/icon.icns` and `resources/trayTemplate*.png`.

## Signature interaction

**Card to terminal morph.** A View Transition: `document.startViewTransition(() => setState(...))`. The clicked card's `view-transition-name: card-<id>` matches the open chat's header card. It takes .38s with `cubic-bezier(.2,.8,.2,1)`, and is skipped under `prefers-reduced-motion: reduce`. After `transition.finished`, focus moves to the heading (`tabindex="-1"`); opening a live chat focuses its terminal instead (2026-12-26). With the React renderer, the update inside the callback must have committed before the callback resolves (use `flushSync`).
It recurs on **Back** (morphs back to the card), **Open <repo>** from a project card (`proj-<rootId>-<name>` morphs into the project view header), and **Hand off**.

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
| finished (green) | `#73C991` (`--done`, same as git-add) | Finished lane dot and card label |
| working (teal) | `#5CC8B8`, stripe `#3FA394` | working, running subagents |
| terminal bg | `#101114` | terminal panel |
| menu border | `#3A3D46` | root context menu (`.ctxmenu`) |
| git-mod / add / del | `#E2C08D` / `#73C991` / `#E57373` | tree names, Changes letters, git errors |
| preview syntax | VS Code Dark+ (`styles.css` `.hljs-*`: keyword `#569CD6`, string `#CE9178`, function `#DCDCAA`, type `#4EC9B0`, variable `#9CDCFE`, number `#B5CEA8`, comment `#6A9955`) | `pre.code` in the preview |

- Type: **Geist** (UI) and **Geist Mono** (data: repo names, clocks, the context meter, timelines). Bundle the fonts locally in the app rather than loading them from Google Fonts.
- Sizes: board headline 26/600, other page headings 34/600, card title 17/600, body 13–15, data 11–12 mono.
- Radii: cards 12, buttons and inputs 8–10, pills 5. Spacing: main padding 28/40, card padding 16/18, grid gap 12, sections 26.
- Card grid: `minmax(260px, 1fr)` for projects.

## What the mockup fakes, and what the real build must do

- **The terminal is drawn by hand.** The real build is xterm.js attached to a node-pty running the real `claude` CLI in the repo folder, so it looks exactly like Claude Code because it is Claude Code. Use a dark xterm theme matching `#101114`.
- **Statuses, clocks and subagents are hard-coded.** They need Claude Code hooks (e.g. Notification, Stop, SubagentStop, PreToolUse for Task) reporting to the app over a local socket. Until those exist, a chat can only show as "open".
- **The context % is invented.** The real source is still to be confirmed (the status line JSON or the transcript in `~/.claude/projects/`). Show nothing rather than a guess.
- **Allow/Deny** must write the matching keystroke to that chat's pty and must never auto-approve.
- **"Where the project stands"** (removed 2026-11-25) read the repo's `CLAUDE.md` `## Current run` Next line and the tail of `docs/decisions.md`. When neither exists, show nothing.
- **Hand off** = kill the pty, then start a new chat in the same repo with the first prompt "Pick up from CLAUDE.md, Current run" (first prompt removed 2026-11-22; Hand off would need a prompt path again).
- **The esc / ⏎ hints** need real keyboard handling in the app.
