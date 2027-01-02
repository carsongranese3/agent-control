import { expect } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const ROOT = resolve(__dirname, '../..')

export interface Harness { app: ElectronApplication; page: Page; log: string; reposRoot: string; userData: string; tmp: string }

export function makeFixtures(repos = ['alpha', 'Beta', 'gamma'], ud = 'ud') {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ac-e2e-')))
  const reposRoot = join(tmp, 'repos')
  mkdirSync(reposRoot, { recursive: true })
  for (const r of repos) mkdirSync(join(reposRoot, r, '.git'), { recursive: true })
  mkdirSync(join(reposRoot, 'notes'))
  mkdirSync(join(reposRoot, '.hidden', '.git'), { recursive: true })
  return { tmp, reposRoot, userData: join(tmp, ud), log: join(tmp, 'stub.log') }
}

export interface LaunchOpts {
  repos?: string[]
  udName?: string                     // user-data dir name (long -> forces the socket tmp fallback)
  env?: Record<string, string>
  path?: (f: ReturnType<typeof makeFixtures>) => string   // replaces PATH entirely (default: fixtures dir + inherited PATH)
  setup?: (f: ReturnType<typeof makeFixtures>) => void   // runs before the app starts
}

export const launch = (env: Record<string, string> = {}) => launchWith({ env })

export async function launchWith(o: LaunchOpts = {}): Promise<Harness> {
  const f = makeFixtures(o.repos, o.udName)
  o.setup?.(f)
  const env = o.env ?? {}
  const app = await electron.launch({
    args: [ROOT, `--user-data-dir=${f.userData}`],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AGENT_CONTROL_REPOS_ROOT: f.reposRoot,
      AGENT_CONTROL_HQ_DIR: join(f.tmp, 'hq'), // absent unless a test creates it; never the real ~/hq
      AGENT_CONTROL_CLAUDE_DIR: join(f.tmp, 'claude-home'), // absent unless a test creates it; never the real ~/.claude
      AGENT_CONTROL_SHELL_ENV: 'inherit',
      AGENT_CONTROL_TERMINAL_SHELL: '/bin/sh', // the project Terminal tab; never the user's shell profile
      STUB_LOG: f.log,
      AGENT_CONTROL_GH: join(ROOT, 'tests/fixtures/gh-bin/gh'),
      GH_STUB_LOG: join(f.tmp, 'gh.log'),
      PATH: o.path?.(f) ?? `${join(ROOT, 'tests/fixtures')}:${process.env.PATH}`,
      ...env
    }
  })
  const page = await app.firstWindow()
  await page.waitForSelector('html[data-ready]', { state: 'attached' }) // the window listens for chats and Browser requests from here on
  return { app, page, ...f }
}

export const stubLog = (h: Harness): Array<{ argv: string[]; cwd: string; chatId: string; pid: number; headless?: string; show?: string }> => {
  try { return readFileSync(h.log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
}

export const ghLog = (h: Harness): Array<{ argv: string[]; cwd: string }> => {
  try { return readFileSync(join(h.tmp, 'gh.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
}

// ---- shared helpers for the AC suites

export type Api = typeof window.agentControl
export const T = (h: Harness) => h.app.evaluate(() => {
  const t = (globalThis as any).__agentControlTest
  return {
    notifications: t.notifications.map(({ click: _c, ...n }: any) => n) as Array<{ id: string; chatId: string; title: string; body: string; withdrawn: boolean }>,
    trayTitle: t.trayTitle as string,
    loginItemCalls: t.loginItemCalls as Array<{ openAtLogin: boolean }>,
    quitShown: t.quitDialog.shown as string[],
    pids: t.chatPids() as Record<string, number>,
    awake: t.awake() as boolean
  }
})

/** Switch the left-rail tab: 'Chats' (board) or 'Projects' (project boxes). */
export const tab = (h: Harness, name: 'Chats' | 'Projects' | 'GitHub') =>
  h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name }).click()

export async function closeApp(h: Harness) {
  await h.app.evaluate(() => { (globalThis as any).__agentControlTest.quitDialog.answer = 'quit' }).catch(() => {})
  await h.app.close().catch(() => {})
}

export const api = {
  start: (h: Harness, repo: string, name?: string, root = 'default') =>
    h.page.evaluate(async ([r, p, ro]) => {
      const res = await window.agentControl.startChat(ro, r, p)
      if (!res.ok) throw new Error(res.error.code)
      return res.value
    }, [repo, name, root] as const),
  /** A new chat starts needs_you/new; drive it to Working with the stub's :work line. */
  startWorking: async (h: Harness, repo: string, name?: string, root = 'default') => {
    const c = await api.start(h, repo, name, root)
    await api.write(h, c.id, ':work\n')
    await expect.poll(async () => (await api.chats(h)).find((x) => x.id === c.id)?.status).toBe('working')
    return c
  },
  chats: (h: Harness) => h.page.evaluate(() => window.agentControl.listChats()),
  write: (h: Harness, id: string, data: string) => h.page.evaluate(([i, d]) => window.agentControl.ptyWrite(i, d), [id, data] as const),
  scrollback: (h: Harness, id: string) => h.page.evaluate((i) => window.agentControl.ptyScrollback(i), id)
}

/** Quick-start bar: pick a repo, type a chat name (optional), press Enter. */
export async function startUI(h: Harness, repo: string, name?: string) {
  await h.page.getByRole('combobox', { name: 'Project' }).selectOption(repo)
  const ta = h.page.getByRole('textbox', { name: 'Chat name' })
  await ta.fill(name ?? '')
  await ta.press('Enter')
}

/** Sidebar (Chats tab) -> "Open <repo>" -> Sessions "New chat in <repo>", with an optional chat name. */
export async function newChatIn(h: Harness, repo: string, root?: string, name?: string) {
  const sb = h.page.getByRole('complementary', { name: 'Projects' })
  await (root ? sb.getByRole('group', { name: root }) : sb).getByRole('button', { name: `Open ${repo}`, exact: true }).click()
  const s = sessions(h)
  if (name) await s.getByRole('textbox', { name: 'Chat name' }).fill(name)
  await s.getByRole('button', { name: `New chat in ${repo}` }).click()
}

/** Projects tab card -> project view -> Sessions "New chat in <repo>". */
export async function cardNewChat(h: Harness, repo: string) {
  await h.page.getByRole('button', { name: `Open ${repo}`, exact: true }).click()
  await sessions(h).getByRole('button', { name: `New chat in ${repo}` }).click()
}

export const sessions = (h: Harness) => h.page.getByRole('complementary', { name: 'Sessions' })

/** The window 'focus' event is what triggers refresh() (api.md). */
export const refocus = (h: Harness) => h.page.evaluate(() => window.dispatchEvent(new Event('focus')))

export const card = (h: Harness, title: string | RegExp) =>
  h.page.getByRole('article').filter({ has: h.page.locator('.title', { hasText: title }) })

export const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Source control starts collapsed (Files starts open); expand a section (no-op if already open). */
export async function expandPanel(h: Harness, name: 'Files' | 'Source control') {
  const b = h.page.getByRole('button', { name, exact: true })
  if ((await b.getAttribute('aria-expanded')) === 'false') await b.click()
}
