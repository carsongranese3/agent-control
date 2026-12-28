import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launch, launchWith, stubLog, type Harness } from './helpers'

let h: Harness
test.beforeEach(async () => { h = await launch() })
test.afterEach(async () => {
  // the Quit confirmation defaults to 'cancel' under test, so answer 'quit' before closing
  await h.app.evaluate(() => { (globalThis as any).__agentControlTest.quitDialog.answer = 'quit' })
  await h.app.close().catch(() => {})
})

const startChat = (prompt?: string) =>
  h.page.evaluate(([p]) => window.agentControl.startChat('default', 'alpha', p), [prompt] as const)
const chats = () => h.page.evaluate(() => window.agentControl.listChats())

test('app launches and shows fixture repos in order', async () => {
  const { projects, appState } = await h.page.evaluate(() => window.agentControl.refresh())
  expect(projects.map((p) => p.name)).toEqual(['alpha', 'Beta', 'gamma'])
  expect(appState.claudeFound).toBe(true)
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  expect(await h.page.evaluate(() => [typeof (window as any).require, typeof (window as any).process])).toEqual(['undefined', 'undefined'])
})

test('startChat spawns the stub with the right argv and cwd', async () => {
  const r = await startChat('fix it')
  expect(r.ok && r.value.title).toBe('fix it')
  await expect.poll(() => stubLog(h).length).toBe(1)
  const [l] = stubLog(h)
  expect(l.cwd).toBe(`${h.reposRoot}/alpha`)
  expect(l.headless).toBe('true') // subagents' Playwright runs hidden
  expect(l.show).toBe('0')
  expect(l.argv.slice(0, 1)).toEqual(['--settings'])
  expect(l.argv[1]).toContain(h.userData)
  expect(l.argv).toHaveLength(8)
  expect(l.argv[2]).toBe('--mcp-config')
  expect(l.argv[3]).toMatch(new RegExp(`^${h.userData}/mcp/[0-9a-f-]{36}\\.json$`))
  expect(l.argv[4]).toBe('--append-system-prompt')
  expect(l.argv[5]).toContain('This chat runs inside Agent Control')
  expect(l.argv[5]).toContain('AGENT_CONTROL_SHOW_BROWSER=0')
  const bad = await h.page.evaluate(() => window.agentControl.startChat('default', '../../etc'))
  expect(bad).toMatchObject({ ok: false, error: { code: 'INVALID_REPO' } })
  expect(stubLog(h).length).toBe(1)
})

test('a :perm hook flips status through the real hook.sh and socket', async () => {
  const r = await startChat('go')
  if (!r.ok) throw new Error('start failed')
  const id = r.value.id
  await h.page.evaluate((i) => window.agentControl.ptyWrite(i, ':work\n'), id)
  await expect.poll(async () => (await chats())[0].status).toBe('working')
  await h.page.evaluate((i) => window.agentControl.ptyWrite(i, ':perm\n'), id)
  await expect.poll(async () => (await chats())[0]?.status).toBe('needs_you')
  const c = (await chats())[0]
  expect(c).toMatchObject({ needsReason: 'permission', message: 'Claude needs your permission to use Bash' })
  const t = await h.app.evaluate(() => (globalThis as any).__agentControlTest)
  expect(t.notifications).toHaveLength(1)
  expect(t.notifications[0].title).toBe('alpha needs an answer')
  expect(t.trayTitle).toBe('1')
  const sb = await h.page.evaluate((i) => window.agentControl.ptyScrollback(i), id)
  expect(sb.data).toContain('stub claude ready')
})

test('Settings (rail gear): switches save Chats use Chrome and Open at login', async () => {
  await h.page.getByRole('button', { name: 'Settings' }).click()
  await expect(h.page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  const chrome = h.page.getByRole('switch', { name: 'Chats use Chrome' })
  const login = h.page.getByRole('switch', { name: 'Open at login' })
  await expect(chrome).not.toBeChecked()
  await expect(login).not.toBeChecked()
  await expect(chrome).toHaveAccessibleDescription(/in-app Browser/)
  await chrome.focus()
  await h.page.keyboard.press('Space')
  await expect(chrome).toBeChecked()
  expect(await h.page.evaluate(() => window.agentControl.getChrome())).toBe(true)
  await login.click()
  await expect(login).toBeChecked()
  expect((await h.app.evaluate(() => (globalThis as any).__agentControlTest.loginItemCalls)).at(-1)).toEqual({ openAtLogin: true })
  // Non-boolean input is ignored.
  expect(await h.page.evaluate(() => (window.agentControl.setChrome as any)('yes'))).toBe(true)
  await h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Chats/ }).click()
  await startChat('web')
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].argv[2]).toBe('--chrome')
  await h.page.getByRole('button', { name: 'Settings' }).click()
  await h.page.getByRole('switch', { name: 'Chats use Chrome' }).click()
  expect(await h.page.evaluate(() => window.agentControl.getChrome())).toBe(false)
})

test.describe('Chats use Chrome', () => {
  test.beforeEach(async () => {
    await h.app.evaluate(() => { (globalThis as any).__agentControlTest.quitDialog.answer = 'quit' })
    await h.app.close().catch(() => {})
    h = await launchWith({ setup: (f) => { mkdirSync(f.userData, { recursive: true }); writeFileSync(join(f.userData, 'roots.json'), JSON.stringify({ roots: [], entries: {}, chrome: true })) } })
  })
  test('new chats get --chrome and the Chrome system prompt', async () => {
    await startChat('web')
    await expect.poll(() => stubLog(h).length).toBe(1)
    const { argv } = stubLog(h)[0]
    expect(argv[2]).toBe('--chrome')
    expect(argv[argv.indexOf('--append-system-prompt') + 1]).toContain('Claude in Chrome')
    expect(argv).toContain('--mcp-config') // in-app browser tools stay available
  })
})
