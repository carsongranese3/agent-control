import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, Tray, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { chmodSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AppState, Chat, ErrorCode, Result } from '../shared/types'
import { ChatManager } from './chats'
import { readProjectDocs } from './docs'
import { captureLoginEnv, findClaude } from './env'
import { discoverProjects, displayPath, resolveRepo } from './repos'
import { startSocket } from './socket'
import { isUuid } from './status'

const TEST = process.env.NODE_ENV === 'test' && !app.isPackaged
if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => showWindow())
const REPOS_ROOT = (TEST && process.env.AGENT_CONTROL_REPOS_ROOT) || join(homedir(), 'dev', 'GitHub')
const MAX_PROMPT = 100_000
const RES = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'resources')
const HOOK_EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Notification', 'Stop', 'StopFailure']

app.setName('Agent Control')

let win: BrowserWindow | null = null
let tray: Tray | null = null
let loginEnv: Record<string, string> = {}
let claudeFound = false
let status: AppState['status'] = { on: false, reason: 'Starting' }
let settingsFile = ''
let socketPath = ''
let viewedChat: string | null = null
let quitting = false
let hookSeen = false

// ---- test-only surface (api.md §4)
const T = {
  notifications: [] as Array<{ id: string; chatId: string; title: string; body: string; withdrawn: boolean; click(): void }>,
  trayTitle: '',
  loginItemCalls: [] as Array<{ openAtLogin: boolean }>,
  quitDialog: { answer: 'cancel' as 'quit' | 'cancel', shown: [] as string[] },
  chatPids: () => chats.pids(),
  trayShow: () => showWindow(),
  requestQuit: () => app.quit()
}
if (TEST) (globalThis as Record<string, unknown>).__agentControlTest = T
let testLoginFlag = false

// ---- chats
const live = new Map<string, Notification>()
const inNeedsLane = (c: Chat) => c.status === 'needs_you' || c.status === 'exited'
const LABEL = { permission: 'Asking permission', finished: 'Finished, waiting for you', input: 'Waiting for input' }
const label = (c: Chat) => (c.status === 'exited' ? `Exited (code ${c.exitCode})` : LABEL[c.needsReason ?? 'input'])

const chats: ChatManager = new ChatManager({
  onChange() {
    win?.webContents.send('chats:changed', chats.list())
    const n = chats.list().filter(inNeedsLane).length
    tray?.setTitle(n > 0 ? String(n) : '')
    T.trayTitle = n > 0 ? String(n) : ''
  },
  onData: (chatId, data, end) => win?.webContents.send('pty:data', { chatId, data, end }),
  onNeedsYou(chat) {
    if (viewedChat === chat.id && win?.isFocused() && win.isVisible()) return // Q4: user is looking at it
    const title = chat.status === 'exited' ? `${chat.repo} chat exited` : `${chat.repo} needs you`
    const body = `${label(chat)}: ${chat.title}`
    const click = () => { showWindow(); win?.webContents.send('chats:open', chats.get(chat.id) ? chat.id : null) }
    if (TEST) {
      T.notifications.push({ id: randomUUID(), chatId: chat.id, title, body, withdrawn: false, click })
      return
    }
    const n = new Notification({ title, body })
    n.on('click', click)
    live.get(chat.id)?.close()
    live.set(chat.id, n)
    n.show()
  },
  onRemoved(chatId) {
    if (TEST) T.notifications.filter((n) => n.chatId === chatId).forEach((n) => (n.withdrawn = true))
    live.get(chatId)?.close()
    live.delete(chatId)
    if (viewedChat === chatId) viewedChat = null
  }
})

function appState(): AppState { return { reposRoot: displayPath(REPOS_ROOT), claudeFound, status } }
function setState(patch: { claudeFound?: boolean; status?: AppState['status'] }) {
  const before = JSON.stringify(appState())
  if (patch.claudeFound !== undefined) claudeFound = patch.claudeFound
  if (patch.status) status = patch.status
  if (JSON.stringify(appState()) !== before) win?.webContents.send('app:stateChanged', appState())
}
function recheckClaude() { setState({ claudeFound: !!findClaude(loginEnv.PATH) }) }

