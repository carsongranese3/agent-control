# IPC contract: main process <-> renderer

Status: locked for v1 (2026-11-21); v2 additions locked 2026-11-22 (`specs/v2.md`, marked **v2**). Source: `specs/v1.md`. Not HTTP. Names below are law for both builders.
The GitHub tab's types and ErrorCodes (§7) are in `src/shared/types.ts` only, not repeated in §1.
Spec vocabulary wins: a chat's project is `repo`, per spec §2.

- Renderer reaches main only through `window.agentControl` (preload `contextBridge.exposeInMainWorld`). No Node, no `ipcRenderer` in the renderer.
- Shared types live in `src/shared/types.ts`: §1 verbatim plus the exported `AgentControlApi` interface (§2); the renderer imports it from there (backend creates it first; frontend may create the identical file if absent, and must not change it). The renderer declares `window.agentControl: AgentControlApi` in `src/renderer/env.d.ts`.
- Timestamps are epoch milliseconds (`number`). Clocks are computed in the renderer as `Date.now() - statusSince`, and only for `working` chats (v2).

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
  description: string | null   // v2: what the repo is, from CLAUDE.md (spec v2 §3): first prose paragraph, file-meta sentences dropped, whole sentences <=160 chars (else cut at a word + '…'); README.md if CLAUDE.md gives none; null if none
}
export interface Root {
  id: string                   // opaque; 'default' for the default root, else a UUID v4 persisted in roots.json
  path: string                 // absolute real path; informational only, the renderer never sends it back
  display: string              // '~' for home, e.g. '~/dev/GitHub'
  isDefault: boolean           // the default root can't be removed
  state: 'ok' | 'missing' | 'unreadable'   // rechecked on refresh, listRoots, add, remove
}
export interface Project {
  root: string                 // Root.id
  name: string                 // folder name under the root; one-project root: basename of the root's real path
  docs: ProjectDocs            // card shows docs.description; decisions appear in the project view
}

export interface Chat {
  id: string                   // UUID v4
  root: string                 // v2: Root.id it was started in; kept even if the root is later removed
  repo: string                 // project name (may no longer be in the projects list, AC28)
  title: string                // chat name, newlines -> spaces, trimmed, max 80 chars then '…'; else 'New chat'
  status: ChatStatus
  needsReason?: NeedsReason    // present only when status === 'needs_you'
  message?: string             // hook text, plain text, max 500 chars
  statusSince: number          // when the current status/reason began
  startedAt: number
  exitCode?: number            // present only when status === 'exited'
}

export interface AppState {
  roots: Root[]                // v2: extra roots oldest first, then the default root last (replaces reposRoot)
  entries: Root[]              // rail entries claude, skills, agents, plugins (in that order); isDefault = no folder chosen
  claudeFound: boolean         // false -> show the PATH banner, disable every new-chat control
  status: { on: boolean; reason?: string }   // on=false -> "Chat status is off: <reason>" banner
}

export type ErrorCode =
  | 'INVALID_ROOT'      // v2: root id is not a known root
  | 'CANCELLED'         // v2: addRoot folder dialog cancelled
  | 'ROOT_FORBIDDEN'    // v2: addRoot choice is '/' or the home folder
  | 'ROOT_UNREADABLE'   // v2: addRoot choice is not a readable directory
  | 'ROOT_SAVE_FAILED'  // v2: roots.json could not be written; change not applied
  | 'INVALID_REPO'      // failed validation or outside the root
  | 'REPO_GONE'         // valid name but folder or .git no longer exists -> show "That repo is gone"
  | 'CLAUDE_MISSING'
  | 'INVALID_ARGUMENT'  // wrong type, NUL char in name, etc.
  | 'SPAWN_FAILED'
export interface DirEntry {
  name: string
  kind: 'dir' | 'file'         // a symlink reports the kind of its target; a broken symlink is 'file'
  isSymlink: boolean
}
export type DirListing =
  | { state: 'ok'; entries: DirEntry[]; truncated: number }   // sorted dirs first then files, each case-insensitive by name; max 1,000 entries; truncated = count not returned
  | { state: 'gone' | 'unreadable' | 'outside' | 'invalid' }
