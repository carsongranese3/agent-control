# Round five: 22 additions in six groups (2026-12-31)

Picked from a ten-agent review of the app and from `docs/ideas.md`. Mode B. Each section is what the user sees, the contract it adds (`docs/api.md` §13, `src/shared/types.ts`), and acceptance criteria (AC). Rules that hold for all of them: the renderer sends ids, never paths; main builds every text typed into a chat; every path is confined as in `docs/api.md` §5; hidden names (§5's list) are never shown, opened or written.

## Build order
The main session locks the contract first (types, preload, `docs/api.md` §13). Then one builder per group, each in its own worktree, two at a time (the Mac has 8 GB), integrated by the main session:
- Wave 1: **A** git and copies · **C** hooks and chat view
- Wave 2: **B** usage and memory · **D** files and search
- Wave 3: **E** browser and chat tools · **F** board flow

Builders never edit `src/shared/types.ts`, `src/preload/index.ts` or `docs/api.md` §13's signatures (a needed change is reported, not made), never commit, and run `npm run typecheck` and `npm test` only. The main session runs `npm run test:e2e` once per wave. Gate: `qa-agent` and `security-auditor` (two new repo writes, a file opened in another app, new chat tools, text started in a chat).

## A. Git and copies

### A1. Say which files block a Merge
- Before merging a copy, main checks the repo's own uncommitted tracked files against the files the merge would change. Any overlap: nothing is merged and the result is `{ ok: false, reason: 'repo_dirty', message, files }`, `files` = those repo paths (max 50).
- The Merge dialog then says "Merge would overwrite uncommitted changes in <repo>:", lists the files, and offers **Commit them first**, which closes the dialog and opens the project view (not the copy) with Source control showing.
- AC: a repo file changed and uncommitted that the copy also changed → `repo_dirty` naming it, the repo and the copy untouched; a repo change to a file the copy did not touch → the merge goes ahead as today; an untracked repo file in the way keeps today's message.

### A2. Behind count and Pull
- Source control shows **Pull** beside Push when the branch has an upstream, labelled `Pull ↓N` when `behind` > 0. It fetches, then fast-forwards (`git merge --ff-only --no-overwrite-ignore`, so a pulled commit can't replace a file the repo ignores) in the repo (never in a copy, where it isn't offered). A pull that can't fast-forward fails with git's last line as the message; nothing is merged.
- Project cards show `↓N` beside changed / to push. `behind` is as of the last fetch: the app still never fetches on its own.
- Contract: `gitPull(root, repo): Promise<GitResult>` (`git:pull`); `GitCount` gains `behind`.
- AC: behind 2 → `Pull ↓2`, after Pull the count is 0 and the Graph shows the new commits; diverged → an error and no merge commit; no upstream → no Pull; a copy → no Pull.

### A3. Discard one file's changes
- A Changes row gets **Discard changes** (a hover button and the row's right-click), after a confirm through the app's question dialog (`ask`) that names the file. A file HEAD has: back to its committed state, staged or not (`git restore --staged --worktree`). A file HEAD doesn't have (untracked, newly added, a rename's new name): moved to the macOS Trash (and unstaged), never deleted; a rename's old name then comes back.
- Refused: a path `gitStatus` does not list now, a hidden name, a path through a link, a folder or file standing in the file's place, a rename whose old name was taken since.
- Contract: `gitDiscard(root, repo, path, copy?): Promise<GitResult>` (`git:discard`).
- AC: a modified file → its diff is gone and the row leaves Changes; a staged modification → gone too; an untracked file → in the Trash, not deleted; a path not in the list → refused, nothing run; Cancel → nothing changes.

### A4. Open a commit from the Graph
- A Graph row is a button: it opens that commit's diff in the centre (the same view as All changes, a `@` file header before each file, hidden files left out), titled with the subject and short hash. The row's right-click has **Copy hash**.
- Contract: `gitShow(root, repo, hash, copy?): Promise<GitDiff>` (`git:show`); `hash` must be 7 to 40 hex characters and a commit `gitStatus` lists now.
- AC: a commit that changed two files → both under their headers; a hash not in the list, or not hex → `invalid`; Esc closes it like any diff.

## B. Usage and memory

### B1. Plan-limit warning
- A macOS notification when the 5-hour or the weekly limit reaches 80%, and again at 95%: "5-hour limit at 80% · resets in 1 h 48 min". Once per mark per window: a window's marks reset when its `resetsAt` changes. Nothing at launch for a value already past a mark that was notified before (kept in `usage.json`).
- Settings, Alerts: **Tell me when a plan limit is nearly used**, on by default.
- Contract: `Settings.limitNotice` (off = `roots.json` `noLimitNotice`).
- AC: 79 → 81 notifies once; 81 → 85 doesn't; 85 → 96 notifies again; a new window at 10% then 82% notifies; the switch off silences it; the sound follows **Notification sound**.

### B2. Memory line on the board
- The Chats board shows one line when any chat reports memory: "6 chats · 7.4 GB" (chats with a sample; the sum of `Chat.mem`). While macOS reports memory pressure it turns amber and reads "macOS is short of memory · 6 chats hold 7.4 GB", never by colour alone.
- Contract: `AppState.lowMemory` (true while pressure is reported; `app:stateChanged` when it flips).
- AC: two chats at 1 GB → "2 chats · 2.0 GB"; pressure on → the amber text; pressure off → back.

### B3. Pause idle chats
- While `lowMemory`, the memory line has **Pause idle chats**: it pauses every chat `canPause` allows whose status began 10 minutes ago or more, except the chat on screen. They go to the resume list as Paused, as Pause does. The button shows the count ("Pause 3 idle chats") and isn't shown at 0.
- Contract: `pauseIdle(): Promise<number>` (`chats:pauseIdle`), resolves to how many were paused.
- AC: three Finished chats, two older than 10 min → 2 paused, one stays; a Working chat is never paused; the viewed chat is never paused; no pressure → no button.

### B4. Tray menu
- The tray's right-click menu becomes: the chats that need an answer (title and project, at most 9, a click shows the window on that chat), a separator, read-only lines "5-hour limit 62% · resets in 1 h 48 min", "Weekly limit 41% · resets Sat" and "Chats hold 7.4 GB" (each only when known), a separator, then Show and Quit as now. No switches (that was the 2026-12-16 decision).
- Under test `T.trayMenu` holds the labels, as `T.trayTitle` holds the title.
- AC: two waiting chats → two rows above the lines; a click opens that chat; no limits known → no limit lines.

## C. Hooks and chat view

### C1. Live context meter
- `Chat.context` is also set from the status line report during a turn (`data.context_window.used_percentage`, a number 0 to 100, rounded; anything else ignored). The `Stop` transcript read stays as it is; whichever came last shows.
- AC: a status line report with 42.6 → the meter reads 43% before the turn ends; null or a string → no change.

### C2. Compacting label
- While Claude Code compacts a chat's context, the chat (Working) is labelled **Compacting** on its row and header. From `PreCompact` until `PostCompact`, the next `SessionStart`, `Stop`, a prompt, or the chat's end, whichever comes first. A compacting chat is not marked stuck for being quiet.
- The hook names are registered only if the installed `claude` knows them (the `Interrupt` rule); check the current hooks docs first.
- Contract: `Chat.compacting`; `statusLabel` returns `Compacting`.
- AC: PreCompact → "Compacting"; PostCompact → back to "Working"; an older `claude` → the events are not registered and nothing breaks.

### C3. What a subagent is doing
- A running subagent's row shows its latest tool call when it isn't in a Bash command: `Read src/x.ts`, `Edit src/y.tsx`, `Grep "foo"`, `WebFetch example.com`, else the tool's name. A Bash command still wins. Paths are shown repo-relative when inside the chat's folder.
- Contract: `ChatSubagent.doing` (text max 120 chars, control and bidi characters made visible).
- AC: a subagent's Read hook → "Read <path>"; then a Bash command → the command; the subagent ends → no `doing`.

### C4. Files this chat edited
- The chat view has a collapsible **Files edited** list under Commands: the files this chat's `Edit`, `MultiEdit`, `Write` and `NotebookEdit` calls changed, newest first, each with how many edits and, for a subagent's, its type. A click opens the file's diff when Source control lists it, else its preview.
- Only files inside the chat's folder (its copy's, when it has one); never a hidden name; at most 200, memory only.
- Contract: `ChatFile`; `chatFiles(chatId)` (`chats:files`); `onChatFilesChanged` (`chats:filesChanged`).
- AC: two edits to one file → one row, count 2, on top; a file outside the folder or named `.env` → not listed; a failed edit (PostToolUseFailure) → not counted; unknown chat → `[]`.

