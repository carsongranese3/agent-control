import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, Notification, powerMonitor, powerSaveBlocker, protocol, session, shell, Tray, webContents, type IpcMainInvokeEvent } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DEVICES, type AppState, type Chat, type ErrorCode, type GitCommit, type GitResult, type NewChatSettings, type Result, type Root, type TerminalInfo } from '../shared/types'
import { canPause, idleChats, laneOf, memText, statusLabel, stuckText } from '../shared/status'
import { ChatManager, KILL_MS } from './chats'
import { MEMORY_MS, sampleMemory, type MemRow } from './procs'
import { readProjectDocs } from './docs'
import { AGENTS, captureLoginEnv, claudeVersion, findAgent, findClaude, isAgentId, isModel, newerHooks, withoutClaudeSession } from './env'
import { createCopies, installCommand } from './copies'
import { createGit } from './git'
import { createRunTracker, validCommand, type RunTracker } from './run'
import { createGitHub } from './github'
import { OpenChats, type OpenRecord } from './resume'
import { line, Suggestions } from './suggest'
import { EndedChats } from './undo'
import { createEntry, entryPath, moveEntries, openablePath, renameEntry, trashEntries } from './fileOps'
import { agentNames, areaGrants, confine, discoverProjects, displayPath, listDir, listEntryItems, readFile, resolveArea, resolveLink, resolveRepo, withGrantFiles, writeFile, type Resolved } from './repos'
import { checkNewRoot, ENTRY_IDS, RootStore, rootState, flagsFor, type EntryId } from './roots'
import { isLocalDev } from './localDev'
import { deviceOf, emulate, isDeviceId } from './devices'
import { cancelPick, isPicking, pick, plain, pointMessage, type Picked } from './point'
import { createCaller, HANDOFF_MAX, Registry, startMcp, SYSTEM_PROMPT, SYSTEM_PROMPT_CHROME, showBrowserPrompt, watchConsole, watchNetwork, type McpServer } from './mcp'
import { startSocket } from './socket'
import { pasteOf } from './sendTo'
import { ASK_HOOK_TIMEOUT_S, startAsks, visible } from './asks'
import { contextFromTranscript, isUuid, modelFromTranscript, OPEN_URL, readTranscript, STATUS_LINE, titleFromTranscript } from './status'
import { contextOf, createLimits, readStats, readStatusLine } from './usage'
import { limitNotice, trayLines } from './tray'

const TEST = process.env.NODE_ENV === 'test' && !app.isPackaged
if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => showWindow())
const REPOS_ROOT = (TEST && process.env.AGENT_CONTROL_REPOS_ROOT) || join(homedir(), 'dev', 'GitHub')
const real = (p: string) => { try { return realpathSync(p) } catch { return p } }
// Rail entries (api.md §2): reserved root ids, one project each, folder chosen by the user or a default. Not user roots.
const CLAUDE_DIR = (TEST && process.env.AGENT_CONTROL_CLAUDE_DIR) || join(homedir(), '.claude')
const HQ_DIR = (TEST && process.env.AGENT_CONTROL_HQ_DIR) || join(homedir(), 'hq')
const ENTRY_NAMES: Record<EntryId, string> = { hq: 'HQ', claude: 'Claude', skills: 'Skills', agents: 'Agents', plugins: 'Plugins' }
const isEntry = (r: unknown): r is EntryId => (ENTRY_IDS as readonly unknown[]).includes(r)
// HQ defaults to ~/hq; Skills/Agents/Plugins default to that subfolder of the Claude folder, chosen or not.
const entryDir = (id: EntryId): string => store.entry(id) ?? (id === 'hq' ? HQ_DIR : id === 'claude' ? CLAUDE_DIR : join(entryDir('claude'), id))
const entryRoots = (): Root[] => ENTRY_IDS.map((id) => {
  const p = entryDir(id)
  return { id, path: p, display: displayPath(p), isDefault: !store.entry(id), state: rootState(p) }
})
let store: RootStore // created in whenReady (needs userData)
let openChats: OpenChats | undefined // the same; open-chats.json (resume after a restart)
let limits: ReturnType<typeof createLimits> // the same; usage.json
let setupDone!: () => void
const setupPromise = new Promise<void>((r) => (setupDone = r))
const RES = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'resources')
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Notification', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop']

app.setName('Agent Control')
// api.md §8: the browser webview's file scheme. Privileged before ready; handled only on the browser session.
protocol.registerSchemesAsPrivileged([{ scheme: 'agent-file', privileges: { standard: true, secure: true, supportFetchAPI: true } }])
const BROWSER_PARTITION = 'persist:browser'
const WEB_OK = new Set(['http:', 'https:', 'agent-file:'])
// One origin per project: agent-file://<hash of root|repo>/<path>. Filled by files:url, so unknown hosts 404.
const fileHosts = new Map<string, { root: string; repo: string }>()
const urlProto = (u: string) => { try { return new URL(u).protocol } catch { return '' } }

let win: BrowserWindow | null = null
let tray: Tray | null = null
let loginEnv: Record<string, string> = {}
let envKnown = false // the login shell has answered (or failed); before that nothing can say claude is missing
let claudeFound = true // until checked, so launch doesn't warn or block New chat; startChat waits
let status: AppState['status'] = { on: false, reason: 'Starting' }
let settingsFile = ''
let socketPath = ''
let viewedChat: string | null = null
let quitting = false
let mcp: McpServer | null = null // api.md §9; null = MCP off
let mcpDir = ''
const registry = new Registry()

// ---- test-only surface (api.md §4)
const T = {
  notifications: [] as Array<{ id: string; chatId: string; title: string; body: string; withdrawn: boolean; click(): void }>,
  trayTitle: '',
  get trayMenu() { return trayItems().flatMap((i) => i.label ?? []) }, // the labels the right-click menu would show now, separators left out
  trayClick: (label: string) => trayItems().find((i) => i.label === label)?.click?.(),
  loginItemCalls: [] as Array<{ openAtLogin: boolean }>,
  quitDialog: { answer: 'cancel' as 'quit' | 'cancel', shown: [] as string[] },
  folderDialog: { answer: null as string | null, shown: 0 },
  terminalAsk: { answer: null as 'allow' | 'deny' | null, shown: [] as string[], waitMs: 5 * 60_000, coolMs: 60_000 }, // null = not answered yet
  github: { desktopInstalled: true, opened: [] as string[] },
  files: { trashed: [] as string[], revealed: [] as string[], copied: [] as string[] }, // the Files tree's Trash, Finder and clipboard stand-ins
  opened: [] as string[], // Open in default app: the real paths that would have been opened
  chatPids: () => chats.pids(),
  memory: (rows: MemRow[], pressure: boolean) => memorySample(rows, pressure), // stands in for the 15 s sample, which doesn't run under test
  backdate: (id: string, ms: number) => { const c = chats.get(id); if (c) { c.statusSince -= ms; win?.webContents.send('chats:changed', chats.list()) } }, // as if its status began `ms` earlier (Pause idle chats)
  shellPids: () => shells.pids(),
  trayShow: () => showWindow(),
  requestQuit: () => app.quit(),
  awake: () => awake !== null && powerSaveBlocker.isStarted(awake)
}
if (TEST) (globalThis as Record<string, unknown>).__agentControlTest = T
let testLoginFlag = false

// ---- GitHub tab (api.md §7). Under test the real gh, GitHub Desktop and openExternal are never touched.
let envReady!: () => void
const envPromise = new Promise<void>((r) => (envReady = r))
const gh = createGitHub({
  root: REPOS_ROOT, test: TEST, ready: envPromise, env: () => loginEnv,
  desktopInstalled: () => (TEST ? T.github.desktopInstalled : !!app.getApplicationNameForProtocol('x-github-client://')),
  openDesktop: async (url) => { if (TEST) { T.github.opened.push(url); return } await shell.openExternal(url) }
})

const git = createGit({ ready: envPromise, env: () => loginEnv })
let copies: ReturnType<typeof createCopies> | undefined // chats' own copies of a repo (copies.ts); created in whenReady

// ---- chats
const live = new Map<string, Notification>()
const inNeedsLane = (c: Chat) => laneOf(c) === 'answer' || laneOf(c) === 'finished'

// While a chat is Working the Mac doesn't go to sleep on its own (the screen may; closing the lid still does).
let awake: number | null = null
function syncAwake() { keepAwake(store.settings.keepAwake && chats.list().some((c) => c.status === 'working')) }
function keepAwake(on: boolean) {
  if (on === (awake !== null)) return
  if (on) awake = powerSaveBlocker.start('prevent-app-suspension')
  else { powerSaveBlocker.stop(awake!); awake = null }
}

/** `chat`: a chat, or for a notice about no chat (a plan limit) the key that a newer one of its kind replaces; its click only shows the window. */
function notify(chat: Chat | string, title: string, body: string) {
  const id = typeof chat === 'string' ? '' : chat.id, key = id || (chat as string)
  const click = () => { showWindow(); if (id) win?.webContents.send('chats:open', chats.get(id) ? id : null) }
  if (TEST) return void T.notifications.push({ id: randomUUID(), chatId: id, title, body, withdrawn: false, click })
  const n = new Notification({ title, body, silent: !store.settings.sound })
  n.on('click', click)
  live.get(key)?.close()
  live.set(key, n)
  n.show()
}

