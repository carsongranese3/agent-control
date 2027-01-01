// QA gate for specs/top-ten.md: the features used together, keyboard use and focus.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { api, card, closeApp, expandPanel, launchWith, sessions, sleep, stubLog, tab, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
async function start(env: Record<string, string> = {}) {
  h = await launchWith({
    env: { ...GIT_ENV, ...env },
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main')
      writeFileSync(join(a, 'a.txt'), 'one\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
    }
  })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  return join(h.reposRoot, 'alpha')
}
const find = async (title: string) => (await api.chats(h)).find((c) => c.title === title)
async function finished(name: string) {
  const c = await api.startWorking(h, 'alpha', name)
  await api.write(h, c.id, ':stop\n')
  await expect.poll(async () => (await find(name))?.needsReason).toBe('finished')
  return c
}
const openAlpha = () => h.page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'Open alpha', exact: true }).click()
const focused = () => h.page.evaluate(() => document.activeElement === document.body ? 'body' : document.activeElement!.outerHTML.slice(0, 80))
async function inCopy(name: string) {
  await sessions(h).getByRole('checkbox', { name: 'Own copy' }).check()
  await sessions(h).getByRole('textbox', { name: 'Chat name' }).fill(name)
  await sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText(name)
  await expect.poll(async () => (await find(name))?.noTyping).toBeFalsy()
  const c = (await find(name))!
  await api.write(h, c.id, ':work\n')
  await expect.poll(async () => (await find(name))?.status).toBe('working')
  await api.write(h, c.id, ':stop\n')
  await expect.poll(async () => (await find(name))?.needsReason).toBe('finished')
  return { ...c, dir: join(h.reposRoot, 'alpha', c.copy!.dir) }
}
const undo = () => h.page.locator('.undobar').getByRole('button', { name: 'Undo' })

test('⌘J over a diff shows the chat; over unsaved edits it asks, and Cancel keeps them', async () => {
  const repo = await start()
  writeFileSync(join(repo, 'a.txt'), 'two\n')
  await finished('waiting')
  await openAlpha()
  await expandPanel(h, 'Source control')
  await h.page.getByRole('button', { name: 'a.txt, M' }).click()
  await expect(h.page.getByRole('region', { name: 'Diff of a.txt' })).toBeVisible()
  await h.page.keyboard.press('Meta+j')
  await expect(h.page.locator('#chat-h1')).toHaveText('waiting')
  await expect(h.page.getByRole('region', { name: 'Diff of a.txt' })).toHaveCount(0)
  await expect(h.page.locator('#chat-term')).toBeFocused()

  await h.page.getByRole('button', { name: 'a.txt, M' }).click()
  await h.page.getByRole('button', { name: 'Open file' }).click()
  await h.page.getByRole('button', { name: /^Edit/ }).click()
  await h.page.getByRole('textbox', { name: 'File contents' }).fill('mine\n')
  await h.page.keyboard.press('Meta+j') // the chat on screen is behind the preview, but it is the only one waiting
  await finished('other')
  await h.page.keyboard.press('Meta+j')
  await h.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(h.page.getByRole('textbox', { name: 'File contents' })).toHaveValue('mine\n')
})

test('the "Nothing else needs you" status is readable while the Undo bar is up', async () => {
  await start()
  await finished('only')
  await card(h, 'only').getByRole('button', { name: 'End' }).click()
  await expect(undo()).toBeVisible()
  await h.page.keyboard.press('Meta+j')
  const flash = h.page.getByRole('status').filter({ hasText: 'Nothing else needs you' })
  await expect(flash).toBeVisible()
  expect(await flash.evaluate((f) => { const r = f.getBoundingClientRect(); return f.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })).toBe(true)
})

// Tab belongs to the terminal, so the way out is ⌘Esc then back.
test('after End chat by keyboard, Undo can be reached with ⌘Esc and Shift+Tab', async () => {
  await start()
  await finished('one')
  await finished('two')
  await h.page.getByRole('button', { name: 'Open one' }).click()
  await h.page.getByRole('button', { name: 'End chat' }).focus()
  await h.page.keyboard.press('Enter')
  await expect(undo()).toBeVisible()
  await expect(h.page.locator('#chat-term')).toBeFocused()
  await h.page.keyboard.press('Meta+Escape')
  let n = 0
  while (n < 60 && !(await undo().evaluate((b) => b === document.activeElement))) { await h.page.keyboard.press('Shift+Tab'); n++ }
  expect(n, `focus ended on ${await focused()}`).toBeLessThan(60)
})

