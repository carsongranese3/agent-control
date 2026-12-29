import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { api, closeApp, expandPanel, launchWith, refocus, sessions, sleep, stubLog, tab, type Harness } from './helpers'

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
  await expect(h.page.locator('.pill', { hasText: 'claude-home' })).toBeVisible() // the real folder, not a fixed ~/.claude
  await expect(h.page.locator('.md')).toContainText('My global instructions for every project.')
  await expandPanel(h, 'Files')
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

test('no Open Claude when ~/.claude is missing; the item offers to choose a folder instead', async () => {
  h = await launchWith()
  await tab(h, 'Projects')
  await expect(sidebar().getByRole('button', { name: 'Add root' })).toBeVisible()
  await expect(rail().getByRole('button', { name: 'Open Claude' })).toHaveCount(0)
  await expect(rail().getByRole('button', { name: 'Choose Claude folder' })).toBeVisible()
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
  await expect(h.page.locator('#project-h1')).toBeFocused()
  await expect(h.page.locator('#project-h1')).toHaveText('Claude')
  await h.page.keyboard.press('Escape')
  await expect(h.page.locator('#board-h1')).toBeVisible()
  // End chat from the chat view
  await row.click()
  await sessions(h).getByRole('button', { name: 'Open cc' }).click()
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await expect.poll(async () => (await api.chats(h)).length).toBe(0)
  // no other chat left: End chat lands on the board
  await expect(h.page.locator('#board-h1')).toBeVisible()
  // ~/.claude removed while open: rail item disappears on refocus, new chat refused
  rmSync(dir, { recursive: true })
  expect(await h.page.evaluate(() => window.agentControl.startChat('claude', 'Claude', ''))).toMatchObject({ ok: false, error: { code: 'REPO_GONE' } })
  await refocus(h)
  await expect(row).toHaveCount(0)
})

test('Skills, Agents and Plugins open their ~/.claude folder; other names refused; New chat runs there', async () => {
  h = await launchWith({
    setup: (f) => {
      const c = join(f.tmp, 'claude-home')
      mkdirSync(join(c, 'skills', 'feature'), { recursive: true })
      writeFileSync(join(c, 'skills', 'feature', 'SKILL.md'), '---\nname: feature\ndescription: Add a feature through the team.\n---\n# feature skill')
      mkdirSync(join(c, 'agents'))
      writeFileSync(join(c, 'agents', 'qa.md'), '---\nname: qa\ndescription: Verifies the build.\n---\n# qa')
      mkdirSync(join(c, 'plugins', 'cache', 'x', '1.0', '.claude-plugin'), { recursive: true })
      writeFileSync(join(c, 'plugins', 'cache', 'x', '1.0', '.claude-plugin', 'plugin.json'), '{"name":"x","description":"An example plugin."}')
      writeFileSync(join(c, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'x@m': [{ scope: 'user', installPath: join(c, 'plugins', 'cache', 'x', '1.0') }] } }))
    }
  })
  for (const [name, card, desc, file] of [['Skills', 'feature', 'Add a feature', 'feature'], ['Agents', 'qa', 'Verifies the build', 'qa.md'], ['Plugins', 'x', 'An example plugin', 'installed_plugins.json']]) {
    const id = name.toLowerCase()
    await rail().getByRole('button', { name: `Open ${name}` }).click()
    await expect(h.page.locator('#board-h1')).toHaveText(name)
    await expect(h.page.getByText(`1 ${id.slice(0, -1)} in`)).toBeVisible()
    await expect(h.page.getByRole('complementary', { name: 'Projects' })).toBeHidden()
    await expect(rail().getByRole('button', { name: `Open ${name}` })).toHaveAttribute('aria-current', 'page')
    // Claude opened from this tab is the only one highlighted
    await rail().getByRole('button', { name: 'Open Claude' }).click()
    await expect(rail().getByRole('button', { name: 'Open Claude' })).toHaveAttribute('aria-current', 'page')
    await expect(rail().getByRole('button', { name: `Open ${name}` })).not.toHaveAttribute('aria-current', 'page')
    await rail().getByRole('button', { name: `Open ${name}` }).click()
    await expect(h.page.getByRole('button', { name: `Open ${card}` }).locator('.desc')).toContainText(desc)
    // a card opens the project view with its file previewed; Back returns to the cards
    await h.page.getByRole('button', { name: `Open ${card}` }).click()
    await expect(h.page.locator('#project-h1')).toHaveText(name)
    await expect(h.page.locator('[data-preview]')).toBeVisible()
    await expect(rail().getByRole('button', { name: `Open ${name}` })).toHaveAttribute('aria-current', 'page')
    await h.page.keyboard.press('Escape') // closes the preview; the next Esc would go Back
    await h.page.getByRole('button', { name: `All ${id}` }).click()
    await expect(h.page.locator('#board-h1')).toHaveText(name)
    await h.page.getByRole('button', { name: 'All files' }).click()
    await expect(h.page.locator('#project-h1')).toHaveText(name)
    await expect(h.page.locator('[data-preview]')).toHaveCount(0)
    await expect(h.page.locator('.pill', { hasText: `claude-home/${id}` })).toBeVisible()
    await expandPanel(h, 'Files')
    await expect(h.page.getByRole('tree', { name: `Files in ${name}` }).getByText(file)).toBeVisible()
    await expect(rail().getByRole('button', { name: `Open ${name}` })).toHaveAttribute('aria-current', 'page')
    await expect(rail().getByRole('button', { name: 'Chats' })).not.toHaveAttribute('aria-current', 'page')
    expect(await h.page.evaluate((r) => window.agentControl.listDir(r, 'Claude', ''), id)).toEqual({ state: 'invalid' })
    expect(await h.page.evaluate(([r, n]) => window.agentControl.readFile(r, n, '../CLAUDE.md'), [id, name])).toEqual({ state: 'invalid' })
  }
  await sessions(h).getByRole('button', { name: 'New chat in Plugins' }).click()
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].cwd).toBe(join(h.tmp, 'claude-home', 'plugins'))
  expect((await api.chats(h))[0]).toMatchObject({ root: 'plugins', repo: 'Plugins' })
})

