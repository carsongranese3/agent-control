import { expect, test } from '@playwright/test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, refocus, stubLog, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const ymd = (daysAgo: number) => {
  const d = new Date(); d.setDate(d.getDate() - daysAgo)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const write = (root: string, repo: string, file: string, text: string) => {
  mkdirSync(join(root, repo, file.split('/').slice(0, -1).join('/')), { recursive: true })
  writeFileSync(join(root, repo, file), text)
}
const projCard = (h: Harness, name: string) => h.page.locator('.proj').filter({ has: h.page.locator('.pname', { hasText: new RegExp(`^${name}$`) }) })
const sidebarNames = (h: Harness) => h.page.getByRole('complementary', { name: 'Projects' }).locator('.repo').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))

test('AC1 sidebar and grid list alpha, Beta, gamma only, in that order', async () => {
  h = await launchWith({})
  await expect.poll(() => sidebarNames(h)).toEqual(['Open alpha', 'Open Beta', 'Open gamma'])
  expect(await h.page.getByRole('combobox', { name: 'Project' }).locator('option').allTextContents()).toEqual(['alpha', 'Beta', 'gamma'])
  await tab(h, 'Projects')
  await expect(h.page.locator('.proj .pname')).toHaveText(['alpha', 'Beta', 'gamma'])
  await expect(h.page.getByRole('complementary', { name: 'Projects' })).toContainText(h.reposRoot) // outside $HOME, so shown absolute
})

// The project view shows README.md, else CLAUDE.md, else a message (2026-11-25).
test('AC2 project view: README.md (GitHub-style: html, images, tables, links), else CLAUDE.md, else a message', async () => {
  h = await launchWith({
    setup: (f) => {
      write(f.reposRoot, 'alpha', 'README.md', '# Alpha readme\n\nHello **there**\n\n<p align="center"><img src="docs/logo.png" alt="logo" width="20"></p>\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n\n[guide](docs/guide.md) [site](https://example.com/)\n')
      write(f.reposRoot, 'alpha', 'docs/guide.md', '# Guide page\n')
      writeFileSync(join(f.reposRoot, 'alpha', 'docs/logo.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
      write(f.reposRoot, 'alpha', 'CLAUDE.md', '# Alpha claude\n')
      write(f.reposRoot, 'gamma', 'CLAUDE.md', '# Gamma claude\n')
    }
  })
  await tab(h, 'Projects')
  await projCard(h, 'alpha').click()
  await expect(h.page.locator('.md h1')).toHaveText('Alpha readme')
  await expect(h.page.locator('.md strong')).toHaveText('there')
  await expect(h.page.locator('.md p[align="center"] img[alt="logo"]')).toHaveAttribute('src', /^data:image\/png;base64,/)
  await expect(h.page.locator('.md table td')).toHaveText(['1', '2'])
  await expect(h.page.locator('.md input[type="checkbox"]')).toBeChecked()
  await h.page.locator('.md a', { hasText: 'guide' }).click()
  await expect(h.page.locator('.preview .md h1')).toHaveText('Guide page')
  await h.page.keyboard.press('Escape')
  await h.page.locator('.md a', { hasText: 'site' }).click()
  await expect(h.page.getByRole('tab', { name: 'Browser' })).toHaveAttribute('aria-selected', 'true')
  await h.page.getByRole('tab', { name: 'Project' }).click()
  await h.page.keyboard.press('Escape')
  await projCard(h, 'gamma').click()
  await expect(h.page.locator('.md h1')).toHaveText('Gamma claude')
  await h.page.keyboard.press('Escape')
  await projCard(h, 'Beta').click()
  await expect(h.page.getByText('No README.md or CLAUDE.md in this project.')).toBeVisible()
})

test('AC3 a repo added while unfocused shows up after focus (sidebar, grid, select)', async () => {
  h = await launchWith({})
  await tab(h, 'Projects')
  await expect(h.page.locator('.proj')).toHaveCount(3)
  mkdirSync(join(h.reposRoot, 'delta', '.git'), { recursive: true })
  await expect(h.page.locator('.proj')).toHaveCount(3) // no focus yet, no refresh
  await refocus(h)
  await expect(h.page.locator('.proj .pname')).toHaveText(['alpha', 'Beta', 'delta', 'gamma'])
  await tab(h, 'Chats')
  await expect(h.page.getByRole('button', { name: 'Open delta', exact: true })).toBeVisible()
  await expect(h.page.getByRole('combobox', { name: 'Project' }).locator('option')).toHaveText(['alpha', 'Beta', 'delta', 'gamma'])
})

test('AC4 empty repos root: "No repos found" and the quick-start controls are disabled', async () => {
  h = await launchWith({ repos: [] })
  await expect(h.page.getByText(/^No repos found$/)).toHaveCount(1) // sidebar, under the root
  await tab(h, 'Projects')
  await expect(h.page.getByText(/^No repos found in /)).toHaveCount(1) // grid (the Projects sidebar lists roots only)
  await expect(h.page.getByText('Clone or create one, then come back to this window.')).toBeVisible()
  await tab(h, 'Chats')
  await expect(h.page.getByRole('combobox', { name: 'Project' })).toBeDisabled()
  await expect(h.page.getByRole('textbox', { name: 'Chat name' })).toBeDisabled()
  await expect(h.page.getByRole('button', { name: /Start chat/ })).toBeDisabled()
  await expect(h.page.getByRole('heading', { level: 1 })).toHaveText('Nothing needs an answer')
})

test('AC4b missing repos root behaves like an empty one', async () => {
  h = await launchWith({ env: { AGENT_CONTROL_REPOS_ROOT: '/nonexistent/ac-e2e-root' } })
  await tab(h, 'Projects')
  await expect(h.page.getByText('Folder not found')).toHaveCount(1) // the grid (Projects sidebar lists roots only), spec §5
  await tab(h, 'Chats')
  await expect(h.page.getByRole('button', { name: /Start chat/ })).toBeDisabled()
})

test('AC28 deleting a repo with an open chat: chat survives; refocus drops it from lists; panel empty', async () => {
  h = await launchWith({
    setup: (f) => write(f.reposRoot, 'alpha', 'CLAUDE.md', '## Current run\n- **Next:** Ship it\n')
  })
  const c = await api.startWorking(h, 'alpha', 'keep me')
  await expect.poll(() => stubLog(h).length).toBe(1) // the stub must have started in alpha before it is deleted
  rmSync(join(h.reposRoot, 'alpha'), { recursive: true, force: true })
  await refocus(h)
  await tab(h, 'Projects')
  await expect(h.page.locator('.proj .pname')).toHaveText(['Beta', 'gamma'])
  await expect(h.page.getByRole('button', { name: 'Open alpha', exact: true })).toHaveCount(0)
  await tab(h, 'Chats')
  await expect(h.page.getByRole('combobox', { name: 'Project' })).toHaveValue('default|Beta')
  expect((await api.chats(h)).some((x) => x.id === c.id && x.status === 'working')).toBe(true)
  // still on the board, and the card is still there
  await expect(h.page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  const k = card(h, 'keep me')
  await expect(k).toBeVisible()
  await k.getByRole('button', { name: /keep me/ }).first().click()
  await expect(h.page.getByRole('heading', { level: 1, name: 'keep me' })).toBeVisible()
  await expect(h.page.getByText('Where the project stands')).toHaveCount(0)
  // starting a chat in the vanished repo is refused with REPO_GONE
  expect(await h.page.evaluate(() => window.agentControl.startChat('default', 'alpha'))).toMatchObject({ ok: false, error: { code: 'REPO_GONE' } })
})