## D. Files and search

### D1. Go to file (⌘P)
- In a project or chat view, ⌘P opens the search dialog in file mode: type part of a name or path, the ranked matches (at most 50 shown) open the file's preview. It lists the project on screen only (its copy, in a copy's chat). From the terminal too, like ⌘K. Elsewhere ⌘P does nothing.
- The list is git's: tracked files plus untracked ones that aren't ignored, minus hidden names, at most 20,000 paths. Not a git repo → an empty list and "No files to search here".
- Contract: `listFiles(root, repo, copy?): Promise<string[]>` (`files:listAll`). A row in `KEYS`.
- AC: typing `boa` finds `src/renderer/Board.tsx`; an ignored file (`node_modules/x`) and a hidden one (`.env`) never appear; Enter opens the preview; Esc closes.

### D2. Find in preview and line numbers
- A text file's preview (not a rendered markdown page, not edit mode) has a line-number gutter, not selectable and not copied with the text.
- ⌘F with the preview focused opens a find bar (the terminal's look): matches are marked, Enter / ⇧Enter move between them, the count reads "3 of 12", Esc closes it first. Rendered markdown is searched too.
- AC: ⌘F, type a word that occurs 3 times → "1 of 3", Enter → "2 of 3" scrolled into view; no match → "No results"; copying lines copies no numbers.

### D3. Open in default app
- A file the preview can't show (`binary`) offers **Open in default app**, and the tree's right-click has it for the same kinds. Only documents and media, by extension: pdf, doc, docx, xls, xlsx, ppt, pptx, pages, numbers, rtf, csv, mp3, m4a, wav, mp4, mov, heic, tiff, bmp, psd. Anything else (scripts, apps, archives) is refused in main, whatever the renderer sends. Keynote's `.key` is left off: the hidden rule refuses that name, as it is also what private keys are called.
- Contract: `openEntry(root, repo, relPath, copy?): Promise<boolean>` (`files:open`).
- AC: a `.pdf` → opened (under test `T.opened` records the path, nothing is launched); a `.command` or `.app` → false; a hidden name or a link out of the folder → false.

### D4. New chat from ⌘K
- ⌘K lists "New chat in <repo>" after "Open <repo>" for a matching project; Enter starts a chat there the way the Sessions pane's New chat does (Settings' Own copy default applies) and opens it. Not listed while `claudeFound` is false.
- AC: ⌘K, a repo's name, the New chat row, Enter → a new chat in that repo on screen.