test('keyboard: merging a kept copy says so and keeps focus on the page', async () => {
  const repo = await start({ AGENT_CONTROL_UNDO_MS: '500' })
  await openAlpha()
  const c = await inCopy('kept')
  writeFileSync(join(c.dir, 'n.txt'), 'n\n')
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await openAlpha()
  const kept = h.page.getByRole('region', { name: /Kept copies/ })
  await sleep(1000)
  // a live region that arrives in the page together with its text is often not read out: note whether it was empty first
  await h.page.evaluate(() => {
    const w = window as any
    w.born = []
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n instanceof Element)
        for (const e of [n, ...n.querySelectorAll('[role=status]')]) if (e.getAttribute('role') === 'status' && e.textContent) w.born.push(e.textContent)
    }).observe(document.body, { childList: true, subtree: true })
  })
  await kept.getByRole('button', { name: 'Merge kept' }).focus()
  await h.page.keyboard.press('Enter')
  await kept.getByRole('textbox', { name: 'Commit message' }).fill('m')
  await h.page.keyboard.press('Enter')
  await expect.poll(() => existsSync(join(repo, 'n.txt'))).toBe(true)
  await sleep(1500)
  const said = h.page.getByRole('status').filter({ hasText: 'Merged kept' })
  await expect(said).toBeVisible()
  expect.soft(await h.page.evaluate(() => (window as any).born), 'status regions inserted with their text').not.toContain('Merged kept')
  await expect(h.page.locator('#ws-name')).toBeFocused()
})

test('keyboard: discarding a kept copy keeps focus on the page', async () => {
  await start({ AGENT_CONTROL_UNDO_MS: '500' })
  await openAlpha()
  const c = await inCopy('gone')
  writeFileSync(join(c.dir, 'n.txt'), 'n\n')
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await openAlpha()
  await sleep(1000)
  await h.page.getByRole('button', { name: 'Discard gone' }).focus()
  await h.page.keyboard.press('Enter')
  await h.page.getByRole('dialog').getByRole('button', { name: 'Discard' }).press('Enter')
  await expect.poll(() => existsSync(c.dir)).toBe(false)
  await expect(h.page.getByRole('button', { name: 'Discard gone' })).toHaveCount(0)
  await expect(h.page.getByRole('status').filter({ hasText: 'Discarded gone' })).toBeVisible()
  await expect(h.page.locator('#ws-name')).toBeFocused()
})

test('keyboard: Esc in the commit message field keeps focus on the page', async () => {
  await start()
  await openAlpha()
  const c = await inCopy('msg')
  writeFileSync(join(c.dir, 'n.txt'), 'n\n')
  await sleep(700)
  await h.page.getByRole('button', { name: 'Merge msg' }).focus()
  await h.page.keyboard.press('Enter')
  await expect(h.page.getByRole('textbox', { name: 'Commit message' })).toBeFocused()
  await h.page.keyboard.press('Escape')
  await expect(h.page.getByRole('textbox', { name: 'Commit message' })).toHaveCount(0)
  await expect(h.page.locator('#chat-h1')).toHaveText('msg')
  expect(await focused()).not.toBe('body')
})

test('Undo of a chat in its own copy after that copy was merged goes back into the copy', async () => {
  const repo = await start()
  await openAlpha()
  const c = await inCopy('merged')
  writeFileSync(join(c.dir, 'n.txt'), 'n\n'); git(c.dir, 'add', '-A'); git(c.dir, 'commit', '-qm', 'w')
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await openAlpha()
  const r = await h.page.evaluate((id) => window.agentControl.mergeCopy(id), c.copy!.id)
  expect(r).toEqual({ ok: true })
  expect(existsSync(join(repo, 'n.txt'))).toBe(true)
  expect(existsSync(c.dir)).toBe(true) // Undo can still come back to it
  await undo().click()
  await expect(h.page.locator('#chat-h1')).toHaveText('merged')
  expect((await find('merged'))!.copy).toEqual(c.copy)
})

