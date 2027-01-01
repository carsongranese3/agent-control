// The Usage page with nothing recorded, and the Settings page's search and new settings (specs/usage-settings.md).
import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, closeApp, launchWith, newChatIn, ROOT, sessions, T, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const rail = (name: string) => h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name }).click()

test('Usage with an empty Claude folder: limits not known yet, no usage recorded', async () => {
  h = await launchWith({})
  await rail('Usage')
  await expect(h.page.getByRole('heading', { level: 1, name: 'Usage' })).toBeFocused()
  await expect(h.page.getByText('Not known yet')).toHaveCount(2)
  await expect(h.page.getByText('No usage recorded yet.')).toBeVisible()
  await expect(h.page.getByText('No open chats.')).toBeVisible()
})

test('Settings: the search hides rows and groups; Start in its own copy and Open the app on are saved', async () => {
  h = await launchWith({})
  await rail('Settings')
  const find = h.page.getByRole('searchbox', { name: 'Find a setting' })
  await find.fill('SOUND')
  await expect(h.page.getByRole('switch', { name: 'Notification sound' })).toBeVisible()
  await expect(h.page.getByRole('switch', { name: 'Keep the Mac awake' })).toBeHidden()
  await expect(h.page.getByRole('heading', { level: 2 })).toHaveText(['Alerts'])
  await find.fill('zzz')
  await expect(h.page.getByText('No setting matches.')).toBeVisible()
  await find.fill('')

  await h.page.getByRole('switch', { name: 'Start in its own copy' }).click()
  await h.page.getByRole('combobox', { name: 'Open the app on' }).selectOption('Projects')
  await expect.poll(() => h.page.evaluate(() => window.agentControl.getSettings())).toMatchObject({ ownCopy: true, startTab: 'projects' })
  await h.page.reload()
  await expect(h.page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible()
})

/** The same app again on the same data folder. */
async function relaunch(h: Harness): Promise<Harness> {
  await closeApp(h)
  const app = await electron.launch({
    args: [ROOT, `--user-data-dir=${h.userData}`],
    env: { ...process.env, NODE_ENV: 'test', AGENT_CONTROL_REPOS_ROOT: h.reposRoot, AGENT_CONTROL_HQ_DIR: join(h.tmp, 'hq'), AGENT_CONTROL_CLAUDE_DIR: join(h.tmp, 'claude-home'),
      AGENT_CONTROL_SHELL_ENV: 'inherit', AGENT_CONTROL_TERMINAL_SHELL: '/bin/sh', STUB_LOG: h.log, AGENT_CONTROL_GH: join(ROOT, 'tests/fixtures/gh-bin/gh'),
      GH_STUB_LOG: join(h.tmp, 'gh.log'), PATH: `${join(ROOT, 'tests/fixtures')}:${process.env.PATH}` }
  })
  const page = await app.firstWindow()
  await page.waitForSelector('html[data-ready]', { state: 'attached' })
  return { ...h, app, page }
}

const claudeHome = (tmp: string, files: Record<string, unknown>) => {
  mkdirSync(join(tmp, 'claude-home'), { recursive: true })
  for (const [n, v] of Object.entries(files)) writeFileSync(join(tmp, 'claude-home', n), typeof v === 'string' ? v : JSON.stringify(v))
}
const STATS = { lastComputedDate: '2026-01-30', dailyModelTokens: [
  { date: '2026-01-10', tokensByModel: { 'claude-opus-5-6': 1_000_000 } },
  { date: '2026-01-28', tokensByModel: { 'claude-sonnet-5-6': 400_000 } },
  { date: '2026-01-30', tokensByModel: { 'claude-opus-5-6': 1_000_000, 'claude-sonnet-5-6': 500_000, 'claude-haiku-4-5-20251001': 300_000, 'claude-fable-5-1[1m]': 200_000, 'some-fifth-model': 100_000 } }
] }

test('Usage with data: totals, a fifth model folds into Other, period buttons, Model select, Last day', async () => {
  h = await launchWith({ setup: (f) => claudeHome(f.tmp, { 'stats-cache.json': STATS }) })
  await rail('Usage')
  const table = h.page.getByRole('table', { name: 'Tokens by model' })
  const total = h.page.locator('.total')
  await expect(table.getByRole('rowheader')).toHaveText(['Opus 5.6', 'Sonnet 5.6', 'Haiku 4.5', 'Fable 5.1', 'Other'])
  await expect(total).toHaveText('3.5M')
  await expect(h.page.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true')
  await h.page.getByRole('button', { name: '7 days' }).click()
  await expect(total).toHaveText('2.5M')
  await h.page.getByRole('button', { name: 'Last day' }).click()
  await expect(total).toHaveText('2.1M')
  await expect(h.page.getByText('on Jan 30')).toBeVisible()
  await expect(h.page.getByText('Counted through Jan 30.')).toBeVisible()
  await h.page.getByRole('button', { name: '30 days' }).click()
  await h.page.getByRole('combobox', { name: 'Model' }).selectOption('Sonnet 5.6')
  await expect(total).toHaveText('900K')
  await expect(table.getByRole('row', { name: /Opus 5\.6/ })).toHaveClass('off')
  await expect(table.getByRole('row', { name: /Sonnet 5\.6/ })).not.toHaveClass('off')
  await expect(h.page.getByRole('img', { name: 'Tokens per day, Sonnet 5.6, Jan 1 to Jan 30' })).toBeVisible()
  await expect(h.page.getByTitle('Jan 10: 0')).toHaveCount(1)
  await expect(h.page.getByTitle('Jan 28: 400K')).toHaveCount(1)
})

const line = (five: number, resets: number, seven?: number) => `:statusline ${JSON.stringify({ rate_limits: {
  five_hour: { used_percentage: five, resets_at: resets }, ...(seven !== undefined && { seven_day: { used_percentage: seven, resets_at: resets + 200_000 } }) } })}\n`

test("plan limits: the user's status line still runs, percent and levels, stale reports ignored, kept after a restart", async () => {
  h = await launchWith({ setup: (f) => claudeHome(f.tmp, { 'settings.json': { statusLine: { type: 'command', command: 'echo mine', padding: 0 } } }) })
  const c = await api.startWorking(h, 'alpha', 'one')
  const hooks = JSON.parse(readFileSync(join(h.userData, 'hooks-settings.json'), 'utf8'))
  expect(hooks.statusLine).toMatchObject({ type: 'command', padding: 0 })
  expect(hooks.statusLine.command).toContain('statusline.sh')
  const limits = () => h.page.evaluate(async () => (await window.agentControl.getUsage()).limits)
  const resets = Math.floor(Date.now() / 1000) + 3 * 3600
  await rail('Usage')
  await api.write(h, c.id, line(70, resets, 85))
  const five = h.page.getByRole('meter', { name: '5-hour limit' }), week = h.page.getByRole('meter', { name: 'This week' })
  await expect(five).toHaveAttribute('aria-valuenow', '70')
  await expect(week).toHaveAttribute('aria-valuenow', '85')
  await expect(h.page.locator('.lim').nth(0)).toHaveAttribute('data-level', 'high')
  await expect(h.page.locator('.lim').nth(1)).toHaveAttribute('data-level', 'full')
  await expect(h.page.getByText(/^Resets in (3 h 0|2 h 59) min$/)).toBeVisible()
  await expect(h.page.getByText(/^Resets \w+day \d{1,2}:\d\d$/)).toBeVisible()
  await expect.poll(() => api.scrollback(h, c.id).then((s) => s.data)).toContain('STATUSLINE mine')
  expect(statSync(join(h.userData, 'usage.json')).mode & 0o777).toBe(0o600)

  await api.write(h, c.id, line(12, resets)) // lower, same window: ignored
  await api.write(h, c.id, line(99, Math.floor(Date.now() / 1000) - 5)) // already over: ignored
  await api.write(h, c.id, line(71, resets)) // marks that the two above have been handled
  await expect(five).toHaveAttribute('aria-valuenow', '71')
  expect((await limits()).sevenDay?.used).toBe(85)

  h = await relaunch(h)
  await rail('Usage')
  await expect(h.page.getByRole('meter', { name: '5-hour limit' })).toHaveAttribute('aria-valuenow', '71')
  await expect(h.page.getByRole('meter', { name: 'This week' })).toHaveAttribute('aria-valuenow', '85')
})

test('hand-written wrong values in roots.json read as the defaults', async () => {
  h = await launchWith({ setup: (f) => { mkdirSync(f.userData, { recursive: true }); writeFileSync(join(f.userData, 'roots.json'), JSON.stringify({ roots: [], ownCopy: 'yes', noFinishNotice: 1, noSound: 'true', noKeepAwake: 0, stuckMinutes: 15, termFontSize: '14', startTab: 'usage' })) } })
  expect(await h.page.evaluate(() => window.agentControl.getSettings())).toEqual({ ownCopy: false, finishNotice: true, answerNotice: true, crashNotice: true, stuckNotice: true, heavyNotice: true, limitNotice: true, sound: true, stuckMinutes: 10, keepAwake: true, termFontSize: 13, startTab: 'chats' })
})

test('Start in its own copy ticks both New chat forms; text size changes an open terminal', async () => {
  h = await launchWith({ setup: (f) => {
    const g = (...a: string[]) => execFileSync('git', ['-C', join(f.reposRoot, 'alpha'), '-c', 'user.name=t', '-c', 'user.email=t@t', ...a])
    g('init', '-q'); g('commit', '-q', '--allow-empty', '-m', 'c1')
  } })
  await h.page.evaluate(() => window.agentControl.setSetting('ownCopy', true))
  await h.page.getByRole('combobox', { name: 'Project' }).selectOption('alpha')
  await expect(h.page.getByRole('checkbox', { name: /own copy/i })).toBeChecked()
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expect(sessions(h).getByRole('checkbox', { name: /own copy/i })).toBeChecked()
  await sessions(h).getByRole('checkbox', { name: /own copy/i }).uncheck() // still changeable per chat
  await sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()
  const rows = h.page.locator('.xterm-rows').first()
  await expect(rows).toContainText('stub claude ready')
  expect((await api.chats(h))[0].copy).toBeFalsy()
  await expect(rows).toHaveCSS('font-size', '13px')
  await h.page.evaluate(() => window.agentControl.setSetting('termFontSize', 16))
  await expect(rows).toHaveCSS('font-size', '16px')
})

test('finish notice off: no Finished notification, needs-an-answer still fires; keep awake off releases at once', async () => {
  h = await launchWith({})
  await h.page.evaluate(() => window.agentControl.setSetting('finishNotice', false))
  const c = await api.startWorking(h, 'alpha', 'one')
  await expect.poll(async () => (await T(h)).awake).toBe(true)
  await h.page.evaluate(() => window.agentControl.setSetting('keepAwake', false))
  expect((await T(h)).awake).toBe(false)
  await h.page.evaluate(() => window.agentControl.setSetting('keepAwake', true))
  expect((await T(h)).awake).toBe(true)
  await api.write(h, c.id, ':stop\n')
  await expect.poll(async () => (await api.chats(h))[0].needsReason, { timeout: 20_000 }).toBe('finished')
  expect((await T(h)).notifications).toEqual([])
  await api.write(h, c.id, ':work\n')
  await expect.poll(async () => (await api.chats(h))[0].status).toBe('working')
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await T(h)).notifications.map((n) => n.title)).toEqual(['alpha needs an answer'])
  // needs-an-answer off: the chat still asks, with no notification
  await h.page.evaluate(() => window.agentControl.setSetting('answerNotice', false))
  await api.write(h, c.id, ':work\n')
  await expect.poll(async () => (await api.chats(h))[0].status).toBe('working')
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await api.chats(h))[0].needsReason).toBe('permission')
  expect((await T(h)).notifications.map((n) => n.title)).toEqual(['alpha needs an answer'])
})