## E. Browser and chat tools

### E1. Load failures
- A main-frame load that fails (not a cancelled one) shows, in place of the blank page, "Couldn't reach <host>" with the reason in plain words and **Retry**. A later good load removes it.
- `browser_open` then answers with an error: `Could not load <url>: <reason>` (connection refused, name not found, timed out, else the error text).
- AC: `browser_open` on a closed localhost port → the error text; the tab shows the message and Retry; starting the server and Retry shows the page.

### E2. `browser_network`
- Lists a tab's recent requests, oldest first: method, URL (max 300 chars; query values, the fragment and any user:password are replaced by `…`, since sign-in codes travel there), status or the failure text, resource type, and duration in ms. No headers, no bodies. The last 200 per tab, kept until the tab closes. `failedOnly: true` keeps failures and statuses 400 and up.
- Arguments: `tabId?`, `failedOnly?`.
- AC: a page that fetches a 404 → a row with 404; `failedOnly` → only that row; another chat's tab is never reachable (the token picks the Browser).

### E3. `browser_wait`, and hover
- `browser_wait` waits until `text` is on the page or `selector` matches (`gone: true`: until it no longer does), checking every 100 ms, `timeoutMs` default 5,000 and at most 20,000. Answers `found` or `timed out after N ms`. Exactly one of `text`, `selector`.
- `browser_click` takes `hover: true`: the pointer moves there and nothing is clicked.
- AC: text that appears after 300 ms → `found`; never → `timed out`; both or neither argument → an argument error; hover fires `mouseover` and no `click`.

### E4. `run_status`
- Tells the chat whether Run this repo's command is running in its project (its copy, when it has one) and the localhost address it printed: `{"running":true,"url":"http://localhost:5173"}`. No terminal output, so no ask. The chats' system prompt names it.
- AC: nothing run → `running: false`, `url: null`; after Run this repo prints an address → both set.

## F. Board flow

### F1. End all Finished
- The Finished group's header has **End all** when it holds two or more chats that are Finished (not Asked a question, not waiting on background work). It ends each; the Undo bar says "Ended 4 chats" and Undo (or ⌘Z) brings them all back.
- No new call: `endChat` per chat; every `onChatEnded` that arrives while the bar shows joins it, and Undo calls `undoEnd` for each.
- AC: three Finished chats and one Asked → End all ends three; Undo → three back; one Finished chat → no button.

### F2. Run a skill from its card
- A skill card (and a plugin's skill) has **Run in…**: a small list of projects with a filter box; picking one starts a chat there with the prompt `/<skill name>` and opens it. Only for a name made of letters, digits, `-`, `_` and `:`; not shown while `claudeFound` is false.
- No new call: `startChat(root, repo, undefined, '/<name>')`, as HQ's Run checkup does.
- AC: Run in… on `commit`, pick a repo → a chat there whose first prompt is `/commit`; Esc closes the list.

### F3. Seen mark on Finished chats
- A chat that finishes (or asks a question) while it isn't the chat on screen is `unseen` until it is opened. Its row shows a dot, named "not read yet" for screen readers.
- ⌘J visits the chats that need an answer, then the unseen Finished chats, oldest first, each in its turn (opening one reads it, and ⌘J carries on from where it stood); Finished chats already read are no longer visited.
- Contract: `Chat.unseen`.
- AC: a chat finishing in the background → the dot; opening it clears it; the chat on screen never gets one; ⌘J with nothing waiting opens the oldest unseen chat, then does nothing.

## Left out
Past chats, comments on diff lines, a pull request from a copy with CI checks, Update a copy from main (each needs its own spec); subagent timeline bars (rows already show durations); Inspect in the Browser tab (it may detach device emulation); a fetch the app starts on its own; pausing idle chats without a click (the user chose the button, 2026-12-31).
