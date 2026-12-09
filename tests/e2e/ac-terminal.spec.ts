import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeApp, launchWith, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const tabs = () => h.page.getByRole('tablist', { name: 'Centre view' }).getByRole('tab')

test('centre tabs: Project, Chats only with a chat, Terminal is a shell in the project, Browser', async () => {
  h = await launchWith()
  const p = h.page
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expect(tabs()).toHaveText(['Project', 'Terminal', 'Browser'])

  // Terminal: a login shell cd'd into the repo, kept while switching tabs
  await p.getByRole('tab', { name: 'Terminal' }).click()
  const term = p.getByRole('group', { name: 'Terminal in alpha' })
  await expect(term).toBeVisible()
  await term.click()
  await p.keyboard.type('pwd\n')
  await expect(term.locator('.xterm-rows')).toContainText(join(h.reposRoot, 'alpha'))
  expect(Object.keys(await h.app.evaluate(() => (globalThis as any).__agentControlTest.shellPids()))).toHaveLength(1)
  await p.getByRole('tab', { name: 'Project' }).click()
  await p.getByRole('tab', { name: 'Terminal' }).click()
  await expect(term.locator('.xterm-rows')).toContainText(join(h.reposRoot, 'alpha'))
  expect(Object.keys(await h.app.evaluate(() => (globalThis as any).__agentControlTest.shellPids()))).toHaveLength(1)

  // exit -> message, New terminal starts another
  await term.click()
  await p.keyboard.type('exit\n')
  await expect(p.getByText('The shell exited.')).toBeVisible()
  await p.getByRole('button', { name: 'New terminal' }).click()
  await expect(p.getByRole('group', { name: 'Terminal in alpha' })).toBeVisible()

  // a chat adds the Chats tab and shows it; Project still shows the readme view
  const sessions = p.getByRole('complementary', { name: 'Sessions' })
  await sessions.getByRole('textbox', { name: 'Chat name' }).fill('c1')
  await sessions.getByRole('button', { name: 'New chat in alpha' }).click()
  await expect(tabs()).toHaveText(['Project', 'Chats', 'Terminal', 'Browser'])
  await expect(p.getByRole('tab', { name: 'Chats' })).toHaveAttribute('aria-selected', 'true')
  await expect(p.locator('#chat-h1')).toHaveText('c1')
  await p.getByRole('tab', { name: 'Project' }).click()
  await expect(p.locator('#project-h1')).toBeVisible()
  await p.getByRole('tab', { name: 'Chats' }).click()
  await expect(p.locator('#chat-h1')).toBeVisible()
  // ending it removes the tab
  await p.getByRole('button', { name: 'End chat' }).click()
  await expect(tabs()).toHaveText(['Project', 'Terminal', 'Browser'])
})

test('Run this repo types the brief\'s Run dev command into the project Terminal and shows it', async () => {
  h = await launchWith()
  const p = h.page
  writeFileSync(join(h.reposRoot, 'alpha', 'CLAUDE.md'), '# alpha\n\n## Commands\n- Run dev: `echo ran-$((6*7))`\n')
  const sessions = p.getByRole('complementary', { name: 'Sessions' })

  // a repo with nothing to run: disabled, with a hint
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open gamma', exact: true }).click()
  await expect(sessions.getByRole('button', { name: 'Run gamma' })).toBeDisabled()
  await expect(sessions.getByText("Couldn't tell how to run this repo.")).toBeVisible()

  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expect(sessions.getByText('echo ran-$((6*7))')).toBeVisible()
  await sessions.getByRole('button', { name: 'Run alpha' }).click()
  await expect(p.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true')
  await expect(p.getByRole('group', { name: 'Terminal in alpha' }).locator('.xterm-rows')).toContainText('ran-42')
})