const makeTitle = (p: string) => {
  const one = p.replace(/\s+/g, ' ').trim()
  return !one ? 'New chat' : one.length > 80 ? one.slice(0, 80) + '…' : one
}
const err = (code: ErrorCode, message: string): Result<never> => ({ ok: false, error: { code, message } })

async function startChat(repo: unknown, prompt: unknown): Promise<Result<Chat>> {
  const r = resolveRepo(REPOS_ROOT, repo)
  if (!r.ok) return err(r.code, r.code === 'REPO_GONE' ? 'That repo is gone' : 'Invalid repo')
  if (prompt !== undefined && (typeof prompt !== 'string' || prompt.includes('\0'))) return err('INVALID_ARGUMENT', 'Invalid prompt')
  const p = ((prompt as string | undefined) ?? '').trim()
  if (p.length > MAX_PROMPT) return err('PROMPT_TOO_LONG', `Prompt too long (max ${MAX_PROMPT.toLocaleString('en-US')} characters)`)
  const claude = findClaude(loginEnv.PATH)
  setState({ claudeFound: !!claude })
  if (!claude) return err('CLAUDE_MISSING', 'claude not found on PATH')

  const id = randomUUID()
  const now = Date.now()
  const chat: Chat = {
    id, repo: r.path.split('/').pop()!, startedAt: now, statusSince: now,
    title: makeTitle(p),
    ...(!status.on ? { status: 'unknown' } : p ? { status: 'working' } : { status: 'needs_you', needsReason: 'input' })
  }
  // Args array only, never a shell string; `--` protects prompts that start with `-`.
  const args = [...(status.on ? ['--settings', settingsFile] : []), ...(p ? ['--', p] : [])]
  const env = { ...loginEnv, TERM: 'xterm-256color', AGENT_CONTROL_CHAT_ID: id, AGENT_CONTROL_SOCKET: socketPath }
  try {
    chats.start({ chat, file: claude, args, cwd: r.path, env })
  } catch (e) {
    return err('SPAWN_FAILED', String((e as Error).message))
  }
  // V2b: no hook event ever received after a submitted prompt means hooks are off (e.g. disableAllHooks)
  if (p && status.on && !hookSeen && (!TEST || process.env.AGENT_CONTROL_HOOK_WATCHDOG)) {
    setTimeout(() => { if (!hookSeen && status.on) setState({ status: { on: false, reason: 'No hook events received' } }) }, 15_000).unref()
  }
  return { ok: true, value: chats.get(id) ? { ...chats.get(id)! } : chat }
}

// ---- hooks settings + socket
async function setupStatus() {
  const hookSh = join(RES, 'hook', 'hook.sh')
  if (hookSh.includes("'")) return setState({ status: { on: false, reason: 'Unsupported install path' } })
  try {
    const dir = app.getPath('userData')
    const s = await startSocket(dir, (id, h) => { if (chats.hook(id, h)) hookSeen = true; else console.error('[socket] dropped: unknown chat', id) },
      TEST && process.env.AGENT_CONTROL_FORCE_SOCKET_FAIL === '1')
    socketPath = s.path
    const entry = [{ hooks: [{ type: 'command', command: `/bin/sh '${hookSh}'`, timeout: 5 }] }]
    settingsFile = join(dir, 'hooks-settings.json')
    writeFileSync(settingsFile, JSON.stringify({ hooks: Object.fromEntries(HOOK_EVENTS.map((e) => [e, entry])) }, null, 2), { mode: 0o600 })
    chmodSync(settingsFile, 0o600)
    setState({ status: { on: true } })
  } catch (e) {
    console.error('[status] off:', e)
    setState({ status: { on: false, reason: (e as Error).message.slice(0, 120) } })
  }
}

