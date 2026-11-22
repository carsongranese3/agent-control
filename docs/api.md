# IPC contract: main process <-> renderer

Status: locked for v1 (2026-11-21). Source: `specs/v1.md`. Not HTTP. Names below are law for both builders.
Spec vocabulary wins: a chat's project is `repo`, per spec §2.

- Renderer reaches main only through `window.agentControl` (preload `contextBridge.exposeInMainWorld`). No Node, no `ipcRenderer` in the renderer.
- Shared types live in `src/shared/types.ts`: §1 verbatim plus the exported `AgentControlApi` interface (§2); the renderer imports it from there (backend creates it first; frontend may create the identical file if absent, and must not change it). The renderer declares `window.agentControl: AgentControlApi` in `src/renderer/env.d.ts`.
- Timestamps are epoch milliseconds (`number`). Clocks are computed in the renderer as `Date.now() - statusSince`.

## 1. Shared types

```ts
export type ChatStatus = 'working' | 'needs_you' | 'exited' | 'unknown'
export type NeedsReason = 'permission' | 'finished' | 'input'
export type Unsubscribe = () => void

export interface Decision {
  date: string | null          // 'YYYY-MM-DD' from the line's leading date, else null
  text: string                 // plain text, markdown markers stripped, never HTML
}
export interface ProjectDocs {
  next: string | null          // first line after "Next:" in CLAUDE.md "## Current run", markers stripped; null if absent
  decisions: Decision[]        // last 3 of docs/decisions.md, NEWEST FIRST; [] if missing/unreadable
}
export interface Project {
  name: string                 // folder name under the repos root
  docs: ProjectDocs            // card shows docs.decisions[0]
}

export interface Chat {
  id: string                   // UUID v4
  repo: string                 // project name (may no longer be in the projects list, AC28)
  title: string                // first prompt, newlines -> spaces, trimmed, max 80 chars then '…'; else 'New chat'
  status: ChatStatus
  needsReason?: NeedsReason    // present only when status === 'needs_you'
  message?: string             // hook text, plain text, max 500 chars
  statusSince: number          // when the current status/reason began
  startedAt: number
  exitCode?: number            // present only when status === 'exited'
}

export interface AppState {
  reposRoot: string            // display form, '~' for home, e.g. '~/dev/GitHub'
  claudeFound: boolean         // false -> show the PATH banner, disable every new-chat control
  status: { on: boolean; reason?: string }   // on=false -> "Chat status is off: <reason>" banner
}

export type ErrorCode =
  | 'INVALID_REPO'      // failed validation or outside the repos root
  | 'REPO_GONE'         // valid name but folder or .git no longer exists -> show "That repo is gone"
  | 'CLAUDE_MISSING'
  | 'PROMPT_TOO_LONG'
  | 'INVALID_ARGUMENT'  // wrong type, NUL char in prompt, etc.
  | 'SPAWN_FAILED'
export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: ErrorCode; message: string } }
```

Errors: `invoke` rejections lose custom fields across the bridge, so the one fallible call (`startChat`) returns `Result<T>`. Every other call never rejects: bad or unknown input is a silent no-op or an empty value.

## 2. `window.agentControl`

```ts
export interface AgentControlApi {
  // Projects and docs
  refresh(): Promise<{ projects: Project[]; appState: AppState }>
  getProjectDocs(repo: string): Promise<ProjectDocs>

  // Chats
  startChat(repo: string, prompt?: string): Promise<Result<Chat>>
  endChat(chatId: string): Promise<void>
  dismissChat(chatId: string): Promise<void>
  listChats(): Promise<Chat[]>
  setViewedChat(chatId: string | null): void
  onChatsChanged(cb: (chats: Chat[]) => void): Unsubscribe
  onOpenChat(cb: (chatId: string | null) => void): Unsubscribe

  // Terminal
  ptyScrollback(chatId: string): Promise<{ data: string; end: number }>
  ptyWrite(chatId: string, data: string): void
  ptyResize(chatId: string, cols: number, rows: number): void
  onPtyData(chatId: string, cb: (data: string, end: number) => void): Unsubscribe

  // App state
  getAppState(): Promise<AppState>
  onAppStateChanged(cb: (state: AppState) => void): Unsubscribe
  getOpenAtLogin(): Promise<boolean>
  setOpenAtLogin(value: boolean): Promise<boolean>   // resolves to the value the OS reports afterwards
}
```

