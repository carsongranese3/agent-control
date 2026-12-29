# Usage page, Settings redo, shortcuts popup (2026-12-28)

Mockups: `design/usage.dc.html`, `design/settings.dc.html` (layout, sizes, colours; not their runtime). Contract types: `src/shared/types.ts` (`Usage`, `UsageLimit`, `Settings`), preload already wired. This file is the gate's checklist.

## 1. Usage data (main)

**Tokens.** `getUsage().days`: read `<claude dir>/stats-cache.json` (read-only, at most 2 MiB, any error = `days: []`). From `dailyModelTokens` (`[{ date: 'YYYY-MM-DD', tokensByModel: { <model id>: <number> } }]`) return exactly 30 calendar days, oldest first, ending at `lastComputedDate` (else the newest `date`), missing days as `{ date, tokens: {} }`. Keep only finite numbers ≥ 0 and model ids of at most 80 chars. `through` = that last date. Claude Code recomputes the file about once a day, so `through` is usually yesterday. Read on each `getUsage()` call (no watcher).

**Plan limits.** Claude Code gives them only to the status line (`rate_limits.five_hour|seven_day.used_percentage` 0–100, `.resets_at` Unix seconds; absent before a session's first reply and for API-key users), and a `--settings` `statusLine` replaces the user's. So:
- `hooks-settings.json` gets `statusLine`: the user's own object from `<claude dir>/settings.json` (read-only; `padding`, `refreshInterval` kept) with `command` replaced by `/bin/sh '<resources>/hook/statusline.sh'`; with no user status line, `{ "type": "command", "command": … }`.
- The user's own `statusLine.command` (when its `type` is `command` and it is a string of at most 4096 chars; read once at launch) is appended to that command as one single-quoted argument. Not an env var: a project's settings can set env for a chat.
- `resources/hook/statusline.sh`: reads stdin once; if the chat id and socket are there, sends line 1 = chat id, then `{"hook_event_name":"AgentControlStatusLine","data":<raw stdin>}` (`nc -U -w 1`, output discarded, failure ignored); then, if it was given a first argument, runs it with `/bin/sh -c` with the same stdin and passes its stdout and exit code through. With no user command it prints nothing. Sending must never delay or break the user's line: if anything about the send fails, their command still runs.
- Main: `AgentControlStatusLine` is accepted on the socket like `AgentControlOpenUrl` (never a status event). From `data.rate_limits` take each window whose `used_percentage` is a finite number 0–100 and `resets_at` a finite number > now and under 8 days ahead; anything else is ignored. A window in the message replaces the saved one. Saved in `<userData>/usage.json` (0600, atomic, only when a value changed) as `{ fiveHour?, sevenDay?, asOf }` and loaded at launch. `getUsage().limits` leaves out a window whose `resetsAt` has passed. `usage:changed` fires when a saved value changes.

## 2. Usage page (renderer; replaces Context)

- Tab id `usage` (was `context`), rail item **Usage** (bar-chart icon, same spot above Settings), ⌘K page entry **Usage**, Back label `Usage`. h1 `Usage`.
- **Limits:** two boxes, `5-hour limit` and `This week`: the percent (`role="meter"`, named by the box label), a bar (amber from 70, red from 85), `Resets in 1 h 48 min` under 24 h else `Resets Thursday 9:00`. A window main doesn't have reads `Not known yet`. When `asOf` is over a minute old, one muted line under the boxes: `Updated 12 min ago` (min / h / days).
- **Tokens by model:** total + period words, a **Model** select (`All models` + each model shown), period buttons (`aria-pressed`): `Today` (labelled `Last day` when `through` is not today), `7 days`, `30 days` (default). A table of models (swatch, name, share bar, tokens, percent of the period) beside a stacked daily bar chart (`role="img"` with a label saying what it shows; each bar's `title` = date and tokens). The four models with the most tokens over the 30 days get the colours `--needs`, `--working`, `--done`, `#C9C7C1`; the rest are summed as **Other** (`#5A5E6A`). Picking a model shows only its bars and total and dims the other rows. Names: `claude-opus-5-6` → `Opus 5.6` (drop `claude-`, a trailing `-YYYYMMDD` and `[1m]`; capitalise; last two number groups joined by a dot); anything else is shown as is. Tokens: `1.55B`, `352M`, `94.3M`, `812K`, `940`. No data: `No usage recorded yet.` in place of the table and chart. One muted line: `Counted through Dec 27.`
- **Open chats:** the existing table (chat, project, model, context meter), unchanged in behaviour, under an h2 `Open chats`.
- Refetch on `onUsageChanged` and on window focus. Motion (bar regroup) off under reduced motion.

## 3. Settings (layout B) and new settings

`Settings` in `roots.json`; only a non-default value is written. `getSettings()`, `setSetting(key, value)` (unknown key or wrong value: ignored; resolves to what is saved), `onSettingsChanged`.

| Key | Label (group) | Default | Saved as | What it does |
|---|---|---|---|---|
| `ownCopy` | Start in its own copy (New chats) | off | `"ownCopy": true` | The New chat forms (Chats board, Sessions pane) start with **Own copy** ticked where the project allows a copy. The tick can still be changed per chat. |
| `finishNotice` | Tell me when a chat finishes (Alerts) | on | `"noFinishNotice": true` | Off: no macOS notification for Finished. |
| `answerNotice` | Tell me when a chat needs an answer (Alerts) | on | `"noAnswerNotice": true` | Off: no notification for a question or a permission request (2026-12-28). The chat still shows under Needs an answer and counts on the rail and tray. |
| `crashNotice` | Tell me when a chat crashes (Alerts) | on | `"noCrashNotice": true` | Off: no notification when a chat's process exits on its own. |
| `stuckNotice` | Tell me when a chat may be stuck (Alerts) | on | `"noStuckNotice": true` | Off: no notification; the chat is still marked stuck. |
| `heavyNotice` | Tell me when a chat is heavy on memory (Alerts) | on | `"noHeavyNotice": true` | Off: no notification; the chat is still marked Heavy. |
| `sound` | Notification sound (Alerts) | on | `"noSound": true` | Off: every notification is `silent`. |
| `stuckMinutes` | Mark a chat stuck after (Alerts) | 10 | `"stuckMinutes": 20` | 10 / 20 / 30 minutes, or 0 = Never (the quiet rule only; the same-command-failing rule stays). `AGENT_CONTROL_STUCK_MS` still wins under test. Applies to running chats at once. |
| `keepAwake` | Keep the Mac awake (Alerts) | on | `"noKeepAwake": true` | Off: the `powerSaveBlocker` is released at once and not taken again. |
| `termFontSize` | Terminal text size (Look) | 13 | `"termFontSize": 14` | 12–16. Every open chat and project terminal changes at once and re-fits. |
| `startTab` | Open the app on (Look) | `chats` | `"startTab": "projects"` | The tab shown at launch. Notifications and Back still go to Chats. No flash of the other tab. |

Page: h1 `Settings`; left column (170px): **Find a setting** (search box: hides rows and groups whose label and hint don't contain the text, case ignored; nothing left: `No setting matches.`), the group list (links that scroll to the group; a group hidden by the search is hidden here too), and a **Keyboard shortcuts** button showing `⌘/`. Right: groups **New chats** (Coding agent, Claude model, Start in its own copy, Chats use Chrome, New subagent box), **Alerts**, **Look** (Terminal text size, Open the app on, Show browsers Claude opens, Open at login), **Folders**. Existing settings keep their behaviour and their accessible names; hints are one line. Under 900px the left column sits above.

**Folders:** one row each for HQ, Claude, Skills, Agents, Plugins: the folder's path (mono, `~` for home, `Not found` if missing), **Choose…** (`setEntryFolder(id)`, the same dialog as the rail's right-click) and, when a folder was chosen, **Use default** (`setEntryFolder(id, true)`). No new storage. The rail's right-click menu stays.

## 4. Keyboard shortcuts popup

- ⌘/ (anywhere it worked before, terminal included) opens a modal `<dialog>` named `Keyboard shortcuts`, styled like ⌘K search (560px, `--surface`, `#3A3D46` border, radius 14); ⌘/ again or Esc closes it and focus returns to where it was. It lists `KEYS` (key, what it does, where) and the line `Every other key in a chat goes to Claude.` It does not open over another modal dialog.
- The Settings page no longer has the shortcuts table; its left column's **Keyboard shortcuts** button and ⌘K's shortcuts entry open the popup. `KEYS` lives with the popup; a new key still gets a row there.

## Edge cases
- No `stats-cache.json`, or one that isn't JSON: the limits boxes still work; tokens read `No usage recorded yet.`
- Status is off (no hooks file): limits show what was saved earlier, or `Not known yet`.
- The user has no status line: chats started by the app show none, as before, and limits still arrive.
- The user's status line command fails or prints nothing: same result as without the app.
- A hand-edited `roots.json` with a wrong value for a new key: that key takes its default.
- Codex and Gemini chats report nothing.

## Not in this change
Cost in dollars, Codex/Gemini usage, per-project usage, a light theme, changing the default projects folder.