const chats: ChatManager = new ChatManager({
  onChange() {
    win?.webContents.send('chats:changed', chats.list())
    openChats?.titles(chats.list())
    copies?.titles(chats.list())
    syncAwake()
    const n = chats.list().filter(inNeedsLane).length
    tray?.setTitle(n > 0 ? String(n) : '')
    T.trayTitle = n > 0 ? String(n) : ''
    flushHeld()
  },
  onCommandsChanged: (chatId) => win?.webContents.send('chats:commandsChanged', chatId),
  onSubagentsChanged: (chatId) => win?.webContents.send('chats:subagentsChanged', chatId),
  onFilesChanged: (chatId) => win?.webContents.send('chats:filesChanged', chatId),
  onData: (chatId, data, end) => win?.webContents.send('pty:data', { chatId, data, end }),
  isViewed: (id) => viewedChat === id && !!win?.isFocused() && win.isVisible(), // as for notifications: a chat behind a hidden or unfocused window isn't being read
  onNeedsYou(chat) {
    if (chat.status === 'exited') openChats?.failed(chat.id, chats.scrollback(chat.id).data)
    if (chat.status === 'exited') { failedBrowsers.set(chat.id, chat.browserId); dropMcp(chat.id); dropAsks(chat.id); dropPoints(chat.id) }
    if (quitting || (viewedChat === chat.id && win?.isFocused() && win.isVisible())) return // Q4: user is looking at it
    if (!store.settings[chat.status === 'exited' ? 'crashNotice' : laneOf(chat) === 'finished' ? 'finishNotice' : 'answerNotice']) return // Settings, Alerts
    const title = chat.status === 'exited' ? `${chat.repo} chat crashed` : laneOf(chat) === 'finished' ? `${chat.repo} finished` : `${chat.repo} needs an answer`
    const body = laneOf(chat) === 'finished' ? chat.title : `${statusLabel(chat)}: ${chat.title}`
    notify(chat, title, body)
  },
  onStuck(chat) {
    if (!store.settings.stuckNotice) return
    if (viewedChat === chat.id && win?.isFocused() && win.isVisible()) return
    notify(chat, `${chat.repo} may be stuck`, `${stuckText(chat.stuck!, Date.now())}: ${chat.title}`)
  },
  onHeavy(chat) {
    if (!store.settings.heavyNotice) return
    if (viewedChat === chat.id && win?.isFocused() && win.isVisible()) return
    notify(chat, `${chat.repo} is using ${memText(chat.mem!)}`, `Heavy on memory: ${chat.title}`)
  },
  onRemoved(chatId, chat, gone) {
    openChats?.ended(chatId)
    armed.delete(chatId)
    const copy = chat?.copy?.id
    if (copy && !quitting && !openChats?.usesCopy(copy)) { // once it can't be undone: gone if there is nothing in it, else kept. A paused chat's stays as it is
      copies?.left(copy)
      void gone.then(() => setTimeout(() => void copies?.tidy(copy), UNDO_MS + 100).unref())
    }
    dropMcp(chatId)
    quietUntil.delete(chatId)
    usedBrowsers.delete(failedBrowsers.get(chatId) ?? '') // the renderer gives it back to the project if this was its only chat
    failedBrowsers.delete(chatId)
    dropAsks(chatId)
    dropPoints(chatId)
    if (TEST) T.notifications.filter((n) => n.chatId === chatId).forEach((n) => (n.withdrawn = true))
    live.get(chatId)?.close()
    live.delete(chatId)
    if (viewedChat === chatId) viewedChat = null
  }
}, undefined, () => (TEST && Number(process.env.AGENT_CONTROL_STUCK_MS)) || store.settings.stuckMinutes * 60_000)
// Memory per chat (api.md §3 Memory): only while there are chats, and one sample at a time
let sampling = false
if (!TEST) setInterval(() => {
  if (sampling || !chats.openCount()) return
  sampling = true
  void sampleMemory().then((s) => memorySample(s.rows, s.pressure)).finally(() => { sampling = false })
}, MEMORY_MS).unref()
// AppState.lowMemory (round five B2) is the pressure of the last sample. Samples stop with the last chat, and the board shows it only beside chats' memory.
let lowMemory = false
function memorySample(rows: MemRow[], pressure: boolean) {
  chats.memory(rows, pressure)
  if (pressure === lowMemory) return
  lowMemory = pressure
  setState()
}


// Project terminals (api.md §2 Terminal): login shells cd'd into the project, several per project, alive until they exit or the app quits.
// Same pty plumbing as chats, but never on the board, no status, no notifications.
const shellMeta = new Map<string, { title: string; group: string; copy?: string }>() // shell id -> its tab title and split group; copy = it runs in that copy, listed apart from the repo's
const shellSeq = new Map<string, number>() // `${root}/${repo}/${copy}` -> shells started so far (for default titles)
const MAX_SHELLS = 10
// Run this repo (api.md §11 Dev server status): each shell's command marks, and the shell a run command was typed into. Memory only; both go with the shell.
const runMarks = new Map<string, RunTracker>()
const runs = new Map<string, { root: string; repo: string; copy?: string; command: string; seen?: true; again?: NodeJS.Timeout }>() // seen: the command started; again: Restart waits for it to end
function runChanged(id: string) {
  const r = runs.get(id)
  if (!r) return
  const on = !!runMarks.get(id)?.state().running
  if (on) r.seen = true
  else if (r.again) { clearTimeout(r.again); r.again = undefined; delete r.seen; shells.write(id, r.command + '\r') }
  else if (r.seen) runs.delete(id) // it ended: whatever is typed into that shell next is not the run
  win?.webContents.send('run:changed', { root: r.root, repo: r.repo, ...(r.copy !== undefined && { copy: r.copy }) })
}
const shells: ChatManager = new ChatManager({
  onChange() {},
  onData: (chatId, data, end) => { win?.webContents.send('pty:data', { chatId, data, end }); runMarks.get(chatId)?.feed(data) },
  onNeedsYou(c) { shells.end(c.id) }, // a non-zero exit: drop it like a clean one
  onRemoved(id) {
    const r = runs.get(id)
    runMarks.delete(id)
    if (r) { clearTimeout(r.again); r.again = undefined; runs.delete(id); win?.webContents.send('run:changed', { root: r.root, repo: r.repo, ...(r.copy !== undefined && { copy: r.copy }) }) }
    shellMeta.delete(id)
    win?.webContents.send('terminal:exited', id)
  }
})
const pty = (id: string) => (shells.get(id) ? shells : chats)
const shellsIn = (root: unknown, repo: unknown, copy?: unknown) => shells.list().filter((c) => c.root === root && c.repo === repo && shellMeta.get(c.id)?.copy === copy)

/** `copy` only picks the list: an id no shell was started with gives []. */
function listTerminals(root: unknown, repo: unknown, copy?: unknown): TerminalInfo[] {
  return shellsIn(root, repo, copy).flatMap((c) => { const m = shellMeta.get(c.id); return m ? [{ id: c.id, title: m.title, group: m.group }] : [] })
}

async function spawnShell(root: unknown, repo: unknown, splitOf?: unknown, copy?: unknown): Promise<Result<{ id: string }>> {
  const r = await resolveAt(root, repo, copy, true)
  if (!r.ok) return err(r.code, r.code === 'REPO_GONE' ? 'That repo is gone' : r.code === 'INVALID_ROOT' ? 'Unknown root' : r.code === 'INVALID_ARGUMENT' ? "This chat's own copy of the repo is gone" : 'Invalid repo')
  if (shellsIn(root, repo, copy).length >= MAX_SHELLS) return err('INVALID_ARGUMENT', 'Too many terminals')
  const id = randomUUID()
  const now = Date.now()
  const shell = (TEST && process.env.AGENT_CONTROL_TERMINAL_SHELL) || loginEnv.SHELL || '/bin/zsh'
  const name = basename(shell)
  // Shell integration (api.md §2 Terminal): zsh reads our ZDOTDIR files, bash our init file; both source the user's own first.
  const env: Record<string, string> = { ...loginEnv, TERM: 'xterm-256color' }
  let args = ['-l']
  if (name === 'zsh') {
    env.ZDOTDIR = join(RES, 'shell', 'zsh')
    if (loginEnv.ZDOTDIR) env.AGENT_CONTROL_ZDOTDIR = loginEnv.ZDOTDIR
    else delete env.AGENT_CONTROL_ZDOTDIR
  } else if (name === 'bash') args = ['--init-file', join(RES, 'shell', 'bash', 'init.sh')]
  const key = `${root}/${repo}/${copy ?? ''}`
  const n = (shellSeq.get(key) ?? 0) + 1
  runMarks.set(id, createRunTracker(() => runChanged(id))) // before the first output
  try {
    shells.start({ chat: { id, root: root as string, repo: repo as string, browserId: '', title: 'Terminal', startedAt: now, statusSince: now, status: 'working' },
      file: shell, args, cwd: r.path, env })
  } catch (e) { runMarks.delete(id); return err('SPAWN_FAILED', String((e as Error).message)) }
  shellSeq.set(key, n)
  const near = typeof splitOf === 'string' && shellsIn(root, repo, copy).some((c) => c.id === splitOf) ? shellMeta.get(splitOf) : undefined
  shellMeta.set(id, { title: n === 1 ? name : `${name} ${n}`, group: near?.group ?? id, ...(copy !== undefined && { copy: copy as string }) })
  return { ok: true, value: { id } }
}

const opening = new Map<string, Promise<Result<{ id: string }>>>() // one first shell per project or copy: a copy's folder is checked with git, which takes a moment
async function openTerminal(root: unknown, repo: unknown, copy?: unknown): Promise<Result<{ id: string }>> {
  const have = listTerminals(root, repo, copy)[0]
  if (have) return { ok: true, value: { id: have.id } }
  const key = JSON.stringify([root, repo, copy])
  const p = opening.get(key) ?? spawnShell(root, repo, undefined, copy).finally(() => opening.delete(key))
  opening.set(key, p)
  return p
}

/** A shell to type a command into: the first one with nothing running (a busy one would take it as input), else a new one. */
async function idleShell(root: unknown, repo: unknown, copy?: unknown): Promise<Result<{ id: string }>> {
  const all = listTerminals(root, repo, copy)
  const free = all.find((t) => !isRunning(t.id))
  return free ? { ok: true, value: { id: free.id } } : all.length ? spawnShell(root, repo, undefined, copy) : openTerminal(root, repo, copy)
}
/** The shell Run this repo last typed into for this project (or copy), while it lives. */
const runShell = (root: unknown, repo: unknown, copy?: unknown) => shellsIn(root, repo, copy).find((c) => runs.has(c.id))?.id
const isRunning = (id: string) => !!runMarks.get(id)?.state().running
async function runStart(root: unknown, repo: unknown, command: unknown, copy?: unknown): Promise<Result<{ id: string }>> {
  if (!validCommand(command)) return err('INVALID_ARGUMENT', 'Invalid command')
  const shell = await idleShell(root, repo, copy) // in the folder main resolved
  if (!shell.ok) return shell
  const id = shell.value.id
  clearTimeout(runs.get(id)?.again)
  runs.set(id, { root: root as string, repo: repo as string, ...(copy !== undefined && { copy: copy as string }), command })
  shells.write(id, command + '\r') // the pty buffers it until the shell reads
  runChanged(id)
  return shell
}
function runRestart(root: unknown, repo: unknown, copy?: unknown) {
  const id = runShell(root, repo, copy), r = id ? runs.get(id) : undefined
  if (!id || !r || r.again) return
  if (!isRunning(id)) { shells.write(id, r.command + '\r'); return }
  shells.write(id, '\x03')
  r.again = setTimeout(() => { r.again = undefined }, 5000) // still running after 5 s: nothing is typed into it
}

function appState(): AppState { return { roots: store ? store.list() : [], entries: store ? entryRoots() : [], claudeFound, status, lowMemory } }
let lastState = ''
function setState(patch: { claudeFound?: boolean; status?: AppState['status'] } = {}) {
  if (patch.claudeFound !== undefined) claudeFound = patch.claudeFound
  if (patch.status) status = patch.status
  const s = appState()
  const j = JSON.stringify(s)
  if (j !== lastState) { lastState = j; win?.webContents.send('app:stateChanged', s) }
}
const readLoginEnv = async () => withoutClaudeSession(TEST && process.env.AGENT_CONTROL_SHELL_ENV === 'inherit' ? (process.env as Record<string, string>) : await captureLoginEnv())
let recapturing = false
function recheckClaude() {
  if (!envKnown) return // whenReady checks once the launch capture is in; a second one here would only slow it
  const found = !!findClaude(loginEnv.PATH)
  setState({ claudeFound: found })
  // The launch-time capture can fail (slow shell at login → bare launchd PATH); re-read it while claude is missing.
  if (found || recapturing) return
  recapturing = true
  readLoginEnv().then((env) => { if (findClaude(env.PATH)) { loginEnv = env; setState({ claudeFound: true }) } })
    .finally(() => { recapturing = false })
}

