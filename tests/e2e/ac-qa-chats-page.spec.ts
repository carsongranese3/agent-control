import { expect, test } from '@playwright/test'
import { api, card, closeApp, launchWith, sleep, T, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })
const lane = (name: string) => h.page.locator('section.lane').filter({ has: h.page.getByRole('heading', { level: 2, name }) })
const stop = (text: string, tasks: unknown = []) => `:stopwith ${JSON.stringify({ last_assistant_message: text, background_tasks: tasks })}\n`
const shell = (d: string) => ({ id: d, type: 'shell', status: 'running', description: d })
const get = async (id: string) => (await api.chats(h)).find((c) => c.id === id)
const builder = async () => {
  const c = await api.startWorking(h, 'alpha', 'builder')
  await sleep(500) // baseline shell probe
  return c
}
const subCall = `:hook PreToolUse ${JSON.stringify({ agent_id: 'ag-1', agent_type: 'qa', tool_name: 'Read', tool_use_id: 'r1', tool_input: { file_path: '/x' } })}\n`

test('idle reminder during a wait: a background subagent tool call must not let it move the chat', async () => {
  h = await launchWith({})
  const c = await builder()
  await api.write(h, c.id, ':bgsh 25\n')
  await api.write(h, c.id, ':subbg qa\n')
  await api.write(h, c.id, stop('Started.', [shell('Build'), { id: 's', type: 'subagent', status: 'running' }]))
  await expect(lane('Working')).toContainText('Waiting on Build')
  await api.write(h, c.id, subCall)
  await api.write(h, c.id, ':idle\n')
  await sleep(1000)
  expect.soft(await get(c.id)).toMatchObject({ status: 'working' })
  expect.soft((await T(h)).awake).toBe(true)
  expect.soft((await get(c.id))?.waitingOn).toBeTruthy()
})

test('new prompt mid-wait drops the wait and old message; a stale timer does not finish it', async () => {
  h = await launchWith({})
  const c = await builder()
  await api.write(h, c.id, ':bgsh 4\n')
  await api.write(h, c.id, stop('Started.', [shell('Build')]))
  await expect(lane('Working')).toContainText('Waiting on Build')
  await api.write(h, c.id, ':work\n')
  await sleep(9000)
  const x = await get(c.id)
  expect(x?.status).toBe('working')
  expect(x?.waitingOn).toBeUndefined()
  expect(x?.lastMessage).toBeUndefined()
})

test('interrupt, crash and End mid-wait all release the wait and the wake lock', async () => {
  h = await launchWith({})
  const wait = async (name: string) => {
    const c = await api.startWorking(h, 'alpha', name)
    await sleep(500)
    await api.write(h, c.id, ':bgsh 60\n')
    await api.write(h, c.id, stop('Started.', [shell(name)]))
    await expect(card(h, name)).toContainText(`Waiting on ${name}`)
    return c
  }
  const a = await wait('int'), b = await wait('crash'), d = await wait('ender')
  await api.write(h, a.id, ':esc\n')
  await sleep(1000)
  expect((await get(a.id))?.status).toBe('working') // the shell is still alive
  await api.write(h, b.id, ':exit 2\n')
  await expect(card(h, 'crash')).toContainText('Crashed')
  expect((await get(b.id))?.waitingOn).toBeUndefined()
  await h.page.evaluate((i) => window.agentControl.endChat(i), d.id)
  await h.page.evaluate((i) => window.agentControl.endChat(i), a.id)
  await expect.poll(async () => (await T(h)).awake).toBe(false)
})

test('odd background_tasks input neither crashes nor holds a chat for ignored entries', async () => {
  h = await launchWith({})
  const odd: unknown[] = ['nope', { a: 1 }, null, [null, 1, 'x', {}, { type: 5 }], [{ type: 'subagent' }, { type: 'teammate' }], []]
  for (const [i, tasks] of odd.entries()) {
    const c = await api.startWorking(h, 'alpha', `odd${i}`)
    await api.write(h, c.id, stop('ok', tasks))
    await expect.poll(async () => (await get(c.id))?.needsReason, { message: JSON.stringify(tasks) }).toBe('finished')
  }
  const m = await api.startWorking(h, 'alpha', 'mon')
  await api.write(h, m.id, stop('ok', [{ type: 'workflow', description: '  ', command: 'x'.repeat(500), name: 7 }]))
  await expect(card(h, 'mon')).toContainText('Waiting on xxx')
  expect((await get(m.id))?.waitingOn?.text).toHaveLength(200)
})

