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
      AGENT_CONTROL_SHELL_ENV: 'inherit',
      STUB_LOG: f.log,
      PATH: o.path?.(f) ?? `${join(ROOT, 'tests/fixtures')}:${process.env.PATH}`,
      ...env
    }
  })
  const page = await app.firstWindow()
  return { app, page, ...f }
}

export const stubLog = (h: Harness): Array<{ argv: string[]; cwd: string; chatId: string; pid: number }> => {
  try { return readFileSync(h.log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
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
    pids: t.chatPids() as Record<string, number>
  }
})

export async function closeApp(h: Harness) {
  await h.app.evaluate(() => { (globalThis as any).__agentControlTest.quitDialog.answer = 'quit' }).catch(() => {})
  await h.app.close().catch(() => {})
}

export const api = {
  start: (h: Harness, repo: string, prompt?: string) =>
    h.page.evaluate(async ([r, p]) => {
      const res = await window.agentControl.startChat(r, p)
      if (!res.ok) throw new Error(res.error.code)
      return res.value
    }, [repo, prompt] as const),
  chats: (h: Harness) => h.page.evaluate(() => window.agentControl.listChats()),
  write: (h: Harness, id: string, data: string) => h.page.evaluate(([i, d]) => window.agentControl.ptyWrite(i, d), [id, data] as const),
  scrollback: (h: Harness, id: string) => h.page.evaluate((i) => window.agentControl.ptyScrollback(i), id)
}

/** Quick-start bar: pick a repo, type a prompt (optional), press Enter. */
export async function startUI(h: Harness, repo: string, prompt?: string) {
  await h.page.getByRole('combobox', { name: 'Project' }).selectOption(repo)
  const ta = h.page.getByRole('textbox', { name: 'First prompt' })
  await ta.fill(prompt ?? '')
  await ta.press('Enter')
}

/** The window 'focus' event is what triggers refresh() (api.md). */
export const refocus = (h: Harness) => h.page.evaluate(() => window.dispatchEvent(new Event('focus')))

export const card = (h: Harness, title: string | RegExp) =>
  h.page.getByRole('article').filter({ has: h.page.locator('.title', { hasText: title }) })

export const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
