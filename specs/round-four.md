# Round four: eleven features (2026-12-28)

Picked from `docs/ideas.md`. Mode B. Each section is what the user sees, the contract it adds (`docs/api.md` §11, `src/shared/types.ts`), and acceptance criteria (AC). Rules that hold for all of them: the renderer sends ids, never paths; main builds every text that is typed into a chat; nothing here writes to a repo except where §11 says so.

## Build order
The main session locks the contract first (types, preload stubs, `docs/api.md` §11). Then builders in separate worktrees, two at a time (the Mac has 8 GB), integrated one at a time by the main session:
- Wave 1: **A** board and status: 1, 3, 4, 9 · **B** copies: 2, 6, 11
- Wave 2, on top of wave 1: **C** git and run: 7, 8 · **D** chat lifecycle: 5, 10

Builders run `npm run typecheck` and `npm test` only. The main session runs `npm run test:e2e` once per wave after integrating. Gate: `qa-agent` and `security-auditor` (symlinks to secrets files, typed text, a new way to stop a process, shown tool input).

## 1. Asked a question
- When a turn ends (`Stop`) with no background work left and the last non-empty line of Claude's full last message ends in `?` (after stripping markdown and trailing spaces, `)`, `*`, `_`, quotes), the chat goes to **Needs an answer** with the label **Asked a question**, and the notification says it needs an answer. Otherwise Finished, as now.
- The check uses the whole `last_assistant_message`, not the 300 characters kept in `lastMessage`.
- Contract: `NeedsReason` gains `'asked'`. `laneOf` puts it in `answer`; `statusLabel` returns `Asked a question`. The card shows `lastMessage` as its text. For a message over 300 characters `lastMessage` is then its end (the question), after `…`.
- AC: a message ending "Want me to commit this?" → Needs an answer, "Asked a question"; one ending in a statement → Finished; a `?` only in the middle → Finished; background work still running → Working until it ends, then the same rule; the next prompt clears it.

## 2. Everything follows the copy
- In a chat that runs in its own copy, **Run this repo**, the **Terminal** tab (open, new, split, list), **Source control** (status, commit, diff, All changes) and terminal file links act on the copy's folder. A pill beside them says `In copy <branch>`; in the plain project view they act on the repo as now.
- A copy's shells are listed apart from the repo's and from other copies'. They are killed when the copy is removed.
- **Push** is not offered in a copy (Merge is the way out). Commit in a copy uses the same rules as in the repo (never hidden files).
- Contract: `gitStatus`, `gitCommit`, `gitDiff`, `gitDiffAll`, `openTerminal`, `newTerminal`, `listTerminals`, `resolveTerminalLink`, `listDir`, `readFile` take an optional last argument `copy?: string` (a `Copy.id`). Main resolves it with `copies.enter`-style checks (recorded, same root and repo, folder there and not a symlink elsewhere); an unknown id gives the call's usual `invalid` / `INVALID_ARGUMENT` result. `gitPush` takes no copy.
- AC: a file changed only in the copy shows under Changes in the copy's chat and not in the project view; Commit there commits on the copy's branch; a new terminal's `pwd` is the copy's folder; Run this repo types into a copy shell; an unknown copy id is refused; the file tree in the copy's chat lists the copy's files.

## 3. Run stage on the card
- A project whose `CLAUDE.md` has `## Current run` shows its **Step** (text after `**Step:**`, markers stripped, max 80 chars) on the project card and in the project view's header, and its **Waiting on user** text when that isn't "nothing". The project's chat rows on the board show the step too when the project has exactly one open chat.
- In the project view, with a run and no open chat: **Resume run** starts a chat there with the prompt `/feature resume` (the same way HQ's Run checkup starts `/checkup`).
- Contract: `ProjectDocs` gains `run: { step: string; waiting: string | null } | null` (it keeps `next`). Read-only, same file read as `next`.
- Left out: a `report_stage` MCP tool for Small and Medium runs (they write no Current run).
- AC: Step and Waiting parsed with and without bold markers; "nothing" → `waiting: null`; no section → `run: null`; Resume run only with a run and no chat; the row shows the step only with one chat.

## 4. Show the edit on the Allow card
- A permission request for `Edit`, `MultiEdit`, `Write` or `NotebookEdit` shows the path and, under it, the change as removed and added lines (Write: added lines only), in the diff colours.
- At most 30 lines and 1,500 characters are shown. A longer change shows the start and "N more lines · open the chat to see it all"; Allow stays, as it is offered today with no content at all.
- An edit with `replace_all` says "Replaces every occurrence in the file" under the path.
- All text goes through `visible()` (control and bidi characters written out). Unknown or wrongly typed fields → path only, as today.
- Contract: `PermissionAsk` gains `edit?: { lines: GitDiffLine[]; more: number }` (`kind` `'-'` or `'+'` only; `more` = lines not shown).
- AC: Edit shows − then + lines; MultiEdit shows each edit in order; Write shows + lines; a 100-line edit shows 30 and "70 more lines"; a bidi character is written out; junk input falls back to the path.

## 5. Pause a chat
- **Pause** beside End on a chat that is Finished or Asked a question (not Working, not with an open permission request, not while handing off). A Not started chat has no conversation to resume, so it can't be paused; End loses nothing there. It stops the chat's process and moves it to the board's resume list, marked **Paused**, first in that list; one click resumes it with `claude --resume`, in its copy if it had one. No Undo bar. A paused chat's copy is kept. **Dismiss all** leaves paused chats in the list.
- A chat that has been Finished for over an hour shows `idle 3 h · 340 MB` on its row (memory of its process tree, sampled once a minute for such chats only, with `/bin/ps`).
- Contract: `pauseChat(chatId): Promise<boolean>` (false = not allowed now). `ResumableChat` gains `paused?: true`. `Chat` gains `memMb?: number` (only while Finished for over an hour).
- AC: Pause ends the pty and lists the chat as Paused; resume brings it back with the same session and copy; Pause refused while Working or asking; paused chats survive an app restart; `memMb` absent on a Working chat.

## 6. Fix the conflict
- A Merge that conflicts is still aborted, and now names the clashing files (up to 5, then "and N more"). When a chat is open in that copy and can take text: **Ask Claude to fix it** types and submits, in that chat: `Merge <repo branch> into this branch and resolve the conflicts in these files (names only): <files, each in quotes>. Do not push.` Then Merge can be pressed again.
- Contract: `MergeResult`'s conflict case gains `files: string[]`. `fixConflict(id: string): Promise<boolean>` (copy id; main rebuilds the file list itself and builds the text; false = no chat there or it can't take text). File names go through `visible()` and are capped at 200 chars each.
- AC: conflict result lists the files and leaves the repo as it was; the button only with an open chat that can take text; the typed text names the repo's branch and files; refused while `noTyping`.