export type FileContent =
  | { state: 'text'; text: string; truncated: boolean }       // text = first 256KB (bytes) decoded as UTF-8 with replacement chars; truncated = file was larger
  | { state: 'binary' | 'gone' | 'unreadable' | 'outside' | 'invalid' }
export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: ErrorCode; message: string } }
```

Errors: `invoke` rejections lose custom fields across the bridge, so the fallible calls (`startChat`, and v2 `addRoot`, `removeRoot`, `setEntryFolder`) return `Result<T>`. `listDir` and `readFile` encode failure in their `state` field. Every other call never rejects: bad or unknown input is a silent no-op or an empty value.

## 2. `window.agentControl`

```ts
export interface AgentControlApi {
  // Projects and docs
  refresh(): Promise<{ projects: Project[]; appState: AppState }>
  getProjectDocs(root: string, repo: string): Promise<ProjectDocs>

  // Roots (v2)
  listRoots(): Promise<Root[]>
  addRoot(): Promise<Result<{ root: Root; added: boolean }>>   // added=false: duplicate, root is the existing one
  removeRoot(rootId: string): Promise<Result<Root[]>>          // resolves to the updated list; default/unknown id: no-op, current list
  setEntryFolder(id: string, reset?: boolean): Promise<Result<Root[]>> // folder dialog for a rail entry, or reset to its default; resolves to AppState.entries

  // Files (v2, read-only)
  listDir(root: string, repo: string, relDir: string): Promise<DirListing>
  readFile(root: string, repo: string, relPath: string): Promise<FileContent>