const makeTitle = (p: string) => {
  const one = p.replace(/\s+/g, ' ').trim()
  return !one ? 'New chat' : one.length > 80 ? one.slice(0, 80) + '…' : one
}
const err = (code: ErrorCode, message: string): Result<never> => ({ ok: false, error: { code, message } })

const resolveIn = (root: unknown, repo: unknown): Resolved | { ok: false; code: 'INVALID_ROOT' } => {
  if (isEntry(root)) {
    if (repo !== ENTRY_NAMES[root] && root !== 'hq') return { ok: false, code: 'INVALID_REPO' }
    const d = entryDir(root)
    try { return statSync(d).isDirectory() ? (repo === ENTRY_NAMES[root] ? { ok: true, path: realpathSync(d) } : resolveArea(realpathSync(d), repo)) : { ok: false, code: 'REPO_GONE' } } catch { return { ok: false, code: 'REPO_GONE' } }
  }
  const p = store.path(root)
  return p ? resolveRepo(p, repo) : { ok: false, code: 'INVALID_ROOT' }
}

/** `resolveIn`, or with `copy` (a Copy.id) that recorded copy's folder (api.md §11). The one place a copy id becomes a path. */
async function resolveAt(root: unknown, repo: unknown, copy: unknown, fresh = false): Promise<Resolved | { ok: false; code: 'INVALID_ROOT' | 'INVALID_ARGUMENT' }> {
  const r = resolveIn(root, repo)
  if (!r.ok || copy === undefined) return r
  const dir = isUuid(copy) && !isEntry(root) ? await copies?.dirOf(copy, root, repo, fresh) : null
  return dir ? { ok: true, path: dir } : { ok: false, code: 'INVALID_ARGUMENT' }
}

async function startChat(root: unknown, repo: unknown, name: unknown, prompt?: unknown, browserId?: unknown, resume?: OpenRecord,
  o: { copy?: true | string; handOff?: true } = {}): Promise<Result<Chat>> { // copy: a new one, or an existing one's id
  const r = resolveIn(root, repo)
  if (!r.ok) return err(r.code, r.code === 'REPO_GONE' ? 'That repo is gone' : r.code === 'INVALID_ROOT' ? 'Unknown root' : 'Invalid repo')
  if (name !== undefined && (typeof name !== 'string' || name.includes('\0'))) return err('INVALID_ARGUMENT', 'Invalid name')
  // A first prompt goes to claude as its last positional arg: plain text only, never something claude would read as a flag.
  if (prompt !== undefined && (typeof prompt !== 'string' || !prompt.trim() || prompt.length > (o.handOff ? HANDOFF_MAX.summary + 200 : 4000) || /^\s*-|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(prompt))) return err('INVALID_ARGUMENT', 'Invalid prompt')
  await setupPromise // right after launch: claude found, hooks ready
  if (quitting) return err('INVALID_ARGUMENT', 'The app is quitting')
  const claude = findClaude(loginEnv.PATH)
  setState({ claudeFound: !!claude })
  // Settings: Coding agent. A resumed chat and a first prompt (HQ's /checkup) are Claude Code's own, whatever is chosen.
  const agent = AGENTS.find((a) => a.id === (resume || prompt !== undefined ? 'claude' : store.agent))!
  const isClaude = agent.id === 'claude'
  const file = isClaude ? claude : findAgent(agent.id, loginEnv.PATH)
  if (!file) return isClaude ? err('CLAUDE_MISSING', 'claude not found on PATH') : err('SPAWN_FAILED', `${agent.name} isn't installed. Choose another coding agent in Settings.`)
  // Status, browser tools, subagents and Resume all come from Claude Code's hooks and flags: another agent is a plain terminal.
  const hooks = status.on && isClaude

  if (hooks) await writeHooks(file).catch((e) => console.error('[status] hooks file not updated:', (e as Error).message)) // claude may have updated itself since launch
  if (o.copy && (isEntry(root) || !copies)) return err('INVALID_ARGUMENT', 'An own copy needs a git repo.')
  const repoName = isEntry(root) ? repo as string : r.path.split('/').pop()!
  const title = resume?.title ?? makeTitle(((name as string | undefined) || (isClaude ? '' : `${agent.name} chat`)).slice(0, 1000)) // cap work on an oversized name; the title keeps 80
  const own = !o.copy ? undefined : o.copy === true ? await copies!.create(root as string, repoName, title) : await copies!.enter(o.copy, root as string, repoName)
  if (typeof own === 'string') return err('INVALID_ARGUMENT', own) // never a silent start in the main folder
  const id = randomUUID()
  const now = Date.now()
  // api.md §9: takes over the project Browser it was given, never one a chat owns or another project's.
  const b = isUuid(browserId) ? registry.get(browserId) : undefined
  const takes = isUuid(browserId) && !usedBrowsers.has(browserId) && (!b || (b.root === root && b.repo === repoName))
  const chat: Chat = {
    id, root: root as string, repo: repoName, browserId: takes ? browserId as string : randomUUID(), startedAt: now, statusSince: now,
    title, ...(own && { copy: { id: own.record.id, branch: own.record.branch, dir: `.claude/worktrees/${own.record.name}` } }),
    ...(!hooks ? { status: 'unknown' } : { status: 'needs_you', needsReason: resume ? 'finished' : 'new' })
  }
  usedBrowsers.add(chat.browserId)
  // Args array only, never a shell string. The chat name stays in the app; only an optional first prompt is sent to claude.
  const args = hooks ? ['--settings', settingsFile] : []
  if (isClaude && store.chrome) args.push('--chrome') // Settings: Chats use Chrome (the user's real Chrome and its sign-ins)
  const env: Record<string, string> = { ...loginEnv, TERM: 'xterm-256color', AGENT_CONTROL_CHAT_ID: id, AGENT_CONTROL_SOCKET: socketPath, AGENT_CONTROL_PROJECT: r.path }
  // Settings: Show browsers Claude opens. Off: the Playwright plugin (mostly used by subagents) tests in a hidden browser. Agents read the flag.
  env.AGENT_CONTROL_SHOW_BROWSER = store.showBrowser ? '1' : '0'
  env.PLAYWRIGHT_MCP_HEADLESS = store.showBrowser ? 'false' : 'true'
  // api.md §9: the chat's own bearer token in a 0600 config file, so its claude can drive its own Browser.
  if (hooks && mcp) {
    const file = join(mcpDir, `${id}.json`)
    const token = mcp.addChat(id)
    try {
      writeFileSync(file, JSON.stringify({ mcpServers: { 'agent-control': { type: 'http', url: `http://127.0.0.1:${mcp.port}/mcp`, headers: { Authorization: `Bearer ${token}` }, timeout: MCP_TIMEOUT_MS } } }), { mode: 0o600 })
      chmodSync(file, 0o600)
      args.push('--mcp-config', file, '--append-system-prompt', (store.chrome ? SYSTEM_PROMPT_CHROME : SYSTEM_PROMPT) + showBrowserPrompt(store.showBrowser))
      env.AGENT_CONTROL = '1'
    } catch (e) { console.error('[mcp] chat starts without browser tools:', (e as Error).message); dropMcp(id) }
  }
  // api.md §3: our `open` shim first on PATH (and as $BROWSER) sends the chat's web URLs to its Browser tab.
  if (status.on) Object.assign(env, { PATH: `${shimDir}:${loginEnv.PATH ?? ''}`, BROWSER: join(shimDir, 'open') })
  // A fresh id we know, so the conversation can be resumed even before a hook names it; claude refuses the two flags together.
  const sessionId = resume?.sessionId ?? randomUUID()
  if (isClaude) {
    if (store.model && !resume) args.push('--model', store.model) // Settings: Claude model. A resumed chat may have switched with /model
    args.push(resume ? '--resume' : '--session-id', sessionId)
  }
  if (prompt !== undefined) args.push('--', prompt as string) // --: a one-word prompt like "update" would run that claude subcommand
  const auto = resume ? resume.auto : chat.title === 'New chat'
  try {
    chats.start({ autoTitle: auto, chat, file, args, cwd: own?.dir ?? r.path, env })
  } catch (e) {
    dropMcp(id)
    if (own) { copies!.release(own.record.id); void copies!.tidy(own.record.id) }
    usedBrowsers.delete(chat.browserId)
    return err('SPAWN_FAILED', String((e as Error).message))
  }
  openChats?.started(id, { root: chat.root, repo: chat.repo, title: chat.title, auto, sessionId, copy: own?.record.id }, resume?.id)
  if (own) copies!.release(own.record.id) // the open chat holds it now
  return { ok: true, value: chats.get(id) ? { ...chats.get(id)! } : chat }
}

const startingById = new Map<string, Promise<Result<Chat>>>() // by record or suggestion id: two clicks start one chat
function startOnce(id: unknown, start: (id: string) => Promise<Result<Chat>>): Promise<Result<Chat>> {
  if (!isUuid(id)) return Promise.resolve(err('INVALID_ARGUMENT', 'Invalid chat'))
  let p = startingById.get(id)
  if (!p) {
    p = start(id).finally(() => startingById.delete(id))
    startingById.set(id, p)
  }
  return p
}
/** Starts a chat that picks up a recorded conversation. */
async function startRecord(r: OpenRecord): Promise<Result<Chat>> {
  if (quitting) return err('INVALID_ARGUMENT', 'The app is quitting')
  if (!resolveIn(r.root, r.repo).ok) return err('REPO_GONE', 'That repo is gone')
  return startChat(r.root, r.repo, undefined, undefined, undefined, r, { copy: r.copy })
}
const resumeChat = (id: unknown) => startOnce(id, async (id) => {
  await setupPromise // a click right after launch waits for claude to be found and hooks to be ready
  await pausing.get(id) // just paused: two processes on one session lose messages (it is killed after KILL_MS at the latest)
  const r = openChats?.get(id)
  return r ? startRecord(r) : err('INVALID_ARGUMENT', 'That chat is no longer in the list')
})

// ---- Undo End chat (specs/top-ten.md 5)
const UNDO_MS = (TEST && Number(process.env.AGENT_CONTROL_UNDO_MS)) || 60_000
const endedChats = new EndedChats(KILL_MS + 1000, UNDO_MS)
/** Ends a chat for the user, and offers Undo if it has a conversation. */
function endWithUndo(id: string) {
  const c = chats.get(id)
  if (!c) return
  const record = c.status === 'exited' ? undefined : openChats?.liveRecord(id) // ending it drops the record
  const ended = { id, repo: c.repo, title: c.title, wasWorking: c.status === 'working' }
  const gone = chats.end(id)
  if (!record) return
  endedChats.add(record, gone)
  win?.webContents.send('chats:ended', ended)
}
const undoEnd = (id: unknown) => startOnce(id, (id) => endedChats.undo(id, startRecord))

// ---- Pause (specs/round-four.md 5): ended like End chat, but its record stays in open-chats.json, marked paused; no Undo.
const pausing = new Map<string, Promise<void>>() // record id -> its process has exited
function pauseChat(id: unknown): boolean {
  const c = isUuid(id) ? chats.get(id) : undefined
  if (!c || quitting || !canPause(c) || !openChats?.pause(c.id)) return false // the record is kept before anything is killed
  const gone = chats.end(c.id).then(() => { pausing.delete(c.id) })
  pausing.set(c.id, gone)
  return true
}
/** Pause idle chats (round five B3): only ever from the board's button, never on main's own. */
const pauseIdle = () => idleChats(chats.list(), Date.now(), viewedChat).filter((c) => pauseChat(c.id)).length