test('choose each entry folder: click when missing, right-click menu, Use default, forbidden folder, persisted', async () => {
  let mine = '', claude2 = ''
  h = await launchWith({
    setup: (f) => { // no claude-home: every entry starts missing
      mine = join(f.tmp, 'my-skills'); mkdirSync(mine); writeFileSync(join(mine, 'mine.md'), 'x')
      claude2 = join(f.tmp, 'claude-2'); mkdirSync(join(claude2, 'agents'), { recursive: true }); mkdirSync(join(claude2, 'skills'))
    }
  })
  const pick = (p: string | null) => h.app.evaluate((_, v) => { (globalThis as any).__agentControlTest.folderDialog.answer = v }, p)
  const saved = () => JSON.parse(readFileSync(join(h.userData, 'roots.json'), 'utf8')).entries
  const menu = h.page.getByRole('menu', { name: 'Skills folder' })

  // a missing entry: clicking it picks the folder
  await pick(mine)
  await rail().getByRole('button', { name: 'Choose Skills folder' }).click()
  await rail().getByRole('button', { name: 'Open Skills' }).click()
  await expect(h.page.getByText('No skills found in')).toBeVisible()
  await h.page.getByRole('button', { name: 'All files' }).click()
  await expandPanel(h, 'Files')
  await expect(h.page.getByRole('tree', { name: 'Files in Skills' }).getByText('mine.md')).toBeVisible()
  await expect(h.page.locator('.pill', { hasText: 'my-skills' })).toBeVisible()
  expect(saved().skills).toBe(mine)

  // Claude's folder: Agents now defaults to <it>/agents; a chosen Skills folder doesn't follow it
  await pick(claude2)
  await rail().getByRole('button', { name: 'Choose Claude folder' }).click()
  await expect(rail().getByRole('button', { name: 'Open Agents' })).toBeVisible()
  await rail().getByRole('button', { name: 'Open Skills' }).click()
  await h.page.getByRole('button', { name: 'All files' }).click()
  await expect(h.page.locator('.pill', { hasText: 'my-skills' })).toBeVisible()

  // right-click while viewing it → Use default: the view closes, Skills is now <claude-2>/skills
  await rail().getByRole('button', { name: 'Open Skills' }).click({ button: 'right' })
  await expect(menu.getByText('my-skills')).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Use default' }).click()
  await expect(h.page.locator('#board-h1')).toBeVisible()
  expect(saved().skills).toBeUndefined()
  await rail().getByRole('button', { name: 'Open Skills' }).click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Use default' })).toBeDisabled()
  await h.page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // the home folder is refused; cancel changes nothing; unknown entry rejected
  await pick(homedir())
  await rail().getByRole('button', { name: 'Choose Plugins folder' }).click()
  await expect(h.page.getByRole('alert')).toContainText("Can't use / or your home folder")
  await pick(null)
  await rail().getByRole('button', { name: 'Choose Plugins folder' }).click()
  expect(saved().plugins).toBeUndefined()
  expect(await h.page.evaluate(() => window.agentControl.setEntryFolder('github'))).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
})