test('two chats in one copy after Hand off and Undo: ending one leaves the other its folder', async () => {
  await start({ AGENT_CONTROL_UNDO_MS: '800' })
  await openAlpha()
  const c = await inCopy('old')
  await h.page.getByRole('button', { name: 'Hand off' }).click()
  await expect.poll(async () => (await api.scrollback(h, c.id)).data).toContain('echo: Hand this chat off')
  await api.write(h, c.id, `:mcp hand_off ${JSON.stringify({ title: 'fresh', summary: 'S' })}\n`)
  await expect(h.page.locator('#chat-h1')).toHaveText('fresh')
  await undo().click()
  await expect(h.page.locator('#chat-h1')).toHaveText('old')
  const both = await api.chats(h)
  expect(both.map((x) => x.copy?.id)).toEqual([c.copy!.id, c.copy!.id])
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await sleep(2000)
  expect(existsSync(c.dir)).toBe(true)
  expect(await h.page.evaluate((id) => window.agentControl.discardCopy(id), c.copy!.id)).toMatchObject({ ok: false })
})

test('ending a chat while its hand-off is running starts nothing, and Undo brings it back not handing off', async () => {
  await start()
  await openAlpha()
  const c = await finished('old')
  await tab(h, 'Chats')
  await h.page.getByRole('button', { name: 'Open old' }).click()
  await h.page.getByRole('button', { name: 'Hand off' }).click()
  await expect.poll(async () => (await api.scrollback(h, c.id)).data).toContain('echo: Hand this chat off')
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await sleep(1000)
  expect(await api.chats(h)).toEqual([])
  await undo().click()
  await expect(h.page.locator('#chat-h1')).toHaveText('old')
  await expect(h.page.getByRole('button', { name: 'Handing off…' })).toHaveCount(0)
})

test('a suggestion whose repo is gone says so on its card and starts nothing', async () => {
  const repo = await start()
  const c = await finished('maker')
  await api.write(h, c.id, `:mcp suggest_chat ${JSON.stringify({ title: 'Later', reason: 'why', prompt: 'do it' })}\n`)
  const region = h.page.getByRole('region', { name: /Suggested/ })
  await expect(region).toBeVisible()
  renameSync(repo, repo + '-x')
  await sleep(700)
  await region.getByRole('button', { name: 'Start chat: Later' }).click()
  await expect(region.getByRole('alert')).toHaveText('That repo is gone')
  expect(await api.chats(h)).toHaveLength(1)
  renameSync(repo + '-x', repo)
})

test('a stuck chat that then asks a question drops the stuck mark and shows the question', async () => {
  await start({ AGENT_CONTROL_STUCK_MS: '1000' })
  const c = await api.startWorking(h, 'alpha', 'quiet')
  await expect(card(h, 'quiet')).toContainText('No activity for')
  await api.write(h, c.id, `:askfor ${JSON.stringify({ tool_name: 'AskUserQuestion', tool_use_id: 'q', tool_input: { questions: [{ question: 'Which?', header: 'h', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] }] } })}\n`)
  await expect(h.page.getByRole('group', { name: 'Question: quiet' })).toBeVisible()
  await expect(card(h, 'quiet')).not.toContainText('No activity for')
  await sleep(700)
  await h.page.getByRole('button', { name: 'B', exact: true }).focus()
  await h.page.keyboard.press('Enter')
  await expect.poll(async () => (await api.scrollback(h, c.id)).data).toContain('"Which?":"B"')
})

test('⌘Z takes back End chat while the bar shows, from the next chat’s terminal; an edit box keeps its own undo', async () => {
  await start()
  await finished('one')
  await finished('two')
  await h.page.getByRole('button', { name: 'Open one' }).click()
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await expect(h.page.locator('#chat-term')).toBeFocused()
  await expect(h.page.locator('#chat-h1')).toHaveText('two')
  await sessions(h).getByRole('textbox', { name: 'Chat name' }).focus()
  await h.page.keyboard.press('Meta+z')
  await expect(undo()).toBeVisible()
  await h.page.locator('#chat-term').focus()
  await h.page.keyboard.press('Meta+z')
  await expect(h.page.locator('#chat-h1')).toHaveText('one')
})

test('keyboard: Hand off keeps focus while Claude writes', async () => {
  await start()
  await openAlpha()
  await inCopy('ho')
  const b = h.page.getByRole('button', { name: /^Hand/ })
  await b.focus()
  await h.page.keyboard.press('Enter')
  await expect(b).toHaveText('Handing off…')
  await expect(b).toBeFocused()
})