### Projects, docs, window-focus refresh
- `refresh()`: rescans the repos root and re-reads every project's docs; rechecks `claude` on PATH. Returns `projects` sorted by name, case-insensitive (spec §2). Renderer calls it at mount and on every `window` `focus` event (a hidden window shown by tray, dock or notification gets focus too). Main does not push projects.
- `getProjectDocs(repo)`: fresh read for one repo, for the side panel (call on opening a chat view and after each `refresh`). An unknown or deleted `repo` returns `{ next: null, decisions: [] }`, never an error.
- Reading limits (spec §9): last 64KB of `docs/decisions.md`, first 256KB of `CLAUDE.md`. Decisions are `- ` list lines; the leading `YYYY-MM-DD` becomes `date`, the rest becomes `text` with `**`, backticks and links stripped.
- Renderer derives, not main: per-project open counts and status dot, `<when>` text, last-used project.

### Chats
- `startChat(repo, prompt?)`: main validates (§5), spawns, and resolves `{ok:true, value: chat}`. Initial status per spec §3: with a prompt `working`; without `needs_you`/`input` and no notification; socket down `unknown`. Main sends `onChatsChanged` before resolving; the renderer should still upsert the returned chat if it is missing from its list.
- `endChat(chatId)`: SIGHUP, SIGKILL after 2s. Removes the chat, withdraws its notification, broadcasts. Unknown id: no-op.
- `dismissChat(chatId)`: removes a chat only if `status === 'exited'`; otherwise no-op.
- `listChats()`: snapshot of all chats ordered by `startedAt` ascending. Lanes and sorting by `statusSince` are the renderer's job.
- `onChatsChanged(cb)`: full authoritative snapshot (same shape and order as `listChats`) on every add, remove, status change or exit. Renderer replaces its list. Subscribe first, then call `listChats()` once, to avoid a gap. Self-exit with code 0 removes the chat; non-zero leaves it `exited` (F6).
- `setViewedChat(chatId | null)`: the renderer tells main which chat's open-chat view is showing (null on the board). Main suppresses the needs-you notification only when that chat is viewed **and** the window is focused (Q4).
- `onOpenChat(cb)`: main fired it from a notification or tray click, after showing and focusing the window. `chatId` is the chat to open, or `null` if it no longer exists (go to the board).

### Terminal (pty I/O and catch-up)
- Output is a string stream (UTF-8 decoded by node-pty). Main keeps a per-chat scrollback buffer of about 10,000 lines (backend may cap by characters, e.g. 2,000,000, trimming from the front; `// shortcut:` comment if so) and a monotonic counter `end` = total characters emitted by the pty since start (UTF-16 units; never decreases, not reduced by trimming).
- `onPtyData(chatId, cb)`: `cb(data, end)` where `end` is the counter **after** this chunk (chunk start = `end - data.length`). Preload multiplexes one channel and filters by `chatId`.
- `ptyScrollback(chatId)`: `{ data, end }`, the buffered output and its counter. Unknown id: `{ data: '', end: 0 }`. Exited chats keep their buffer until dismissed.
- **Catch-up when the terminal mounts** (it mounts after output already happened):
  1. `const off = onPtyData(id, ...)` and queue incoming chunks.
  2. `const sb = await ptyScrollback(id)`; `term.write(sb.data)`.
  3. For each queued or later chunk with start = `end - data.length`: skip if `end <= sb.end`; if `start < sb.end` write `data.slice(sb.end - start)`; else write `data`.
  4. Call `ptyResize` with the fitted size. A disposed xterm is rebuilt the same way.
- `ptyWrite(chatId, data)`: fire-and-forget. `data` goes to the pty **unmodified** (keystrokes, paste, Esc and Ctrl sequences). Ignored for exited or unknown chats. The renderer sets the terminal read-only for exited chats.
- `ptyResize(chatId, cols, rows)`: integers 1..1000, otherwise ignored. The pty starts at 120x32 and the renderer resizes after mount.

### App state
- `getAppState()` returns the cached state. `onAppStateChanged` fires when `claudeFound` or `status` changes (for example the "No hook events received" case, spec V2b). `refresh()` is what rechecks `claude`.
- `getOpenAtLogin()` reads `app.getLoginItemSettings().openAtLogin`. `setOpenAtLogin(v)` calls `app.setLoginItemSettings({ openAtLogin: v })` and returns the re-read value. The tray checkbox uses the same code in main.

### Main-only (no renderer API)
Tray (template icon, title = needs-you count or empty, left-click show, right-click menu), notifications, the Quit confirmation (F8), hide-on-close, and app lifecycle. Needs-you count = chats with `status` `needs_you` or `exited`.

Notification text (main builds it): title `<repo> needs you`, body = status label + `: ` + title, per spec F4. Non-zero exit: title `<repo> chat exited`.