test('Skills page: bad ids give [], an outside-linked skill is a card that does not preview, a folder change refreshes the grid', async () => {
  let other = ''
  h = await launchWith({
    setup: (f) => {
      const s = join(f.tmp, 'claude-home', 'skills')
      mkdirSync(join(s, 'ok'), { recursive: true }); writeFileSync(join(s, 'ok', 'SKILL.md'), '---\ndescription: fine\n---\n')
      const out = join(f.tmp, 'elsewhere'); mkdirSync(out); writeFileSync(join(out, 'SKILL.md'), 'secret')
      symlinkSync(out, join(s, 'linked'))
      other = join(f.tmp, 'other-skills'); mkdirSync(join(other, 'zed'), { recursive: true }); writeFileSync(join(other, 'zed', 'SKILL.md'), 'z')
    }
  })
  for (const bad of ['claude', 123, '../x', null, {}, 'agents/..']) {
    expect(await h.page.evaluate((b) => (window.agentControl as any).listEntryItems(b), bad)).toEqual([])
  }
  await rail().getByRole('button', { name: 'Open Skills' }).click()
  await expect(h.page.getByText('2 skills in')).toBeVisible()
  await h.page.getByRole('button', { name: 'Open linked' }).click()
  await expect(h.page.locator('#project-h1')).toHaveText('Skills')
  await expect(h.page.locator('[data-preview]')).toHaveCount(0)
  await h.page.getByRole('button', { name: 'All skills' }).click()
  await h.app.evaluate((_, v) => { (globalThis as any).__agentControlTest.folderDialog.answer = v }, other)
  await rail().getByRole('button', { name: 'Open Skills' }).click({ button: 'right' })
  await h.page.getByRole('menuitem', { name: /Choose folder/ }).click()
  await expect(h.page.getByRole('button', { name: 'Open zed' })).toBeVisible()
  await expect(h.page.getByText('1 skill in')).toBeVisible()
})

test('Agents with team subfolders: teams page, team list with shared agents, Back and Esc return to the right page', async () => {
  h = await launchWith({
    setup: (f) => {
      const a = join(f.tmp, 'claude-home', 'agents')
      for (const [dir, n] of [['carson-team', 'qa'], ['carson-team', 'dev'], ['Shared', 'helper'], ['other', 'qa']]) {
        mkdirSync(join(a, dir), { recursive: true })
        writeFileSync(join(a, dir, `${n}.md`), `---\nname: ${n}\ndescription: The ${n} agent.\n---\n# ${n}`)
      }
      writeFileSync(join(a, 'loose.md'), '---\nname: loose\ndescription: Top level.\n---\n# loose')
    }
  })
  await h.page.setViewportSize({ width: 1280, height: 820 })
  const open = (n: string) => h.page.getByRole('button', { name: `Open ${n}` })
  await rail().getByRole('button', { name: 'Open Agents' }).click()
  await expect(open('carson-team')).toContainText('3 agents') // 2 own + 1 shared
  await expect(open('other')).toContainText('2 agents')
  await expect(open('Shared')).toContainText('1 agent')
  await expect(open('loose')).toBeVisible()
  await sleep(800) // let the view transition finish
  await h.page.screenshot({ path: 'test-results/screens/agents-teams.png' })
  await open('carson-team').click()
  await expect(h.page.locator('#board-h1')).toHaveText('carson-team')
  await expect(h.page.getByText('3 agents in')).toContainText('/carson-team')
  await expect(open('helper').locator('.pill', { hasText: 'shared' })).toBeVisible()
  await expect(open('qa').locator('.pill')).toHaveCount(0)
  await sleep(800)
  await h.page.screenshot({ path: 'test-results/screens/agents-team.png' })
  await open('helper').click() // an agent opens the project view; Back returns to the team, not the teams page
  await expect(h.page.locator('[data-preview]')).toBeVisible()
  await sleep(800)
  await h.page.screenshot({ path: 'test-results/screens/agents-preview-back.png' })
  await h.page.locator('[data-preview]').getByRole('button', { name: /^All agents/ }).click() // Back sits in the preview, no Close first
  await expect(h.page.locator('#board-h1')).toHaveText('carson-team')
  await h.page.keyboard.press('Escape') // Esc on the team page goes back to the teams page
  await expect(h.page.locator('#board-h1')).toHaveText('Agents')
  await open('Shared').click()
  await expect(open('helper').locator('.pill')).toHaveCount(0) // the shared team's own agents carry no pill
  await h.page.getByRole('button', { name: /^All agents/ }).click()
  await open('other').click()
  await rail().getByRole('button', { name: 'Open Agents' }).click() // the rail item resets to the teams page
  await expect(h.page.locator('#board-h1')).toHaveText('Agents')
  await expect(open('other')).toBeVisible()
})