// ---- Suggested chats (specs/top-ten.md 8)
const suggestions = new Suggestions((list) => win?.webContents.send('suggestions:changed', list))
const startSuggestion = (id: unknown) => startOnce(id, async (id) => {
  const s = suggestions.get(id)
  if (!s) return err('INVALID_ARGUMENT', 'That suggestion is gone')
  if (!resolveIn(s.root, s.repo).ok) return err('REPO_GONE', 'That repo is gone')
  const r = await startChat(s.root, s.repo, s.title, s.prompt)
  if (r.ok) suggestions.remove(id)
  return r
})

// ---- Hand off (specs/top-ten.md 10): the user asks a chat for a summary; its one hand_off call starts a fresh chat from it.
const ARM_MS = 10 * 60_000
const REPLY_MS = 1000 // from the tool's answer going out to the old chat's end: Claude writes it down first
const armed = new Map<string, number>() // chat id -> until when hand_off works for it, if its turn doesn't end first (Chat.handingOff)
const HAND_OFF_ASK = 'Hand this chat off to a fresh one: write a short summary (the goal, what is done, what is left, and the files and decisions that matter; no secrets) and pass it to the agent-control hand_off tool. Do nothing else.'
function handOff(id: unknown): boolean {
  const c = isUuid(id) ? chats.get(id) : undefined
  if (!c || !mcp || c.status !== 'needs_you' || c.noTyping || c.handingOff || !openChats?.liveRecord(c.id)) return false
  armed.set(c.id, Date.now() + ARM_MS)
  chats.handingOff(c.id, true)
  typeNotes(c.id, [[HAND_OFF_ASK, '']])
  return true
}
/** Ask Claude to fix it (specs/round-four.md 6): main's own text, typed and submitted in the chat open in that copy. */
async function fixConflict(id: unknown): Promise<boolean> {
  const text = isUuid(id) ? await copies?.fixText(id) : null
  const c = text ? chats.list().find((c) => c.copy?.id === id && c.status === 'needs_you' && !c.noTyping && !c.handingOff) : undefined // checked after the wait
  if (!text || !c) return false
  typeNotes(c.id, [[text, '']])
  return true
}
/** Set up (specs/round-four.md 11): the repo's install command, typed into the copy's first shell. */
async function setUpCopy(id: unknown, shown: unknown): Promise<boolean> {
  const at = isUuid(id) ? copies?.where(id) : undefined
  const repo = at && resolveIn(at.root, at.repo)
  const dir = repo?.ok ? await copies!.dirOf(id, at!.root, at!.repo, true) : null
  if (!repo?.ok || !dir) return false
  const md = readFile(repo.path, 'CLAUDE.md')
  const command = installCommand(md.state === 'text' ? md.text : null, readFile(dir, 'package.json').state === 'text')
  if (!command || command !== shown) return false // only the command the button showed: CLAUDE.md may have changed since
  const shell = await idleShell(at!.root, at!.repo, id)
  if (!shell.ok) return false
  shells.write(shell.value.id, command + '\r') // the pty buffers it until the shell reads
  copies!.setUp(id as string)
  return true
}
/** The hand_off tool. Null once the new chat runs; else why not, and the old chat may try again. */
async function handOffTool(id: string, a: { title: string; summary: string }, replied?: AbortSignal): Promise<string | null> {
  const until = armed.get(id) ?? 0
  const c = chats.get(id)
  if (!c?.handingOff || until < Date.now()) return "The user hasn't pressed Hand off for this chat. Don't call this tool unless they do."
  const title = line(a.title), summary = visible(a.summary.replace(/\r\n?/g, '\n').trim()).replace(/(?<!\w)@(?=\S)/g, '@ ') // @path would attach that file without asking, and nobody reads this first
  if (!title || !summary) return `The ${title ? 'summary' : 'title'} is empty.`
  if (summary.length > HANDOFF_MAX.summary) return `The summary is over ${HANDOFF_MAX.summary} characters (invisible and control characters count as several).`
  if (quitting) return 'The app is quitting.'
  armed.delete(id) // one use, also while the new chat starts
  const r = await startChat(c.root, c.repo, title, `This chat continues from a hand-off by an earlier chat. Its summary:\n\n${summary}`, undefined, undefined, { copy: c.copy?.id, handOff: true })
    .catch((e) => err('SPAWN_FAILED', (e as Error).message))
  if (!r.ok) {
    if (chats.get(id)) armed.set(id, until)
    return `The new chat could not start: ${r.error.message}`
  }
  const finish = () => {
    win?.webContents.send('chats:handedOff', { from: id, chat: chats.get(r.value.id) ?? r.value }) // before the old one goes, so its view can turn into the new one's
    setTimeout(() => endWithUndo(id), REPLY_MS)
  }
  if (!replied || replied.aborted) finish(); else replied.addEventListener('abort', finish, { once: true })
  return null
}

const usedBrowsers = new Set<string>() // every browserId a chat has had this session: one is never handed to a second chat
const failedBrowsers = new Map<string, string>() // chat id -> browserId, of exited chats: theirs may be, once dismissed

const MCP_TIMEOUT_MS = 330_000 // Claude Code gives up on a tool call after 60 s by default (checked on 2.1.358); the Allow box waits up to 5 minutes

// ---- terminal_read's Allow box (specs/chat-browser.md C). One at a time; no answer, a closed box or an ended chat is a no.
let asking: Promise<unknown> = Promise.resolve()
const asks = new Map<string, Set<AbortController>>()
const dropAsks = (chatId: string) => asks.get(chatId)?.forEach((c) => c.abort())
const quietUntil = new Map<string, number>() // chat id -> no box before this: a steered chat can't keep the window covered until Allow is clicked
const askTerminal = (chatId: string, title: string, gone?: AbortSignal) => askBox(chatId, { what: `read the terminal "${boxName(title)}"`, note: 'Wants to read a terminal',
  detail: 'Claude will see its recent output, including any passwords or keys printed there.' }, gone)
const boxName = (s: string) => plain(s, 80).replaceAll('"', "'") // a title or path can come from Claude: it must not rewrite the question
type Box = { what: string; note: string; detail: string }
function askBox(chatId: string, box: Box, gone?: AbortSignal): Promise<boolean> {
  const ctl = new AbortController()
  gone?.addEventListener('abort', () => ctl.abort())
  const mine = asks.get(chatId) ?? new Set()
  asks.set(chatId, mine.add(ctl))
  const run = asking.then(async () => {
    const c = chats.get(chatId)
    if (!c || c.status === 'exited' || ctl.signal.aborted || Date.now() < (quietUntil.get(chatId) ?? 0)) return false
    const timer = setTimeout(() => ctl.abort(), T.terminalAsk.waitMs)
    try {
      const ok = (await showAsk(c, box, ctl.signal)) && !ctl.signal.aborted
      if (!ok) quietUntil.set(chatId, Date.now() + T.terminalAsk.coolMs) // also when Claude stopped waiting: a shorter wait would let it reopen the box in a loop
      return ok
    } finally { clearTimeout(timer) }
  }).catch((e) => { console.error('[allow box] not asked:', (e as Error).message); return false })
    .finally(() => { mine.delete(ctl); if (!mine.size && asks.get(chatId) === mine) asks.delete(chatId) })
  asking = run
  return run
}
async function showAsk(c: Chat, box: Box, signal: AbortSignal): Promise<boolean> {
  const message = `Let "${boxName(c.title)}" ${box.what} in ${c.repo}?`
  if (store.settings.answerNotice && (!win?.isVisible() || !win.isFocused())) notify(c, `${c.repo} needs an answer`, `${box.note}: ${c.title}`)
  if (TEST) {
    T.terminalAsk.shown.push(message)
    while (!T.terminalAsk.answer && !signal.aborted) await new Promise((r) => setTimeout(r, 25))
    return T.terminalAsk.answer === 'allow'
  }
  // A box needs a window on screen to hang from: without one it blocks the whole app and can't be closed (Electron, macOS).
  const w = win
  const onScreen = () => !!w && !w.isDestroyed() && w.isVisible() && !w.isMinimized()
  while (!onScreen()) { if (!w || signal.aborted) return false; await new Promise((r) => setTimeout(r, 250)) }
  if (signal.aborted) return false
  const r = await dialog.showMessageBox(w!, { type: 'question', message, detail: box.detail,
    buttons: ["Don't Allow", 'Allow'], defaultId: 0, cancelId: 0, signal })
  return r.response === 1
}

// ---- Point (specs/chat-browser.md B): what the user picked, waiting for their note; and notes waiting for a permission prompt to be answered.
let pointsDir = ''
const pointed = new Map<string, { tabId: number; url: string; device?: string; picked: Picked; png: Buffer }>() // chat id -> last pick
type Note = [message: string, screenshot: string /* '' = none */] | 'enter' // 'enter': typed, but a prompt came up before it could be submitted
const held = new Map<string, Note[]>() // by chat id
const chatOfBrowser = (id: string) => chats.list().find((c) => c.browserId === id && c.status !== 'exited' && c.status !== 'unknown') // status off: a permission prompt can't be seen
const blocked = (id: string) => !!chats.get(id)?.noTyping // a prompt would take typed text and Enter as its answer
function dropPoints(chatId: string) {
  pointed.delete(chatId)
  held.delete(chatId)
  if (pointsDir) try { rmSync(join(pointsDir, chatId), { recursive: true, force: true }) } catch { /* cleared again at launch */ }
}
function flushHeld() {
  for (const [id, list] of held) if (!blocked(id)) { held.delete(id); typeNotes(id, list) }
}
const typing = new Map<string, Promise<void>>() // by chat id: one note at a time, or a second would land before the first's Enter
function typeNotes(id: string, list: Note[]) { queueTyping(id, () => typeAll(id, list)) }
function queueTyping(id: string, fn: () => void | Promise<void>) {
  const p = (typing.get(id) ?? Promise.resolve()).then(fn).finally(() => { if (typing.get(id) === p) typing.delete(id) })
  typing.set(id, p)
  return p
}
/** Send to chat (api.md §10): pasted, never submitted. In the same queue as Point's notes, so it can't land inside one. */
async function sendTo(id: unknown, text: unknown, from: unknown): Promise<boolean> {
  const data = pasteOf(text, from)
  if (!isUuid(id) || !data) return false
  let sent = false
  await queueTyping(id, () => {
    const c = chats.get(id)
    // status off ('unknown'): a prompt can't be seen, so like Point it takes nothing
    if (!c || c.status === 'exited' || c.status === 'unknown' || blocked(id)) return
    chats.write(id, data)
    sent = true
  })
  return sent
}
async function typeAll(id: string, list: Note[]) {
  const hold = (rest: Note[]) => { // in order, but an Enter still owed goes first: it submits the note already typed
    const [first, ...more] = held.get(id) ?? []
    held.set(id, first === 'enter' ? [first, ...rest, ...more] : [...rest, ...(first ? [first] : []), ...more])
  }
  for (const [i, n] of list.entries()) {
    if (blocked(id)) return hold(list.slice(i))
    if (n === 'enter') { chats.write(id, '\r'); continue }
    const [message, file] = n
    chats.write(id, file ? message + ' ' : message)
    if (file) chats.write(id, `\x1b[200~${file}\x1b[201~`) // pasted, like a file dropped on the terminal: Claude Code attaches an image
    await new Promise((r) => setTimeout(r, 600)) // it reads the file first; Enter in the same chunk would also count as part of the paste
    if (blocked(id)) return hold(['enter', ...list.slice(i + 1)])
    chats.write(id, '\r')
  }
}
function sendPoint(chatId: string, tabId: number, note: unknown): 'sent' | 'held' | 'failed' {
  const p = pointed.get(chatId)
  if (!p || p.tabId !== tabId || !plain(note, 2000)) return 'failed'
  const dir = join(pointsDir, chatId)
  const file = join(dir, `${randomUUID()}.png`)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(file, p.png, { mode: 0o600 })
  } catch (e) { console.error('[point] screenshot not saved:', (e as Error).message); return 'failed' }
  pointed.delete(chatId)
  const item: Note = [pointMessage(note as string, p.picked, { id: tabId, url: p.url, device: p.device }), file]
  if (blocked(chatId)) { held.set(chatId, [...(held.get(chatId) ?? []), item]); return 'held' }
  typeNotes(chatId, [item])
  return 'sent'
}

