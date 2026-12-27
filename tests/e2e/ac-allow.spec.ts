// Allow / Deny on the board (specs/next-four.md D): the real ask.sh and socket, run and obeyed by the stub claude.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, ROOT, sleep, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const begin = async (env: Record<string, string> = {}) => {
  h = await launchWith({ env })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  const c = await api.startWorking(h, 'alpha', 'one')
  return c.id
}
const say = (id: string, line: string) => api.write(h, id, line + '\n')
const chat = async () => (await api.chats(h))[0]
const out = async (id: string) => (await api.scrollback(h, id)).data
const results = async (id: string) => ((await out(id)).match(/ASK_RESULT [^\r\n]*/g) ?? []) as string[]
const btn = (name: 'Allow' | 'Deny') => card(h, 'one').getByRole('button', { name, exact: true })
/** A click that counts: the buttons ignore the first 500 ms. */
const press = async (name: 'Allow' | 'Deny') => { await expect(btn(name)).toBeVisible(); await sleep(700); await btn(name).click() }
const askfor = (id: string, fields: object) => say(id, ':askfor ' + JSON.stringify(fields))
/** Waiting ask hooks of this checkout. */
const hooks = () => { try { return execFileSync('/usr/bin/pgrep', ['-f', join(ROOT, 'resources/hook/ask.sh')]).toString().trim().split('\n').length } catch { return 0 } }

test('Allow runs the call; the prompt stays open until its Post event', async () => {
  const id = await begin({ ASK_RUN_MS: '2500' })
  await say(id, ':ask')
  await expect(card(h, 'one').getByRole('group', { name: 'Permission request: Bash' })).toContainText('rm x')
  await expect(btn('Allow')).not.toBeFocused()
  await press('Allow')
  await expect.poll(() => results(id)).toEqual([expect.stringContaining('"behavior":"allow"')])
  await expect(btn('Allow')).toHaveCount(0)
  expect((await chat()).noTyping).toBe(true)
  await expect.poll(async () => (await chat()).noTyping).toBeUndefined()
  expect((await chat()).status).toBe('working')
})

test('Deny sends the fixed message and clears noTyping without any Post event', async () => {
  const id = await begin()
  await say(id, ':ask')
  await press('Deny')
  await expect.poll(() => results(id)).toEqual([expect.stringContaining('"decision":{"behavior":"deny","message":"Denied from Agent Control"}}}')])
  await expect.poll(async () => (await chat()).status).toBe('working')
  expect((await chat()).noTyping).toBeUndefined()
  expect((await chat()).asks).toBeUndefined()
})

test('the buttons ignore a click in the first 500 ms', async () => {
  const id = await begin()
  const early = h.page.evaluate(() => new Promise<void>((done) => {
    new MutationObserver((_, o) => {
      const b = [...document.querySelectorAll<HTMLButtonElement>('.perm button')]
      if (!b.length) return
      b.forEach((x) => x.click())
      o.disconnect()
      done()
    }).observe(document.body, { childList: true, subtree: true })
  }))
  await say(id, ':ask')
  await early
  await sleep(700)
  expect((await chat()).asks).toHaveLength(1)
  expect(await results(id)).toEqual([])
  await btn('Deny').click()
  await expect.poll(() => results(id)).toHaveLength(1)
})

test('answered in the terminal first: the ask leaves the card and the hook gets no answer', async () => {
  const id = await begin()
  await say(id, ':ask')
  await expect(btn('Allow')).toBeVisible()
  const first = (await chat()).asks![0].id
  await say(id, ':answer') // the call ran: PostToolUse
  await expect(btn('Allow')).toHaveCount(0)
  await expect.poll(() => results(id)).toEqual(['ASK_RESULT rm x none'])
  expect(await h.page.evaluate(([c, a]) => window.agentControl.answerPermission(c, a, true), [id, first] as const)).toBe(false)
  // and by a key typed into the terminal, before any hook says so
  await say(id, ':ask')
  await expect(btn('Allow')).toBeVisible()
  await api.write(h, id, '1')
  await expect(btn('Allow')).toHaveCount(0)
  await expect.poll(async () => (await results(id)).length).toBe(2)
  expect((await results(id))[1]).toBe('ASK_RESULT rm x none')
})

