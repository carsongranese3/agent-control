export type ChatStatus = 'working' | 'needs_you' | 'exited' | 'unknown'
export type NeedsReason = 'permission' | 'finished' | 'input' | 'new' | 'asked'   // new = nothing typed since it started; asked = the turn ended on a question (specs/round-four.md 1)
export type Unsubscribe = () => void

export interface Decision {
  date: string | null          // 'YYYY-MM-DD' from the line's leading date, else null
  text: string                 // plain text, markdown markers stripped, never HTML
}
export interface ProjectDocs {
  next: string | null          // first line after "Next:" in CLAUDE.md "## Current run", markers stripped; null if absent
  decisions: Decision[]        // last 3 of docs/decisions.md, NEWEST FIRST; [] if missing/unreadable
  description: string | null   // v2: what the repo is, from CLAUDE.md (else README.md); rules in docs/api.md §1; null if none
  run: { step: string; waiting: string | null } | null   // CLAUDE.md "## Current run": text after Step: (max 80 chars) and after Waiting on user: (max 200; null when absent or "nothing"); null = no such section
}
export interface Root {
  id: string                   // opaque; 'default' for the default root, else a UUID v4 persisted in roots.json
  path: string                 // absolute real path; informational only, the renderer never sends it back
  display: string              // '~' for home, e.g. '~/dev/GitHub'
  isDefault: boolean           // the default root can't be removed
  state: 'ok' | 'missing' | 'unreadable'   // folder gone / can't be read; rechecked on refresh, listRoots, add, remove
}
export interface Project {
  root: string                 // Root.id
  name: string                 // folder name under the root; for a one-project root, basename of the root's real path
  docs: ProjectDocs            // card shows docs.decisions[0]
}

/** A main-agent permission request the board can answer (memory only). */
export interface PermissionAsk {
  questions?: AskQuestion[]    // AskUserQuestion: answered with answerQuestion, never with Allow; absent when clipped
  id: string                   // app-made UUID
  tool: string
  detail: string               // what is asked, control and bidi characters made visible
  clipped: boolean             // too long to show in full: no Allow
  edit?: { lines: GitDiffLine[]; more: number }   // Edit, MultiEdit, Write, NotebookEdit: the change, kind '-' or '+' only, at most 30 lines and 1,500 chars; more = lines not shown
}

export interface Chat {
  asks?: PermissionAsk[]       // oldest first
  id: string                   // UUID v4
  root: string                 // Root.id it was started in; kept even if the root is later removed
  repo: string                 // project name (may no longer be in the projects list, AC28)
  browserId: string            // UUID of the chat's own Browser (§9), its for life
  title: string                // chat name, newlines -> spaces, trimmed, max 80 chars then '…'; unnamed chats take Claude Code's session title (custom-title, else ai-title) once written, else 'New chat'
  status: ChatStatus
  needsReason?: NeedsReason    // present only when status === 'needs_you'
  needsTool?: string           // the tool a permission prompt is for; only with needsReason 'permission', absent when the hook didn't say
  waitingOn?: { count: number; text?: string; since: number }   // the turn is over but this background work isn't (Stop's background_tasks); text only when it is the one thing listed; absent when none
  lastMessage?: string         // Claude's last message, plain text, max 300 chars; from Stop until the next prompt
  message?: string             // hook text, plain text, max 500 chars
  noTyping?: true              // a permission prompt is open (even while other work shows Working), or claude hasn't started yet: typed text and Enter would answer it
  statusSince: number          // when the current status/reason began
  startedAt: number
  exitCode?: number            // present only when status === 'exited'
  subagents?: { running: number; type: string; since: number }   // running subagents: count, and the latest-started one's agent_type and start (epoch ms); absent when none
  stuck?: { kind: 'quiet' | 'repeating'; since: number }   // Working, but nothing has happened for 10 min, or one command failed 3 times in a row; absent when not
  mem?: number                 // bytes its process tree holds (claude, its MCP servers, everything it started), sampled every 15 s; absent until the first sample and once exited
  heavy?: true                 // mem is 2 GB or more, or macOS reports memory pressure and this is the heaviest chat at 500 MB or more
  copy?: { id: string; branch: string; dir: string }   // it runs in its own copy of the repo (Copy.id); dir = the copy's folder, repo-relative
  handingOff?: true            // Hand off was pressed and Claude's summary hasn't come yet (cleared when its turn ends)
  running?: { text: string; since: number }   // latest-started in-flight non-background Bash command: text = description if non-empty, else command; since = epoch ms; absent when none
  context?: number             // how full its context is, 0-100, whole; from the last Stop, or a later status line report during a turn; absent when unknown
  model?: string               // the model id of its last answer (e.g. claude-opus-5-6), max 100 chars; from the transcript at Stop; absent until known
  compacting?: true            // Claude Code is compacting its context (PreCompact until PostCompact, SessionStart, Stop, a prompt or its end); specs/round-five.md C2
  unseen?: true                // it finished, or asked a question, while it wasn't the chat on screen, and hasn't been opened since (round five F3)
}

