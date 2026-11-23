// Edge cases and security checks beyond the numbered ACs (spec §9, api.md §3/§5).
import { expect, test } from '@playwright/test'
import { readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, startUI, T, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })
const mode = (p: string) => statSync(p).mode & 0o777

test('SEC data dir is 0700, socket and settings file are 0600; settings hold only hooks, 8 events, timeout 5, no matcher', async () => {
  h = await launchWith({})
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  expect(mode(h.userData)).toBe(0o700)
  expect(mode(join(h.userData, 'ac.sock'))).toBe(0o600)
  expect(mode(join(h.userData, 'hooks-settings.json'))).toBe(0o600)
  const s = JSON.parse(readFileSync(join(h.userData, 'hooks-settings.json'), 'utf8'))
  expect(Object.keys(s)).toEqual(['hooks'])
  expect(Object.keys(s.hooks).sort()).toEqual(['Notification', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'PreToolUse', 'Stop', 'StopFailure', 'UserPromptSubmit'])
  for (const g of Object.values<any>(s.hooks)) {
    expect(g).toHaveLength(1)
    expect(g[0].matcher).toBeUndefined()
    expect(g[0].hooks).toEqual([{ type: 'command', command: expect.stringMatching(/^\/bin\/sh '.*\/resources\/hook\/hook\.sh'$/), timeout: 5 }])
  }
})

test('SEC hook.sh finds the chat id and socket through the pty env (end-to-end wiring)', async () => {
  h = await launchWith({})
  const c = await api.start(h, 'alpha', 'env check')
  await api.write(h, c.id, ':perm\n')
  await expect(card(h, 'env check')).toContainText('Asking permission') // hook.sh used AGENT_CONTROL_CHAT_ID + _SOCKET from the pty env
})

test('EDGE a long user-data path falls back to a short tmp socket and status still works', async () => {
  h = await launchWith({ udName: 'u'.repeat(90) })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  const c = await api.start(h, 'alpha', 'long path')
  await api.write(h, c.id, ':stop\n')
  await expect(card(h, 'long path')).toContainText('Finished, waiting for you')
  expect(mode(h.userData)).toBe(0o700)
})

test('EDGE a stale socket file from a crashed run is replaced at launch', async () => {
  h = await launchWith({ setup: (f) => { mkdirSync(f.userData, { recursive: true }); writeFileSync(join(f.userData, 'ac.sock'), 'stale') } })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  const c = await api.start(h, 'alpha', 'after stale')
  await api.write(h, c.id, ':stop\n')
  await expect(card(h, 'after stale')).toContainText('Finished, waiting for you')
})

test('EDGE V2b: no hook event within 15s of a prompted chat turns status off ("No hook events received")', async () => {
  test.setTimeout(45_000)
  h = await launchWith({ env: { AGENT_CONTROL_HOOK_WATCHDOG: '1' } })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  await api.start(h, 'alpha', 'silent')
  await expect(h.page.getByText(/Chat status is off: No hook events received/)).toBeVisible({ timeout: 20_000 })
})

test('EDGE IPC with unknown ids / bad payloads is a silent no-op and never rejects', async () => {
  h = await launchWith({})
  const r = await h.page.evaluate(async () => {
    const a = window.agentControl
    const bad = ['x', '../..', 5, null, {}, '00000000-0000-4000-8000-000000000000']
    const out: unknown[] = []
    for (const b of bad) {
      await a.endChat(b as never); await a.dismissChat(b as never)
      out.push(await a.ptyScrollback(b as never), await a.getProjectDocs('default', b as never))
      a.ptyWrite(b as never, 'x'); a.ptyResize(b as never, 80, 24); a.setViewedChat(b as never)
    }
    return out
  })
  for (let i = 0; i < r.length; i += 2) {
    expect(r[i]).toEqual({ data: '', end: 0 })
    expect(r[i + 1]).toEqual({ next: null, decisions: [], description: null })
  }
  const c = await api.start(h, 'alpha', 'bad resize')
  await h.page.evaluate((i) => { window.agentControl.ptyResize(i, 0, 5); window.agentControl.ptyResize(i, 5000, 5); window.agentControl.ptyResize(i, 1.5, 5); window.agentControl.ptyWrite(i, 5 as never) }, c.id)
  expect((await api.chats(h))[0].status).toBe('working')
  expect((await T(h)).pids[c.id]).toBeGreaterThan(0)
})

test('A11Y a keyboard-only user can leave the terminal (Cmd+Esc moves focus to the chat h1)', async () => {
  h = await launchWith({})
  await startUI(h, 'alpha', 'kbd')
  await expect(h.page.locator('.xterm-helper-textarea')).toBeFocused()
  await h.page.keyboard.press('Meta+Escape')
  await expect(h.page.locator('#chat-h1')).toBeFocused()
})

test('A11Y the board and chat view have named landmarks, one h1, and named controls', async () => {
  h = await launchWith({})
  await api.start(h, 'alpha', 'a11y')
  await expect(h.page.getByRole('navigation', { name: 'Sections' })).toBeVisible()
  await expect(h.page.getByRole('complementary', { name: 'Projects' })).toBeVisible()
  await expect(h.page.getByRole('main')).toBeVisible()
  await expect(h.page.getByRole('heading', { level: 1 })).toHaveCount(1)
  const unnamed = await h.page.locator('button, select, textarea, input').evaluateAll((els) =>
    els.filter((e) => !(e.getAttribute('aria-label') || (e as HTMLElement).innerText?.trim() || e.getAttribute('title'))).length)
  expect(unnamed).toBe(0)
})
