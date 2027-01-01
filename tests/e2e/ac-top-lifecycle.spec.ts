// Undo End chat and Suggested chats (specs/top-ten.md 5 and 8).
import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { alive, api, card, closeApp, launchWith, sessions, sleep, startUI, stubLog, T, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const bar = () => h.page.locator('.undobar')
const undo = () => bar().getByRole('button', { name: 'Undo' })
const titles = async () => (await api.chats(h)).map((c) => c.title)
const saved = (): string[] => { try { return JSON.parse(readFileSync(join(h.userData, 'open-chats.json'), 'utf8')).chats.map((c: { title: string }) => c.title) } catch { return [] } }
/** A chat with a conversation, finished: its row has End. */
async function talked(repo: string, name: string) {
  const c = await api.startWorking(h, repo, name)
  await api.write(h, c.id, ':stop\n')
  await expect(card(h, name).getByRole('button', { name: 'End' })).toBeVisible()
  await expect.poll(saved).toContain(name)
  return c
}
const open = (title: string) => card(h, title).getByRole('button', { name: `Open ${title}` }).click()

test('undo from the board: same session and name, opened, the old process gone first; one use', async () => {
  h = await launchWith()
  const c = await talked('alpha', 'one')
  const old = stubLog(h)[0]
  await card(h, 'one').getByRole('button', { name: 'End' }).click()
  await expect(bar()).toContainText('Chat ended')
  await expect(bar()).not.toContainText('while working')
  await expect(undo()).not.toBeFocused()
  expect(saved()).toEqual([]) // nothing about it on disk
  await undo().dblclick() // two clicks start one chat
  await expect(h.page.locator('#chat-h1')).toHaveText('one')
  await expect(h.page.locator('#chat-term')).toBeFocused()
  await expect(undo()).toHaveCount(0)
  await sleep(300)
  const log = stubLog(h)
  expect(log).toHaveLength(2)
  expect(alive(old.pid)).toBe(false)
  expect(log[1].argv[log[1].argv.indexOf('--resume') + 1]).toBe(old.argv[old.argv.indexOf('--session-id') + 1])
  const [now] = await api.chats(h)
  expect(now.id).not.toBe(c.id)
  expect(now.browserId).not.toBe(c.browserId)
  expect(saved()).toEqual(['one'])
  expect(await h.page.evaluate((id) => window.agentControl.undoEnd(id), c.id)).toMatchObject({ ok: false })
  expect(await h.page.evaluate(() => window.agentControl.undoEnd('../x'))).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
})

test('quitting waits for every process, also one that ignores the hang-up and one just ended', async () => {
  h = await launchWith({})
  const shell = await h.page.evaluate(async () => { const r = await window.agentControl.newTerminal('default', 'alpha'); if (!r.ok) throw new Error(r.error.code); return r.value.id })
  await api.write(h, shell, "trap '' HUP; echo pid=$$=\n")
  let stubborn = 0
  await expect.poll(async () => (stubborn = Number(/pid=(\d+)=/.exec((await api.scrollback(h, shell)).data)?.[1] ?? 0))).toBeGreaterThan(0)
  const a = await api.start(h, 'alpha', 'a')
  await api.start(h, 'Beta', 'b')
  await expect.poll(() => stubLog(h).length).toBe(2)
  await h.page.evaluate((id) => window.agentControl.endChat(id), a.id)
  const proc = h.app.process()
  await closeApp(h)
  expect(proc.signalCode).toBeNull() // no abort
  expect(proc.exitCode).toBe(0)
  for (const pid of [stubborn, ...stubLog(h).map((l) => l.pid)]) expect(alive(pid)).toBe(false)
})

test('from the chat view while working; the newest of two is offered; it goes away by itself, but not under the pointer', async () => {
  h = await launchWith()
  await talked('alpha', 'first')
  await api.startWorking(h, 'Beta', 'second')
  await expect.poll(saved).toContain('second')
  await card(h, 'first').getByRole('button', { name: 'End' }).click()
  await expect(undo()).toBeVisible()
  await open('second')
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await expect(bar()).toContainText('Ended 2 chats') // a chat that ends while the bar shows joins it (round five F1)
  await undo().click()
  await expect.poll(async () => (await titles()).sort()).toEqual(['first', 'second'])
  await expect(bar()).toHaveCount(1)
  await expect(undo()).toHaveCount(0)

  const second = (await api.chats(h)).find((c) => c.title === 'second')! // Undo gave it a new id
  await api.write(h, second.id, ':work\n')
  await expect.poll(async () => (await api.chats(h)).find((c) => c.id === second.id)?.status).toBe('working')
  await open('second')
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await expect(bar()).toContainText('Chat ended while working')
  await undo().hover()
  await sleep(8500)
  await expect(undo()).toBeVisible()
  await h.page.mouse.move(5, 5)
  await expect(undo()).toHaveCount(0, { timeout: 10_000 })
})

test('no bar without a conversation, for a self-exit, a crash or Dismiss; a missing repo is said in the bar and can be tried again', async () => {
  h = await launchWith()
  await api.start(h, 'alpha', 'unused')
  await card(h, 'unused').getByRole('button', { name: 'End' }).click() // Not started rows have End too
  await expect.poll(titles).toEqual([])
  const self = await talked('alpha', 'self')
  await api.write(h, self.id, ':exit 0\n')
  await expect.poll(titles).toEqual([])
  const crash = await talked('alpha', 'crash')
  await api.write(h, crash.id, ':exit 3\n')
  await card(h, 'crash').getByRole('button', { name: 'Dismiss' }).click()
  await expect.poll(titles).toEqual([])
  await sleep(300)
  await expect(undo()).toHaveCount(0)

  await talked('gamma', 'moved')
  await card(h, 'moved').getByRole('button', { name: 'End' }).click()
  const dir = join(h.reposRoot, 'gamma')
  renameSync(dir, dir + '-x')
  await undo().click()
  await expect(bar()).toContainText('That repo is gone')
  renameSync(dir + '-x', dir)
  await undo().click()
  await expect(h.page.locator('#chat-h1')).toHaveText('moved')
})

// ---- suggestions
const suggest = async (id: string, a: object) => {
  const n = (await api.scrollback(h, id)).end
  await api.write(h, id, `:mcp suggest_chat ${JSON.stringify(a)}\n`)
  await expect.poll(async () => (await api.scrollback(h, id)).data.slice(-(await api.scrollback(h, id)).end + n)).toContain('MCP_RESULT')
}
const list = () => h.page.evaluate(() => window.agentControl.listSuggestions())
const start = (t: string) => h.page.getByRole('button', { name: `Start chat: ${t}` })
const STILL = 700 // the buttons take no click before they have sat still

test('a suggestion shows on the board and in its project only, outlives its chat, and starts one chat with exactly its prompt', async () => {
  h = await launchWith()
  await startUI(h, 'alpha', 'helper')
  await h.page.getByRole('button', { name: /All chats/ }).click()
  const { id } = (await api.chats(h))[0]
  await expect(card(h, 'helper')).toBeVisible()
  await expect.poll(async () => (await api.chats(h))[0].noTyping).toBeFalsy()
  await suggest(id, { title: 'Fix lint', reason: 'It fails on main', prompt: '/fix lint\n- all of it' })
  const box = h.page.getByRole('region', { name: /Suggested/ })
  await expect(box).toContainText('alpha')
  await expect(box).toContainText('It fails on main')
  await expect(box.locator('pre')).toHaveText('/fix lint\n- all of it')
  await expect(h.page.locator('#board-h1')).toHaveText('Nothing needs an answer')
  expect((await T(h)).trayTitle).toBe('')
  expect((await T(h)).notifications).toEqual([])
  expect(stubLog(h)).toHaveLength(1)

  await h.page.evaluate((i) => window.agentControl.endChat(i), id)
  await expect.poll(titles).toEqual([])
  await h.page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'Open Beta', exact: true }).click()
  await expect(sessions(h)).toBeVisible()
  await expect(start('Fix lint')).toHaveCount(0)
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await h.page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expect(sessions(h).getByRole('button', { name: 'Start chat: Fix lint' })).toBeVisible()
  await sleep(STILL)
  await h.page.evaluate((sid) => { void window.agentControl.startSuggestion(sid) }, (await list())[0].id) // a second start at the same time
  await start('Fix lint').click({ timeout: 2000 }).catch(() => {}) // the card may be gone already
  await expect.poll(titles).toEqual(['Fix lint'])
  await expect.poll(() => stubLog(h).length).toBe(2)
  expect(stubLog(h)[1].argv.at(-1)).toBe('/fix lint\n- all of it')
  expect(await list()).toEqual([])
})