// ---- window, tray, quit
function showWindow() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createWindow(hidden: boolean) {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600, show: !hidden, backgroundColor: '#101114',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win?.hide() } })
  win.on('closed', () => (win = null))
  if (process.env.ELECTRON_RENDERER_URL && !app.isPackaged) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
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
  tray.on('right-click', () => tray?.popUpContextMenu(Menu.buildFromTemplate([
    { label: 'Show Agent Control', click: showWindow },
    { label: 'Open at login', type: 'checkbox', checked: getOpenAtLogin(), click: (i) => setOpenAtLogin(i.checked) },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ])))
}

app.on('before-quit', (e) => {
  if (quitting) return
  const n = chats.openCount()
  if (n === 0) { quitting = true; return }
  e.preventDefault()
  const message = `Quit and end ${n} ${n === 1 ? 'chat' : 'chats'}?`
  const finish = (quit: boolean) => { if (quit) { quitting = true; chats.killAll(); app.quit() } }
  if (TEST) { T.quitDialog.shown.push(message); finish(T.quitDialog.answer === 'quit'); return }
  dialog.showMessageBox({ type: 'question', message, buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1 }).then((r) => finish(r.response === 0))
})
app.on('will-quit', () => chats.killAll())
app.on('activate', showWindow)

// ---- IPC (sender must be our own window)
const own = (e: IpcMainInvokeEvent | { sender: unknown }) => !!win && e.sender === win.webContents
const handle = (ch: string, empty: unknown, fn: (...a: any[]) => unknown) => ipcMain.handle(ch, (e, ...a) => (own(e) ? fn(...a) : empty))
const listen = (ch: string, fn: (...a: any[]) => void) => ipcMain.on(ch, (e, ...a) => { if (own(e)) fn(...a) })

function registerIpc() {
  handle('projects:refresh', { projects: [], appState: appState() }, () => { recheckClaude(); return { projects: discoverProjects(REPOS_ROOT), appState: appState() } })
  handle('projects:docs', { next: null, decisions: [] }, (repo: unknown) => {
    const r = resolveRepo(REPOS_ROOT, repo)
    return r.ok ? readProjectDocs(r.path) : { next: null, decisions: [] }
  })
  handle('chats:start', err('INVALID_ARGUMENT', 'Invalid sender'), (repo, prompt) => startChat(repo, prompt))
  handle('chats:end', undefined, (id) => { if (isUuid(id)) chats.end(id) })
  handle('chats:dismiss', undefined, (id) => { if (isUuid(id)) chats.dismiss(id) })
  handle('chats:list', [], () => chats.list())
  listen('chats:setViewed', (id) => { viewedChat = isUuid(id) ? id : null })
  handle('pty:scrollback', { data: '', end: 0 }, (id) => (isUuid(id) ? chats.scrollback(id) : { data: '', end: 0 }))
  listen('pty:write', (id, data) => { if (isUuid(id) && typeof data === 'string') chats.write(id, data) })
  listen('pty:resize', (id, c, r) => { if (isUuid(id)) chats.resize(id, c, r) })
  handle('app:state', appState(), () => appState())
  handle('app:getOpenAtLogin', false, () => getOpenAtLogin())
  handle('app:setOpenAtLogin', false, (v) => (typeof v === 'boolean' ? setOpenAtLogin(v) : getOpenAtLogin()))
}

app.whenReady().then(async () => {
  registerIpc()
  const hidden = !TEST && (() => { try { return app.getLoginItemSettings().wasOpenedAtLogin } catch { return false } })()
  createWindow(hidden)
  createTray()
  powerMonitor.on('shutdown', () => { quitting = true })
  loginEnv = TEST && process.env.AGENT_CONTROL_SHELL_ENV === 'inherit' ? (process.env as Record<string, string>) : await captureLoginEnv()
  recheckClaude()
  await setupStatus()
})
