// Round four, builder A (specs/round-four.md 1, 3, 4, 9): asked a question, run stage, the edit on the Allow card, the Chats count.
import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, refocus, sleep, stubLog, T, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const boot = async (setup?: Parameters<typeof launchWith>[0]) => {
  h = await launchWith(setup)
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
}
const say = (id: string, line: string) => api.write(h, id, line + '\n')
const stop = (id: string, text: string) => say(id, `:stopwith ${JSON.stringify({ last_assistant_message: text, background_tasks: [] })}`)
const chat = async (id: string) => (await api.chats(h)).find((c) => c.id === id)
const rail = () => h.page.getByRole('navigation', { name: 'Sections' })
const lane = (name: string) => h.page.locator('section.lane').filter({ has: h.page.getByRole('heading', { name: new RegExp('^' + name) }) })
const RUN = '# Alpha\n\n## Current run\n- **Step:** 4 — build: backend-agent\n- **Next:** x\n- **Waiting on user:** Approve the spec?\n'

test('R4-1 a turn that ends on a question needs an answer; a statement finishes; the next prompt clears it', async () => {
  await boot()
  const q = await api.startWorking(h, 'alpha', 'asks')
  const s = await api.startWorking(h, 'alpha', 'states')
  await stop(q.id, 'I changed two files.\n\n**Want me to commit this?**')
  await stop(s.id, 'Is it done? Yes, it is done.')
  await expect.poll(async () => (await chat(q.id))?.needsReason).toBe('asked')
  await expect.poll(async () => (await chat(s.id))?.needsReason).toBe('finished')
  await expect(lane('Needs an answer').getByRole('article')).toHaveCount(1)
  await expect(card(h, 'asks')).toContainText('Asked a question')
  await expect(card(h, 'asks')).toContainText('Want me to commit this?')
  await expect(lane('Finished').getByRole('article')).toHaveCount(1)
  const n = (await T(h)).notifications.filter((x) => x.chatId === q.id).at(-1)
  expect(n).toMatchObject({ title: 'alpha needs an answer', body: 'Asked a question: asks' })
  await say(q.id, ':work')
  await expect.poll(async () => (await chat(q.id))?.status).toBe('working')
  expect((await chat(q.id))?.lastMessage).toBeUndefined()
})

test('R4-9 the Chats rail item counts the chats that need an answer, on every page', async () => {
  await boot()
  await expect(rail().getByRole('button', { name: 'Chats', exact: true })).toBeVisible()
  await expect(rail().locator('.rail-count')).toHaveCount(0)
  const a = await api.startWorking(h, 'alpha', 'one')
  const b = await api.startWorking(h, 'Beta', 'two')
  const c = await api.startWorking(h, 'gamma', 'three')
  await stop(a.id, 'Shall I go on?')
  await expect(rail().getByRole('button', { name: 'Chats, 1 needs an answer', exact: true })).toBeVisible()
  await say(b.id, ':perm')
  await stop(c.id, 'All done.') // Finished: not counted
  await expect(rail().getByRole('button', { name: 'Chats, 2 need an answer', exact: true })).toBeVisible()
  await expect(rail().locator('.rail-count')).toHaveText('2')
  await expect(lane('Needs an answer').getByRole('article')).toHaveCount(2)
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: 'Open gamma', exact: true }).click() // a project view
  await expect(h.page.locator('#project-h1')).toHaveText('gamma')
  await expect(rail().getByRole('button', { name: 'Chats, 2 need an answer', exact: true })).toBeVisible()
  await say(a.id, ':work'); await say(b.id, ':work')
  await expect(rail().getByRole('button', { name: 'Chats', exact: true })).toBeVisible()
  await expect(rail().locator('.rail-count')).toHaveCount(0)
})