function dropMcp(chatId: string) {
  mcp?.removeChat(chatId)
  if (mcpDir) try { unlinkSync(join(mcpDir, `${chatId}.json`)) } catch { /* none */ }
}

// ---- hooks settings + socket
let shimDir = ''
/** agent-file:// URL of a file in a project (api.md §2 Files, §8); null unless it is a confined, existing file. */
function fileUrl(root: unknown, repo: unknown, rel: unknown): string | null {
  const r = resolveIn(root, repo)
  if (!r.ok || typeof rel !== 'string') return null
  const c = confine(r.path, rel, false)
  try { if (!c.ok || !statSync(c.real).isFile()) return null } catch { return null }
  const host = createHash('sha256').update(`${root}|${repo}`).digest('hex').slice(0, 16)
  fileHosts.set(host, { root: root as string, repo: repo as string })
  return `agent-file://${host}/${rel.split('/').map(encodeURIComponent).join('/')}`
}
function openFromChat(chatId: string, raw: unknown) {
  const chat = chats.get(chatId)
  let url = typeof raw === 'string' && raw.length <= 4096 && (urlProto(raw) === 'http:' || urlProto(raw) === 'https:') ? raw : null
  // An absolute path: an .html file in the chat's own project, by the same rules as the preview's Open in browser.
  if (chat && typeof raw === 'string' && raw.length <= 4096 && raw.startsWith('/') && /\.html?$/i.test(raw)) {
    const r = resolveIn(chat.root, chat.repo)
    const rel = r.ok ? relative(r.path, raw) : '', file = r.ok ? fileUrl(chat.root, chat.repo, rel) : null
    // A local page's scripts can read the project's other files, and here no click chose it: the user allows each one (the same box as terminal_read).
    if (file) void askBox(chatId, { what: `open the page "${boxName(rel)}"`, note: 'Wants to open a local page', detail: "The page's scripts can read the other files in this project and send them elsewhere." })
      .then((ok) => { if (ok) win?.webContents.send('browser:open', { chatId, url: file, show: store.showBrowser }) })
    if (file) return
  }
  if (!url || !chat) return console.error('[socket] dropped: bad open-url message')
  win?.webContents.send('browser:open', { chatId, url, show: store.showBrowser })
}
const hookSh = join(RES, 'hook', 'hook.sh')
const askSh = join(RES, 'hook', 'ask.sh')
const statusSh = join(RES, 'hook', 'statusline.sh')
let userLine: ReturnType<typeof readStatusLine> = {} // the user's own status line, read once at launch
let asksOn = false
let hooksFor: string | undefined // the claude binary (real path + mtime) the hooks file was last written for
/** The app-owned --settings file (api.md §3). Names the newer hooks only if this claude knows them. */
async function writeHooks(claude: string) {
  const key = `${real(claude)}:${statSync(claude).mtimeMs}`
  if (key === hooksFor) return
  const v = await claudeVersion(claude, loginEnv)
  if (key === hooksFor) return // a parallel call wrote it, and a chat may be reading it now
  writeHooksFile([...HOOK_EVENTS, ...newerHooks(v)]) // PreCompact, PostCompact, Interrupt: each only for a claude that knows it
  hooksFor = key
}
function writeHooksFile(events: string[]) {
  const entry = [{ hooks: [{ type: 'command', command: `/bin/sh '${hookSh}'`, timeout: 5 }] }]
  // the board's Allow / Deny: a second, long-running hook beside the status one
  const ask = { hooks: [{ type: 'command', command: `/bin/sh '${askSh}'`, timeout: ASK_HOOK_TIMEOUT_S }] }
  writeFileSync(settingsFile, JSON.stringify({
    // api.md §12: a --settings statusLine replaces the user's, so ours keeps its other fields and runs its command.
    statusLine: { ...userLine.line, type: 'command', command: `/bin/sh '${statusSh}'${userLine.command ? ` '${userLine.command.replaceAll("'", `'\\''`)}'` : ''}` }, // an argument, not env: a project's settings can set env for the chat
    hooks: Object.fromEntries(events.map((e) => [e, asksOn && e === 'PermissionRequest' ? [...entry, ask] : entry])),
    permissions: { allow: ['mcp__agent-control__terminal_read', 'mcp__agent-control__suggest_chat', 'mcp__agent-control__hand_off'] } // the app asks itself, for every read (askTerminal), so Claude Code needn't too; a suggestion only adds a card; hand_off works only after the user's click
  }, null, 2), { mode: 0o600 })
  chmodSync(settingsFile, 0o600)
}
async function setupStatus() {
  if (hookSh.includes("'")) return setState({ status: { on: false, reason: 'Unsupported install path' } })
  try {
    const dir = app.getPath('userData')
    userLine = readStatusLine(join(CLAUDE_DIR, 'settings.json'))
    shimDir = join(dir, 'bin')
    mkdirSync(shimDir, { recursive: true, mode: 0o700 })
    copyFileSync(join(RES, 'bin', 'open'), join(shimDir, 'open'))
    chmodSync(join(shimDir, 'open'), 0o700)
    const s = await startSocket(dir, (id, h) => {
      if (h.event === OPEN_URL) return openFromChat(id, h.url)
      if (h.event === STATUS_LINE) {
        if (!chats.get(id)) return
        limits.report(h.data)
        const used = contextOf(h.data) // round five C1: the meter moves during a turn; the Stop read below still runs
        if (used !== undefined) chats.meter(id, 'context', used)
        return
      }
      if (!chats.hook(id, h)) return console.error('[socket] dropped: unknown chat', id)
      openChats?.hook(id, h)
      if (h.event === 'Stop' || h.event === 'StopFailure') {
        const text = h.transcriptPath ? readTranscript(h.transcriptPath, join(CLAUDE_DIR, 'projects')) : undefined
        const t = text && titleFromTranscript(text)
        if (t) chats.autoRetitle(id, makeTitle(t))
        if (h.event === 'Stop' && !h.agentId) chats.meter(id, 'context', text ? contextFromTranscript(text, h.window) : undefined)
        const model = text && modelFromTranscript(text)
        if (model) chats.meter(id, 'model', model) // kept when a later read has none
      }
      if (h.event === 'SessionStart' && h.source === 'clear') chats.meter(id, 'context') // /clear: an empty conversation
    },
      TEST && process.env.AGENT_CONTROL_FORCE_SOCKET_FAIL === '1')
    socketPath = s.path
    const askMs = (TEST && Number(process.env.AGENT_CONTROL_ASK_TIMEOUT_MS)) || undefined
    asksOn = await startAsks(s.path.replace(/ac\.sock$/, 'ak.sock'), chats, askMs)
      .then(() => true, (e) => { console.error('[asks] off:', (e as Error).message); return false })
    // api.md §9: stale per-chat configs from a previous run go; the server is optional (chats just start without browser tools).
    mcpDir = join(dir, 'mcp')
    rmSync(mcpDir, { recursive: true, force: true })
    mkdirSync(mcpDir, { mode: 0o700 })
    chmodSync(mcpDir, 0o700)
    mcp = await startMcp({
      version: app.getVersion(),
      call: createCaller({
        registry, ensure: (m) => win?.webContents.send('browser:ensure', m.url ? { ...m, show: store.showBrowser } : m),
        chatRef: (id) => { const c = chats.get(id); return c && c.status !== 'exited' ? { root: c.root, repo: c.repo, browserId: c.browserId } : undefined },
        askTerminal,
        runState: (id) => { const c = chats.get(id); return (c && runMarks.get(runShell(c.root, c.repo, c.copy?.id) ?? '')?.state()) ?? { running: false, url: null } },
        suggest: (id, a) => { const c = chats.get(id); return c ? suggestions.add(c, a) : 'This chat has ended.' },
        handOff: handOffTool,
        shells: (root, repo) => listTerminals(root, repo).map((t) => ({ id: t.id, title: t.title, lastOutput: shells.lastOutput(t.id), data: shells.scrollback(t.id).data }))
      })
    }).catch((e) => { console.error('[mcp] off:', (e as Error).message); return null })
    settingsFile = join(dir, 'hooks-settings.json')
    writeHooksFile(HOOK_EVENTS)
    setState({ status: { on: true } })
    const claude = findClaude(loginEnv.PATH) // status is on already; startChat waits for this check if it's still running
    if (claude) writeHooks(claude).catch((e) => console.error('[status] hooks file not updated:', (e as Error).message))
  } catch (e) {
    console.error('[status] off:', e)
    setState({ status: { on: false, reason: (e as Error).message.slice(0, 120) } })
  }
}

// ---- window, tray, quit
function showWindow() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  if (TEST) return win.showInactive() // never take the user's keyboard focus during e2e
  win.show()
  win.focus()
}

function createWindow(hidden: boolean) {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600, show: !hidden && !TEST, backgroundColor: '#101114',
    ...(TEST && { opacity: 0 }), // e2e runs stay invisible but still count as shown and focused
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true }
  })
  if (TEST) { win.setIgnoreMouseEvents(true); win.showInactive() } // invisible, never swallows the user's clicks or focus
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // api.md §8: the renderer's <webview> is a locked-down guest, never given a preload or Node.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    for (const k of Object.keys(prefs)) delete (prefs as Record<string, unknown>)[k]
    delete (prefs as { preloadURL?: string }).preloadURL
    Object.assign(prefs, { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: BROWSER_PARTITION })
    // Popups are allowed at the Chromium level so window.open reaches the guest's handler below, which decides.
    ;(params as Record<string, unknown>).allowpopups = true
    if (params.src !== 'about:blank' && !WEB_OK.has(urlProto(params.src))) e.preventDefault()
  })
  win.webContents.on('did-attach-webview', (_e, guest) => {
    // Esc typed inside the page never reaches the renderer; forward it so it can leave full screen (the page still gets it).
    guest.on('before-input-event', (ev, i) => {
      if (i.type === 'keyDown' && i.meta && !i.control && !i.alt && !i.shift && i.key.toLowerCase() === 'j') { // ⌘J works from a page too
        ev.preventDefault()
        win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'J', modifiers: ['meta'] })
        return
      }
      if (i.type !== 'keyDown' || i.key !== 'Escape') return
      if (isPicking(guest)) ev.preventDefault() // it cancels Point, nothing in the page
      win?.webContents.send('browser:escape')
    })
    watchConsole(guest)
    lockDown(guest, true)
  })
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win?.hide() } })
  win.on('focus', () => { if (viewedChat) chats.seen(viewedChat) }) // it finished on screen while the window was behind another: read now
  win.on('closed', () => (win = null))
  if (process.env.ELECTRON_RENDERER_URL && !app.isPackaged) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'), TEST ? { query: { nogpu: '1' } } : undefined) // e2e reads terminal text from xterm's DOM rows; WebGL draws to a canvas
}