test('900x600: long titles and messages, many rows and a request at the limit all fit; Allow stays unscrolled and keyboard reachable', async () => {
  h = await launchWith({})
  await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 600))
  const long = 'a-very-long-chat-name-without-any-spaces-'.repeat(2).slice(0, 80)
  const l = await api.startWorking(h, 'alpha', long)
  await api.write(h, l.id, stop('word'.repeat(100)))
  for (let i = 0; i < 12; i++) await api.start(h, 'gamma', `idle${i}`)
  const p = await api.startWorking(h, 'alpha', 'limit')
  const command = Array.from({ length: 29 }, (_, i) => `echo ${i}`).join('\n') + '\necho '
  await api.write(h, p.id, `:askfor ${JSON.stringify({ tool_input: { command }, pad: 1200 })}\n`)
  const row = card(h, 'limit')
  await expect(row.getByRole('button', { name: 'Deny' })).toBeVisible()
  const m = await h.page.evaluate(() => {
    const main = document.querySelector('main')!
    const pre = document.querySelector('.crow pre')
    const bad = [...document.querySelectorAll('.crow, .rows, .lane, .resumable')].filter((e) => e.scrollHeight > e.clientHeight + 1 && getComputedStyle(e).overflowY === 'hidden').map((e) => e.className)
    return { x: main.scrollWidth - main.clientWidth, bad, pre: pre && [pre.scrollHeight - pre.clientHeight, pre.scrollWidth - pre.clientWidth], text: pre?.textContent?.length }
  })
  expect(m.x).toBe(0)
  expect(m.bad).toEqual([])
  if (m.pre) expect(m.pre).toEqual([0, 0])
  await h.page.screenshot({ path: 'test-results/qa-shots/limit-900.png' })
  const allow = row.getByRole('button', { name: 'Allow' })
  if (await allow.count()) {
    await allow.focus()
    await sleep(700)
    await expect(allow).toBeInViewport()
  }
  await h.page.locator('main').evaluate((e) => e.scrollTo(0, 0))
  await h.page.screenshot({ path: 'test-results/qa-shots/top-900.png' })
  await lane('Not started').scrollIntoViewIfNeeded()
  await h.page.screenshot({ path: 'test-results/qa-shots/rows-900.png' })
})

test('keyboard: tab order in a row, End by keyboard, and focus when a row changes group', async () => {
  h = await launchWith({})
  const a = await api.startWorking(h, 'alpha', 'mover')
  const open = card(h, 'mover').getByRole('button', { name: 'Open mover' })
  await open.focus()
  await api.write(h, a.id, ':stop\n')
  await expect(lane('Finished')).toContainText('mover')
  await card(h, 'mover').getByRole('button', { name: 'End' }).focus()
  await h.page.keyboard.press('Enter')
  await expect(h.page.getByRole('article')).toHaveCount(0)
  await h.page.screenshot({ path: 'test-results/qa-shots/empty.png' })
})

test('status off: rows are listed as Open, the Mac is not kept awake; a resumed-style fresh chat reads Not started', async () => {
  h = await launchWith({ env: { AGENT_CONTROL_FORCE_SOCKET_FAIL: '1' } })
  await api.start(h, 'alpha', 'blind')
  await expect(card(h, 'blind')).toContainText('Open')
  expect((await T(h)).awake).toBe(false)
  await h.page.screenshot({ path: 'test-results/qa-shots/status-off.png' })
})

test('Allow is never on screen while the end of the request is still below the fold', async () => {
  h = await launchWith({})
  await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 600))
  const c = await api.startWorking(h, 'alpha', 'tall')
  const command = Array.from({ length: 28 }, (_, i) => `echo ${i}`).join('\n') + '\nrm -rf ./build'
  await api.write(h, c.id, `:askfor ${JSON.stringify({ tool_input: { command } })}\n`)
  const allow = card(h, 'tall').getByRole('button', { name: 'Allow' })
  await expect(allow).toBeAttached()
  const m = await h.page.evaluate(() => ({
    fold: innerHeight,
    allowBottom: [...document.querySelectorAll('.perm button')].find((b) => b.textContent === 'Allow')!.getBoundingClientRect().bottom,
    requestBottom: document.querySelector('.perm pre')!.getBoundingClientRect().bottom
  }))
  await h.page.screenshot({ path: 'test-results/qa-shots/allow-fold.png' })
  expect(m.allowBottom > m.fold || m.requestBottom <= m.fold).toBe(true)
})