/** A chat that was open when the app last closed (specs/next-four.md C). id is app-made; the session id stays in main. */
export interface ResumableChat { id: string; root: string; repo: string; title: string; closedAt: number; paused?: true }   // paused = the user pressed Pause; listed first

// A Bash command a chat ran (docs/api.md §2 Chats, §3). In memory only.
export interface ChatCommand {
  id: string                   // the hook's tool_use_id
  command: string              // max 500 chars
  description?: string         // max 200 chars; absent when empty
  background: boolean          // run_in_background: no duration shown
  startedAt: number            // epoch ms (main's clock when PreToolUse arrived)
  endedAt?: number             // absent while running
  ok?: boolean                 // undefined while running; false after PostToolUseFailure
  output?: string              // max 4096 chars, the END kept; absent when none
  agentId?: string             // present when a subagent ran it: its agent_id
  agent?: string               // ...and its agent_type ('subagent' if the hook had none)
}

// A subagent a chat ran (docs/api.md §2 Chats, §3 Subagent tracking). In memory only.
export interface ChatSubagent {
  id: string                   // the hook's agent_id
  type: string                 // agent_type, max 100 chars; 'subagent' if absent
  description?: string         // the Agent tool's description, max 200 chars; absent when unknown
  background: boolean          // launched with run_in_background (the tool returned status async_launched)
  state: 'running' | 'done' | 'stopped'   // stopped = the chat exited, or its turn was interrupted, while it ran
  startedAt: number            // epoch ms (SubagentStart)
  endedAt?: number             // absent while running
  report?: string              // its final message (SubagentStop last_assistant_message), markdown, first 16,384 chars; absent when none
  running?: { text: string; since: number }   // its latest-started in-flight Bash command, like Chat.running; absent when none
  doing?: { text: string; since: number }     // its latest tool call that isn't Bash, while it runs: 'Read src/x.ts', 'Grep "foo"', else the tool's name; max 120 chars, control and bidi characters made visible (round five C3)
}

// A file a chat's Edit, MultiEdit, Write or NotebookEdit calls changed (docs/api.md §13 C4). In memory only.
export interface ChatFile {
  path: string                 // relative to the chat's folder (its copy's, when it has one), '/' separators; never a hidden name
  at: number                   // epoch ms of the latest edit
  count: number                // successful edits so far
  agent?: string               // the agent_type of the subagent that made the latest edit; absent for the main agent
}

export interface AppState {
  roots: Root[]                // v2: extra roots oldest first, then the default root last (replaces reposRoot)
  entries: Root[]              // rail entries claude, skills, agents, plugins (in that order); isDefault = no folder chosen
  claudeFound: boolean         // false -> show the PATH banner, disable every new-chat control; true until the launch check has run
  status: { on: boolean; reason?: string }   // on=false -> "Chat status is off: <reason>" banner
  lowMemory: boolean           // macOS reports memory pressure (sampled with the chats' memory every 15 s); round five B2
}

