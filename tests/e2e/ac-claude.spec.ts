import { expect, test } from '@playwright/test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, closeApp, launchWith, refocus, sessions, stubLog, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const rail = () => h.page.getByRole('navigation', { name: 'Sections' })
const sidebar = () => h.page.getByRole('complementary', { name: 'Projects' })

test('Claude entry opens ~/.claude as a project; files, hidden credentials, new chat runs there', async () => {
  h = await launchWith({
    setup: (f) => {
      const c = join(f.tmp, 'claude-home')
      mkdirSync(join(c, 'skills', 'feature'), { recursive: true })
      writeFileSync(join(c, 'CLAUDE.md'), '# Global\n\nMy global instructions for every project.\n')
      writeFileSync(join(c, 'skills', 'feature', 'SKILL.md'), '# feature skill')
      writeFileSync(join(c, '.credentials.json'), '{"token":"x"}')
    }
  })
  for (const t of ['Chats', 'Projects'] as const) {
    await tab(h, t)
    await expect(rail().getByRole('button', { name: 'Open Claude' })).toBeVisible()
  }
  await rail().getByRole('button', { name: 'Open Claude' }).click()
  await expect(h.page.locator('#project-h1')).toHaveText('Claude')
  await expect(h.page.locator('.pill', { hasText: '~/.claude' })).toBeVisible()
  await expect(h.page.locator('.desc')).toHaveText('My global instructions for every project.')
  const tree = h.page.getByRole('tree', { name: 'Files in Claude' })
  await expect(tree.getByText('skills')).toBeVisible()
  await expect(tree.getByText('CLAUDE.md')).toBeVisible()
  await expect(tree.getByText('.credentials.json')).toHaveCount(0)
  // only the name 'Claude' is accepted under the reserved root
  expect(await h.page.evaluate(() => window.agentControl.listDir('claude', 'x', ''))).toEqual({ state: 'invalid' })
  expect(await h.page.evaluate(() => window.agentControl.readFile('claude', 'Claude', '.credentials.json'))).toEqual({ state: 'invalid' })

  await sessions(h).getByRole('button', { name: 'New chat in Claude' }).click()
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].cwd).toBe(join(h.tmp, 'claude-home'))
  await expect(sessions(h).getByRole('button', { name: 'Open New chat' })).toBeVisible()
})

test('no Claude entry when ~/.claude is missing', async () => {
  h = await launchWith()
  await tab(h, 'Projects')
  await expect(sidebar().getByRole('button', { name: 'Add root' })).toBeVisible()
  await expect(rail().getByRole('button', { name: 'Open Claude' })).toHaveCount(0)
})

test('Claude chat lifecycle: rail item, board, Esc/Back to Claude view, End chat, dir removed while open', async () => {
  let dir = ''
  h = await launchWith({ setup: (f) => { dir = join(f.tmp, 'claude-home'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'CLAUDE.md'), 'Global.\n') } })
  const c = await api.startWorking(h, 'Claude', 'cc', 'claude')
  expect((await api.chats(h)).find((x) => x.id === c.id)).toMatchObject({ root: 'claude', repo: 'Claude' })
  const row = rail().getByRole('button', { name: 'Open Claude' })
  // board card opens the chat; Back returns to the Claude project view
  await h.page.getByRole('article').filter({ hasText: 'cc' }).getByRole('button', { name: /cc/ }).first().click()
  await expect(h.page.locator('#chat-h1')).toHaveText('cc')
  await h.page.getByRole('button', { name: /^All chats/ }).click()
  await expect(h.page.locator('#board-h1')).toBeVisible()
  // from the Claude project view, Back returns to it
  await row.click()
  await sessions(h).getByRole('button', { name: 'Open cc' }).click()
  await h.page.getByRole('button', { name: /^Claude/ }).first().click()
  await expect(h.page.locator('#project-h1')).toHaveText('Claude')
  await h.page.keyboard.press('Escape')
  await expect(h.page.locator('#board-h1')).toBeVisible()
  // End chat from the chat view
  await row.click()
  await sessions(h).getByRole('button', { name: 'Open cc' }).click()
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await expect.poll(async () => (await api.chats(h)).length).toBe(0)
  // End chat lands on the board or (race with the vanished-chat effect, pre-existing) the project view; go to the board either way
  await tab(h, 'Chats')
  await expect(h.page.locator('#board-h1')).toBeVisible()
  // ~/.claude removed while open: rail item disappears on refocus, new chat refused
  rmSync(dir, { recursive: true })
  expect(await h.page.evaluate(() => window.agentControl.startChat('claude', 'Claude', ''))).toMatchObject({ ok: false, error: { code: 'REPO_GONE' } })
  await refocus(h)
  await expect(row).toHaveCount(0)
})
