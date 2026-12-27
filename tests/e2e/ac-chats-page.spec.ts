import { expect, test } from '@playwright/test'
import { api, card, closeApp, launchWith, T, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })
const lane = (name: string) => h.page.locator('section.lane').filter({ has: h.page.getByRole('heading', { level: 2, name }) })
const stop = (text: string, tasks: object[] = []) => `:stopwith ${JSON.stringify({ last_assistant_message: text, background_tasks: tasks })}\n`

test('a chat waiting on background commands stays Working and says so; the idle reminder does not move it; it finishes with its last message', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'builder')
  await new Promise((r) => setTimeout(r, 500)) // the baseline of shells already there
  await api.write(h, c.id, ':bgsh 6\n'); await api.write(h, c.id, ':bgsh 6\n')
  await api.write(h, c.id, stop('Started both.', [{ id: 'a', type: 'shell', status: 'running', description: 'Build' }, { id: 'b', type: 'shell', status: 'running', description: 'Test' }]))
  await expect(lane('Working').locator('article')).toContainText('Waiting on 2 commands')
  await api.write(h, c.id, ':idle\n')
  await expect(lane('Working').locator('article')).toContainText('Waiting on 2 commands · 0:03')
  await api.write(h, c.id, ':work\n')
  await expect(card(h, 'builder')).not.toContainText('Waiting on')
  await api.write(h, c.id, stop('**Both** passed.'))
  await expect(lane('Finished').locator('article')).toContainText('Both passed.')
  await expect.poll(async () => (await T(h)).notifications.map((n) => [n.title, n.body])).toEqual([['alpha finished', 'builder']])
})

test('the Mac is kept awake exactly while a chat is Working', async () => {
  h = await launchWith({})
  expect((await T(h)).awake).toBe(false)
  const a = await api.start(h, 'alpha', 'a')
  expect((await T(h)).awake).toBe(false)
  await api.write(h, a.id, ':work\n')
  await expect.poll(async () => (await T(h)).awake).toBe(true)
  const b = await api.startWorking(h, 'Beta', 'b')
  await api.write(h, a.id, ':stop\n')
  await expect(lane('Finished')).toContainText('a')
  expect((await T(h)).awake).toBe(true) // b still works
  await h.page.evaluate((i) => window.agentControl.endChat(i), b.id)
  await expect.poll(async () => (await T(h)).awake).toBe(false)
})

test('row labels name what Claude wants; the page fits narrow and wide windows', async () => {
  h = await launchWith({})
  const say = async (name: string, line: string) => { const c = await api.startWorking(h, 'alpha', name); await api.write(h, c.id, line + '\n') }
  await say('runs', ':askfor {"tool_input":{"command":"npm run test:e2e -- timer.spec.ts"}}')
  await say('edits', ':askfor {"tool_name":"Edit","tool_input":{"file_path":"/x/y.ts"}}')
  await say('asks', ':askfor {"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Keep the header on phones?"}]}}')
  await say('dies', ':exit 3')
  await say('done', stop('Tide times now show on each spot page. 14 tests pass.').trim())
  await say('busy', ':bash 60000 npx vitest run search')
  await api.start(h, 'gamma', 'fresh')
  await expect(card(h, 'runs')).toContainText('Wants to run')
  await expect(card(h, 'edits')).toContainText('Wants to edit')
  await expect(card(h, 'asks')).toContainText('Has a question')
  await expect(card(h, 'asks')).toContainText('Keep the header on phones?')
  await expect(card(h, 'dies')).toContainText('Crashed')
  await expect(lane('Not started')).toContainText('fresh')
  for (const [w, height] of [[1280, 900], [900, 900]]) {
    await h.app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s[0], s[1]), [w, height])
    await expect.poll(() => h.page.evaluate(() => innerWidth)).toBe(w)
    expect(await h.page.evaluate(() => { const m = document.querySelector('main')!; return m.scrollWidth - m.clientWidth })).toBe(0)
    const cut = await h.page.evaluate(() => [...document.querySelectorAll('.crow .btn, .crow .title, .chathead .btn')].filter((e) => { const r = e.getBoundingClientRect(), p = e.closest('.crow, .chathead')!.getBoundingClientRect(); return r.right > p.right + 1 || r.left < p.left - 1 }).length)
    expect(cut).toBe(0)
    await h.page.screenshot({ path: `test-results/chats-page-${w}.png` })
  }
})