test('Folders: Choose and Use default', async () => {
  h = await launchWith({ setup: (f) => mkdirSync(join(f.tmp, 'picked')) })
  await rail('Settings')
  await h.app.evaluate((_, v) => { (globalThis as any).__agentControlTest.folderDialog.answer = v }, join(h.tmp, 'picked'))
  const row = h.page.locator('.setrow', { has: h.page.getByText('HQ', { exact: true }) })
  await expect(row).toContainText('Not found')
  await expect(row.getByRole('button', { name: 'Use default for HQ' })).toHaveCount(0)
  await row.getByRole('button', { name: 'Choose folder for HQ' }).click()
  await expect(row).toContainText('picked')
  await row.getByRole('button', { name: 'Use default for HQ' }).click()
  await expect(row).toContainText('Not found')
})

test('the shortcuts popup is a modal that stays off other dialogs and hands focus back', async () => {
  h = await launchWith({})
  const popup = h.page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await h.page.keyboard.press('Meta+k')
  await h.page.keyboard.press('Meta+/')
  await expect(popup).toHaveCount(0)
  await h.page.keyboard.press('Escape')
  await rail('Settings')
  const btn = h.page.getByRole('button', { name: /^Keyboard shortcuts/ })
  await btn.focus()
  await h.page.keyboard.press('Enter')
  await expect(popup).toBeVisible()
  expect(await popup.evaluate((d) => d.matches(':modal'))).toBe(true)
  await h.page.keyboard.press('Meta+k')
  await expect(h.page.getByRole('combobox', { name: 'Search' })).toHaveCount(0)
  await h.page.keyboard.press('Escape')
  await expect(popup).toHaveCount(0)
  await expect(h.page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible() // Esc did not also go back
  await expect(btn).toBeFocused()
})
