// Round five, group B (specs/round-five.md B1-B4): the plan-limit notice, the board's memory line, Pause idle chats, the tray menu.
import { _electron as electron, expect, test } from '@playwright/test'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { alive, api, card, closeApp, launchWith, ROOT, T, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const boot = async () => {
  h = await launchWith({})
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
}
const say = (id: string, line: string) => api.write(h, id, line + '\n')
const chat = async (id: string) => (await api.chats(h)).find((c) => c.id === id)
const limits = () => h.page.evaluate(async () => (await window.agentControl.getUsage()).limits)
const notices = async () => (await T(h)).notifications.filter((n) => n.title === 'Claude plan limit').map((n) => n.body)
const GB = 1024 ** 3, MIN = 60_000
/** One memory sample: `gb` for each chat's own process. */
const sample = async (ids: string[], gb: number, pressure: boolean) => {
  const pids = (await T(h)).pids
  await h.app.evaluate((_e, [rows, p]) => { (globalThis as any).__agentControlTest.memory(rows, p) }, [ids.map((id) => ({ pid: pids[id], ppid: 1, mem: gb * GB })), pressure] as const)
}
const backdate = (id: string, ms: number) => h.app.evaluate((_e, [i, m]) => { (globalThis as any).__agentControlTest.backdate(i, m) }, [id, ms] as const)
const trayMenu = () => h.app.evaluate(() => (globalThis as any).__agentControlTest.trayMenu as string[])
const memline = () => h.page.locator('.memline')
const resumeList = () => h.page.getByRole('region', { name: /^Pick back up/ })
async function finished(repo: string, name: string) {
  const c = await api.startWorking(h, repo, name)
  await say(c.id, ':stop')
  await expect.poll(async () => (await chat(c.id))?.needsReason, { timeout: 20_000 }).toBe('finished')
  return c
}
/** The same app again on the same data folder. */
async function relaunch() {
  await closeApp(h)
  const app = await electron.launch({
    args: [ROOT, `--user-data-dir=${h.userData}`],
    env: { ...process.env, NODE_ENV: 'test', AGENT_CONTROL_REPOS_ROOT: h.reposRoot, AGENT_CONTROL_HQ_DIR: join(h.tmp, 'hq'), AGENT_CONTROL_CLAUDE_DIR: join(h.tmp, 'claude-home'),
      AGENT_CONTROL_SHELL_ENV: 'inherit', AGENT_CONTROL_TERMINAL_SHELL: '/bin/sh', STUB_LOG: h.log, AGENT_CONTROL_GH: join(ROOT, 'tests/fixtures/gh-bin/gh'),
      GH_STUB_LOG: join(h.tmp, 'gh.log'), PATH: `${join(ROOT, 'tests/fixtures')}:${process.env.PATH}` }
  })
  h = { ...h, app, page: await app.firstWindow() }
  await h.page.waitForSelector('html[data-ready]', { state: 'attached' })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
}

test('B1 a plan limit notifies at 80% and at 95%, once per mark per window; the switch silences it; nothing again after a restart', async () => {
  await boot()
  const c = await api.startWorking(h, 'alpha', 'one')
  const end = Math.floor(Date.now() / 1000) + 3 * 3600
  /** One 5-hour report, waited for until main has taken it. */
  const five = async (used: number, resets = end) => {
    await say(c.id, `:statusline ${JSON.stringify({ rate_limits: { five_hour: { used_percentage: used, resets_at: resets } } })}`)
    await expect.poll(limits).toMatchObject({ fiveHour: { used, resetsAt: resets } })
  }
  await five(79)
  expect(await notices()).toEqual([])
  await five(81)
  expect(await notices()).toEqual([expect.stringMatching(/^5-hour limit at 81% · resets in (3 h 0|2 h 59) min$/)])
  await five(85)
  expect(await notices()).toHaveLength(1)
  await five(96)
  expect((await notices()).map((b) => b.slice(0, 19))).toEqual(['5-hour limit at 81%', '5-hour limit at 96%'])
  await five(10, end + 18_000) // a new window
  expect(await notices()).toHaveLength(2)
  await five(82, end + 18_000)
  expect(await notices()).toHaveLength(3)
  const file = JSON.parse(readFileSync(join(h.userData, 'usage.json'), 'utf8'))
  expect(file.marks).toEqual({ fiveHour: { resetsAt: end + 18_000, mark: 80 } })
  expect(statSync(join(h.userData, 'usage.json')).mode & 0o777).toBe(0o600)

  // the Alerts switch
  await h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Settings' }).click()
  const sw = h.page.getByRole('switch', { name: 'Tell me when a plan limit is nearly used' })
  await expect(sw).toBeChecked()
  await sw.click()
  await expect.poll(() => h.page.evaluate(async () => (await window.agentControl.getSettings()).limitNotice)).toBe(false)
  expect(JSON.parse(readFileSync(join(h.userData, 'roots.json'), 'utf8')).noLimitNotice).toBe(true)
  await five(97, end + 18_000)
  expect(await notices()).toHaveLength(3)
  await h.page.evaluate(() => window.agentControl.setSetting('limitNotice', true))

  await relaunch()
  const d = await api.startWorking(h, 'alpha', 'two')
  await say(d.id, `:statusline ${JSON.stringify({ rate_limits: { five_hour: { used_percentage: 98, resets_at: end + 18_000 } } })}`)
  await expect.poll(async () => (await limits()).fiveHour?.used).toBe(98)
  expect(await notices()).toEqual([]) // 95 was marked while the switch was off, and is not said late
})

test('B2 B3 the memory line, its amber text under memory pressure, and Pause idle chats', async () => {
  await boot()
  const a = await finished('alpha', 'old one'), b = await finished('Beta', 'old two'), young = await finished('gamma', 'young')
  const busy = await api.startWorking(h, 'alpha', 'busy')
  await expect(memline()).toHaveCount(0)
  await sample([a.id, b.id], 1, false)
  await expect(memline().getByRole('status')).toHaveText('2 chats · 2.0 GB')
  await expect(memline()).not.toHaveClass(/low/)
  await expect(h.page.getByRole('button', { name: /^Pause \d+ idle/ })).toHaveCount(0)

  await sample([a.id, b.id], 1, true)
  expect((await h.page.evaluate(() => window.agentControl.getAppState())).lowMemory).toBe(true)
  await expect(memline().getByRole('status')).toHaveText('macOS is short of memory · 2 chats hold 2.0 GB')
  await expect(memline()).toHaveClass(/low/)
  await expect(h.page.getByRole('button', { name: /^Pause \d+ idle/ })).toHaveCount(0) // nothing has been idle for 10 minutes yet

  await backdate(a.id, 11 * MIN); await backdate(b.id, 30 * MIN); await backdate(busy.id, 60 * MIN); await backdate(young.id, 9 * MIN)
  const pids = (await T(h)).pids
  await h.page.getByRole('button', { name: 'Pause 2 idle chats' }).click()
  await expect(card(h, 'old one')).toHaveCount(0)
  await expect(card(h, 'old two')).toHaveCount(0)
  await expect.poll(() => alive(pids[a.id]) || alive(pids[b.id])).toBe(false)
  await expect(resumeList().getByRole('listitem')).toHaveCount(2)
  await expect(resumeList().getByRole('listitem').first()).toContainText('Paused')
  expect((await api.chats(h)).map((c) => c.id).sort()).toEqual([young.id, busy.id].sort())
  expect(alive(pids[busy.id]) && alive(pids[young.id])).toBe(true)
  await expect(h.page.getByRole('button', { name: /^Pause \d+ idle/ })).toHaveCount(0)

  // the chat on screen is never paused
  await sample([young.id, busy.id], 1, true) // the paused chats' memory went with them
  await backdate(young.id, 5 * MIN)
  await expect(h.page.getByRole('button', { name: 'Pause 1 idle chat' })).toBeVisible()
  await card(h, 'young').getByRole('button', { name: 'Open young' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('young')
  expect(await h.page.evaluate(() => window.agentControl.pauseIdle())).toBe(0)
  expect(await chat(young.id)).toBeTruthy()

  // pressure off: the plain line, no button
  await h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Chats' }).click()
  await sample([young.id, busy.id], 1, false)
  await expect(memline().getByRole('status')).toHaveText('2 chats · 2.0 GB')
  await expect(memline()).not.toHaveClass(/low/)
  await expect(h.page.getByRole('button', { name: /^Pause \d+ idle/ })).toHaveCount(0)
})

test('B4 the tray menu lists waiting chats, then what is known, then Show and Quit; a click opens that chat', async () => {
  await boot()
  expect(await trayMenu()).toEqual(['Show Agent Control', 'Quit'])
  const one = await api.startWorking(h, 'alpha', 'ask one'), two = await api.startWorking(h, 'Beta', 'ask two')
  await finished('gamma', 'done') // Finished is not waiting for an answer
  await say(one.id, ':perm')
  await expect.poll(async () => (await chat(one.id))?.needsReason).toBe('permission')
  await say(two.id, ':perm')
  await expect.poll(async () => (await chat(two.id))?.needsReason).toBe('permission')
  expect(await trayMenu()).toEqual(['ask one · alpha', 'ask two · Beta', 'Show Agent Control', 'Quit']) // no limits known, no memory: no lines

  await sample([one.id, two.id], 1.5, false)
  const end = Math.floor(Date.now() / 1000) + 3 * 3600
  await say(one.id, `:statusline ${JSON.stringify({ rate_limits: { five_hour: { used_percentage: 62, resets_at: end }, seven_day: { used_percentage: 41, resets_at: end + 3 * 86_400 } } })}`)
  await expect.poll(async () => (await limits()).sevenDay?.used).toBe(41)
  expect(await trayMenu()).toEqual(['ask one · alpha', 'ask two · Beta',
    expect.stringMatching(/^5-hour limit 62% · resets in (3 h 0|2 h 59) min$/), expect.stringMatching(/^Weekly limit 41% · resets (Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/), 'Chats hold 3.0 GB',
    'Show Agent Control', 'Quit'])

  await h.app.evaluate(() => { (globalThis as any).__agentControlTest.trayClick('ask two · Beta') })
  await expect(h.page.locator('#chat-h1')).toHaveText('ask two')
})