## 7. All changes in one view
- **All changes** at the top of Changes opens one scrollable diff of everything uncommitted (staged, unstaged and untracked text files, hidden files left out as elsewhere), a file header before each file, in the centre like a copy's Changes.
- Contract: `gitDiffAll(root, repo, copy?): Promise<GitDiff>` (file headers are `'@'` lines; same 256 KB cap).
- AC: two changed files and one untracked file all appear with headers; nothing changed → `none`; a hidden file is absent; works in a copy.

## 8. Dev server status
- After **Run this repo**, the button shows a dot: green while that command is still running in its shell, none once it has ended. While running, the button's menu offers **Stop** (Ctrl+C to that shell) and **Restart** (Ctrl+C, wait for the prompt, type the command again), and **Open <address>** when the shell printed a `http://localhost:<port>` or `http://127.0.0.1:<port>` address, which opens it in the Browser tab.
- The dot is for that command only: once it ends, another command typed into the shell shows none. Run this repo and Set up never type into a shell that is running something; they take the first idle shell, else a new one.
- Running is known from shell integration (the command's start and end marks) of the shell the command was typed into; a shell without integration shows no dot.
- Contract: `runState(root, repo, copy?): Promise<RunState>`, `onRunChanged(cb)`, `runStop(root, repo, copy?)`, `runRestart(root, repo, copy?)`; `RunState = { running: boolean; url: string | null }`. `runStart(root, repo, command, copy?)` replaces the renderer typing the command, so main knows which shell ran it; the command is still the one `runCommand` found, max 500 chars, no newline.
- AC: dot on while a long command runs and off when it ends; Stop ends it; Restart runs it again; a printed localhost address is offered and opens in the Browser tab; an address on another host is never offered.

## 9. Needs an answer count on the Chats button
- The left rail's **Chats** item shows the number of chats in Needs an answer (hidden at 0), on every page. Its accessible name becomes "Chats, 2 need an answer".
- No contract change.
- AC: count matches the board's first group; 0 shows nothing; visible from a project view.

## 10. Context meter
- A thin bar and `63%` in the chat header and on the chat's board row, amber from 70%, red from 85%, with the tooltip "Context 63% full. Hand off before it fills."
- Read at `Stop` from the transcript the app already reads for the title: the last assistant entry's `message.usage` (`input_tokens + cache_read_input_tokens + cache_creation_input_tokens`), over the context window size (the hook's `context_window.context_window_size`, given from Claude Code 2.1.345; else 1,000,000 when the model id ends in `[1m]`, else 200,000). The user's status line is not touched. Absent until the first `Stop`, and whenever either number can't be read.
- The builder first checks both fields against a real transcript and the hooks docs; if usage can't be read this way, report back, don't wrap the status line.
- Contract: `Chat` gains `context?: number` (0–100, whole number).
- AC: computed from a fixture transcript; absent with no usage; capped at 100; the bar's colour steps at 70 and 85.

## 11. Set up a copy
Decided 2026-12-28: links, not copies of the files.
- When a copy is made, the app links the repo's secrets files into it: every file git ignores in the repo whose name is `.env` or starts with `.env.`, outside `node_modules` and `.claude`, at most 50. Each becomes a symlink at the same relative path in the copy, pointing at the repo's file. A path that already exists in the copy is left alone; a target that isn't a regular file inside the repo is skipped.
- The Own copy tooltip says: "Secrets files (.env) are shared with the repo: an edit in the copy changes the repo's."
- The links are recorded in the copy's record. They don't count as the copy's own changes or ignored files; Merge, Discard and the automatic clean-up remove them first, and only if each is still a symlink to the recorded target.
- The button's tooltip shows the command (`Copy.install`).
- **Set up** in a copy chat's header types the repo's install command into the copy's Terminal (the `CLAUDE.md` `Install:` line, else `npm install` when there is a `package.json`), like Run this repo. Shown until it has been pressed once for that copy.
- Contract: `CopyRecord` gains `links: string[]` (repo-relative; old records read as `[]`). `Copy` gains `links: number`. This is a new exception to "the app never writes to a repo's files": symlinks inside its own recorded copies only (CLAUDE.md Conventions, `docs/decisions.md`).
- AC: an ignored `.env` and `apps/web/.env.local` are linked; a tracked `.env.example` is not; an existing file in the copy is not replaced; a symlinked or outside target is skipped; a copy with only links is still removed on End chat; Discard doesn't count the links; a link the chat replaced with a real file is left and counted as the copy's own.

## Out of scope
A Stop button (rejected 2026-12-28), the phone idea (set aside), copying `node_modules`, a port per copy, continuing a kept copy in a new chat, `report_stage`.
