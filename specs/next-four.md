# Next four: End chat → next chat, ⌘K search, Resume, Allow / Deny

2026-12-26. From `docs/ideas.md` "Do these first". Four builders, one per section, each in its own copy of the repo. Names below are the contract: match them exactly. Built and merged 2026-12-26; `docs/api.md` is the contract as built.

## A. End chat goes to the next chat (renderer only)
> Changed 2026-12-27: only the same project's chats are picked; with none left there, the Chats board. The "other projects" parts below no longer apply.

- After End chat (or Dismiss of the open, exited chat) from the chat view, open the next chat. Order: the same project (root + repo) first, then other projects. Within each: Needs you (permission, input, and exited), then Finished (`needsReason` `finished`), then Working; in each, the oldest `statusSince` first. `unknown` counts as Working.
- A Working (or `unknown`) chat in **another** project is never picked: go to the Chats board instead. Same if no chat is left.
- Pure function `nextChat(chats, ended)` in `src/renderer/util.ts`, unit-tested.
- The opened chat's `prev` is null (Back goes to the tab's page). Its terminal gets focus, as with any opened chat.
- Unsaved edits: the existing `guard` still asks first; Cancel ends nothing.
- Fix the known race (`docs/decisions.md`, 2026-11-24): the vanished-chat effect in `App.tsx` must not override where End chat sends you.
- Unchanged: ending a chat from a board card stays on the board; a chat that exits by itself goes to `view.prev`.

## B. ⌘K search (renderer first)
- ⌘K anywhere in the app, the terminal included, opens a centred modal search box; ⌘K or Esc closes it and focus returns where it was. Esc closes only the box. It doesn't open over another modal dialog. From inside a Browser page's `<webview>`, ⌘K may do nothing (note it as a limit).
- Searches: open chats (title, repo), projects in every root, the rail pages (Chats, Projects, HQ, Claude, Skills, Agents, Plugins, GitHub, Settings), skills / agents / plugins, and the Settings switches by name (opens Settings). Existing IPC only (`listEntryItems` etc.), loaded when the box opens.
- Files: only those of the project on screen, by name, and only if the existing IPC can do it without walking a whole repo from the renderer. Otherwise leave files out and say so. No new IPC without a clear need.
- Grouped results, chats first; case-insensitive, every typed word must match, name-prefix matches first; capped per group. Empty box: open chats, then projects. Pure ranking function, unit-tested.
- ↑/↓, Enter and mouse. Combobox/listbox roles, `aria-activedescendant`, visible focus, reduced motion respected. Opening a result goes through the existing openers, so `guard` protects unsaved edits.
- Look: match the app (`docs/design.md`, `~/.claude/taste.md`), existing tokens only, no new dependency.

## C. Resume chats after a restart
- `<userData>/open-chats.json` (0600, written atomically): one record per open chat that has a conversation to resume. Kept current while running, so a crash loses nothing. End chat, Dismiss and a self-exit with code 0 remove the record; quitting the app does not.
- The session id: start each chat with `--session-id <uuid>`, and follow `session_id` from its main-agent hooks (ignore events carrying `agent_id`), since `/clear` may change it. Only a UUID is accepted. A chat with no prompt yet has nothing to resume and is not recorded.
- At launch, records become a list; **nothing starts until the user clicks**. The Chats board shows "Open when the app last closed", each row with project, title and **Resume**, **Dismiss**; plus **Resume all** and **Dismiss all** when there are several. No records: nothing is shown.
- Contract:
  - `interface ResumableChat { id: string; root: string; repo: string; title: string; closedAt: number }`. `id` is an app-made UUID; the session id never reaches the renderer.
  - `listResumable(): Promise<ResumableChat[]>` (`chats:resumable`), `onResumableChanged(cb)` (`chats:resumableChanged`), `resumeChat(id): Promise<Result<Chat>>` (`chats:resume`), `dismissResumable(id): Promise<void>` (`chats:dismissResumable`).
- Resume runs `claude --resume <session id>` in the same validated repo path with the same `--settings`, `--mcp-config` and prompt args as a new chat (share `startChat`'s code). It keeps the title and whether it was automatic. The record goes only once the chat has started; two clicks start one chat. A gone root or repo: `REPO_GONE`, the row stays with its error and Dismiss.
- A malformed file is ignored, never fatal; every field is validated on read (it becomes argv and a path).
- Records not yet resumed or dismissed survive another quit.

## D. Allow / Deny on the board
- **Spike result (2026-12-26, `claude` 2.1.358): main-agent asks only.** While a `PermissionRequest` hook waits, the main agent's terminal prompt is shown and answerable, but a subagent's prompt stays hidden until the hook gives up. So an ask with `agent_id` is never held: it is released at once and the terminal asks, as before. A hook Deny fires no Post event, so main closes that prompt itself.
- **Spike first, against the real `claude`** in a throwaway folder: while a `PermissionRequest` hook is still running, (1) is the terminal's own prompt shown and answerable, (2) what happens to the hook if the user answers there first, (3) does the hook's allow / deny then work and close the prompt, (4) which tools and subagents fire it. The docs don't say. If the terminal prompt is NOT usable while the hook waits, STOP and report: don't build a design that blocks the terminal.
- Contract:
  - `Chat.asks?: PermissionAsk[]`, oldest first; `interface PermissionAsk { id: string; tool: string; detail: string; clipped: boolean }`. `id` is an app-made UUID.
  - `answerPermission(chatId, askId, allow: boolean): Promise<boolean>` (`chats:answerPermission`): false if that ask is no longer open.
- `detail` is what is really being asked: a Bash command in full, a file path for edits, else compact JSON of the input. Control and bidi characters are made visible. If it is over the cap, `clipped` is true and the card offers **no Allow**, only Deny and Open.
- The card shows tool, detail (monospace, wrapped, never scrolled: over 1,500 characters or 30 lines it is clipped), then **Allow** and **Deny**, for the oldest ask, with "+N more". The answer applies to exactly the request shown, once: never `updatedPermissions`, never "always", never `updatedInput`.
- Not offered for `AskUserQuestion` and `ExitPlanMode` (they need the terminal).
- Buttons ignore clicks for 500 ms after an ask appears or changes, so a click meant for the last one can't approve the next. Keyboard focus never lands on Allow by itself.
- Fail closed: app gone, socket error, timeout, malformed reply or chat ended means no decision is printed and the terminal's prompt decides. Nothing ever allows by default. Board only: not in the notification.
- Uses its own hook script and settings entry for `PermissionRequest` with a long timeout; the status hooks stay as they are. It must work with `applyPrompts` / `Chat.noTyping` (`docs/api.md` §3 "Safe to type"): an ask answered in the terminal, or whose turn ended, disappears from the card, and a denied one must not leave `noTyping` stuck on.