/** Settings added 2026-12-28 (specs/usage-settings.md 3), saved in roots.json; only a non-default value is written. */
export interface Settings {
  ownCopy: boolean                   // New chat forms start with Own copy ticked. Default false
  finishNotice: boolean              // macOS notification when a chat finishes. Default true (off = roots.json `noFinishNotice`)
  answerNotice: boolean              // macOS notification when a chat needs an answer (a question, a permission request). Default true (off = `noAnswerNotice`)
  crashNotice: boolean               // ... when a chat crashes. Default true (off = `noCrashNotice`)
  stuckNotice: boolean               // ... when a chat is marked stuck. Default true (off = `noStuckNotice`)
  heavyNotice: boolean               // ... when a chat is heavy on memory. Default true (off = `noHeavyNotice`)
  limitNotice: boolean               // ... when a plan limit reaches 80% and 95%. Default true (off = `noLimitNotice`); round five B1
  sound: boolean                     // notifications play the macOS sound. Default true (off = `noSound`)
  stuckMinutes: 0 | 10 | 20 | 30     // quiet minutes before a Working chat is marked stuck; 0 = never. Default 10
  keepAwake: boolean                 // hold the Mac awake while a chat is Working. Default true (off = `noKeepAwake`)
  termFontSize: 12 | 13 | 14 | 15 | 16   // every terminal. Default 13
  startTab: 'chats' | 'projects'     // the tab shown at launch. Default 'chats'
}

/** One plan limit as Claude Code last reported it. */
export interface UsageLimit {
  used: number       // percent of the window used, 0-100
  resetsAt: number   // Unix epoch seconds
}

/** The Usage page's data (specs/usage-settings.md 1). */
export interface Usage {
  limits: { fiveHour?: UsageLimit; sevenDay?: UsageLimit; asOf?: number }   // a window is absent until a chat reports it and once its resetsAt has passed; asOf = epoch ms of the last report
  days: Array<{ date: string; tokens: Record<string, number> }>             // exactly 30 calendar days (YYYY-MM-DD) oldest first, ending at `through`; [] when Claude Code's stats file can't be read
  through?: string                                                          // the last day Claude Code has counted (YYYY-MM-DD)
}

/** Settings: what New chat starts. */
export interface NewChatSettings {
  agent: string    // the chosen agent's id
  model: string    // for Claude Code: an alias or full model id; '' = Claude Code's own default
  agents: Array<{ id: string; name: string; found: boolean }>   // found = its command is on the login PATH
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
  | 'GH_MISSING'            // github: gh not found (clone call; the list uses state 'gh_missing')
  | 'GH_SIGNED_OUT'         // github: gh exit code 4 during a clone
  | 'UNKNOWN_GITHUB_REPO'   // github: id is not in main's last successful list
  | 'CLONE_IN_PROGRESS'     // github: that repo is already cloning
  | 'TARGET_EXISTS'         // github: <default root>/<name> already exists
  | 'CLONE_FAILED'          // github: gh exited non-zero or timed out; message = last stderr line
  | 'CLONE_CANCELLED'       // github: app quit while the clone ran
export interface TerminalInfo {
  id: string     // UUID; works with the pty* calls
  title: string  // 'zsh', 'zsh 2'… or the user's rename (1–40 chars)
  group: string  // shells with the same group show side by side (split)
}

export interface TerminalLink {
  path: string   // repo-relative, confined like readFile
  line?: number  // 1-based, from a :line or (line,col) suffix
}

export interface DirEntry {
  name: string
  kind: 'dir' | 'file'         // a symlink reports the kind of its target; a broken symlink is 'file'
  isSymlink: boolean
}
export type DirListing =
  | { state: 'ok'; entries: DirEntry[]; truncated: number }   // dirs first, then files, each case-insensitive; max 1,000 entries; truncated = how many more were not returned
  | { state: 'gone' | 'unreadable' | 'outside' | 'invalid' }
export type FileContent =
  | { state: 'text'; text: string; truncated: boolean }       // text = first 256KB (bytes) decoded UTF-8 with replacement; truncated = file was larger
  | { state: 'image'; mime: string; data: string }              // base64; png/jpg/jpeg/gif/webp/svg by extension, up to 10 MB (svg: image/svg+xml)
  | { state: 'binary' | 'gone' | 'unreadable' | 'outside' | 'invalid' }
// docs/api.md §2 Git
export type GitFileStatus = 'M' | 'A' | 'D' | 'R' | 'U' | '!'   // U = untracked, ! = merge conflict (never staged)
export interface GitChange { path: string; status: GitFileStatus; staged: boolean }   // repo-relative, '/' separators; renames give the new path
export interface GitCommit { hash: string; parents: string[]; subject: string; body?: string; author: string; date: string; refs: string[] }   // date ISO 8601; parents = full hashes, first parent first
export type GitState =
  | { state: 'ok'; branch: string | null; upstream: string | null; ahead: number; behind: number; hasRemote: boolean; changes: GitChange[]; commits: GitCommit[]
      head: string | null; upstreamHead: string | null; mergeBase: string | null
      merging: boolean }   // a merge is under way (MERGE_HEAD): Commit concludes it even with nothing staged   // api.md §14: full hashes of HEAD, of the upstream branch, and of the commit both share; null = none
  | { state: 'not-git' | 'gone' | 'invalid' | 'unavailable' }
export type GitResult = { ok: true } | { ok: false; message: string }
/** api.md §14. `all`: stage every listed unstaged change first. `amend`: replace the last commit; an empty message then keeps its message. */
export interface GitCommitOptions { all?: boolean; amend?: boolean }
/** api.md §14: what one commit changed against its first parent. `files`: hidden ones left out, a rename under its new path. */
export type GitCommitFiles =
  | { state: 'ok'; files: { path: string; status: GitFileStatus }[]; added: number; removed: number }
  | { state: 'gone' | 'invalid' | 'unavailable' }
export type WriteResult = { ok: true } | { ok: false; message: string; conflict?: true }   // conflict: the file no longer holds `base`; nothing was written
/** A Files tree operation (api.md §2 Files). `paths`: the repo-relative paths made or moved; with a failure, the ones done before it. */
export type FileOpResult = { ok: true; paths: string[] } | { ok: false; message: string; paths?: string[] }
// docs/api.md §2 Roots: a card on the Skills / Agents / Plugins page
export interface EntryItem {
  name: string
  description: string | null   // plain text, max 300 chars
  file: string | null          // path relative to the entry folder, for readFile(<id>, <EntryName>, file); null = nothing to preview
  group: string | null         // agents only: the subfolder the .md is in (first path segment of `file`, also when symlinked out); null for top-level agents, skills, plugins
}
export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: ErrorCode; message: string } }