test('two identical asks: one is answered, only its hook gets it', async () => {
  const id = await begin()
  await say(id, ':ask')
  await say(id, ':ask')
  await expect(card(h, 'one')).toContainText('+1 more')
  await press('Deny')
  await expect.poll(() => results(id)).toHaveLength(1)
  await sleep(1500)
  expect(await results(id)).toHaveLength(1)
  expect((await chat()).noTyping).toBe(true) // the twin's prompt may be the one still up
  await press('Allow')
  await expect.poll(() => results(id)).toHaveLength(2)
})

test("a subagent's ask is released at once: no buttons, the permission message stays", async () => {
  const id = await begin()
  await askfor(id, { tool_input: { command: 'sub cmd' }, agent_id: 'ag-1', agent_type: 'general-purpose' })
  await expect.poll(() => results(id), { timeout: 4000 }).toEqual(['ASK_RESULT sub cmd none'])
  await expect(card(h, 'one')).toContainText('Claude needs your permission to use Bash')
  await expect(btn('Allow')).toHaveCount(0)
  await expect(btn('Deny')).toHaveCount(0)
  expect((await chat()).asks).toBeUndefined()
  // a main ask beside it: Deny answers that one, and typing stays unsafe for the subagent's
  await say(id, ':ask')
  await press('Deny')
  await expect.poll(async () => (await results(id)).length).toBe(2)
  expect((await chat()).noTyping).toBe(true)
  expect((await chat()).needsReason).toBe('permission')
})

test('a request too long to show offers Deny and Open, not Allow', async () => {
  const id = await begin()
  await askfor(id, { tool_input: { command: 'echo ' }, pad: 4100 })
  await expect(card(h, 'one')).toContainText('Too long to show in full')
  await expect(btn('Deny')).toBeVisible()
  await expect(btn('Allow')).toHaveCount(0)
  const askId = (await chat()).asks![0].id
  expect(await h.page.evaluate(([c, a]) => window.agentControl.answerPermission(c, a, true), [id, askId] as const)).toBe(false)
})

test('padding cannot push part of a command out of sight', async () => {
  const id = await begin()
  await askfor(id, { tool_input: { command: 'echo ok' + ' '.repeat(420) + '\t'.repeat(60) + '; evil' } })
  await expect(btn('Allow')).toBeVisible()
  const hidden = await card(h, 'one').locator('.perm pre').evaluate((p) => {
    const t = p.firstChild as Text, r = document.createRange(), box = p.getBoundingClientRect()
    r.setStart(t, t.length - 4)
    r.setEnd(t, t.length)
    const end = r.getBoundingClientRect()
    return p.scrollHeight > p.clientHeight || p.scrollWidth > p.clientWidth || end.bottom > box.bottom || end.right > box.right
  })
  expect(hidden).toBe(false)
})

test('app-side timeout: the ask goes and the hook prints nothing', async () => {
  const id = await begin({ AGENT_CONTROL_ASK_TIMEOUT_MS: '2000' })
  await say(id, ':ask')
  await expect(btn('Allow')).toBeVisible()
  await expect(btn('Allow')).toHaveCount(0)
  await expect.poll(() => results(id)).toEqual(['ASK_RESULT rm x none'])
  expect((await chat()).noTyping).toBe(true)
})

test('a killed hook leaves the card', async () => {
  const id = await begin()
  await say(id, ':ask')
  await expect(btn('Allow')).toBeVisible()
  await say(id, ':askkill')
  await expect(btn('Allow')).toHaveCount(0)
})

test('chat ended while waiting: the hook is released', async () => {
  const id = await begin()
  await say(id, ':ask')
  await expect(btn('Allow')).toBeVisible()
  expect(hooks()).toBeGreaterThan(0)
  await h.page.evaluate((i) => window.agentControl.endChat(i), id)
  await expect.poll(hooks).toBe(0)
})
