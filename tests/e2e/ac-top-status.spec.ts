// Claude's questions on the card, and the stuck chat alert (specs/top-ten.md 3 and 7): the real ask.sh and socket, run by the stub claude.
import { expect, test } from '@playwright/test'
import { api, card, closeApp, launchWith, sleep, T, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const begin = async (env: Record<string, string> = {}) => {
  h = await launchWith({ env })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  return (await api.startWorking(h, 'alpha', 'one')).id
}
const say = (id: string, line: string) => api.write(h, id, line + '\n')
const chat = async () => (await api.chats(h))[0]
const results = async (id: string) => ((await api.scrollback(h, id)).data.match(/ASK_RESULT [^\r\n]*/g) ?? []) as string[]
const DB = { question: 'Which database?', header: 'Database', multiSelect: false, options: [{ label: 'Postgres', description: 'A server' }, { label: 'SQLite', description: 'One file' }] }
const PARTS = { question: 'Which parts?', header: 'Parts', multiSelect: true, options: [{ label: 'API', description: '' }, { label: 'UI', description: 'The screens' }] }
const ask = (id: string, questions: object[], more: object = {}) => say(id, ':askfor ' + JSON.stringify({ tool_name: 'AskUserQuestion', tool_input: { questions }, ...more }))
const answers = async (id: string) => (await results(id)).map((r) => JSON.parse(r.replace('ASK_RESULT AskUserQuestion ', '')).hookSpecificOutput.decision.updatedInput)
const opt = (name: string) => card(h, 'one').getByRole('button', { name, exact: true })

test('one single-choice question answers on one click, and the chat goes on', async () => {
  const id = await begin({ ASK_RUN_MS: '1500' })
  await ask(id, [DB])
  const q = card(h, 'one').getByRole('group', { name: 'Which database?' })
  await expect(q).toContainText('One file')
  await expect(card(h, 'one')).toContainText('Has a question')
  await expect(opt('Allow')).toHaveCount(0)
  await expect(opt('Send')).toHaveCount(0)
  await expect(opt('SQLite')).not.toBeFocused()
  await sleep(700)
  await opt('SQLite').click()
  await expect.poll(() => results(id)).toHaveLength(1)
  expect(await answers(id)).toEqual([{ questions: [DB], answers: { 'Which database?': 'SQLite' } }])
  expect((await chat()).asks).toBeUndefined()
  await expect.poll(async () => (await chat()).noTyping).toBeUndefined()
  expect((await chat()).status).toBe('working')
})

test('several questions need a pick each, then Send', async () => {
  const id = await begin()
  await ask(id, [DB, PARTS])
  await expect(opt('Send')).toBeDisabled()
  await sleep(700)
  await opt('Postgres').click()
  await opt('SQLite').click()
  await expect(opt('Postgres')).toHaveAttribute('aria-pressed', 'false')
  await expect(opt('Send')).toBeDisabled()
  await opt('UI').click()
  await opt('API').click()
  await expect(opt('UI')).toHaveAttribute('aria-pressed', 'true')
  await card(h, 'one').screenshot({ path: test.info().outputPath('question.png') })
  await opt('Send').press('Enter')
  await expect.poll(() => results(id)).toHaveLength(1)
  expect((await answers(id))[0].answers).toEqual({ 'Which database?': 'SQLite', 'Which parts?': 'API, UI' })
  await expect(h.page.locator('#board-h1')).toBeFocused()
})

test('the options ignore a click in the first 500 ms, and main refuses Allow and bad picks', async () => {
  const id = await begin()
  const early = h.page.evaluate(() => new Promise<void>((done) => {
    new MutationObserver((_, o) => {
      const b = [...document.querySelectorAll<HTMLButtonElement>('.qopt')]
      if (!b.length) return
      b.forEach((x) => x.click()); o.disconnect(); done()
    }).observe(document.body, { childList: true, subtree: true })
  }))
  await ask(id, [DB])
  await early
  await sleep(700)
  const askId = (await chat()).asks![0].id
  expect(await h.page.evaluate(async ([c, a]) => [
    await window.agentControl.answerPermission(c, a, true), await window.agentControl.answerQuestion(c, a, [[5]]),
    await window.agentControl.answerQuestion(c, a, 'x' as never), await window.agentControl.answerQuestion(c, a, [[0, 1]])
  ], [id, askId] as const)).toEqual([false, false, false, false])
  expect(await results(id)).toEqual([])
  expect((await chat()).asks).toHaveLength(1)
})

test('answered in the terminal: the question leaves the card and the hook says nothing', async () => {
  const id = await begin()
  await ask(id, [DB])
  await expect(opt('SQLite')).toBeVisible()
  await api.write(h, id, '1')
  await expect(opt('SQLite')).toHaveCount(0)
  await expect.poll(() => results(id)).toEqual(['ASK_RESULT AskUserQuestion none'])
  await expect(card(h, 'one')).toContainText('Which database?')
})

test("a subagent's question, or one with a preview, is left to the terminal", async () => {
  const id = await begin()
  await ask(id, [DB], { agent_id: 'ag-1' })
  await expect.poll(() => results(id)).toEqual(['ASK_RESULT AskUserQuestion none'])
  await ask(id, [{ ...DB, options: [DB.options[0], { ...DB.options[1], preview: 'x' }] }])
  await expect.poll(() => results(id)).toHaveLength(2)
  expect((await results(id))[1]).toBe('ASK_RESULT AskUserQuestion none')
  expect((await chat()).asks).toBeUndefined()
  await expect(card(h, 'one')).toContainText('Which database?')
})

test('a silent chat is flagged in Working, notifies once, and the next hook clears it', async () => {
  const id = await begin({ AGENT_CONTROL_STUCK_MS: '1500' })
  await expect(card(h, 'one').locator('.stuck')).toHaveText('No activity for 1 min')
  expect((await chat()).status).toBe('working')
  await sleep(2000)
  expect((await T(h)).notifications.map((n) => [n.title, n.body])).toEqual([['alpha may be stuck', 'No activity for 1 min: one']])
  await card(h, 'one').getByRole('button', { name: 'Open one', exact: true }).click()
  await expect(h.page.locator('.headcard .pill.stuck')).toHaveText('No activity for 1 min')
  await say(id, ':stop')
  await expect(h.page.locator('.headcard .pill.stuck')).toHaveCount(0)
  expect((await chat()).stuck).toBeUndefined()
})

test('the same command failing three times is flagged until another one runs', async () => {
  const id = await begin()
  await say(id, ':bashfail npm test')
  await say(id, ':bashfail npm test')
  await say(id, ':bashfail npm test')
  await expect(card(h, 'one').locator('.stuck')).toHaveText('Same command failed 3 times')
  expect((await T(h)).notifications.map((n) => n.title)).toEqual(['alpha may be stuck'])
  await say(id, ':bash 0 ls')
  await expect(card(h, 'one').locator('.stuck')).toHaveCount(0)
})

test('a card shows its chat\'s memory, and a heavy chat is marked and notifies once', async () => {
  const id = await begin()
  const pid = (await T(h)).pids[id]
  const sample = (mb: number) => h.app.evaluate((_e, rows) => { (globalThis as any).__agentControlTest.memory(rows, false) }, [{ pid, ppid: 1, mem: 300 * 1024 ** 2 }, { pid: 999_999, ppid: pid, mem: (mb - 300) * 1024 ** 2 }])
  await sample(340)
  await expect(card(h, 'one').locator('.mem')).toHaveText('340 MB')
  await expect(card(h, 'one').locator('.mem.heavy')).toHaveCount(0)
  await sample(2560)
  await expect(card(h, 'one').locator('.mem.heavy')).toHaveText('Heavy · 2.5 GB')
  expect((await T(h)).notifications.map((n) => [n.title, n.body])).toEqual([['alpha is using 2.5 GB', 'Heavy on memory: one']])
  await sample(340)
  await expect(card(h, 'one').locator('.mem')).toHaveText('340 MB')
})