test('R4-3 the run stage shows on the project card, the project view and the one chat row; Resume run starts /feature resume', async () => {
  await boot({ setup: (f) => writeFileSync(join(f.reposRoot, 'alpha', 'CLAUDE.md'), RUN) })
  await tab(h, 'Projects')
  const proj = h.page.getByRole('button', { name: 'Open alpha', exact: true })
  await expect(proj).toContainText('Run: 4 — build: backend-agent')
  await expect(proj).toContainText('Waiting on you: Approve the spec?')
  await expect(h.page.getByRole('button', { name: 'Open Beta', exact: true })).not.toContainText('Run:')
  await proj.click()
  const stage = h.page.getByRole('group', { name: 'Current run' })
  await expect(stage).toContainText('4 — build: backend-agent')
  await expect(stage).toContainText('Approve the spec?')
  await stage.getByRole('button', { name: 'Resume run' }).click()
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].cwd).toBe(join(h.reposRoot, 'alpha'))
  expect(stubLog(h)[0].argv.at(-1)).toBe('/feature resume')
  await expect(h.page.locator('#chat-h1')).toHaveText('Resume run')
  // one open chat: its board row carries the step, and Resume run is gone
  await tab(h, 'Chats')
  await expect(card(h, 'Resume run')).toContainText('4 — build: backend-agent')
  await api.start(h, 'alpha', 'second')
  await expect(card(h, 'second')).toBeVisible()
  await expect(card(h, 'Resume run')).not.toContainText('4 — build')
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await h.page.getByRole('tab', { name: 'Project' }).click()
  await expect(h.page.getByRole('group', { name: 'Current run' })).toBeVisible()
  await expect(h.page.getByRole('group', { name: 'Current run' }).getByRole('button', { name: 'Resume run' })).toHaveCount(0) // the chat is called Resume run too
  // the section goes: so does the stage, at the next refresh
  writeFileSync(join(h.reposRoot, 'alpha', 'CLAUDE.md'), '# Alpha\n')
  await refocus(h)
  await expect(h.page.getByRole('group', { name: 'Current run' })).toHaveCount(0)
})

test('R4-4 an edit request shows its removed and added lines, written out; a long one shows the start; junk shows the path only', async () => {
  await boot()
  const ask = (id: string, tool_name: string, tool_input: object) => say(id, ':askfor ' + JSON.stringify({ tool_name, tool_input }).replace(/\u202e/g, '\\u202e')) // the tty line carries the escape, not the character
  const change = (title: string) => card(h, title).getByRole('group', { name: 'The change' })
  const e = await api.startWorking(h, 'alpha', 'edit')
  await ask(e.id, 'Edit', { file_path: '/r/a.ts', old_string: 'const a = 1\nold()', new_string: 'const a = 2 // \u202egnp.exe' })
  await expect(card(h, 'edit')).toContainText('Wants to edit')
  await expect(card(h, 'edit').locator('pre')).toHaveText('/r/a.ts')
  await expect(change('edit').locator('.dl.del .dt')).toHaveText(['const a = 1', 'old()'])
  await expect(change('edit').locator('.dl.add .dt')).toHaveText(['const a = 2 // \\u{202e}gnp.exe'])
  await expect(card(h, 'edit')).not.toContainText('Only the path is shown')

  const m = await api.startWorking(h, 'alpha', 'multi')
  await ask(m.id, 'MultiEdit', { file_path: '/r/b.ts', edits: [{ old_string: 'one', new_string: 'uno' }, { old_string: 'two', new_string: 'dos' }] })
  await expect(change('multi').locator('.dl')).toHaveText(['-one', '+uno', '-two', '+dos'])

  const w = await api.startWorking(h, 'alpha', 'write')
  await ask(w.id, 'Write', { file_path: '/r/c.txt', content: Array.from({ length: 100 }, (_, i) => `l${i}`).join('\n') })
  await expect(change('write').locator('.dl.add')).toHaveCount(30)
  await expect(change('write').locator('.dl.del')).toHaveCount(0)
  await expect(card(h, 'write')).toContainText('70 more lines · open the chat to see it all')
  await expect(card(h, 'write').getByRole('button', { name: 'Allow', exact: true })).toBeVisible() // offered as before

  const j = await api.startWorking(h, 'alpha', 'junk')
  await ask(j.id, 'Edit', { file_path: '/r/d.ts', old_string: 'a', new_string: 7 })
  await expect(card(h, 'junk').locator('pre')).toHaveText('/r/d.ts')
  await expect(change('junk')).toHaveCount(0)
  await expect(card(h, 'junk')).toContainText('Only the path is shown')
  // Allow still answers the request it shows
  await sleep(700)
  await card(h, 'multi').getByRole('button', { name: 'Allow', exact: true }).click()
  await expect.poll(async () => (await api.scrollback(h, m.id)).data).toContain('"behavior":"allow"')
})