test('⌘J works while a page in the Browser tab has the keyboard', async () => {
  await start()
  await finished('waiting')
  await openAlpha()
  await h.page.getByRole('tab', { name: 'Browser' }).click()
  const server = createServer((_q, r) => r.end('<h1>page</h1>')).listen(0, '127.0.0.1')
  await once(server, 'listening')
  await h.page.getByRole('textbox', { name: 'Address' }).fill(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
  await h.page.keyboard.press('Enter')
  const guests = () => h.app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getType() === 'webview').length)
  await expect.poll(guests).toBe(1)
  await sleep(500)
  server.close()
  await h.app.evaluate(({ webContents }) => { const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')!; g.focus(); g.sendInputEvent({ type: 'keyDown', keyCode: 'J', modifiers: ['meta'] }) })
  await expect(h.page.locator('#chat-h1')).toHaveText('waiting')
})

test('at the smallest window the panes stack without covering each other', async () => {
  await start()
  await openAlpha()
  await inCopy('narrow')
  await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600))
  await sleep(500)
  const box = async (l: string) => (await h.page.locator(l).first().boundingBox())!
  const centre = await box('.chatview .term'), pane = await box('.sessions')
  expect(pane.y).toBeGreaterThanOrEqual(centre.y + centre.height)
  await h.page.screenshot({ path: join(h.tmp, 'narrow.png') })
  console.log('screenshot', join(h.tmp, 'narrow.png'))
})

test('a chat in an HQ area: ⌘J, End and Undo, a suggestion and Hand off all stay in the area; no Own copy', async () => {
  h = await launchWith({ env: { AGENT_CONTROL_UNDO_MS: '800' }, setup: (f) => { execFileSync('mkdir', ['-p', join(f.tmp, 'hq', 'writing')]) } })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  const area = join(h.tmp, 'hq', 'writing')
  const c = await api.startWorking(h, 'writing', 'draft', 'hq')
  await api.write(h, c.id, ':stop\n')
  await expect.poll(async () => (await find('draft'))?.needsReason).toBe('finished')
  await h.page.keyboard.press('Meta+j')
  await expect(h.page.locator('#chat-h1')).toHaveText('draft')
  await expect(sessions(h).getByRole('checkbox', { name: 'Own copy' })).toBeDisabled()
  await api.write(h, c.id, `:mcp suggest_chat ${JSON.stringify({ title: 'Later', reason: 'why', prompt: 'do it' })}\n`)
  await expect(sessions(h).getByRole('region', { name: /Suggested/ })).toBeVisible()
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await undo().click()
  await expect(h.page.locator('#chat-h1')).toHaveText('draft')
  expect(await find('draft')).toMatchObject({ root: 'hq', repo: 'writing' })
  await sleep(700)
  await sessions(h).getByRole('button', { name: 'Start chat: Later' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('Later')
  expect(await find('Later')).toMatchObject({ root: 'hq', repo: 'writing' })
  const back = (await find('draft'))!.id // Undo gave it a new id
  await api.write(h, back, ':work\n') // ⌘J visits only Finished chats not read yet (round five F3): it finishes again off screen
  await expect.poll(async () => (await find('draft'))?.status).toBe('working')
  await api.write(h, back, ':stop\n')
  await expect.poll(async () => (await find('draft'))?.unseen).toBe(true)
  await h.page.keyboard.press('Meta+j')
  await expect(h.page.locator('#chat-h1')).toHaveText('draft')
  const d = (await find('draft'))!
  await expect.poll(async () => (await find('draft'))?.noTyping).toBeFalsy()
  await h.page.getByRole('button', { name: 'Hand off' }).click()
  await expect.poll(async () => (await api.scrollback(h, d.id)).data).toContain('echo: Hand this chat off')
  await api.write(h, d.id, `:mcp hand_off ${JSON.stringify({ title: 'fresh', summary: 'S' })}\n`)
  await expect(h.page.locator('#chat-h1')).toHaveText('fresh')
  expect(await find('fresh')).toMatchObject({ root: 'hq', repo: 'writing' })
  await expect.poll(() => stubLog(h).map((l) => l.cwd)).toEqual([area, area, area, area])
})
