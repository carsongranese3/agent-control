# Top ten (2026-12-28)

Ten ideas picked from `docs/ideas.md`. Status: **approved 2026-12-28**. Look: match the app (`docs/design.md` tokens, ghost buttons, rows in bordered boxes). No new dependency.

Rules for all ten: the renderer sends ids and repo-relative paths, never absolute ones; every IPC argument is validated in main; text that comes from Claude is shown as plain text with control characters made visible; nothing types into a chat while `noTyping` is set; tests use the isolated run only.

## 1. Next chat that needs you
- **⌘J** anywhere in the app, terminal and Browser-tab pages included, opens the longest-waiting chat: Needs an answer first, then Finished, oldest `statusSince` first, across all projects. The chat on screen is skipped; if it is itself waiting, ⌘J goes to the one after it and wraps round, so repeated presses reach every waiting chat.
- Goes through `guard` (unsaved edits). Nothing waiting: a short "Nothing else needs you" status, no navigation.
- End chat keeps its own rule (same project only, decision 2026-12-27).
- AC: order; skips the current chat; works with terminal focus and sends nothing to it; unsaved edits ask first.

## 2. See the diff
- A row under Changes opens its diff in the centre (Esc closes, like a file preview), with **Open file** beside Close. Deleted files become clickable.
- `gitDiff(root, repo, path, staged)`: main accepts only a path that `git status` lists now, never a hidden one. Runs with `--no-ext-diff --no-textconv --no-color`; an untracked file shows as all added.
- Unified view, old and new line numbers, `+`/`-` signs as well as colour. Over 256 KB is cut, with a note; binary says so.
- AC: modified, staged, untracked, deleted, renamed, binary, too long; refreshes with the panel.

## 3. Answer Claude's questions on the card
- Documented: a `PermissionRequest` hook may reply `allow` with `updatedInput` = the original `questions` plus `answers` (question text -> option label; several labels joined with commas). `asks.ts` today forbids `updatedInput`; this lifts that for `AskUserQuestion` only. Main builds the reply from the held questions and the chosen option indexes; the renderer never sends answer text. `ask.sh`, which prints only two exact strings, needs a check just as strict for this third kind.
- **Not documented:** whether the terminal's own question stays usable while the hook waits. First step of the build: try it with the real `claude` in a throwaway folder. If the terminal's question is blocked, this idea stops there and comes back to the user.
- No free-text "Other" on the card: that is typed in the terminal.
- Main agent only, like Allow / Deny. Shows every question with its options as buttons; the same 500 ms still-buttons guard. Anything the card can't show in full is answered in the terminal.

## 4. Send to chat
- Select text in a file preview, the diff, a subagent report or a project terminal: a **Send to chat** button appears by the selection.
- Goes to the open chat, else the chat last opened in that project; with none, no button. Typed as a bracketed paste (file and line range first when known, then the text), **no Enter**; the chat comes on screen so a question can be added.
- Max 20,000 chars; control characters stripped, so the paste can't be closed early. Disabled while `noTyping`.
- AC: each source; line range right; an embedded paste terminator can't escape; nothing is submitted.

## 5. Undo End chat
- End chat still ends at once. A bar says "Chat ended · **Undo**" for 8 s (paused on hover or focus). Undo, or ⌘Z outside a text field, resumes the session (`--resume`) under its old name and opens it.
- Main keeps the ended chat's record in memory for 60 s, waits for the old process to be gone (two processes on one session can lose messages), then resumes with the same flags as a new chat (they aren't restored). No bar for a chat with no conversation, a crashed chat, or a clean self-exit.
- The bar says a turn that was running was stopped; Undo brings back the conversation, not the running work.
- AC: undo from the board and from the chat view; two ends in a row (the newest is offered); undo once only.

## 6. Uncommitted and unpushed on project cards
- Project cards show `3 changed · 2 to push`; nothing when clean; no mark if git fails.
- `gitCounts()`: every listed project, at most 4 `git` processes at once, 10 s limit each, on opening the Projects tab and on window focus while it shows. Never fetches.

## 7. Stuck chat alert
- Still **Working**, but flagged in amber on its row, with one notification per episode:
  - **Quiet**: 10 minutes with no hook from the main agent or a subagent, while a turn runs. Not while Claude waits on listed background work, or a Bash command is under 10 minutes old. (Terminal output is no signal: the spinner always draws.)
  - **Repeating**: the same Bash command failed 3 times in a row.
- Clears on the next hook, or when another command runs or that one succeeds.

## 8. Suggested chats
- MCP tool `suggest_chat {title, prompt, reason}` plus a line in the system prompt: use it for work outside the current task. Allowed without a prompt, because it only adds a card.
- Cards sit on the Chats board under **Suggested** and in that project's Sessions pane: title, reason, the whole prompt, **Start chat**, **Dismiss**. Nothing starts without a click. Same project only.
- In memory; outlive the chat that made them; max 5 per chat and 30 in all; prompt max 4,000 chars.
- `startChat` prompts gain newlines and the 4,000 limit; a leading `-` stays refused.

## 9. Worktrees
- **Own copy** checkbox by New chat (Sessions pane and quick start), off by default, only for git repos with a commit. The chat runs in its own worktree on its own branch, from the current commit; uncommitted changes and ignored files (`node_modules`, `.env`) don't come along (said in its tooltip).
- The chat header shows the branch with **Changes** (the copy's diff), **Merge** and **Discard**.
  - **Merge**: uncommitted work in the copy needs a commit message first; then `git merge` into the repo's current branch. A conflict is aborted, leaving the repo as it was, and says so. Never pushes.
  - **Discard**: asks first, naming what would be lost, then removes the worktree and its branch.
- End chat removes a copy with no changes and no commits; any other is kept and listed under Sessions with Merge / Discard. Undo and Resume work in the copy.
- Main only touches worktrees it recorded in `<userData>/worktrees.json`, by id.
- The app runs `git worktree add` itself, in `<repo>/.claude/worktrees/<name>`, and adds that folder to the repo's local `.git/info/exclude`. Not `claude --worktree`: it starts from the remote's default branch, so it would miss unpushed commits, and what it does when the app ends the chat is undocumented.
- AC: two chats in one repo don't see each other's edits; merge clean, dirty and conflicting; discard only after the question; restart keeps the list.

## 10. Hand off
- **Hand off** beside End chat. It asks the chat to write a short summary and pass it to the MCP tool `hand_off {title, summary}`; main starts a new chat in the same project (and the same copy, if it has one) with the summary as its first prompt, opens it, and ends the old one with the Undo bar.
- `hand_off` is refused unless the button was pressed for that chat in the last 10 minutes and the turn it started is still going. Disabled while `noTyping`, or Working. Summary max 8,000 chars.
- If the new chat can't start, the old one stays open.

## Build order
Shared contract first (`docs/api.md`, `src/shared/types.ts`, preload), locked by the main session. Then builders in separate worktrees, each with its own tests, integrated one at a time by the main session:
- **A** git: 2, 6 · **B** board status: 3, 7 · **C** renderer: 1, 4 · **D** chat lifecycle: 5, 8
- then, on top of D: **E** 9, 10

Gate: `qa-agent` and `security-auditor` (typed input, hook answers, model-written prompts, git writes, deletion).

## Out of scope
Commenting on diff lines, a context meter, copying `node_modules` or `.env` into a copy, suggestions for other projects, Allow / Deny for subagents.