// api.md §8: rules for the Browser guest and for the sign-in sheets it opens.
// A real popup (window.open with features: "Sign in with Google" and the like) becomes a sheet on the app window, so it keeps
// its `opener` (OAuth hands the result back through it) and never leaves the app. Links with target=_blank load in place.
// Sheets get the guest's hardened prefs and partition, http(s) only, no agent-file:, and nest no further.
function lockDown(wc: Electron.WebContents, isGuest: boolean) {
  wc.setWindowOpenHandler(({ url, disposition }) => {
    const web = url.startsWith('http:') || url.startsWith('https:')
    if (web && isGuest && disposition === 'new-window' && win) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: win, modal: true, width: 520, height: 680, show: true, backgroundColor: '#FFFFFF', ...(TEST && { opacity: 0 }),
          webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: BROWSER_PARTITION, webviewTag: false }
        }
      }
    }
    if (web) void wc.loadURL(url)
    return { action: 'deny' }
  })
  if (isGuest) wc.on('did-create-window', (sheet) => {
    lockDown(sheet.webContents, false)
    sheet.webContents.on('before-input-event', (_ev, i) => { if (i.type === 'keyDown' && i.key === 'Escape') sheet.close() })
  })
  // agent-file: only from a page that is already agent-file: (a file can't send you there); http(s) from anywhere.
  const gate = (e: { preventDefault(): void; url?: string }, url?: string) => {
    const p = urlProto(e.url ?? url ?? '')
    if (p === 'http:' || p === 'https:' || (p === 'agent-file:' && urlProto(wc.getURL()) === 'agent-file:')) return
    e.preventDefault()
  }
  wc.on('will-navigate', gate)
  wc.on('will-redirect', gate)
  // Subframes: pages build them from about:srcdoc, blob: and data: (artifact viewers, editors, embeds); Chromium's own
  // rules confine those. Only agent-file: stays gated, so a web page can't frame the user's files.
  wc.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return gate(e)
    if (urlProto(e.url) === 'agent-file:' && urlProto(wc.getURL()) !== 'agent-file:') e.preventDefault()
  })
}


const getOpenAtLogin = () => (TEST ? testLoginFlag : app.getLoginItemSettings().openAtLogin)
function setOpenAtLogin(v: boolean) {
  if (TEST) { T.loginItemCalls.push({ openAtLogin: v }); testLoginFlag = v } else app.setLoginItemSettings({ openAtLogin: v })
  return getOpenAtLogin()
}

function createTray() {
  const icon = nativeImage.createFromPath(join(RES, 'trayTemplate.png'))
  icon.setTemplateImage(true)
  tray = new Tray(icon)
  tray.setToolTip('Agent Control')
  tray.on('click', showWindow)
  tray.on('right-click', () => tray?.popUpContextMenu(Menu.buildFromTemplate(trayItems())))
}
/** The tray's right-click menu (round five B4), built when it opens: waiting chats, read-only lines, then Show and Quit. No switches. */
function trayItems(): { label?: string; click?: () => void; enabled?: boolean; type?: 'separator' }[] {
  const { waiting, info } = trayLines(chats.list(), limits?.get() ?? {}, Date.now())
  return [
    ...waiting.map(({ id, label }) => ({ label, click: () => { showWindow(); win?.webContents.send('chats:open', chats.get(id) ? id : null) } })),
    ...(waiting.length ? [{ type: 'separator' as const }] : []),
    ...info.map((label) => ({ label, enabled: false })),
    ...(info.length ? [{ type: 'separator' as const }] : []),
    { label: 'Show Agent Control', click: showWindow },
    { type: 'separator' as const },
    { label: 'Quit', click: () => app.quit() }
  ]
}

let leaving = false, settled = false
/** Ends everything the app started, then quits; processes get KILL_MS before SIGKILL, and a second more to be reaped. */
function leave() {
  quitting = leaving = true
  openChats?.close()
  for (const id of asks.keys()) dropAsks(id)
  const all = Promise.all([chats.killAll(), shells.killAll(), gh.cancelAll()])
  void Promise.race([all, new Promise((r) => setTimeout(r, KILL_MS + 1000))]).then(() => { settled = true; app.quit() })
}
app.on('before-quit', (e) => {
  if (settled) return
  if (leaving) return e.preventDefault()
  if (quitting) return // the Mac is shutting down
  const n = chats.openCount()
  const m = gh.cloningCount()
  if (n === 0 && m === 0 && !chats.anyRunning() && !shells.anyRunning()) { quitting = true; openChats?.close(); return } // at once: a second copy of the app must not start up
  e.preventDefault()
  if (n === 0 && m === 0) return leave()
  const nc = `${n} ${n === 1 ? 'chat' : 'chats'}`
  const mc = `${m} ${m === 1 ? 'clone' : 'clones'}`
  const message = m === 0 ? `Quit and end ${nc}?` : n === 0 ? `Quit and cancel ${mc}?` : `Quit, end ${nc} and cancel ${mc}?`
  if (TEST) { T.quitDialog.shown.push(message); if (T.quitDialog.answer === 'quit') leave(); return }
  dialog.showMessageBox({ type: 'question', message, buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1 }).then((r) => { if (r.response === 0 && !leaving) leave() })
})
app.on('will-quit', () => { openChats?.close(); mcp?.close(); for (const d of [mcpDir, pointsDir]) if (d) try { rmSync(d, { recursive: true, force: true }) } catch { /* best effort */ } void chats.killAll(); void shells.killAll(); void gh.cancelAll(true) })
app.on('activate', showWindow)

// ---- IPC (sender must be our own window)
const own = (e: IpcMainInvokeEvent | { sender: unknown }) => !!win && e.sender === win.webContents
const handle = (ch: string, empty: unknown, fn: (...a: any[]) => unknown) => ipcMain.handle(ch, (e, ...a) => (own(e) ? fn(...a) : empty))
const listen = (ch: string, fn: (...a: any[]) => void) => ipcMain.on(ch, (e, ...a) => { if (own(e)) fn(...a) })

const NO_DOCS: import('../shared/types').ProjectDocs = { next: null, decisions: [], description: null, run: null }

/** Folder dialog → a realpath'd, allowed, readable folder. */
async function pickFolder(): Promise<Result<string>> {
  let choice: string | null
  if (TEST) { T.folderDialog.shown++; choice = T.folderDialog.answer }
  else {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] })
    choice = r.canceled ? null : r.filePaths[0] ?? null
  }
  if (!choice) return err('CANCELLED', 'Cancelled')
  let p: string
  try { p = realpathSync(choice) } catch { return err('ROOT_UNREADABLE', 'Not a readable folder') }
  const bad = checkNewRoot(p, real(homedir()))
  if (bad) return err(bad, bad === 'ROOT_FORBIDDEN' ? 'That folder cannot be a root' : 'Not a readable folder')
  return { ok: true, value: p }
}

async function addRoot(): Promise<Result<{ root: Root; added: boolean }>> {
  const f = await pickFolder()
  if (!f.ok) return f
  try {
    const v = store.add(f.value)
    if (v.added) setState()
    return { ok: true, value: v }
  } catch (e) { return err('ROOT_SAVE_FAILED', (e as Error).message.slice(0, 120)) }
}

async function setEntryFolder(id: unknown, reset: unknown): Promise<Result<Root[]>> {
  if (!isEntry(id) || (reset !== undefined && typeof reset !== 'boolean')) return err('INVALID_ARGUMENT', 'Unknown entry')
  let p: string | null = null
  if (!reset) {
    const f = await pickFolder()
    if (!f.ok) return f
    p = f.value
  }
  try { store.setEntry(id, p) } catch (e) { return err('ROOT_SAVE_FAILED', (e as Error).message.slice(0, 120)) }
  setState()
  return { ok: true, value: entryRoots() }
}

function removeRoot(id: unknown): Result<Root[]> {
  try { if (store.remove(id)) setState() } catch (e) { return err('ROOT_SAVE_FAILED', (e as Error).message.slice(0, 120)) }
  return { ok: true, value: store.list() }
}

async function fileCall<T extends { state: string }>(root: unknown, repo: unknown, copy: unknown, fn: (path: string) => T | Promise<T>): Promise<T | { state: 'gone' | 'invalid' }> {
  const r = await resolveAt(root, repo, copy)
  return r.ok ? fn(r.path) : { state: r.code === 'REPO_GONE' ? 'gone' : 'invalid' }
}