test('HQ entry is a card page (All of HQ, one card per area, Run checkup) over ~/hq; a missing folder offers Choose HQ folder', async () => {
  h = await launchWith({
    setup: (f) => {
      const d = join(f.tmp, 'hq'), real = join(f.tmp, 'Saved for Later'), area = join(d, 'saved-for-later')
      mkdirSync(join(d, 'public-image'), { recursive: true })
      writeFileSync(join(d, 'CLAUDE.md'), '# HQ\n\nOne folder per area of my life.\n')
      mkdirSync(join(real, 'Gift Ideas'), { recursive: true })
      writeFileSync(join(real, 'Gift Ideas', 'mom.md'), 'a scarf')
      writeFileSync(join(real, 'loose.md'), 'loose')
      writeFileSync(join(real, 'CLAUDE.md'), 'the real one') // the area's own CLAUDE.md wins
      mkdirSync(join(f.tmp, 'elsewhere'))
      mkdirSync(join(area, '.claude'), { recursive: true })
      writeFileSync(join(area, '.claude', 'settings.json'), JSON.stringify({ permissions: { additionalDirectories: [real] } }))
      writeFileSync(join(area, 'CLAUDE.md'), '# Saved for Later\nPurpose: Notes I text myself.\nLast reviewed: never\n')
      symlinkSync(join(real, 'Gift Ideas'), join(area, 'Gift Ideas'))
      symlinkSync(join(f.tmp, 'elsewhere'), join(area, 'Elsewhere'))
    }
  })
  await rail().getByRole('button', { name: 'Open HQ' }).click()
  await expect(h.page.locator('#board-h1')).toHaveText('HQ')
  await expect(h.page.getByText('2 areas in')).toBeVisible()
  const card = h.page.getByRole('button', { name: 'Open saved-for-later' })
  await expect(card).toContainText('Notes I text myself.')
  await expect(card).not.toContainText(/reviewed|Due/) // review dates stay metadata for /checkup, not shown
  await card.click() // opens the area as its own project, its CLAUDE.md previewed
  await expect(h.page.locator('#project-h1')).toHaveText('saved-for-later')
  await expect(h.page.locator('[data-preview]')).toContainText('Notes I text myself.')
  await expandPanel(h, 'Files') // that area's files, with the loose files of its real folder, and no way up into HQ
  const shown = () => h.page.getByRole('treeitem').locator('.tname').allTextContents()
  await expect(h.page.getByRole('treeitem', { name: 'CLAUDE.md' })).toHaveAttribute('aria-selected', 'true')
  await expect.poll(shown).toEqual(['.claude', 'Elsewhere', 'Gift Ideas', 'CLAUDE.md', 'loose.md'])
  await expect(h.page.getByRole('button', { name: /^Back to/ })).toHaveCount(0)
  await h.page.getByRole('treeitem', { name: 'loose.md' }).click()
  await expect(h.page.locator('[data-preview]')).toContainText('loose')
  expect(await h.page.evaluate(() => window.agentControl.readFile('hq', 'HQ', 'saved-for-later/loose.md'))).toMatchObject({ state: 'text', text: 'loose' })
  expect(await h.page.evaluate(() => window.agentControl.readFile('hq', 'saved-for-later', 'CLAUDE.md'))).toMatchObject({ text: expect.stringContaining('Notes I text myself.') })
  expect(await h.page.evaluate(() => window.agentControl.readFile('hq', 'saved-for-later', 'Gift Ideas/loose.md'))).toEqual({ state: 'gone' })
  expect(await h.page.evaluate(() => window.agentControl.writeFile('hq', 'saved-for-later', 'loose.md', 'x'))).toMatchObject({ ok: false })
  await rail().getByRole('button', { name: 'Open HQ' }).click()
  await expect(h.page.locator('#board-h1')).toHaveText('HQ')
  await h.page.getByRole('button', { name: 'Run checkup' }).click()
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].cwd).toBe(join(h.tmp, 'hq'))
  expect(stubLog(h)[0].argv.at(-1)).toBe('/checkup')
  await expect(h.page.locator('#chat-h1')).toHaveText('Checkup')
  await rail().getByRole('button', { name: 'Open HQ' }).click()
  await h.page.getByRole('button', { name: 'Open all of HQ' }).click()
  await expect(h.page.locator('#project-h1')).toHaveText('HQ')
  await expect(h.page.locator('.md')).toContainText('One folder per area of my life.')
  await expandPanel(h, 'Files')
  await expect(h.page.getByRole('tree', { name: 'Files in HQ' }).getByText('public-image')).toBeVisible()
  expect(await h.page.evaluate(() => window.agentControl.listDir('hq', 'x', ''))).toEqual({ state: 'gone' })
  expect(await h.page.evaluate(() => window.agentControl.listDir('hq', '../elsewhere', ''))).toEqual({ state: 'invalid' })
  expect(await h.page.evaluate(() => window.agentControl.listDir('hq', 'saved-for-later', 'Elsewhere'))).toEqual({ state: 'outside' })
  // an area's links into the folders its settings.json grants are viewable; other links and saving are not
  const tree = h.page.getByRole('tree') // named after the folder it shows
  await tree.getByText('saved-for-later').click()
  await tree.getByText('Gift Ideas').click()
  await expect(tree.getByText('mom.md')).toBeVisible()
  expect(await h.page.evaluate(() => window.agentControl.readFile('hq', 'HQ', 'saved-for-later/Gift Ideas/mom.md'))).toMatchObject({ state: 'text', text: 'a scarf' })
  expect(await h.page.evaluate(() => window.agentControl.listDir('hq', 'HQ', 'saved-for-later/Elsewhere'))).toEqual({ state: 'outside' })
  expect(await h.page.evaluate(() => window.agentControl.writeFile('hq', 'HQ', 'saved-for-later/Gift Ideas/mom.md', 'x'))).toMatchObject({ ok: false })
  expect(await h.page.evaluate(() => window.agentControl.fileUrl('hq', 'HQ', 'saved-for-later/Gift Ideas/mom.md'))).toBeNull()
  await tree.getByText('mom.md').click() // pencil on a linked file: a clean view-only error
  await h.page.getByRole('button', { name: 'Edit file' }).click()
  const box = h.page.getByRole('textbox', { name: 'File contents' })
  await box.fill('changed')
  await box.press('Meta+s')
  await expect(h.page.getByRole('alert').filter({ hasText: "Can't save: linked folders are view-only." })).toBeVisible()
  await rail().getByRole('button', { name: 'Open HQ' }).click()
  await h.page.getByRole('dialog').getByRole('button', { name: 'Discard' }).click() // the edits that couldn't be saved
  await h.page.getByRole('button', { name: 'Open saved-for-later' }).click()
  await sessions(h).getByRole('button', { name: 'New chat in saved-for-later' }).click()
  await expect.poll(() => stubLog(h).length).toBe(2)
  expect(stubLog(h)[1].cwd).toBe(join(h.tmp, 'hq', 'saved-for-later')) // so claude loads the area's own CLAUDE.md and settings
  await closeApp(h)

  h = await launchWith()
  await expect(rail().getByRole('button', { name: 'Choose HQ folder' })).toBeVisible()
})

