// QA re-check of the Allow / Deny fixes: long requests, a second ask right after Allow, Deny with several open.
import { expect, test } from '@playwright/test'
import { api, card, closeApp, launchWith, sleep, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const boot = async (env: Record<string, string> = {}) => {
  h = await launchWith({ env })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  return api.startWorking(h, 'alpha', 'aye')
}
const chat = async () => (await api.chats(h))[0]
const askfor = (id: string, command: string) => api.write(h, id, ':askfor ' + JSON.stringify({ tool_input: { command } }) + '\n')
const results = async (id: string) => ((await api.scrollback(h, id)).data.match(/ASK_RESULT [^\r\n]*/g) ?? []) as string[]
const btn = (name: 'Allow' | 'Deny') => card(h, 'aye').getByRole('button', { name, exact: true })
const press = async (name: 'Allow' | 'Deny') => { await expect(btn(name)).toBeVisible(); await sleep(700); await btn(name).click() }

for (const [name, command, pad, allowed] of [
  ['1,405 unbroken characters', 'echo ', 1400, true], // a tty line can't carry these: the stub pads with 'a'
  ['wide characters', 'echo ' + '漢'.repeat(250) + ';END', 0, true],
  ['29 lines of tabs', 'a\n' + '\t\t\t\t\t\t\t\tx\n'.repeat(27) + 'END', 0, true],
  ['31 lines', 'a\n'.repeat(30) + 'END', 0, false],
  ['1,605 characters', 'echo ', 1600, false]
] as const) {
  test(`at 900px, ${name}: nothing is cut off in the box`, async () => {
    const a = await boot()
    await h.page.setViewportSize({ width: 900, height: 600 })
    await api.write(h, a.id, ':askfor ' + JSON.stringify({ tool_input: { command }, pad }) + '\n')
    const pre = card(h, 'aye').locator('.perm pre')
    await expect(pre).toBeVisible()
    expect(await pre.evaluate((e) => [e.scrollHeight - e.clientHeight, e.scrollWidth - e.clientWidth])).toEqual([0, 0])
    expect(await h.page.evaluate(() => { const m = document.querySelector('main')!; return m.scrollWidth - m.clientWidth })).toBeLessThanOrEqual(0)
    await expect(btn('Deny')).toHaveCount(1)
    await expect(btn('Allow')).toHaveCount(allowed ? 1 : 0)
    if (allowed && !pad) await expect(pre).toContainText('END')
  })
}

test('Allow, then another ask at once: the new one is shown, guarded, and answered on its own', async () => {
  const a = await boot()
  await api.write(h, a.id, ':ask\n')
  await press('Allow')
  await askfor(a.id, 'second')
  await expect(card(h, 'aye').locator('.perm pre')).toHaveText('second')
  await btn('Allow').click() // at once: inside the guard
  await sleep(200)
  expect((await chat()).asks).toHaveLength(1) // the card's status here is the next test's subject
  expect((await chat()).noTyping).toBe(true)
  await press('Allow')
  await expect.poll(() => results(a.id)).toHaveLength(2)
  expect((await results(a.id))[1]).toContain('ASK_RESULT second {')
})

test('an allowed call finishing while another ask is open: the card still says it is asking', async () => {
  const a = await boot({ ASK_RUN_MS: '2500' })
  await api.write(h, a.id, ':ask\n')
  await press('Allow')
  await askfor(a.id, 'second')
  await expect(card(h, 'aye').locator('.perm pre')).toHaveText('second')
  await sleep(3500) // the first call's PostToolUse lands
  const c = await chat()
  expect(c.asks).toHaveLength(1)
  expect(c.noTyping).toBe(true)
  expect([c.status, c.needsReason]).toEqual(['needs_you', 'permission'])
})

test('Deny with three asks open: one at a time, in order, typing unblocked only after the last', async () => {
  const a = await boot()
  for (const c of ['one', 'two', 'three']) await askfor(a.id, c)
  await expect(card(h, 'aye')).toContainText('+2 more')
  for (const [i, c] of ['one', 'two', 'three'].entries()) {
    await expect(card(h, 'aye').locator('.perm pre')).toHaveText(c)
    await press('Deny')
    await expect.poll(() => results(a.id)).toHaveLength(i + 1)
    expect((await results(a.id))[i]).toContain(`ASK_RESULT ${c} {`)
    if (i < 2) {
      expect((await chat()).needsReason).toBe('permission')
      expect((await chat()).noTyping).toBe(true)
    }
  }
  await expect.poll(async () => (await chat()).status).toBe('working')
  expect((await chat()).noTyping).toBeUndefined()
})