function registerIpc() {
  handle('projects:refresh', { projects: [], appState: appState() }, () => {
    recheckClaude()
    setState()
    const projects = store.list().flatMap((r) => discoverProjects(r.id, r.path)) // stable sort keeps root order on ties
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    for (const id of ENTRY_IDS) {
      const c = resolveIn(id, ENTRY_NAMES[id])
      if (c.ok) projects.push({ root: id, name: ENTRY_NAMES[id], docs: readProjectDocs(c.path) })
    }
    return { projects, appState: appState() }
  })
  handle('projects:docs', NO_DOCS, (root: unknown, repo: unknown) => {
    const r = resolveIn(root, repo)
    return r.ok ? readProjectDocs(r.path) : NO_DOCS
  })
  handle('roots:list', [], () => store.list())
  handle('roots:add', err('INVALID_ARGUMENT', 'Invalid sender'), () => addRoot())
  handle('roots:remove', err('INVALID_ARGUMENT', 'Invalid sender'), (id) => removeRoot(id))
  handle('entries:setFolder', err('INVALID_ARGUMENT', 'Invalid sender'), (id, reset) => setEntryFolder(id, reset))
  handle('entries:items', [], (id: unknown) => {
    if (id !== 'hq' && id !== 'skills' && id !== 'agents' && id !== 'plugins') return []
    const r = resolveIn(id, ENTRY_NAMES[id])
    return r.ok ? listEntryItems(id, r.path) : []
  })
  // HQ area folders may link out to the folders that area grants (api.md §5); view only, so not write/url/terminal links.
  const grants = (root: unknown, repo: unknown, p: string, rel: unknown) => root !== 'hq' ? [] : repo === ENTRY_NAMES.hq ? areaGrants(p, rel) : areaGrants(dirname(p), repo)
  // The path below its HQ area ('' = the area's top level), where the granted folders' own top-level files are shown too.
  const inArea = (repo: unknown, rel: unknown) => typeof rel !== 'string' ? null : repo !== ENTRY_NAMES.hq ? rel : rel ? rel.split('/').slice(1).join('/') : null
  handle('files:listDir', { state: 'invalid' }, (root, repo, rel, copy) => fileCall(root, repo, copy, (p) => {
    const g = grants(root, repo, p, rel), l = listDir(p, rel, g)
    return inArea(repo, rel) === '' ? withGrantFiles(l, g) : l
  }))
  handle('files:readFile', { state: 'invalid' }, (root, repo, rel, copy) => fileCall(root, repo, copy, (p) => {
    const g = grants(root, repo, p, rel), r = readFile(p, rel, g), name = inArea(repo, rel)
    return r.state === 'gone' && name && !name.includes('/') ? g.map((x) => readFile(x, name)).find((x) => x.state !== 'gone') ?? r : r
  }))
  handle('files:write', { ok: false, message: 'Invalid sender' }, (root, repo, rel, text, base) => {
    const r = resolveIn(root, repo)
    return r.ok ? writeFile(r.path, rel, text, base) : { ok: false, message: "Can't save: this project isn't available." }
  })
  handle('files:url', null, fileUrl)
  // The Files tree's operations (api.md §2 Files): confined in fileOps.ts; under test nothing reaches the real Trash, Finder or clipboard.
  const NO_OP: import('../shared/types').FileOpResult = { ok: false, message: "This project isn't available." }
  const fileOp = async <T,>(root: unknown, repo: unknown, copy: unknown, none: T, fn: (path: string) => T | Promise<T>) => { const r = await resolveAt(root, repo, copy); return r.ok ? fn(r.path) : none }
  const trash = TEST ? async (abs: string) => {
    const bin = join(app.getPath('userData'), 'test-trash')
    mkdirSync(bin, { recursive: true })
    renameSync(abs, join(bin, `${randomUUID()}-${basename(abs)}`))
    T.files.trashed.push(abs)
  } : (abs: string) => shell.trashItem(abs)
  handle('files:create', NO_OP, (root, repo, relDir, name, kind, copy) => fileOp(root, repo, copy, NO_OP, (p) => createEntry(p, relDir, name, kind)))
  handle('files:rename', NO_OP, (root, repo, rel, newName, copy) => fileOp(root, repo, copy, NO_OP, (p) => renameEntry(p, rel, newName)))
  handle('files:move', NO_OP, (root, repo, rels, destDir, asCopy, copy) => fileOp(root, repo, copy, NO_OP, (p) => moveEntries(p, rels, destDir, asCopy)))
  handle('files:trash', NO_OP, (root, repo, rels, copy) => fileOp(root, repo, copy, NO_OP, (p) => trashEntries(p, rels, trash)))
  handle('files:reveal', undefined, (root, repo, rel, copy) => fileOp(root, repo, copy, undefined, (p) => {
    const abs = entryPath(p, rel)
    if (abs) TEST ? T.files.revealed.push(abs) : shell.showItemInFolder(abs)
  }))
  handle('files:copyPath', undefined, (root, repo, rel, relative, copy) => fileOp(root, repo, copy, undefined, (p) => {
    const abs = entryPath(p, rel)
    if (!abs) return
    const text = relative === true ? (rel as string) : abs
    TEST ? T.files.copied.push(text) : clipboard.writeText(text)
  }))
  // Round five D (api.md §13): Go to file's list, and Open in default app for documents and media only.
  handle('files:listAll', [], (root, repo, copy) => fileOp(root, repo, copy, [] as string[], (p) => git.listFiles(p)))
  handle('files:open', false, (root, repo, rel, copy) => fileOp(root, repo, copy, false, async (p) => {
    const abs = openablePath(p, rel)
    if (!abs) return false
    if (TEST) { T.opened.push(abs); return true }
    return (await shell.openPath(abs)) === '' // openPath resolves to an error message, '' when it worked
  }))
  handle('git:status', { state: 'invalid' }, (root, repo, copy) => fileCall(root, repo, copy, (p) => git.status(p)))
  handle('git:diff', { state: 'invalid' }, (root, repo, rel, staged, copy) => fileCall(root, repo, copy, (p) => git.diff(p, rel, staged)))
  handle('git:diffAll', { state: 'invalid' }, (root, repo, copy, staged) => fileCall(root, repo, copy, (p) => git.diffAll(p, staged)))
  handle('git:counts', [], () => git.counts(store.list().flatMap((x) => discoverProjects(x.id, x.path)).flatMap(({ root, name }) => {
    const r = resolveIn(root, name)
    return r.ok ? [{ root, name, path: r.path }] : []
  })))
  const GONE: GitResult = { ok: false, message: 'That project is gone.' }
  /** A git write in the project folder or in a chat's own copy (api.md §14). */
  const gitWrite = async (root: unknown, repo: unknown, copy: unknown, fn: (path: string) => Promise<GitResult>): Promise<GitResult> => {
    const r = await resolveAt(root, repo, copy, true)
    return r.ok ? fn(r.path) : GONE
  }
  handle('git:commit', { ok: false, message: 'Invalid sender' }, (root, repo, message, copy, opts) => gitWrite(root, repo, copy, (p) => {
    const o = opts as { all?: unknown; amend?: unknown } | undefined
    if (o !== undefined && (typeof o !== 'object' || o === null)) return Promise.resolve({ ok: false, message: 'Enter a commit message.' })
    return git.commit(p, message, { all: o?.all === true, amend: o?.amend === true })
  }))
  handle('git:stage', { ok: false, message: 'Invalid sender' }, (root, repo, paths, copy) => gitWrite(root, repo, copy, (p) => git.stage(p, paths)))
  handle('git:unstage', { ok: false, message: 'Invalid sender' }, (root, repo, paths, copy) => gitWrite(root, repo, copy, (p) => git.unstage(p, paths)))
  handle('git:ignore', { ok: false, message: 'Invalid sender' }, (root, repo, paths, copy) => gitWrite(root, repo, copy, (p) => git.ignore(p, paths)))
  handle('git:sync', { ok: false, message: 'Invalid sender' }, (root, repo) => { // in the repo only, like Push
    const r = resolveIn(root, repo)
    return r.ok ? git.sync(r.path) : GONE
  })
  handle('git:fetch', { ok: false, message: 'Invalid sender' }, (root, repo) => { // in the repo only
    const r = resolveIn(root, repo)
    return r.ok ? git.fetch(r.path) : GONE
  })
  handle('git:log', [], (root, repo, skip, copy) => fileOp(root, repo, copy, [] as GitCommit[], (p) => git.log(p, skip)))
  handle('git:commitFiles', { state: 'invalid' }, (root, repo, hash, copy) => fileCall(root, repo, copy, (p) => git.commitFiles(p, hash)))
  handle('git:push', { ok: false, message: 'Invalid sender' }, (root, repo) => { // never from a copy: Merge is its way out
    const r = resolveIn(root, repo)
    return r.ok ? git.push(r.path) : { ok: false, message: 'That project is gone.' }
  })
  handle('git:pull', { ok: false, message: 'Invalid sender' }, (root, repo) => { // in the repo only, like Push
    const r = resolveIn(root, repo)
    return r.ok ? git.pull(r.path) : { ok: false, message: 'That project is gone.' }
  })
  handle('git:discard', { ok: false, message: 'Invalid sender' }, async (root, repo, rel, copy) => {
    const r = await resolveAt(root, repo, copy, true)
    return r.ok ? git.discard(r.path, rel, (f) => trashEntries(r.path, [f], trash)) : { ok: false, message: 'That project is gone.' }
  })
  handle('git:show', { state: 'invalid' }, (root, repo, hash, copy, path) => fileCall(root, repo, copy, (p) => git.show(p, hash, path)))
  handle('chats:start', err('INVALID_ARGUMENT', 'Invalid sender'), (root, repo, name, prompt, browserId, ownCopy) =>
    ownCopy !== undefined && typeof ownCopy !== 'boolean' ? err('INVALID_ARGUMENT', 'Invalid own copy') : startChat(root, repo, name, prompt, browserId, undefined, { copy: ownCopy || undefined }))
  handle('copies:list', [], (root, repo) => copies?.list(root, repo) ?? [])
  handle('copies:diff', { state: 'invalid' }, (id) => copies?.diff(id) ?? { state: 'unavailable' })
  handle('copies:merge', { ok: false, reason: 'failed', message: 'Invalid sender' }, (id, message) => copies?.merge(id, message))
  handle('copies:discard', { ok: false, message: 'Invalid sender' }, (id) => copies?.discard(id))
  handle('copies:fixConflict', false, (id) => fixConflict(id))
  handle('copies:setUp', false, (id, shown) => setUpCopy(id, shown))
  handle('chats:handOff', false, (id) => handOff(id))
  handle('chats:end', undefined, (id) => { if (isUuid(id)) endWithUndo(id) })
  handle('chats:pause', false, (id) => pauseChat(id))
  handle('chats:pauseIdle', 0, () => pauseIdle())
  handle('chats:dismiss', undefined, (id) => { if (isUuid(id)) chats.dismiss(id) })
  handle('chats:list', [], () => chats.list())
  handle('chats:answerPermission', false, (id, askId, allow) => isUuid(id) && isUuid(askId) && typeof allow === 'boolean' && chats.answer(id, askId, allow))
  handle('chats:answerQuestion', false, (id, askId, picks) => isUuid(id) && isUuid(askId) && Array.isArray(picks) && chats.answer(id, askId, picks))
  handle('chats:sendTo', false, (id, text, from) => sendTo(id, text, from))
  handle('chats:resumable', [], () => openChats?.resumable() ?? [])
  handle('chats:resume', err('INVALID_ARGUMENT', 'Invalid sender'), (id) => resumeChat(id))
  handle('chats:undoEnd', err('INVALID_ARGUMENT', 'Invalid sender'), (id) => undoEnd(id))
  handle('suggestions:list', [], () => suggestions.list())
  handle('suggestions:start', err('INVALID_ARGUMENT', 'Invalid sender'), (id) => startSuggestion(id))
  handle('suggestions:dismiss', undefined, (id) => { if (isUuid(id)) suggestions.remove(id) })
  handle('chats:dismissResumable', undefined, (id) => {
    const copy = isUuid(id) ? openChats?.get(id)?.copy : undefined
    if (isUuid(id)) openChats?.dismiss(id)
    if (copy) void copies?.tidy(copy)
  })
  handle('chats:commands', [], (id) => (isUuid(id) ? chats.commands(id) : []))
  handle('chats:subagents', [], (id) => (isUuid(id) ? chats.subagents(id) : []))
  handle('chats:files', [], (id) => (isUuid(id) ? chats.files(id) : []))
  handle('chats:agents', [], (id) => { // the user's agents plus the chat's repo's own (.claude/agents)
    const c = isUuid(id) ? chats.get(id) : undefined
    if (!c) return []
    const r = resolveIn(c.root, c.repo)
    return agentNames([join(CLAUDE_DIR, 'agents'), ...(r.ok ? [join(r.path, c.copy?.dir ?? '', '.claude', 'agents')] : [])])
  })
  listen('chats:setViewed', (id) => { viewedChat = isUuid(id) ? id : null; if (viewedChat) chats.seen(viewedChat) })
  handle('terminal:open', err('INVALID_ARGUMENT', 'Invalid sender'), (root, repo, copy) => openTerminal(root, repo, copy))
  handle('terminal:new', err('INVALID_ARGUMENT', 'Invalid sender'), (root, repo, splitOf, copy) => spawnShell(root, repo, splitOf, copy))
  handle('terminal:list', [], (root, repo, copy) => listTerminals(root, repo, copy))
  listen('terminal:rename', (id, title) => {
    const m = isUuid(id) ? shellMeta.get(id) : undefined
    const t = typeof title === 'string' ? title.trim() : ''
    if (m && t.length >= 1 && t.length <= 40 && !/[\x00-\x1f\x7f]/.test(t)) m.title = t
  })
  listen('terminal:kill', (id) => { if (isUuid(id) && shells.get(id)) shells.end(id) })
  handle('terminal:link', null, async (root, repo, text, cwd, copy) => {
    const r = await resolveAt(root, repo, copy)
    return r.ok ? resolveLink(r.path, text, cwd) : null
  })
  handle('run:state', { running: false, url: null }, (root, repo, copy) => runMarks.get(runShell(root, repo, copy) ?? '')?.state() ?? { running: false, url: null })
  handle('run:start', err('INVALID_ARGUMENT', 'Invalid sender'), (root, repo, command, copy) => runStart(root, repo, command, copy))
  listen('run:stop', (root, repo, copy) => {
    const id = runShell(root, repo, copy), r = id ? runs.get(id) : undefined
    if (r) { clearTimeout(r.again); r.again = undefined } // a Restart still waiting must not type it again
    if (id && isRunning(id)) shells.write(id, '\x03')
  })
  listen('run:restart', (root, repo, copy) => runRestart(root, repo, copy))
  handle('pty:scrollback', { data: '', end: 0 }, (id) => (isUuid(id) ? pty(id).scrollback(id) : { data: '', end: 0 }))
  listen('pty:write', (id, data) => { if (isUuid(id) && typeof data === 'string') pty(id).write(id, data) })
  listen('pty:resize', (id, c, r) => { if (isUuid(id)) pty(id).resize(id, c, r) })
  // api.md §9: the renderer reports its Browser tabs; main drives the guests. Every id is validated, the guest must be ours.
  const tabRef = (m: any): m is { browserId: string; tabId: number } =>
    !!m && typeof m === 'object' && isUuid(m.browserId) && Number.isInteger(m.tabId) && m.tabId >= 1 && m.tabId <= 1e9
  const guestOf = (m: unknown) => { const wc = tabRef(m) ? registry.get(m.browserId)?.tabs.get(m.tabId) : undefined; return wc && !wc.isDestroyed() ? wc : undefined }
  listen('browser:register', (m) => {
    if (!tabRef(m)) return
    const { root, repo, webContentsId } = m as { root?: unknown; repo?: unknown; webContentsId?: unknown }
    if (!Number.isInteger(webContentsId) || !resolveIn(root, repo).ok) return
    const wc = webContents.fromId(webContentsId as number)
    if (!wc || wc.isDestroyed() || wc.getType() !== 'webview' || wc.hostWebContents !== win?.webContents) return
    const owner = chats.list().find((c) => c.browserId === m.browserId)
    if (owner && (owner.root !== root || owner.repo !== repo)) return
    registry.register(m.browserId, root as string, repo as string, m.tabId, wc)
  })
  listen('browser:unregister', (m) => { if (tabRef(m)) registry.unregister(m.browserId, m.tabId) })
  listen('browser:active', (m) => { if (tabRef(m)) registry.setActive(m.browserId, m.tabId) })
  listen('browser:emulate', (m) => {
    const { device, landscape } = (m ?? {}) as { device?: unknown; landscape?: unknown }
    if ((device !== null && !isDeviceId(device)) || typeof landscape !== 'boolean') return
    const wc = guestOf(m)
    if (wc) emulate(wc, device, landscape).catch((e) => console.error('[devices] emulation failed:', (e as Error).message))
  })
  handle('browser:point', null, async (m) => {
    const wc = guestOf(m)
    const chat = wc && chatOfBrowser(m.browserId)
    if (!wc || !chat) return null
    pointed.delete(chat.id)
    const r = await pick(wc)
    if (!r || wc.isDestroyed() || !chatOfBrowser(m.browserId)) return null
    const d = deviceOf(wc)
    pointed.set(chat.id, { ...r, tabId: m.tabId, url: wc.getURL(), device: d && `${DEVICES[d.id].name}${d.landscape ? ', landscape' : ''}` })
    return { what: r.picked.what }
  })
  listen('browser:pointCancel', (m) => {
    const wc = guestOf(m)
    if (wc) cancelPick(wc)
    const chat = tabRef(m) && chatOfBrowser(m.browserId)
    if (chat) pointed.delete(chat.id)
  })
  handle('browser:pointSend', 'failed', (m, note) => {
    const chat = tabRef(m) && chatOfBrowser(m.browserId)
    return chat ? sendPoint(chat.id, m.tabId, note) : 'failed'
  })
  handle('github:list', { state: 'error', message: 'Invalid sender' }, () => gh.list())
  handle('github:clone', err('INVALID_ARGUMENT', 'Invalid sender'), (id) => gh.clone(id))
  handle('app:state', appState(), () => appState())
  handle('app:getOpenAtLogin', false, () => getOpenAtLogin())
  handle('app:setOpenAtLogin', false, (v) => (typeof v === 'boolean' ? setOpenAtLogin(v) : getOpenAtLogin()))
  handle('app:getSettings', store.settings, () => store.settings)
  handle('app:setSetting', store.settings, (key, value) => {
    const change = flagsFor(key, value)
    if (change) try {
      store.setFlags(change)
      if (key === 'keepAwake') syncAwake()
      if (key === 'stuckMinutes') chats.rewatch()
      win?.webContents.send('app:settingsChanged', store.settings)
    } catch (e) { console.error(`[roots] could not save ${key}:`, (e as Error).message) }
    return store.settings
  })
  handle('usage:get', { limits: {}, days: [] }, () => {
    const days = readStats(join(CLAUDE_DIR, 'stats-cache.json'))
    return { limits: limits.get(), days, ...(days.length && { through: days[days.length - 1].date }) }
  })
  handle('app:getChrome', false, () => store.chrome)
  handle('app:setChrome', false, (v) => {
    if (typeof v === 'boolean') try { store.setFlag('chrome', v) } catch (e) { console.error('[roots] could not save Chats use Chrome:', (e as Error).message) }
    return store.chrome
  })
  handle('app:getShowBrowser', false, () => store.showBrowser)
  handle('app:setShowBrowser', false, (v) => {
    if (typeof v === 'boolean') try { store.setFlag('showBrowser', v) } catch (e) { console.error('[roots] could not save Show browsers:', (e as Error).message) }
    return store.showBrowser
  })
  handle('app:getNewSubagent', true, () => !store.noNewSubagent)
  handle('app:setNewSubagent', true, (v) => {
    if (typeof v === 'boolean') try { store.setFlag('noNewSubagent', !v) } catch (e) { console.error('[roots] could not save New subagent box:', (e as Error).message) }
    return !store.noNewSubagent
  })
  const newChat = (): NewChatSettings => ({ agent: store.agent, model: store.model, agents: AGENTS.map((a) => ({ ...a, found: !!findAgent(a.id, loginEnv.PATH) })) })
  handle('app:getNewChat', { agent: 'claude', model: '', agents: [] }, async () => { await setupPromise; return newChat() }) // the login PATH is known by then
  handle('app:setAgent', 'claude', (v) => {
    if (isAgentId(v) && findAgent(v, loginEnv.PATH)) try { store.setFlag('agent', v) } catch (e) { console.error('[roots] could not save Coding agent:', (e as Error).message) }
    return store.agent
  })
  handle('app:setModel', '', (v) => {
    if (isModel(v)) try { store.setFlag('model', v) } catch (e) { console.error('[roots] could not save Claude model:', (e as Error).message) }
    return store.model
  })
}