### IPC channel names (preload <-> main)
| Preload function | Channel | Kind |
|---|---|---|
| `refresh` | `projects:refresh` | invoke |
| `getProjectDocs` | `projects:docs` | invoke |
| `startChat` / `endChat` / `dismissChat` / `listChats` | `chats:start` / `chats:end` / `chats:dismiss` / `chats:list` | invoke |
| `setViewedChat` | `chats:setViewed` | send |
| `ptyScrollback` | `pty:scrollback` | invoke |
| `ptyWrite` / `ptyResize` | `pty:write` / `pty:resize` | send |
| `getAppState` / `getOpenAtLogin` / `setOpenAtLogin` | `app:state` / `app:getOpenAtLogin` / `app:setOpenAtLogin` | invoke |
| `onChatsChanged` | `chats:changed` | main -> renderer, payload `Chat[]` |
| `onOpenChat` | `chats:open` | main -> renderer, payload `string \| null` |
| `onPtyData` | `pty:data` | main -> renderer, payload `{ chatId, data, end }` |
| `onAppStateChanged` | `app:stateChanged` | main -> renderer, payload `AppState` |

Handlers must validate the sender (the app's own window `webContents` only).

## 3. Hook wire protocol

(Updated per decisions 2026-11-21: sh + nc hook, raw hook JSON on the wire.)

**Env given to every pty** (plus the login-shell env and `TERM=xterm-256color`):
- `AGENT_CONTROL_CHAT_ID`: the chat's UUID.
- `AGENT_CONTROL_SOCKET`: absolute path of the Unix socket.

**Socket**: one message per connection. The hook script connects, writes the message, ends the connection. Main reads until end and aborts and drops the connection if more than 1 MiB (1,048,576 bytes; PostToolUse payloads include tool output). Mode 0600 socket (`<userData>/ac.sock`) in the 0700 data dir; if that path is over 100 bytes, a short fallback under `os.tmpdir()` (spec §9).

**Wire format**: line 1 is the chat id (from `AGENT_CONTROL_CHAT_ID`), then `\n`, then Claude Code's raw hook JSON exactly as received on stdin. Main parses only `hook_event_name`, `notification_type`, `message` and `tool_name`.

Main accepts only: a first line that is a UUID of a **live** chat, valid JSON object after it, and `hook_event_name` in `UserPromptSubmit | PreToolUse | PostToolUse | PostToolUseFailure | PermissionRequest | Notification | Stop | StopFailure`. Else it drops the message silently and logs in main. `PermissionRequest` message = `Claude needs your permission to use ${tool_name}`; messages are truncated to 500 chars. Status mapping is spec §3 (an unlisted `notification_type` is accepted and ignored).

**Hook script**: `resources/hook/hook.sh`, run as `/bin/sh <path>` (packaged: `Contents/Resources/resources/hook/hook.sh`, via electron-builder `extraResources`). It writes the chat id line, then stdin, to `/usr/bin/nc -U -w 1 "$AGENT_CONTROL_SOCKET"`. It prints nothing to stdout or stderr and always exits 0. With no chat id or no socket it just drains stdin. No Node or Electron starts per hook.

**App-owned settings file** `<userData>/hooks-settings.json` (rewritten at each launch, mode 0600). Passed as `--settings`. Contains only `hooks` (V4: no `defaultToAgentsView` override was needed, see decisions):

```json
{
  "hooks": {
    "UserPromptSubmit":   [{ "hooks": [{ "type": "command", "command": "<CMD>", "timeout": 5 }] }],
    "PreToolUse": "...same shape...", "PostToolUse": "...", "PostToolUseFailure": "...",
    "PermissionRequest": "...", "Notification": "...", "Stop": "...", "StopFailure": "..."
  }
}
```

`<CMD>` = `/bin/sh '<absolute hook.sh path>'` (single-quoted: the .app name has a space). If the path contains `'`, status goes off with reason "Unsupported install path". No `matcher`. Nothing else is registered.

## 4. Test-only hooks (`NODE_ENV=test`)

Environment overrides read by main (ignored unless `NODE_ENV=test`, except where noted):
| Env | Effect |
|---|---|
| `AGENT_CONTROL_REPOS_ROOT` | repos root instead of `~/dev/GitHub` (the display `reposRoot` still shows `~` form when under home, else the absolute path) |
| `AGENT_CONTROL_HOOK_WATCHDOG=1` | enable the 15s "No hook events received" check (V2b), which is off under test by default |
| `AGENT_CONTROL_SHELL_ENV=inherit` | skip the login-shell capture, use `process.env` (so the test PATH with the stub `claude` is used). `claude` is looked up on the cached PATH on every `refresh()`. |
| `AGENT_CONTROL_FORCE_SOCKET_FAIL=1` | the socket bind fails on both the data-dir path and the tmp fallback (AC27) |
| `--user-data-dir=<dir>` (Chromium flag) | `app.getPath('userData')`: socket, settings file |

Main sets `globalThis.__agentControlTest` (only under `NODE_ENV=test`), used inside `electronApp.evaluate`:
```ts
interface AgentControlTest {
  notifications: Array<{ id: string; chatId: string; title: string; body: string; withdrawn: boolean; click(): void }>
  trayTitle: string                                  // last value passed to tray.setTitle
  loginItemCalls: Array<{ openAtLogin: boolean }>    // args of every setLoginItemSettings
  quitDialog: { answer: 'quit' | 'cancel'; shown: string[] }  // `shown` = message texts, default answer 'cancel'
  chatPids(): Record<string, number>                 // chatId -> pty pid (AC24, AC30, AC32)
  trayShow(): void                                   // same as a tray left-click
  requestQuit(): void                                // same as Cmd+Q
}
```
Under test: notifications are recorded and **not** shown; `click()` runs the real click handler (show window, send `chats:open`). `setLoginItemSettings` is **not** called for real: calls are recorded and an in-memory flag backs `getLoginItemSettings`, so the test run never registers a login item. The Quit dialog goes through `quitDialog` instead of a native dialog; "quit" kills all ptys then exits.

## 5. Validation (at the main boundary; the renderer is untrusted)

- `repo`: a string, 1..255 chars, not `.` or `..`, no `/`, `\` or NUL, not starting with `.`. Else `INVALID_REPO`. Main joins it to the repos root, `realpath`s it, and requires a direct child of the real root containing `.git` (a file or folder). A symlink escaping the root is `INVALID_REPO`; a missing folder or `.git` is `REPO_GONE`. The renderer never sends a path.
- `prompt`: optional string. Main trims it; empty after trim means no prompt. More than 100,000 characters (`String.length`, after trim) is `PROMPT_TOO_LONG`. A non-string or a prompt containing NUL is `INVALID_ARGUMENT`. Otherwise passed byte-for-byte as one argv element.
- `startChat` also returns `CLAUDE_MISSING` (rechecked at call time) and `SPAWN_FAILED`.
- `chatId`: must match the UUID regex, else the call is a no-op / empty value. Unknown ids are the same.
- `ptyWrite` data: must be a string; no other check, no rewriting. `ptyResize`: see above. `setOpenAtLogin`: boolean, else ignored.
- Renderer text from main (`title`, `message`, docs) is plain text; the frontend must render it as text, never as HTML.

## 6. Implementation notes for backend

- **Spawn**: `node-pty.spawn(claudePath, args, { name: 'xterm-256color', cols: 120, rows: 32, cwd: realRepoPath, env })`. `args` = `['--settings', settingsFile, '--', prompt]`; drop `--settings <file>` when status is off; drop `'--', prompt` when there is no prompt. Never use a shell string. `env` = cached login env + `TERM=xterm-256color` + the two `AGENT_CONTROL_*` vars.
- **Login-shell env**: once at launch, `execFile($SHELL, ['-ilc', <fixed command>])` (interactive + login, so `~/.zshrc` PATH applies; 10s timeout, no user input). The command prints `env -0` between unique start/end markers; only text between the markers is parsed (rc files may print noise). On failure or timeout fall back to `process.env` and log it. `claude` is found by scanning the cached `PATH`.
- **Packaging**: `node-pty` needs `electron-rebuild` / `install-app-deps` and `asarUnpack` so its `spawn-helper` stays executable. `resources/` (hook.sh, tray icons) goes in `extraResources`.
- **V2 (done, passed)**: run `claude --settings <app file>` in a pty in a scratch dir; confirm the app's hooks fire and the user's own hooks still load (`/hooks`). Hook spawn cost is one Electron-as-node launch per tool call; check it is not visibly slow. If it is, record it in `docs/decisions.md`.
- **V2b**: if a chat started with a prompt gets no hook event within 15s, set `status: { on: false, reason: 'No hook events received' }` and emit `onAppStateChanged`.
- **V3**: confirm `claude --settings f -- "-p hi"` opens the REPL with `-p hi` as the prompt. If not, record the fallback in `docs/decisions.md`.
- **V4**: confirm whether bare `claude` opens agent view; if so test `"defaultToAgentsView": false` in the app settings file. Never edit `~/.claude.json`. Record the result in `docs/decisions.md`.
- Log dropped socket messages and shell-capture failures in main only. Nothing under `~/.claude` or a repo is ever written.