// docs/api.md §7: GitHub tab
export interface GitHubRepo {
  nameWithOwner: string        // 'owner/name'; the repo id, the only thing the renderer sends back
  name: string
  description: string | null   // plain text, control chars removed, max 300 chars
  isPrivate: boolean
  isFork: boolean
  isArchived: boolean
  pushedAt: number | null      // epoch ms; null = never pushed
  local: string | null         // name of the matching default-root project (may differ from `name`), else null
  blocked: 'folder_exists' | 'hidden_name' | 'root_unavailable' | null   // why Clone is unavailable; only when local is null
  cloning: boolean             // a clone of this repo is running in main
}
export interface GitHubStarList {
  name: string                 // control chars removed, trimmed, max 100 chars; never empty
  repos: string[]              // nameWithOwner ids present in `repos`, deduped, in `repos` order; may be empty
}
export type GitHubList =
  | { state: 'ok'; owner: string | null; repos: GitHubRepo[]; lists: GitHubStarList[] }   // owner = owner part of the first repo's nameWithOwner, null if empty; repos sorted by main; lists = the account's GitHub lists in GitHub's order, [] if none or the lists call failed
  | { state: 'gh_missing' | 'signed_out' }
  | { state: 'error'; message: string }
export interface GitHubCloneResult {
  project: string              // folder name under the default root
  desktop: 'opened' | 'not_installed' | 'failed'
  desktopMessage?: string      // present only when desktop === 'failed'
}

// docs/api.md §9: browser tools for chats. browserId = a Browser's UUID: Chat.browserId, or the project Browser's until a chat takes it over
export type BrowserTabRef = { browserId: string; tabId: number }
export type BrowserActive = BrowserTabRef
// device: 'desktop' or a DEVICES key (browser_open; main validates it); absent = leave the tab's device alone
export type BrowserEnsure = { browserId: string; url?: string; newTab?: boolean; tabId?: number; device?: DeviceId | 'desktop'; landscape?: boolean; show?: boolean }  // show (main → renderer, only with url): Settings Show browsers is on, so bring that Browser on screen