  // Chats
  startChat(root: string, repo: string, name?: string): Promise<Result<Chat>>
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
- `refresh()`: rescans every root and re-reads every project's docs (including `description`); also refreshes `appState.roots` (and their `state`); rechecks `claude` on PATH. Returns `projects` of all roots in one array, sorted by name case-insensitive, ties by root order (extra roots oldest first, default last); the renderer groups by `root`. Renderer calls it at mount and on every `window` `focus` event (a hidden window shown by tray, dock or notification gets focus too). Main does not push projects.
- `getProjectDocs(root, repo)`: fresh read for one repo (call on opening a project or chat view and after each `refresh`). An unknown root, unknown or deleted `repo` returns `{ next: null, decisions: [], description: null }`, never an error.
- Reading limits (spec §9): last 64KB of `docs/decisions.md`, first 256KB of `CLAUDE.md`. Decisions are `- ` list lines; the leading `YYYY-MM-DD` becomes `date`, the rest becomes `text` with `**`, backticks and links stripped.
- Renderer derives, not main: per-project open counts and status dot, `<when>` text, last-used project.

### Roots (v2)
- A root is a folder whose direct `.git`-containing children are projects. The default root (`id: 'default'`) is `~/dev/GitHub`, or `AGENT_CONTROL_REPOS_ROOT` under test; it can't be removed. The renderer refers to roots only by `id` and never sends a path.
- **The Claude entry:** the reserved root id `'claude'` is not in `listRoots`/`AppState.roots`; it holds exactly one project, `name: 'Claude'`, which is `~/.claude` (realpath; `AGENT_CONTROL_CLAUDE_DIR` under test). `refresh` appends `{ root: 'claude', name: 'Claude', docs }` to `projects` when that folder exists. `listDir`/`readFile`/`getProjectDocs`/`startChat` accept it with the same rules as a repo; any other name under `'claude'` is `INVALID_REPO`, a missing folder is `REPO_GONE`. A chat started there has `root: 'claude', repo: 'Claude'`. The left rail shows it as a "Claude" item under Chats and Projects (only when the folder exists); the sidebar, project grid and board root groups do not.
- **Skills / Agents / Plugins entries:** reserved root ids `'skills'`, `'agents'`, `'plugins'` work exactly like `'claude'`, each with one project (`'Skills'`, `'Agents'`, `'Plugins'`). `refresh` appends each whose folder exists. GitHub is its own tab (§7).
- **Entry folders:** each of the four entries has a folder the user can choose; with none chosen, Claude's is `~/.claude` and the others are `<Claude's folder>/skills|agents|plugins` (so choosing Claude's folder moves the defaults too). `AppState.entries: Root[]` lists all four in order `claude, skills, agents, plugins`, with `display` the folder, `state` its `rootState`, and `isDefault: true` when no folder is chosen. Rail items: "Open <Name>" when the folder exists, else "Choose <Name> folder" (click opens the folder dialog). Right-click (or the context-menu key) opens a menu "<Name> folder" showing the folder, with **Choose folder…** and **Use default** (disabled when `isDefault`). Changing the folder of the entry being viewed closes that view.
- `listEntryItems(id)` (2026-11-25): what the Skills / Agents / Plugins pages show as cards, read fresh from that entry's folder on each call. `id` is `'skills' | 'agents' | 'plugins'`; anything else (including `'claude'`) or a missing/unreadable folder resolves to `[]`. Never rejects. Returns `EntryItem[]` (`{name, description, file, group}`; `group` is `null` for every skill and plugin) sorted by `name` case-insensitive, at most 500 (at most 2,000 candidates are read per listing, before any frontmatter is parsed):
  - **skills**: each direct child folder (hidden names skipped, §5) that holds a `SKILL.md`. `name` = frontmatter `name:` else the folder name; `file` = `<folder>/SKILL.md`.
  - **agents**: each `*.md` file directly in the folder or one folder down (e.g. `shared/qa.md`), except `README.md` (any case); a subfolder whose real path leaves the folder is skipped. `name` = frontmatter `name:` else the file name without `.md`; `file` = its relative path; `group` = the subfolder name (first path segment of `file`, e.g. `shared`, cleaned like `description`; also when the file is symlinked outside and listed with `file: null`), `null` for a top-level file.
  - **plugins**: each key of `plugins` in `<folder>/installed_plugins.json` (`"<plugin>@<marketplace>"`). Use the entry with `scope: "user"` if there is one, else the first. `name` = the key. `description` = `description` from `<installPath>/.claude-plugin/plugin.json`; `file` = that plugin.json's path relative to the folder, or `null` when `installPath` is not inside the folder (realpath check), is not an absolute path, or the file is missing. The key is cleaned like `description`. A missing or corrupt `installed_plugins.json` gives `[]`.
  - `description`: frontmatter `description:` (skills, agents; YAML quotes removed; a `|`/`>` block scalar joins its indented lines) or plugin.json `description`; plain text, control characters removed, whitespace collapsed, cut to 300 chars; `null` if none. Files read: first 64 KiB only. A skill/agent file that resolves outside the folder (symlink) is still listed, with `file: null`, `description: null` and the folder/file name as `name`; a plugin whose `installPath` or `plugin.json` is missing or outside likewise gets `file: null`. Every non-null `file` passes the same §5 rules as `readFile(id, <EntryName>, file)`, so the renderer previews it with that call.
- `setEntryFolder(id, reset?)`: `reset` true clears the choice; otherwise shows the folder dialog, with the same checks as `addRoot` (`CANCELLED`, `ROOT_FORBIDDEN`, `ROOT_UNREADABLE`). Unknown id or non-boolean `reset`: `INVALID_ARGUMENT`. Write failure: `ROOT_SAVE_FAILED`, unchanged. Success resolves to the new `AppState.entries` and emits `onAppStateChanged`.
- **One-project root**: if the root's real path itself contains `.git`, it yields exactly one `Project`: `name` = `basename(realpath(root))`, `root` = that root's id, cwd = the root folder; its child folders are ignored. `resolveRepo(rootId, repo)` accepts `repo === basename(root real path)` for such a root and resolves to the root path (this is the one case where `repo` may start with `.`); for any other root `repo` is a direct child (§5).
- `listRoots()`: fresh list in the order extra roots (oldest first) then default, each with a freshly checked `state` (`missing` = ENOENT/not a dir, `unreadable` = EACCES or similar). Never rejects.
- `addRoot()`: main shows `dialog.showOpenDialog` (directories only, attached to the window; under test the `folderDialog` hook, §4); the renderer sends nothing. Main `realpath`s the choice, then:
  - dialog cancelled: `{ok:false, code:'CANCELLED'}`
  - real path is `/` or the real home folder: `ROOT_FORBIDDEN`
  - not a readable directory: `ROOT_UNREADABLE`
  - same real path as an existing root (default included): `{ok:true, value:{root: <existing>, added:false}}`, nothing written. Not an error, so the renderer can expand and focus that group.
  - otherwise assigns a new UUID id, appends, persists, returns `{ok:true, value:{root, added:true}}`; write failure: `ROOT_SAVE_FAILED` (message = short reason, shown as "Couldn't save roots: <reason>") and the list is unchanged.
  - On success main also emits `onAppStateChanged` (new `roots`).
- `removeRoot(rootId)`: removes an extra root and persists. Default or unknown id: `{ok:true, value:<current list>}` unchanged. Write failure: `ROOT_SAVE_FAILED`, unchanged. Emits `onAppStateChanged` when something changed. Never ends chats or touches disk other than `roots.json`.
- **Persistence**: `<userData>/roots.json`, extra roots only: `{ "roots": [{ "id": "<uuid>", "path": "<absolute real path>" }], "entries": { "skills": "<absolute real path>" } }` (roots oldest first; `entries` holds only chosen folders, keys `claude|skills|agents|plugins`; unknown keys and relative or non-string paths are dropped on load). Written atomically (temp file + rename), mode 0600. Missing file = none. Corrupt or invalid JSON: logged in main, treated as none, rewritten on the next add/remove. Entries with a non-UUID id or relative path are dropped on load.

### Files (v2)
- Both calls take `root` (Root.id), `repo` (project name) and a repo-relative path; validation is §5. They never reject: failure is in `state`. Neither is cached; each call reads the disk.
- `listDir(root, repo, relDir)`: `relDir` `''` is the repo's top level. Returns one level only. Entries: hidden ones removed (list below), then sorted directories first, then files, each case-insensitive by name (`localeCompare` with `sensitivity: 'base'` is fine), then cut to the first 1,000; `truncated` = how many were cut (0 if none). `isSymlink` true for symlinks; `kind` comes from following the link. `state`: `gone` (repo or directory missing, or not a directory), `unreadable` (EACCES etc.), `outside` (the real path leaves the repo, e.g. a symlinked dir pointing out), `invalid` (unknown root, bad repo, or a path breaking the §5 rules, including a hidden segment).
- `readFile(root, repo, relPath)`: reads at most the first 256 KiB (262,144 bytes) of a regular file. If the first 8,192 bytes contain a NUL: `{state:'binary'}`. Else `{state:'text', text, truncated}` with `truncated = file size > 262144`. Not a regular file (directory, fifo, device) or EACCES: `unreadable`. Missing: `gone`. Real path outside the repo: `outside`. Same `invalid` rule as `listDir`.
- **Hidden entries** (compared case-insensitively against each path segment and, for `listDir`, each entry name; any match is filtered or refused):
  - exact names `.git`, `node_modules`, `.netrc`, `.npmrc`, `.ssh`, `.aws`, `.gnupg`, `.docker`, `.pypirc`, `.git-credentials`, `.mcp.json`, `.claude.json`, `shell-snapshots`, `session-env`, `paste-cache` (the last five: config and env dumps that can hold tokens, mostly under `~/.claude`)
  - names starting `credentials`, `.credentials` or `secrets.`
  - names starting `.env` (so `.env`, `.env.local`, `.envrc`)
  - `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, each with or without a trailing `.<anything>` (so `id_rsa.pub` too)
  - extensions `.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.ppk`, `.p8`, `.kdbx`
  - Other dotfiles (`.github`, `.gitignore`) are shown. The realpath of a symlink target is checked against the same list (a link to `.env` is `invalid`).

### Chats
- `startChat(root, repo, name?)`: main validates (§5), spawns, and resolves `{ok:true, value: chat}`. The chat gets `root` = the given root id and `title` from `name`. Nothing is sent to `claude` (2026-11-22: the first prompt was replaced by a chat name). Initial status: `needs_you`/`input` with no notification; socket down `unknown`. Main sends `onChatsChanged` before resolving; the renderer should still upsert the returned chat if it is missing from its list.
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
- `getAppState()` returns the cached state. `onAppStateChanged` fires when `claudeFound` or `status` changes (`status` changes only for the "Unsupported install path" or socket-down reasons). `refresh()` is what rechecks `claude`.
- `getOpenAtLogin()` reads `app.getLoginItemSettings().openAtLogin`. `setOpenAtLogin(v)` calls `app.setLoginItemSettings({ openAtLogin: v })` and returns the re-read value. The tray checkbox uses the same code in main.

### Main-only (no renderer API)
Tray (template icon, title = needs-you count or empty, left-click show, right-click menu), notifications, the Quit confirmation (F8), hide-on-close, and app lifecycle. Needs-you count = chats with `status` `needs_you` or `exited`.

Notification text (main builds it): title `<repo> needs you`, body = status label + `: ` + title, per spec F4. Non-zero exit: title `<repo> chat exited`.

### IPC channel names (preload <-> main)
| Preload function | Channel | Kind |
|---|---|---|
| `refresh` | `projects:refresh` | invoke |
| `getProjectDocs` | `projects:docs` | invoke |
| `listRoots` / `addRoot` / `removeRoot` | `roots:list` / `roots:add` / `roots:remove` | invoke |
| `setEntryFolder` | `entries:setFolder` | invoke |
| `listEntryItems` | `entries:items` | invoke |
| `listDir` / `readFile` | `files:listDir` / `files:readFile` | invoke |
| `startChat` / `endChat` / `dismissChat` / `listChats` | `chats:start` / `chats:end` / `chats:dismiss` / `chats:list` | invoke |
| `setViewedChat` | `chats:setViewed` | send |
| `ptyScrollback` | `pty:scrollback` | invoke |
| `ptyWrite` / `ptyResize` | `pty:write` / `pty:resize` | send |
| `getAppState` / `getOpenAtLogin` / `setOpenAtLogin` | `app:state` / `app:getOpenAtLogin` / `app:setOpenAtLogin` | invoke |
| `listGitHubRepos` / `cloneGitHubRepo` | `github:list` / `github:clone` | invoke |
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
| `AGENT_CONTROL_CLAUDE_DIR` | the Claude entry's folder instead of `~/.claude`; `tests/e2e/helpers.ts` always sets it to a temp path that exists only if a test creates it |
| `AGENT_CONTROL_REPOS_ROOT` | default root instead of `~/dev/GitHub` (its `Root.display` still shows `~` form when under home, else the absolute path) |
| `AGENT_CONTROL_SHELL_ENV=inherit` | skip the login-shell capture, use `process.env` (so the test PATH with the stub `claude` is used). `claude` is looked up on the cached PATH on every `refresh()`. |
| `AGENT_CONTROL_FORCE_SOCKET_FAIL=1` | the socket bind fails on both the data-dir path and the tmp fallback (AC27) |
| `AGENT_CONTROL_GH` | absolute path of the `gh` to run (the stub `tests/fixtures/gh-bin/gh`). Under `NODE_ENV=test` main uses only this and never looks `gh` up on PATH; unset or empty = `gh_missing`. Stub env (`GH_STUB_*`) is spec `specs/github.md` §9, plus `GH_STUB_MODE_FILE` (optional: a file whose contents override `GH_STUB_MODE`, so a test can change the mode after launch) |
| `--user-data-dir=<dir>` (Chromium flag) | `app.getPath('userData')`: socket, settings file |

Main sets `globalThis.__agentControlTest` (only under `NODE_ENV=test`), used inside `electronApp.evaluate`:
```ts
interface AgentControlTest {
  notifications: Array<{ id: string; chatId: string; title: string; body: string; withdrawn: boolean; click(): void }>
  trayTitle: string                                  // last value passed to tray.setTitle
  loginItemCalls: Array<{ openAtLogin: boolean }>    // args of every setLoginItemSettings
  github: { desktopInstalled: boolean; opened: string[] }  // GitHub tab, §7
  quitDialog: { answer: 'quit' | 'cancel'; shown: string[] }  // `shown` = message texts, default answer 'cancel'
  folderDialog: { answer: string | null; shown: number }  // v2: addRoot's dialog; answer = absolute path "picked" (null = cancel, the default); `shown` counts opens
  chatPids(): Record<string, number>                 // chatId -> pty pid (AC24, AC30, AC32)
  trayShow(): void                                   // same as a tray left-click
  requestQuit(): void                                // same as Cmd+Q
}
```
`github` (§7): `desktopInstalled` defaults to `true` and replaces `app.getApplicationNameForProtocol('x-github-client://')`; `opened` records every URL passed to `shell.openExternal` for GitHub Desktop (the real call is never made under test). Under test: notifications are recorded and **not** shown; `click()` runs the real click handler (show window, send `chats:open`). `setLoginItemSettings` is **not** called for real: calls are recorded and an in-memory flag backs `getLoginItemSettings`, so the test run never registers a login item. `addRoot` goes through `folderDialog` instead of the native picker (increments `shown`, returns `answer`; the same realpath and validation then run). The Quit dialog goes through `quitDialog` instead of a native dialog; "quit" kills all ptys then exits.

## 5. Validation (at the main boundary; the renderer is untrusted)

- `root`: a string equal to `'default'`, `'claude'` (repo must be `'Claude'`), or a UUID of a configured root, else `INVALID_ROOT` (`listDir`/`readFile`: `invalid`; `getProjectDocs`: empty docs). Roots are never given as paths (`addRoot` takes none; the dialog is in main).
- `repo`: a string, 1..255 chars, not `.` or `..`, no `/`, `\` or NUL, not starting with `.`. Else `INVALID_REPO`. Main joins it to the root, `realpath`s it, and requires a direct child of the root's real path containing `.git` (a file or folder). A symlink escaping the root is `INVALID_REPO`; a missing folder or `.git` is `REPO_GONE`. **Exception, one-project root** (the root's real path has `.git`): `repo` must equal `basename(root real path)` and resolves to the root itself (the leading-`.` rule does not apply); any other value is `INVALID_REPO`. A configured root whose folder is gone: `REPO_GONE`. The renderer never sends a path.
- `relDir` / `relPath` (`listDir`, `readFile`): a string, at most 4,096 chars, `''` allowed only for `relDir`; split on `/`, no empty segment, no `.` or `..` segment, no leading `/` (absolute), no `\`, no NUL; no segment on the hidden list (§2 Files). Violations: `invalid`. Then main joins to the repo's real path, `realpath`s the result and requires it equal to or inside the repo's real path (else `outside`), and that its repo-relative segments are not hidden (else `invalid`). Non-string arguments: `invalid`.
- `name`: optional string, used only as the chat title (whitespace collapsed, trimmed, cut to 80 chars + '…'; empty → 'New chat'). A non-string or a name containing NUL is `INVALID_ARGUMENT`. It is never passed to `claude`.
- `startChat` also returns `CLAUDE_MISSING` (rechecked at call time) and `SPAWN_FAILED`.
- `chatId`: must match the UUID regex, else the call is a no-op / empty value. Unknown ids are the same.
- `ptyWrite` data: must be a string; no other check, no rewriting. `ptyResize`: see above. `setOpenAtLogin`: boolean, else ignored.
- Renderer text from main (`title`, `message`, docs) is plain text; the frontend must render it as text, never as HTML.

## 6. Implementation notes for backend

- **Spawn**: `node-pty.spawn(claudePath, args, { name: 'xterm-256color', cols: 120, rows: 32, cwd: realRepoPath, env })`. `args` = `['--settings', settingsFile]`; empty when status is off. Never use a shell string. `env` = cached login env + `TERM=xterm-256color` + the two `AGENT_CONTROL_*` vars.
- **Login-shell env**: once at launch, `execFile($SHELL, ['-ilc', <fixed command>])` (interactive + login, so `~/.zshrc` PATH applies; 10s timeout, no user input). The command prints `env -0` between unique start/end markers; only text between the markers is parsed (rc files may print noise). On failure or timeout fall back to `process.env` and log it. `claude` is found by scanning the cached `PATH`.
- **Packaging**: `node-pty` needs `electron-rebuild` / `install-app-deps` and `asarUnpack` so its `spawn-helper` stays executable. `resources/` (hook.sh, tray icons) goes in `extraResources`.
- **V2 (done, passed)**: run `claude --settings <app file>` in a pty in a scratch dir; confirm the app's hooks fire and the user's own hooks still load (`/hooks`). Hook spawn cost is one Electron-as-node launch per tool call; check it is not visibly slow. If it is, record it in `docs/decisions.md`.
- **V2b** (removed 2026-11-22): the no-hook-events watchdog needed an app-submitted prompt; chats now start empty, so it is gone.
- **V3**: confirm `claude --settings f -- "-p hi"` opens the REPL with `-p hi` as the prompt. If not, record the fallback in `docs/decisions.md`.
- **V4**: confirm whether bare `claude` opens agent view; if so test `"defaultToAgentsView": false` in the app settings file. Never edit `~/.claude.json`. Record the result in `docs/decisions.md`.
- Log dropped socket messages and shell-capture failures in main only. Nothing under `~/.claude` or a repo is ever written.

## 7. GitHub tab (2026-11-24, `specs/github.md`)

Data comes from the `gh` CLI only. No token is read, passed or stored by the app; `gh` uses its own credentials. Types are `GitHubList`, `GitHubRepo`, `GitHubCloneResult` in `src/shared/types.ts`.

```ts
export interface GitHubRepo {
  nameWithOwner: string        // 'owner/name'; the repo id, the only thing the renderer sends back
  name: string
  description: string | null   // plain text, control chars removed, max 300 chars
  isPrivate: boolean
  isFork: boolean
  isArchived: boolean
  pushedAt: number | null      // epoch ms; null = never pushed
  local: string | null         // matching default-root project name (may differ from `name`), else null
  blocked: 'folder_exists' | 'hidden_name' | 'root_unavailable' | null  // only when local is null
  cloning: boolean             // a clone of this repo is running in main
}
export type GitHubList =
  | { state: 'ok'; owner: string | null; repos: GitHubRepo[]; lists: GitHubStarList[] }   // owner = owner of the first repo, null if none; lists = GitHub's order, [] if none or the lists call failed
  | { state: 'gh_missing' | 'signed_out' }
  | { state: 'error'; message: string }   // first stderr line (max 200 chars), or 'timed out' / 'unexpected output'
export interface GitHubStarList {
  name: string                 // GitHub list name: control chars removed, trimmed, max 100 chars; lists with an empty name are dropped
  repos: string[]              // nameWithOwner ids, only ones present in this response's `repos` (case-insensitive match, `repos` spelling), deduped, in `repos` order; may be empty (the renderer hides empty lists)
}
export interface GitHubCloneResult {
  project: string              // folder name under the default root
  desktop: 'opened' | 'not_installed' | 'failed'
  desktopMessage?: string      // only when desktop === 'failed'; max 200 chars
}
// window.agentControl
listGitHubRepos(): Promise<GitHubList>                                          // channel github:list, invoke, never rejects
cloneGitHubRepo(nameWithOwner: string): Promise<Result<GitHubCloneResult>>      // channel github:clone, invoke
```

New `ErrorCode`s (clone only): `GH_MISSING`, `GH_SIGNED_OUT`, `UNKNOWN_GITHUB_REPO`, `CLONE_IN_PROGRESS`, `TARGET_EXISTS`, `CLONE_FAILED`, `CLONE_CANCELLED`. Reused: `INVALID_ARGUMENT`, `INVALID_REPO`, `ROOT_UNREADABLE`. Both handlers validate the sender like every other.

**gh invocation**: found by scanning the cached login `PATH` (rechecked on every list call); under test only `AGENT_CONTROL_GH` (§4). `execFile`/`spawn` with an args array, never a shell; env = cached login env (`withoutClaudeSession`) plus `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `NO_COLOR=1`, `GIT_TERMINAL_PROMPT=0`; stdin ignored.

**`listGitHubRepos()`**: runs `gh repo list --json name,nameWithOwner,description,isPrivate,isFork,isArchived,pushedAt --limit 1000` (no owner argument, so own repos only; 30s timeout, stdout capped at 10MB). Mapping: not found = `gh_missing`; exit code 4 or stderr mentioning `gh auth login` = `signed_out`; any other failure = `error`. Items whose `nameWithOwner` fails `^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]{1,100}$` or whose name part differs from `name` are dropped and logged. Main sorts by `pushedAt` newest first, null last, ties by name case-insensitive. `local` and `blocked` are recomputed on every call against the default root (spec §3 match rule: `.git/config` origin first, then folder name without a GitHub origin; blocked = `folder_exists` | `hidden_name` | `root_unavailable`). Main keeps the ids of the last successful list; only those are accepted by `cloneGitHubRepo`. One list call runs at a time; a concurrent request shares its result.

**Lists**: alongside `gh repo list`, in parallel with the same gh path, env, timeout and buffer, main runs `gh api graphql -f query=<fixed constant>` with `query { viewer { lists(first: 100) { nodes { name items(first: 100) { nodes { ... on Repository { nameWithOwner } } } } } } }` (first 100 lists x 100 items). Output goes through `validateLists`. Any failure (non-zero exit, timeout, bad JSON, GraphQL `errors`) gives `lists: []` and one log line; it never changes `state` of the repo list.

**`cloneGitHubRepo(nameWithOwner)`**: validation order, first failure wins:
1. not a string: `INVALID_ARGUMENT`
2. not in main's last successful list: `UNKNOWN_GITHUB_REPO`
3. already cloning: `CLONE_IN_PROGRESS`
4. `gh` not found: `GH_MISSING`
5. default root missing, unreadable or a one-project root: `ROOT_UNREADABLE`
6. name fails the regex above or `validRepoName`: `INVALID_REPO`
7. `lstat(<real default root>/<name>)` finds anything: `TARGET_EXISTS`

Then it runs `gh repo clone <nameWithOwner> <absolute target>` (args array, `detached` process group, cwd = default root, 10-minute timeout). Exit code 4: `GH_SIGNED_OUT`; other non-zero or timeout: `CLONE_FAILED`, message = last non-empty stderr line (max 300 chars) or `timed out`. Quit during a clone: the call resolves `CLONE_CANCELLED`. Exit 0 without `<target>/.git`, or a spawn error: `CLONE_FAILED` ("Clone finished but no repository was created" / the error message). On success main checks `<target>/.git` exists, then: if `app.getApplicationNameForProtocol('x-github-client://')` is empty, `desktop: 'not_installed'`; else `shell.openExternal('x-github-client://openLocalRepo/' + encodeURIComponent(<target real path>))` (URL built in main only): resolves = `'opened'`, rejects = `'failed'` with `desktopMessage`. Desktop problems never fail the clone. The app deletes nothing; a folder left behind shows as `folder_exists` on the next list. The renderer then calls `refresh()` and `listGitHubRepos()`.

**Quit (F8)**: the Quit dialog also counts running clones: "Quit and end N chats?" / "Quit and cancel N clones?" / "Quit, end N chats and cancel M clones?" (`quitDialog.shown` records the text). Quit sends SIGTERM to each clone's process group, SIGKILL after 2s, and waits for them before exiting; shutdown/logout quits without asking and SIGKILLs any clone at once (`will-quit`). gh stderr shown in errors has control characters removed.
