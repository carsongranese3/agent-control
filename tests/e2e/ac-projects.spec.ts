import { expect, test } from '@playwright/test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, refocus, stubLog, tab, type Harness,  } from './helpers'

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

// Decisions live in the project view; the card shows only the description (2026-11-23).
const projDecs = async (h: Harness, name: string) => {
  await projCard(h, name).click()
  return h.page.locator('.projdocs .dec')
}
const back = (h: Harness) => h.page.keyboard.press('Escape')

test('AC2 decisions: not on the card; in the project view, markdown stripped and shown as text; no file -> no line', async () => {
  h = await launchWith({
    setup: (f) => {
      write(f.reposRoot, 'alpha', 'docs/decisions.md',
        `# Decisions\n- ${ymd(9)} — older\n- ${ymd(0)} — **X.** Y. with \`code\` and [a link](http://example.com) and <b>raw</b>\n`)
      write(f.reposRoot, 'gamma', 'docs/decisions.md', `- ${ymd(3)} — three days\n`)
    }
  })
  await tab(h, 'Projects')
  await expect(projCard(h, 'alpha')).not.toContainText('decisions.md')
  await expect(projCard(h, 'alpha')).not.toContainText('X. Y.')
  const a = (await projDecs(h, 'alpha')).first()
  await expect(a).toContainText('X. Y. with code and a link and <b>raw</b>')
  await expect(a).not.toContainText('**')
  await expect(a.locator('b')).toHaveCount(0) // text, not HTML
  await expect(a).toContainText('decisions.md, today')
  await back(h)
  await expect((await projDecs(h, 'gamma')).first()).toContainText('decisions.md, 3 days ago')
  await back(h)
  await expect(await projDecs(h, 'Beta')).toHaveCount(0)
  await expect(h.page.getByText('No CLAUDE.md or decisions yet.')).toBeVisible()
})

test('AC2b <when> wording: yesterday, last week, plain date', async () => {
  h = await launchWith({
    repos: ['alpha', 'Beta', 'gamma'],
    setup: (f) => {
      write(f.reposRoot, 'alpha', 'docs/decisions.md', `- ${ymd(1)} — one\n`)
      write(f.reposRoot, 'Beta', 'docs/decisions.md', `- ${ymd(8)} — eight\n`)
      write(f.reposRoot, 'gamma', 'docs/decisions.md', `- ${ymd(30)} — thirty\n`)
    }
  })
  await tab(h, 'Projects')
  await expect((await projDecs(h, 'alpha')).first()).toContainText('decisions.md, yesterday')
  await back(h)
  await expect((await projDecs(h, 'Beta')).first()).toContainText('decisions.md, last week')
  await back(h)
  await expect((await projDecs(h, 'gamma')).first()).toContainText(`decisions.md, ${ymd(30)}`)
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
  await expect(h.page.getByRole('heading', { level: 1 })).toHaveText('Nothing needs you')
})

test('AC4b missing repos root behaves like an empty one', async () => {
  h = await launchWith({ env: { AGENT_CONTROL_REPOS_ROOT: '/nonexistent/ac-e2e-root' } })
  await tab(h, 'Projects')
  await expect(h.page.getByText('Folder not found')).toHaveCount(1) // the grid (Projects sidebar lists roots only), spec §5
  await tab(h, 'Chats')
  await expect(h.page.getByRole('button', { name: /Start chat/ })).toBeDisabled()
})

test('AC15 side panel: Next text + last 3 decisions newest first; absent without docs', async () => {
  h = await launchWith({
    setup: (f) => {
      write(f.reposRoot, 'alpha', 'CLAUDE.md', '# P\n\n## Current run\n- **Step:** 1\n- **Next:** Ship it\n  continued line\n\n## Other\n')
      write(f.reposRoot, 'alpha', 'docs/decisions.md',
        '- 2026-01-01 — **D1.** one\n- 2026-01-02 — **D2.** two\n- 2026-01-03 — **D3.** three\n- 2026-01-04 — **D4.** four\n')
    }
  })
  await api.start(h, 'alpha', 'p1')
  await card(h, 'p1').getByRole('button', { name: /p1/ }).first().click()
  const side = h.page.getByRole('complementary', { name: 'Sessions' })
  await expect(side.getByRole('heading', { name: 'Where the project stands' })).toBeVisible()
  await expect(side.locator('.next')).toContainText('Next, from CLAUDE.md:')
  await expect(side.locator('.next')).toContainText('Ship it')
  await expect(side.locator('.next')).not.toContainText('continued line')
  await expect(side.locator('.dec')).toHaveText(['D4. four', 'D3. three', 'D2. two'])
  // neither present
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await api.start(h, 'Beta', 'p2')
  await card(h, 'p2').getByRole('button', { name: /p2/ }).first().click()
  await expect(h.page.getByRole('heading', { level: 1, name: 'p2' })).toBeVisible()
  await expect(h.page.getByText('Where the project stands')).toHaveCount(0)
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