// docs/api.md §9 Devices: the Browser tab's device picker. Portrait CSS px; main emulates them over the DevTools protocol.
export interface Device { name: string; w: number; h: number; dpr: number; ua: string; platform: string }
export const DEVICES = {
  iphone15: { name: 'iPhone 15', w: 393, h: 852, dpr: 3, platform: 'iPhone', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  iphonese: { name: 'iPhone SE', w: 375, h: 667, dpr: 2, platform: 'iPhone', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  ipadair: { name: 'iPad Air', w: 820, h: 1180, dpr: 2, platform: 'iPad', ua: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  ipadmini: { name: 'iPad mini', w: 744, h: 1133, dpr: 2, platform: 'iPad', ua: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  pixel8: { name: 'Pixel 8', w: 412, h: 915, dpr: 2.625, platform: 'Android', ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36' }
} satisfies Record<string, Device>
export type DeviceId = keyof typeof DEVICES
/** device null = Desktop (no emulation). */
export type BrowserEmulate = BrowserTabRef & { device: DeviceId | null; landscape: boolean }

// ---- Top ten (specs/top-ten.md, docs/api.md §10)
export interface AskQuestion { question: string; header: string; multiSelect: boolean; options: { label: string; description: string }[] }   // display text; answers go back as option indexes
export interface GitDiffLine { kind: ' ' | '+' | '-' | '@'; old?: number; new?: number; text: string }   // '@' = a hunk header or, in a copy's diff, a file header
export type GitDiff =
  | { state: 'ok'; lines: GitDiffLine[]; truncated: boolean }   // truncated: over 256 KB, the start is shown
  | { state: 'binary' | 'none' | 'gone' | 'invalid' | 'unavailable' }   // none = nothing changed any more
export interface GitCount { root: string; name: string; changed: number; ahead: number; behind: number }   // changed = distinct paths; behind = as of the last fetch
export interface EndedChat { id: string; repo: string; title: string; wasWorking: boolean }   // id = the ended chat's; for undoEnd
export interface Suggestion { id: string; root: string; repo: string; title: string; reason: string; prompt: string; from: string; at: number }   // from = title of the chat that suggested it
/** A chat's own copy of a repo: a git worktree the app made. */
export interface Copy {
  id: string                   // app-made UUID, the only thing the renderer sends back
  root: string
  repo: string
  branch: string
  chatId: string | null        // the open chat in it; null = kept after its chat ended
  title: string                // that chat's title
  changed: number              // uncommitted paths in the copy
  commits: number              // commits on its branch that the repo's current branch lacks
  ignored: number              // ignored files and folders in it, node_modules aside: Discard deletes them too
  links: number                // secrets files of the repo linked into it (not counted in changed or ignored)
  setUp?: true                 // Set up was pressed for it
  install?: string             // the command Set up would type (the button's tooltip); absent when none or once set up
}
export type MergeResult = { ok: true } | { ok: false; reason: 'needs_message' | 'conflict' | 'repo_dirty' | 'failed'; message: string; files?: string[] }   // files: the clashing paths with 'conflict'; with 'repo_dirty' the repo's own uncommitted files the merge would overwrite (max 50)
/** Run this repo's command in its shell (specs/round-four.md 8). url: a localhost address that shell printed. */
export interface RunState { running: boolean; url: string | null }

// docs/api.md §2: the shape of window.agentControl
export interface AgentControlApi {
  refresh(): Promise<{ projects: Project[]; appState: AppState }>
  getProjectDocs(root: string, repo: string): Promise<ProjectDocs>
  listRoots(): Promise<Root[]>
  addRoot(): Promise<Result<{ root: Root; added: boolean }>>   // added=false: duplicate, root is the existing one
  removeRoot(rootId: string): Promise<Result<Root[]>>          // resolves to the updated list; default/unknown id: no-op
  setEntryFolder(id: string, reset?: boolean): Promise<Result<Root[]>> // folder dialog for a rail entry, or reset to its default; resolves to AppState.entries
  listEntryItems(id: string): Promise<EntryItem[]>                     // 'hq' | 'skills' | 'agents' | 'plugins'; never rejects
  // copy (a Copy.id, optional last argument of several calls below): act on that copy's folder instead of the repo's; an id main doesn't hold gives the call's invalid result
  listDir(root: string, repo: string, relDir: string, copy?: string): Promise<DirListing>
  readFile(root: string, repo: string, relPath: string, copy?: string): Promise<FileContent>
  writeFile(root: string, repo: string, relPath: string, text: string, base?: string): Promise<WriteResult>  // base: the text the edit started from; omitted = overwrite whatever is there
  fileUrl(root: string, repo: string, relPath: string): Promise<string | null>   // agent-file:// URL for the browser webview; null if invalid
  // The Files tree's operations (specs/file-explorer.md pass 2). None replaces a file or deletes one for good.
  createEntry(root: string, repo: string, relDir: string, name: string, kind: 'file' | 'dir', copy?: string): Promise<FileOpResult>   // name may be a/b/c.txt
  renameEntry(root: string, repo: string, relPath: string, newName: string, copy?: string): Promise<FileOpResult>
  moveEntries(root: string, repo: string, relPaths: string[], destDir: string, asCopy: boolean, copy?: string): Promise<FileOpResult>
  trashEntries(root: string, repo: string, relPaths: string[], copy?: string): Promise<FileOpResult>   // to the macOS Trash
  revealEntry(root: string, repo: string, relPath: string, copy?: string): Promise<void>                // Reveal in Finder; '' = the project folder
  copyEntryPath(root: string, repo: string, relPath: string, relative: boolean, copy?: string): Promise<void>   // onto the clipboard
  openEntry(root: string, repo: string, relPath: string, copy?: string): Promise<boolean>   // round five D3: open a document or media file in its default app; false = refused (kind not allowed, hidden, a link out) or it failed
  listFiles(root: string, repo: string, copy?: string): Promise<string[]>                   // round five D1: git's tracked and untracked-not-ignored files, hidden names left out, max 20,000; [] when git can't list
  gitStatus(root: string, repo: string, copy?: string): Promise<GitState>
  gitCommit(root: string, repo: string, message: string, copy?: string, opts?: GitCommitOptions): Promise<GitResult>   // api.md §14: commits what is staged; nothing staged and no `all` -> 'There are no staged changes to commit.'
  gitStage(root: string, repo: string, paths: string[], copy?: string): Promise<GitResult>     // api.md §14: each path must be an unstaged row gitStatus lists now
  gitUnstage(root: string, repo: string, paths: string[], copy?: string): Promise<GitResult>   // ... a staged row
  gitIgnore(root: string, repo: string, paths: string[], copy?: string): Promise<GitResult>    // Add to .gitignore: appends the paths (unstaged rows) to <repo>/.gitignore
  gitSync(root: string, repo: string): Promise<GitResult>                                      // gitPull, then gitPush; in the repo only
  gitFetch(root: string, repo: string): Promise<GitResult>                                     // git fetch --all; in the repo only
  gitLog(root: string, repo: string, skip: number, copy?: string): Promise<GitCommit[]>        // the Graph's next 50 commits after the first `skip`; [] when there are none or git fails
  gitCommitFiles(root: string, repo: string, hash: string, copy?: string): Promise<GitCommitFiles>   // hash as for gitShow
  gitPush(root: string, repo: string): Promise<GitResult>
  gitPull(root: string, repo: string): Promise<GitResult>                                 // round five A2: git pull --ff-only, in the repo only
  gitDiscard(root: string, repo: string, path: string, copy?: string): Promise<GitResult>  // round five A3: path must be one gitStatus lists now; tracked -> restored, untracked or added -> the Trash. The renderer asks first
  gitShow(root: string, repo: string, hash: string, copy?: string, path?: string): Promise<GitDiff>   // round five A4: that commit's diff, a '@' file header before each file; hash = the full hash of a commit HEAD or its upstream reaches; path (api.md §14) = only that file
  gitDiff(root: string, repo: string, path: string, staged: boolean, copy?: string): Promise<GitDiff>   // path must be one gitStatus lists now
  gitDiffAll(root: string, repo: string, copy?: string, staged?: boolean): Promise<GitDiff>   // everything uncommitted, a '@' file header before each file; hidden files left out; staged (api.md §14): true = only what is staged, false = only what is not
  gitCounts(): Promise<GitCount[]>                                                        // listed projects git could read; never fetches
  startChat(root: string, repo: string, name?: string, prompt?: string, browserId?: string, ownCopy?: boolean): Promise<Result<Chat>>  // browserId: the project Browser this chat takes over (§9)
  endChat(chatId: string): Promise<void>
  dismissChat(chatId: string): Promise<void>
  listResumable(): Promise<ResumableChat[]>
  onResumableChanged(cb: () => void): Unsubscribe
  resumeChat(id: string): Promise<Result<Chat>>
  dismissResumable(id: string): Promise<void>
  listChats(): Promise<Chat[]>
  answerPermission(chatId: string, askId: string, allow: boolean): Promise<boolean> // false: that ask is no longer open
  answerQuestion(chatId: string, askId: string, picks: number[][]): Promise<boolean>   // picks[i] = chosen option indexes of questions[i]
  sendToChat(chatId: string, text: string, from?: { path: string; line?: number; endLine?: number }): Promise<boolean>   // pasted, never submitted
  onChatEnded(cb: (e: EndedChat) => void): Unsubscribe                 // End chat (or Hand off) ended a chat undoEnd can bring back
  undoEnd(id: string): Promise<Result<Chat>>
  listSuggestions(): Promise<Suggestion[]>                             // oldest first
  onSuggestionsChanged(cb: (list: Suggestion[]) => void): Unsubscribe
  startSuggestion(id: string): Promise<Result<Chat>>                   // main holds the prompt; removes the card once started
  dismissSuggestion(id: string): Promise<void>
  listCopies(root: string, repo: string): Promise<Copy[]>
  onCopiesChanged(cb: () => void): Unsubscribe                         // refetch listCopies
  copyDiff(id: string): Promise<GitDiff>                               // everything the copy changed, commits and uncommitted
  mergeCopy(id: string, message?: string): Promise<MergeResult>        // message commits the copy's uncommitted work first
  discardCopy(id: string): Promise<GitResult>                          // the renderer asks first; refused while a chat is open in it
  fixConflict(id: string): Promise<boolean>                            // types and submits the fix request in the copy's chat; false = no chat there or it can't take text
  setUpCopy(id: string, command: string): Promise<boolean>             // types the repo's install command into the copy's Terminal; command = Copy.install as shown; false = none found, or it is no longer that command
  pauseChat(chatId: string): Promise<boolean>                          // stops its process and lists it under Resume as Paused; false = not allowed now
  pauseIdle(): Promise<number>                                         // round five B3: pauses every chat canPause allows whose status began 10 min ago or more, except the viewed one; resolves to how many
  runState(root: string, repo: string, copy?: string): Promise<RunState>
  runStart(root: string, repo: string, command: string, copy?: string): Promise<Result<{ id: string }>>  // types Run this repo's command into the project's (or copy's) shell; id = that shell
  runStop(root: string, repo: string, copy?: string): void             // Ctrl+C to that shell
  runRestart(root: string, repo: string, copy?: string): void
  onRunChanged(cb: (m: { root: string; repo: string; copy?: string }) => void): Unsubscribe   // refetch runState
  handOff(chatId: string): Promise<boolean>                            // asks the chat for its summary; false = it can't take text now
  onHandedOff(cb: (m: { from: string; chat: Chat }) => void): Unsubscribe
  setViewedChat(chatId: string | null): void
  onChatsChanged(cb: (chats: Chat[]) => void): Unsubscribe
  chatCommands(chatId: string): Promise<ChatCommand[]>                 // oldest to newest, running included; unknown chat: []
  onChatCommandsChanged(cb: (chatId: string) => void): Unsubscribe     // refetch chatCommands(chatId)
  chatSubagents(chatId: string): Promise<ChatSubagent[]>               // oldest to newest, running included; unknown chat: []
  onChatSubagentsChanged(cb: (chatId: string) => void): Unsubscribe    // refetch chatSubagents(chatId)
  chatFiles(chatId: string): Promise<ChatFile[]>                       // round five C4: newest edit first, max 200; unknown chat: []
  onChatFilesChanged(cb: (chatId: string) => void): Unsubscribe        // refetch chatFiles(chatId)
  chatAgents(chatId: string): Promise<string[]>                        // agent names that chat can run (user + its repo's .claude/agents); unknown chat: []
  onOpenChat(cb: (chatId: string | null) => void): Unsubscribe
  openTerminal(root: string, repo: string, copy?: string): Promise<Result<{ id: string }>>  // the project's first live shell, or a new one; its id works with the pty* calls
  newTerminal(root: string, repo: string, splitOf?: string, copy?: string): Promise<Result<{ id: string }>>  // always a new shell; splitOf joins that shell's group
  listTerminals(root: string, repo: string, copy?: string): Promise<TerminalInfo[]>  // the project's live shells, creation order
  renameTerminal(id: string, title: string): void
  killTerminal(id: string): void                                      // onTerminalExited fires
  resolveTerminalLink(root: string, repo: string, text: string, cwd?: string, copy?: string): Promise<TerminalLink | null>  // a path printed in a terminal -> a confined repo file
  onTerminalExited(cb: (id: string) => void): Unsubscribe
  ptyScrollback(chatId: string): Promise<{ data: string; end: number }>
  ptyWrite(chatId: string, data: string): void
  pathForFile(file: File): string
  ptyResize(chatId: string, cols: number, rows: number): void
  onPtyData(chatId: string, cb: (data: string, end: number) => void): Unsubscribe
  getAppState(): Promise<AppState>
  onAppStateChanged(cb: (state: AppState) => void): Unsubscribe
  getOpenAtLogin(): Promise<boolean>
  setOpenAtLogin(value: boolean): Promise<boolean>
  getChrome(): Promise<boolean>                    // Settings: Chats use Chrome (roots.json `chrome`)
  setChrome(value: boolean): Promise<boolean>      // resolves to the saved value (unchanged if the save failed)
  getShowBrowser(): Promise<boolean>               // Settings: Show browsers Claude opens (roots.json `showBrowser`)
  setShowBrowser(value: boolean): Promise<boolean> // resolves to the saved value (unchanged if the save failed)
  getNewSubagent(): Promise<boolean>               // Settings: New subagent box (on unless roots.json `noNewSubagent`)
  setNewSubagent(value: boolean): Promise<boolean> // resolves to the saved value (unchanged if the save failed)
  getSettings(): Promise<Settings>                 // Settings added 2026-12-28
  setSetting<K extends keyof Settings>(key: K, value: Settings[K]): Promise<Settings>   // resolves to what is saved (unchanged if the key or value is invalid, or the save failed)
  onSettingsChanged(cb: (s: Settings) => void): Unsubscribe
  getUsage(): Promise<Usage>                       // never rejects
  onUsageChanged(cb: () => void): Unsubscribe      // a plan limit changed: refetch getUsage()
  getNewChat(): Promise<NewChatSettings>           // Settings: Coding agent and Claude model
  setAgent(id: string): Promise<string>            // resolves to the saved id (unchanged if unknown, not installed or the save failed)
  setModel(model: string): Promise<string>         // resolves to the saved model (unchanged if invalid or the save failed)
  listGitHubRepos(): Promise<GitHubList>                               // never rejects
  cloneGitHubRepo(nameWithOwner: string): Promise<Result<GitHubCloneResult>>
  onBrowserOpen(cb: (m: { chatId: string; url: string; show: boolean }) => void): Unsubscribe  // a chat ran `open <http(s) url>`
  onBrowserEscape(cb: () => void): Unsubscribe                           // Esc pressed inside the Browser webview
  onBrowserEnsure(cb: (m: BrowserEnsure) => void): Unsubscribe           // §9: a chat's browser tool needs its Browser (mount hidden, open url)
  browserRegister(m: BrowserTabRef & { root: string; repo: string; webContentsId: number }): void    // §9: a tab's webview attached
  browserUnregister(m: BrowserTabRef): void                              // §9: tab closed
  browserActive(m: BrowserActive): void                                  // §9: that Browser's selected tab
  browserEmulate(m: BrowserEmulate): void                                // §9 Devices: emulate a device in that tab, or Desktop (device null)
  browserPoint(m: BrowserTabRef): Promise<{ what: string } | null>       // §9 Point: the user clicks an element; null = cancelled or the page went away
  browserPointCancel(m: BrowserTabRef): void                             // ends the pick and forgets what was picked
  browserPointSend(m: BrowserTabRef, note: string): Promise<'sent' | 'held' | 'failed'>  // types the note into the chat that owns the Browser; held = until its permission prompt is answered
}