test('Start chat opens it; a missing repo is said on the card; Dismiss; a click right after it appears does nothing; a long prompt says it scrolls', async () => {
  h = await launchWith()
  const c = await api.start(h, 'gamma', 'helper')
  await expect.poll(async () => (await api.chats(h))[0].noTyping).toBeFalsy()
  await suggest(c.id, { title: 'Long', reason: 'r', prompt: 'line\n'.repeat(60) })
  await expect(h.page.getByText('Scroll to read the whole prompt.')).toBeVisible()
  await h.page.evaluate(() => {
    new MutationObserver((_m, o) => { const b = document.querySelector<HTMLElement>('[aria-label="Start chat: Now"]'); if (b) { o.disconnect(); b.click() } }).observe(document.body, { childList: true, subtree: true })
  })
  await suggest(c.id, { title: 'Now', reason: 'r', prompt: 'p' })
  await expect(start('Now')).toBeVisible()
  await sleep(STILL)
  expect(await titles()).toEqual(['helper'])

  await h.page.getByRole('button', { name: 'Dismiss Now' }).click()
  await expect(start('Now')).toHaveCount(0)
  const dir = join(h.reposRoot, 'gamma')
  renameSync(dir, dir + '-x')
  await start('Long').click()
  await expect(h.page.getByRole('region', { name: /Suggested/ }).getByRole('alert')).toHaveText('That repo is gone')
  renameSync(dir + '-x', dir)
  expect(existsSync(dir)).toBe(true)
  await sleep(STILL)
  await start('Long').click()
  await expect(h.page.locator('#chat-h1')).toHaveText('Long')
  expect(await list()).toEqual([])
})