app.whenReady().then(async () => {
  store = new RootStore(join(app.getPath('userData'), 'roots.json'), real(REPOS_ROOT))
  openChats = new OpenChats(join(app.getPath('userData'), 'open-chats.json'), () => win?.webContents.send('chats:resumableChanged'))
  limits = createLimits(join(app.getPath('userData'), 'usage.json'), () => win?.webContents.send('usage:changed'),
    (key, l) => { if (store.settings.limitNotice) notify(`limit:${key}`, 'Claude plan limit', limitNotice(key, l, Date.now())) }) // Settings, Alerts; the sound follows Notification sound in notify
  copies = createCopies({
    file: join(app.getPath('userData'), 'worktrees.json'), git, chats: () => chats.list(),
    repo: (root, repo) => { const r = isEntry(root) ? undefined : resolveIn(root, repo); return r?.ok ? r.path : null },
    kept: (id) => !!openChats?.usesCopy(id) || endedChats.usesCopy(id),
    onChange: () => win?.webContents.send('copies:changed'),
    gone: (id) => { for (const [shell, m] of shellMeta) if (m.copy === id) void shells.end(shell) }
  })
  pointsDir = join(app.getPath('userData'), 'points')
  rmSync(pointsDir, { recursive: true, force: true }) // left by a crash
  registerIpc()
  const web = session.fromPartition(BROWSER_PARTITION)
  // Only folder access (File System Access API) for the user's own localhost apps; everything else stays denied.
  web.setPermissionRequestHandler((_wc, perm, cb, details) => cb(perm === 'fileSystem' && isLocalDev(details.requestingUrl)))
  web.setPermissionCheckHandler((_wc, perm, origin) => perm === 'fileSystem' && isLocalDev(origin))
  web.on('will-download', (_e, item) => item.cancel())
  watchNetwork(web) // browser_network (round five E2): nothing else in the app listens on this session's webRequest
  web.protocol.handle('agent-file', async (req) => {
    const u = new URL(req.url)
    const h = fileHosts.get(u.host)
    const r = h ? resolveIn(h.root, h.repo) : null
    const c = r?.ok ? confine(r.path, u.pathname.split('/').slice(1).map(decodeURIComponent).join('/'), false) : null
    try {
      if (c?.ok && statSync(c.real).isFile()) {
        const f = await net.fetch(pathToFileURL(c.real).toString())
        const headers = new Headers(f.headers)
        headers.set('Content-Security-Policy', "connect-src 'self'")
        headers.set('Cross-Origin-Resource-Policy', 'same-origin')
        headers.set('X-Content-Type-Options', 'nosniff')
        return new Response(f.body, { status: f.status, headers })
      }
    } catch { /* 404 */ }
    return new Response('Not found', { status: 404 })
  })
  const hidden = !TEST && (() => { try { return app.getLoginItemSettings().wasOpenedAtLogin } catch { return false } })()
  if (TEST) app.dock?.hide()
  createWindow(hidden)
  if (!TEST) createTray() // under test there's no menu-bar icon; T.trayTitle stands in for it
  powerMonitor.on('shutdown', () => { quitting = true; openChats?.close() }) // claude may be told to stop before the app is
  loginEnv = await readLoginEnv()
  envKnown = true
  envReady()
  recheckClaude()
  void copies.sweep()
  await setupStatus()
  setupDone()
})