test('startChat prompt: validated; rejected prompts start nothing, a good one is the last argv', async () => {
  h = await launchWith({ setup: (f) => { mkdirSync(join(f.tmp, 'hq', 'school'), { recursive: true }) } })
  const bad = ['', '   ', '-p x', '  --dangerously-skip-permissions', 'a\rb', 'a\u0000b', 'a\u001bb', 'x'.repeat(4001), 42 as unknown as string]
  for (const p of bad) expect(await h.page.evaluate((x) => window.agentControl.startChat('hq', 'HQ', 'c', x), p)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
  await sleep(300)
  expect(stubLog(h).length).toBe(0)
  expect(await h.page.evaluate(() => window.agentControl.startChat('hq', 'HQ', 'c', 'x\n\t'.padEnd(4000, 'x')))).toMatchObject({ ok: true })
  await expect.poll(() => stubLog(h).length).toBe(1)
})

test('HQ page: an empty ~/hq still shows All of HQ; Esc in an area preview goes Back to the HQ page', async () => {
  h = await launchWith({ setup: (f) => { mkdirSync(join(f.tmp, 'hq'), { recursive: true }) } })
  await rail().getByRole('button', { name: 'Open HQ' }).click()
  await expect(h.page.getByRole('button', { name: 'Open all of HQ' })).toBeVisible()
  await expect(h.page.getByText('0 areas in')).toBeVisible()
  await closeApp(h)
  h = await launchWith({ setup: (f) => { const a = join(f.tmp, 'hq', 'school'); mkdirSync(a, { recursive: true }); writeFileSync(join(a, 'CLAUDE.md'), '# School\nPurpose: Classes.\nLast reviewed: 2000-01-01\n') } })
  await rail().getByRole('button', { name: 'Open HQ' }).click()
  await h.page.getByRole('button', { name: 'Open school' }).click()
  await expect(h.page.locator('#project-h1')).toHaveText('school')
  await expect(h.page.locator('[data-preview]')).toBeVisible()
  await h.page.keyboard.press('Escape') // closes the preview
  await expect(h.page.locator('[data-preview]')).toHaveCount(0)
  await h.page.keyboard.press('Escape') // Back
  await expect(h.page.locator('#board-h1')).toHaveText('HQ')
})

test('HQ chats are listed per area: All of HQ and each area show only their own', async () => {
  h = await launchWith({ setup: (f) => { for (const a of ['public-image', 'writing']) mkdirSync(join(f.tmp, 'hq', a), { recursive: true }) } })
  for (const [repo, name] of [['HQ', 'All chat'], ['public-image', 'Image chat'], ['writing', 'Draft chat']])
    expect(await h.page.evaluate(([r, n]) => window.agentControl.startChat('hq', r, n), [repo, name])).toMatchObject({ ok: true, value: { root: 'hq', repo } })
  await expect.poll(() => stubLog(h).map((l) => l.cwd).sort()).toEqual(['', 'public-image', 'writing'].map((a) => join(h.tmp, 'hq', a)))
  const listed = () => sessions(h).locator('.srow .stitle').allTextContents()
  await rail().getByRole('button', { name: 'Open HQ' }).click()
  await h.page.getByRole('button', { name: 'Open public-image' }).click() // no CLAUDE.md: still its own project
  await expect.poll(listed).toEqual(['Image chat'])
  await expect(h.page.getByRole('region', { name: 'Source control' })).toHaveCount(0)
  await rail().getByRole('button', { name: 'Open HQ' }).click()
  await h.page.getByRole('button', { name: 'Open all of HQ' }).click()
  await expect.poll(listed).toEqual(['All chat'])
  await expandPanel(h, 'Files')
  await h.page.getByRole('treeitem', { name: 'writing' }).click() // expands in place: still all of HQ
  await expect.poll(listed).toEqual(['All chat'])
})

test('HQ files: folders expand in place like any project, at any depth, with no Back button', async () => {
  h = await launchWith({ setup: (f) => {
    const school = join(f.tmp, 'hq', 'School', 'Math')
    mkdirSync(school, { recursive: true })
    writeFileSync(join(f.tmp, 'hq', 'top.md'), 'top')
    writeFileSync(join(f.tmp, 'hq', 'School', 'CLAUDE.md'), '# School')
    writeFileSync(join(school, 'notes.md'), 'math notes')
  } })
  const p = h.page
  await p.getByRole('button', { name: 'Open HQ' }).click()
  await p.getByRole('button', { name: 'Open all of HQ' }).click()
  await expandPanel(h, 'Files')
  const names = () => p.getByRole('treeitem').locator('.tname').allTextContents()
  const row = (name: string) => p.getByRole('treeitem', { name, exact: true })
  await expect.poll(names).toEqual(['School', 'top.md'])
  await row('School').click()
  await expect.poll(names).toEqual(['School', 'Math', 'CLAUDE.md', 'top.md'])
  await row('Math').click()
  await expect.poll(names).toEqual(['School', 'Math', 'notes.md', 'CLAUDE.md', 'top.md'])
  await expect(p.locator('#project-h1')).toHaveText('HQ')
  await expect(p.getByRole('button', { name: /^Back to/ })).toHaveCount(0)
  await row('notes.md').click()
  await expect(p.getByText('math notes')).toBeVisible()
})
