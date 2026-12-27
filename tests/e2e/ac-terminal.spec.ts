import { expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
  // ending it (no other chat) lands on the board; the project has no Chats tab any more
  await p.getByRole('button', { name: 'End chat' }).click()
  await expect(p.locator('#board-h1')).toBeFocused()
  await p.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expect(tabs()).toHaveText(['Project', 'Terminal', 'Browser'])
})

test('Run this repo types the brief\'s Run dev command into the project Terminal and shows it', async () => {
  h = await launchWith()
  const p = h.page
  writeFileSync(join(h.reposRoot, 'alpha', 'CLAUDE.md'), '# alpha\n\n## Commands\n- Run dev: `echo ran-$((6*7))`\n')
  // a repo with nothing to run: disabled, with a hint
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open gamma', exact: true }).click()
  const run = (r: string) => p.locator('.centre').getByRole('button', { name: `Run ${r}` }) // top row, where End chat sits in a chat
  await expect(run('gamma')).toBeDisabled()
  await expect(run('gamma')).toHaveAttribute('title', "Couldn't tell how to run this repo.")

  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expect(run('alpha')).toHaveAttribute('title', 'echo ran-$((6*7))')
  await run('alpha').click()
  await expect(p.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true')
  await expect(p.getByRole('group', { name: 'Terminal in alpha' }).locator('.xterm-rows')).toContainText('ran-42')
})

test('several terminals: New, Split side by side, rename, kill; ⌘F find; Esc in find stays put', async () => {
  h = await launchWith()
  const p = h.page
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await p.getByRole('tab', { name: 'Terminal' }).click()
  const panes = p.locator('.tpane')
  await expect(panes).toHaveCount(1)
  await expect(p.getByRole('list', { name: 'Terminals' })).toHaveCount(0) // one shell: no list

  // New terminal: its own group, so still one pane; the list appears
  await p.getByRole('button', { name: 'New terminal' }).click()
  const list = p.getByRole('list', { name: 'Terminals' })
  await expect(list.locator('.termname')).toHaveText(['sh', 'sh 2'])
  await expect(panes).toHaveCount(1)
  await expect(p.getByRole('group', { name: 'sh 2: Terminal in alpha' })).toBeVisible()
  // Split: joins sh 2's group, two panes side by side
  await p.getByRole('button', { name: 'Split terminal' }).click()
  await expect(list.locator('.termname')).toHaveText(['sh', 'sh 2', 'sh 3'])
  await expect(panes).toHaveCount(2)
  const [a, b] = [await panes.nth(0).boundingBox(), await panes.nth(1).boundingBox()]
  expect(b!.x).toBeGreaterThan(a!.x + a!.width - 1)
  expect(Object.keys(await h.app.evaluate(() => (globalThis as any).__agentControlTest.shellPids()))).toHaveLength(3)
  // selecting sh shows its group alone
  await list.getByRole('button', { name: 'sh', exact: true }).click()
  await expect(panes).toHaveCount(1)
  await expect(p.getByRole('textbox', { name: 'Terminal input' })).toBeFocused() // its remount focuses it; wait so it doesn't steal F2 below
  await expect(p.getByRole('group', { name: 'sh: Terminal in alpha' })).toBeVisible()

  // rename sh 3 with F2; Esc cancels a rename, Enter commits it
  await list.getByRole('button', { name: 'sh 3', exact: true }).focus()
  await p.keyboard.press('F2')
  await p.getByRole('textbox', { name: 'Rename sh 3' }).press('Escape')
  await expect(p.locator('#project-h1')).toBeHidden() // Esc did not go Back
  await list.getByRole('button', { name: 'sh 3', exact: true }).dblclick()
  await p.getByRole('textbox', { name: 'Rename sh 3' }).fill('server')
  await p.keyboard.press('Enter')
  await expect(list.locator('.termname')).toHaveText(['sh', 'sh 2', 'server'])
  await expect(list.getByRole('button', { name: 'server', exact: true })).toBeFocused() // focus returns to the row
  // kill it: the list and the shells shrink
  await list.getByRole('button', { name: 'Kill server' }).click()
  await expect(list.locator('.termname')).toHaveText(['sh', 'sh 2'])
  expect(Object.keys(await h.app.evaluate(() => (globalThis as any).__agentControlTest.shellPids()))).toHaveLength(2)

  // ⌘F find over the focused terminal
  const term = p.getByRole('group', { name: 'Terminal in alpha' }).first()
  await term.click()
  await p.keyboard.type('echo needle-$((40+2))\n')
  await expect(term.locator('.xterm-rows')).toContainText('needle-42')
  await p.keyboard.press('Meta+f')
  const find = p.getByRole('search', { name: 'Find in terminal' })
  await expect(find.getByRole('textbox', { name: 'Find' })).toBeFocused()
  await p.keyboard.type('needle-42')
  await expect(find.getByRole('status')).toHaveText(/^1 of 1$/)
  await find.getByRole('button', { name: 'Use regular expression' }).click()
  await expect(find.getByRole('button', { name: 'Use regular expression' })).toHaveAttribute('aria-pressed', 'true')
  await find.getByRole('textbox', { name: 'Find' }).fill('needle-\\d+')
  await expect(find.getByRole('status')).toHaveText(/^1 of 1$/)
  await find.getByRole('textbox', { name: 'Find' }).fill('nope(')
  await expect(find.getByRole('status')).toHaveText('No results') // a bad regex is no results, not an error
  await p.keyboard.press('Escape')
  await expect(find).toHaveCount(0)
  await expect(p.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true') // Esc closed find only
  // the Find button opens it too
  await p.getByRole('button', { name: 'Find', exact: true }).click()
  await expect(find).toBeVisible()
  await find.getByRole('button', { name: 'Close find' }).click()
  await expect(find).toHaveCount(0)
})

test('zsh shell integration: ✓/✗ marks, Copy last command output; a printed path:line opens in the preview at that line', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ac-home-'))) // never the user's zsh profile
  writeFileSync(join(home, '.zshrc'), "PS1='$ '\n")
  h = await launchWith({
    env: { AGENT_CONTROL_TERMINAL_SHELL: '/bin/zsh', HOME: home, ZDOTDIR: '' },
    setup: (f) => { mkdirSync(join(f.reposRoot, 'alpha', 'notes')); writeFileSync(join(f.reposRoot, 'alpha', 'notes', 'todo.txt'), 'one\ntwo\nthree\n') }
  })
  const p = h.page
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await p.getByRole('tab', { name: 'Terminal' }).click()
  const term = p.getByRole('group', { name: 'Terminal in alpha' })
  await expect(term.locator('.xterm-rows')).toContainText('$')
  const copy = p.getByRole('button', { name: 'Copy last command output' })
  await expect(copy).toBeDisabled()
  await term.click()
  await p.keyboard.type('true\n')
  await expect(term.locator('.cmd-mark.ok')).toHaveCount(1)
  await p.keyboard.type('echo out-$((6*7)); false\n')
  await expect(term.locator('.cmd-mark.fail')).toHaveCount(1)
  await expect(term.locator('.cmd-mark.fail')).toHaveAttribute('title', /^Exit code 1\./)
  await expect(copy).toBeEnabled()
  await copy.click()
  await expect(p.getByRole('toolbar', { name: 'Terminal actions' }).getByRole('status')).toHaveText('Copied')
  expect(await h.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('out-42')

  // file link: hover the printed path, click it
  await term.click()
  await p.keyboard.type('echo notes/todo.txt:2\n')
  const row = term.locator('.xterm-rows > div').filter({ hasText: /^notes\/todo\.txt:2\s*$/ }).first()
  await expect(row).toBeVisible()
  const bb = (await row.boundingBox())!
  await expect.poll(async () => { // xterm finds links on hover (ours ask main first), then the click activates
    await p.mouse.move(bb.x + 15, bb.y + bb.height / 2)
    await p.mouse.move(bb.x + 25, bb.y + bb.height / 2)
    await p.waitForTimeout(200)
    await p.mouse.click(bb.x + 25, bb.y + bb.height / 2)
    return p.locator('[data-preview] .ppath').count()
  }).toBe(1)
  await expect(p.locator('[data-preview] .ppath')).toHaveText('notes/todo.txt')
  await expect(p.locator('[data-preview] .codeline')).toBeVisible()
  // a word that names no file is never a link
  expect(await p.evaluate(() => window.agentControl.resolveTerminalLink('default', 'alpha', 'nope/missing.ts:3'))).toBeNull()
})
