// Round five F, board flow (specs/round-five.md F1 to F3): End all, Run in… on a skill card, the not-read dot and ⌘J.
import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, stubLog, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const boot = async (setup?: Parameters<typeof launchWith>[0]) => {
  h = await launchWith(setup)
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
}
const stop = (id: string, text: string) => api.write(h, id, `:stopwith ${JSON.stringify({ last_assistant_message: text, background_tasks: [] })}\n`)
const chat = async (id: string) => (await api.chats(h)).find((c) => c.id === id)
const titles = async () => (await api.chats(h)).map((c) => c.title).sort()
const lane = (name: string) => h.page.locator('section.lane').filter({ has: h.page.getByRole('heading', { name: new RegExp('^' + name) }) })
const bar = () => h.page.locator('.undobar')
const rail = () => h.page.getByRole('navigation', { name: 'Sections' })
const dot = (title: string) => card(h, title).getByRole('img', { name: 'not read yet' })
/** A chat with a conversation whose turn ended on `text`. */
async function talked(repo: string, name: string, text = 'Done.') {
  const c = await api.startWorking(h, repo, name)
  await stop(c.id, text)
  await expect.poll(async () => (await chat(c.id))?.needsReason).toBe(text.endsWith('?') ? 'asked' : 'finished')
  return c
}

test('F1 End all ends the Finished chats, not the Asked one; Undo brings them all back; one Finished chat has no button', async () => {
  await boot()
  for (const n of ['one', 'two', 'three']) await talked('alpha', n)
  await talked('Beta', 'asks', 'Want me to commit this?')
  const endAll = lane('Finished').getByRole('button', { name: 'End all' })
  await endAll.click()
  await expect.poll(titles).toEqual(['asks'])
  await expect(h.page.locator('#board-h1')).toBeVisible() // the board stays
  await expect(bar()).toContainText('Ended 3 chats')
  await bar().getByRole('button', { name: 'Undo' }).click()
  await expect.poll(titles).toEqual(['asks', 'one', 'three', 'two'])
  await expect(bar().getByRole('button', { name: 'Undo' })).toHaveCount(0)
  await expect(h.page.locator('#board-h1')).toBeVisible() // several chats: none is opened

  // ⌘Z does the same; then with one Finished chat left there is no button
  await expect(lane('Finished').getByRole('article')).toHaveCount(3)
  await endAll.click()
  await expect(bar()).toContainText('Ended 3 chats')
  await h.page.keyboard.press('Meta+z')
  await expect.poll(titles).toEqual(['asks', 'one', 'three', 'two'])
  await card(h, 'one').getByRole('button', { name: 'End' }).click()
  await expect(bar()).toContainText('Chat ended') // a single chat keeps its words
  await card(h, 'two').getByRole('button', { name: 'End' }).click()
  await expect(bar()).toContainText('Ended 2 chats') // it joined the bar
  await expect(lane('Finished').getByRole('article')).toHaveCount(1)
  await expect(endAll).toHaveCount(0)
})

test('F2 Run in… on a skill card starts a chat there on /<skill>; Esc closes the list; not on agents or odd names', async () => {
  await boot({
    setup: (f) => {
      const c = join(f.tmp, 'claude-home')
      for (const [dir, name] of [['commit', 'commit'], ['odd', 'odd name']]) {
        mkdirSync(join(c, 'skills', dir), { recursive: true })
        writeFileSync(join(c, 'skills', dir, 'SKILL.md'), `---\nname: ${name}\ndescription: A skill.\n---\n# skill`)
      }
      mkdirSync(join(c, 'agents'))
      writeFileSync(join(c, 'agents', 'qa.md'), '---\nname: qa\ndescription: Verifies the build.\n---\n# qa')
    }
  })
  await rail().getByRole('button', { name: 'Open Agents' }).click()
  await expect(h.page.getByRole('button', { name: 'Open qa' })).toBeVisible()
  await expect(h.page.getByRole('button', { name: /^Run .* in…$/ })).toHaveCount(0)

  await rail().getByRole('button', { name: 'Open Skills' }).click()
  await expect(h.page.getByRole('button', { name: 'Open odd name' })).toBeVisible()
  await expect(h.page.getByRole('button', { name: /^Run .* in…$/ })).toHaveCount(1)
  const run = h.page.getByRole('button', { name: 'Run commit in…' })
  const list = h.page.getByRole('dialog', { name: 'Run commit in' })
  await run.click()
  await expect(list.getByRole('option')).toHaveText([/alpha/, /Beta/, /gamma/]) // the repos only, no rail entries
  await h.page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  await expect(h.page.locator('#board-h1')).toHaveText('Skills') // Esc closed the list only

  await run.click()
  await list.getByRole('combobox').fill('bet')
  await expect(list.getByRole('option')).toHaveCount(1)
  await h.page.keyboard.press('Enter')
  await expect(h.page.locator('#chat-term')).toBeFocused()
  await expect.poll(async () => (await api.chats(h)).map((c) => c.repo)).toEqual(['Beta'])
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].argv.slice(-2)).toEqual(['--', '/commit'])
})

test('F3 a chat that finishes in the background is not read yet; opening it clears the dot; ⌘J goes on to unseen Finished chats, then nothing', async () => {
  await boot()
  const a = await talked('alpha', 'early')
  const b = await talked('Beta', 'late')
  const q = await talked('gamma', 'asks', 'Shall I go on?')
  for (const c of [a, b, q]) expect((await chat(c.id))?.unseen).toBe(true)
  for (const t of ['early', 'late', 'asks']) await expect(dot(t)).toBeVisible()

  // working again: the mark goes by itself
  await api.write(h, b.id, ':work\n')
  await expect.poll(async () => (await chat(b.id))?.unseen).toBeUndefined()
  await stop(b.id, 'Done again.')
  await expect.poll(async () => (await chat(b.id))?.unseen).toBe(true)

  const title = (t: string) => expect(h.page.locator('#chat-h1')).toHaveText(t)
  await h.page.keyboard.press('Meta+j') // the one that needs an answer first
  await title('asks')
  await expect.poll(async () => (await chat(q.id))?.unseen).toBeUndefined()
  await h.page.keyboard.press('Meta+j')
  await title('early')
  await expect.poll(async () => (await chat(a.id))?.unseen).toBeUndefined() // read
  expect((await chat(b.id))?.unseen).toBe(true)
  await h.page.keyboard.press('Meta+j') // 'early' is read and left the list: on to the next unseen one, every chat in its turn
  await title('late')
  await expect.poll(async () => (await chat(b.id))?.unseen).toBeUndefined()
  await h.page.keyboard.press('Meta+j')
  await title('asks') // round again: it still needs an answer
  await h.page.evaluate((id) => window.agentControl.endChat(id), q.id)
  await expect.poll(titles).toEqual(['early', 'late'])
  await h.page.keyboard.press('Meta+j') // nothing needs an answer and nothing is unread
  await expect(h.page.getByRole('status').filter({ hasText: 'Nothing else needs you' })).toBeVisible()
})
