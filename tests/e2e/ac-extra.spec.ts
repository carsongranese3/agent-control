// Edge cases and security checks beyond the numbered ACs (spec §9, api.md §3/§5).
import { expect, test } from '@playwright/test'
import { readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, startUI, T, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })
const mode = (p: string) => statSync(p).mode & 0o777

test('SEC data dir is 0700, socket and settings file are 0600; settings hold only hooks (13 events) and the terminal_read allow rule, timeout 5, no matcher', async () => {
  h = await launchWith({})
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  expect(mode(h.userData)).toBe(0o700)
  expect(mode(join(h.userData, 'ac.sock'))).toBe(0o600)
  expect(mode(join(h.userData, 'hooks-settings.json'))).toBe(0o600)
  await api.start(h, 'alpha') // waits for the claude version check
  const s = JSON.parse(readFileSync(join(h.userData, 'hooks-settings.json'), 'utf8'))
  expect(Object.keys(s)).toEqual(['statusLine', 'hooks', 'permissions'])
  expect(s.permissions).toEqual({ allow: ['mcp__agent-control__terminal_read', 'mcp__agent-control__suggest_chat', 'mcp__agent-control__hand_off'] }) // the app's own box asks; a suggestion only adds a card; hand_off needs the user's click
  expect(Object.keys(s.hooks).sort()).toEqual(['Interrupt', 'Notification', 'PermissionRequest', 'PostCompact', 'PostToolUse', 'PostToolUseFailure', 'PreCompact', 'PreToolUse', 'SessionStart', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'UserPromptSubmit'])
  // PermissionRequest has a second, long-running entry: the board's Allow / Deny (ask.sh)
  const ask = s.hooks.PermissionRequest.pop()
  expect(ask.matcher).toBeUndefined()
  expect(ask.hooks).toEqual([{ type: 'command', command: expect.stringMatching(/hook\/ask\.sh'$/), timeout: 600 }])
  expect(mode(join(h.userData, 'ak.sock'))).toBe(0o600)
  for (const g of Object.values<any>(s.hooks)) {
    expect(g).toHaveLength(1)
    expect(g[0].matcher).toBeUndefined()
    expect(g[0].hooks).toEqual([{ type: 'command', command: expect.stringMatching(/^\/bin\/sh '.*\/resources\/hook\/hook\.sh'$/), timeout: 5 }])
  }
})

test('a Claude Code older than 2.1.335 gets no Interrupt hook (it would warn about the unknown name at every start)', async () => {
  h = await launchWith({ env: { STUB_VERSION: '2.1.334' } })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  await api.start(h, 'alpha') // waits for the claude version check
  const s = JSON.parse(readFileSync(join(h.userData, 'hooks-settings.json'), 'utf8'))
  expect(Object.keys(s.hooks)).toHaveLength(13) // the 11 every claude knows, plus PreCompact (1.0.48) and PostCompact (2.1.76)
  expect(s.hooks.Interrupt).toBeUndefined()
})

test('SEC hook.sh finds the chat id and socket through the pty env (end-to-end wiring)', async () => {
  h = await launchWith({})
  const c = await api.start(h, 'alpha', 'env check')
  await api.write(h, c.id, ':perm\n')
  await expect(card(h, 'env check')).toContainText('Needs permission') // hook.sh used AGENT_CONTROL_CHAT_ID + _SOCKET from the pty env
})

test('EDGE a long user-data path falls back to a short tmp socket and status still works', async () => {
  h = await launchWith({ udName: 'u'.repeat(90) })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  const c = await api.start(h, 'alpha', 'long path')
  await api.write(h, c.id, ':stop\n')
  await expect(h.page.locator('section.lane', { hasText: 'Finished' })).toContainText('long path')
  expect(mode(h.userData)).toBe(0o700)
})

test('EDGE a stale socket file from a crashed run is replaced at launch', async () => {
  h = await launchWith({ setup: (f) => { mkdirSync(f.userData, { recursive: true }); writeFileSync(join(f.userData, 'ac.sock'), 'stale') } })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  const c = await api.start(h, 'alpha', 'after stale')
  await api.write(h, c.id, ':stop\n')
  await expect(h.page.locator('section.lane', { hasText: 'Finished' })).toContainText('after stale')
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
    expect(r[i + 1]).toEqual({ next: null, decisions: [], description: null, run: null })
  }
  const c = await api.startWorking(h, 'alpha', 'bad resize')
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
