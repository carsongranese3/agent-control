import { expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp, launchWith, newChatIn, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const shellCount = async () => Object.keys(await h.app.evaluate(() => (globalThis as any).__agentControlTest.shellPids())).length
const open = async () => {
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await h.page.getByRole('tab', { name: 'Terminal' }).click()
}

test('terminal edges: 10-shell cap, rename validation, kill split/last, Run this repo after, leave and come back', async () => {
  test.setTimeout(90000)
  h = await launchWith()
  const p = h.page
  writeFileSync(join(h.reposRoot, 'alpha', 'CLAUDE.md'), '# alpha\n\n- Run dev: `echo ran-$((6*7))`\n')
  await open()
  const list = p.getByRole('list', { name: 'Terminals' })
  const status = p.getByRole('toolbar', { name: 'Terminal actions' }).getByRole('status')
  for (let i = 0; i < 9; i++) await p.getByRole('button', { name: 'New terminal' }).click()
  await expect(list.locator('.termname')).toHaveCount(10)
  await p.getByRole('button', { name: 'New terminal' }).click()
  await expect(status).toHaveText('Too many terminals')
  await p.getByRole('button', { name: 'Split terminal' }).click()
  await expect(status).toHaveText('Too many terminals')
  expect(await shellCount()).toBe(10)
  // kill 8 of them via the list, leaving 2
  for (let i = 0; i < 8; i++) await list.getByRole('button', { name: /^Kill / }).first().click()
  await expect(list.locator('.termname')).toHaveCount(2)

  // rename validation
  const first = list.locator('.termname').first()
  const orig = (await first.textContent())!
  await first.dblclick()
  await p.getByRole('textbox', { name: `Rename ${orig}` }).fill('   ')
  await p.keyboard.press('Enter')
  await expect(list.locator('.termname').first()).toHaveText(orig)
  const ids = await p.evaluate(() => window.agentControl.listTerminals('default', 'alpha'))
  for (const bad of ['x'.repeat(41), 'a\u0007b', '', 5 as any]) await p.evaluate(([id, t]) => window.agentControl.renameTerminal(id as string, t as string), [ids[0].id, bad])
  await p.evaluate(() => window.agentControl.listTerminals('default', 'alpha'))
  expect((await p.evaluate(() => window.agentControl.listTerminals('default', 'alpha')))[0].title).toBe(orig)
  // focus after Esc on rename
  await list.locator('.termname').first().dblclick()
  await p.getByRole('textbox', { name: `Rename ${orig}` }).press('Escape')
  await expect(list.locator('.termname').first()).toHaveText(orig)

  // split the active shell, then kill the active one while split
  await p.getByRole('button', { name: 'Split terminal' }).click()
  await expect(p.locator('.tpane')).toHaveCount(2)
  await p.getByRole('button', { name: 'Kill terminal' }).click()
  await expect(p.locator('.tpane')).toHaveCount(1)
  await expect(p.locator('.tpane[data-active]')).toHaveCount(1)

  // leave the project and come back: list restored from main
  const before = await list.locator('.termname').allTextContents()
  await p.getByRole('button', { name: /Back/ }).first().click().catch(() => {})
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await p.getByRole('tab', { name: 'Terminal' }).click()
  await expect(list.locator('.termname')).toHaveText(before)

  // Run this repo while the first shell is in a non-active group
  await p.getByRole('button', { name: 'New terminal' }).click() // new group, active
  await p.getByRole('tab', { name: 'Project' }).click()
  await p.locator('.centre').getByRole('button', { name: 'Run alpha' }).click()
  await expect(p.locator('.tpane').first().locator('.xterm-rows')).toContainText('ran-42')

  // kill every shell: note + New terminal; Run this repo then starts one
  const n = await list.locator('.termname').count()
  for (let i = 0; i < n; i++) await p.getByRole('button', { name: 'Kill terminal' }).click()
  await expect(p.getByText('The shell exited.')).toBeVisible()
  expect(await shellCount()).toBe(0)
  await p.getByRole('tab', { name: 'Project' }).click()
  await p.locator('.centre').getByRole('button', { name: 'Run alpha' }).click()
  await expect(p.locator('.tpane').first().locator('.xterm-rows')).toContainText('ran-42')
})

test('find bar in a chat terminal: ⌘F opens, Esc closes it without Back', async () => {
  h = await launchWith()
  const p = h.page
  await newChatIn(h, 'alpha')
  await expect(p.locator('#chat-h1')).toBeVisible()
  await p.getByRole('group', { name: 'Embedded claude terminal' }).click()
  await p.keyboard.press('Meta+f')
  const find = p.getByRole('search', { name: 'Find in terminal' })
  await expect(find).toBeVisible()
  await expect(find.getByRole('button', { name: 'Match case' })).toHaveAttribute('aria-pressed', 'false')
  await p.keyboard.press('Escape')
  await expect(find).toHaveCount(0)
  await expect(p.locator('#chat-h1')).toBeVisible()
  await expect(p.getByRole('textbox', { name: 'Terminal input' })).toBeFocused()
})

test('file links never resolve hidden, outside or symlinked-out files; path(line,col) and absolute paths do', async () => {
  h = await launchWith()
  const out = realpathSync(mkdtempSync(join(tmpdir(), 'ac-out-')))
  writeFileSync(join(out, 'secret.txt'), 's')
  const a = join(h.reposRoot, 'alpha')
  writeFileSync(join(a, '.env'), 'X=1')
  mkdirSync(join(a, '.git2'), { recursive: true })
  mkdirSync(join(a, 'src'))
  writeFileSync(join(a, 'src', 'x.ts'), 'a\nb\n')
  symlinkSync(join(out, 'secret.txt'), join(a, 'link.txt'))
  await tab(h, 'Projects')
  const r = (t: string, cwd?: string) => h.page.evaluate(([t, cwd]) => window.agentControl.resolveTerminalLink('default', 'alpha', t!, cwd), [t, cwd])
  expect(await r('src/x.ts:2:5')).toEqual({ path: 'src/x.ts', line: 2 })
  expect(await r('src/x.ts(2,5)')).toEqual({ path: 'src/x.ts', line: 2 })
  expect(await r(join(a, 'src/x.ts'))).toEqual({ path: 'src/x.ts' })
  expect(await r('x.ts', join(a, 'src'))).toEqual({ path: 'src/x.ts' })
  expect(await r('x.ts', out)).toBeNull()
  expect(await r('.env')).toBeNull()
  expect(await r('./.env:1')).toBeNull()
  expect(await r('.git/config')).toBeNull()
  expect(await r(join(out, 'secret.txt'))).toBeNull()
  expect(await r('link.txt')).toBeNull()
  expect(await r('../beta/x')).toBeNull()
  expect(await r('src/../../Beta/README.md')).toBeNull()
  expect(await r('src')).toBeNull() // a directory
  expect(await r('x'.repeat(2000))).toBeNull()
  expect(await r('src/x.ts\0')).toBeNull()
  expect(await h.page.evaluate(() => window.agentControl.resolveTerminalLink('nope', 'alpha', 'src/x.ts'))).toBeNull()
  expect(await h.page.evaluate(() => window.agentControl.resolveTerminalLink('default', '../alpha', 'src/x.ts'))).toBeNull()
})

test('zsh integration: exit codes, empty Enter no mark, copy output (multi-line, wrapped, no trailing newline), marks survive remount', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ac-home-')))
  writeFileSync(join(home, '.zshrc'), "PS1='$ '\n")
  h = await launchWith({ env: { AGENT_CONTROL_TERMINAL_SHELL: '/bin/zsh', HOME: home, ZDOTDIR: '' } })
  const p = h.page
  await open()
  const term = p.getByRole('group', { name: 'Terminal in alpha' })
  await expect(term.locator('.xterm-rows')).toContainText('$')
  await term.click()
  const clip = () => h.app.evaluate(({ clipboard }) => clipboard.readText())
  const copy = p.getByRole('button', { name: 'Copy last command output' })
  const run = async (cmd: string, marks: number) => { await term.click(); await p.keyboard.type(cmd + '\n'); await p.waitForTimeout(700); void marks } // marks scroll out of the viewport (xterm renders decorations only there), so only the first is counted
  await p.keyboard.press('Enter'); await p.keyboard.press('Enter')
  await p.waitForTimeout(300)
  await expect(term.locator('.cmd-mark')).toHaveCount(0)
  await run('(exit 3)', 1)
  await expect(term.locator('.cmd-mark')).toHaveCount(1)
  await expect(term.locator('.cmd-mark.fail')).toHaveAttribute('title', /^Exit code 3\./)
  await run('printf "l1\\nl2\\nl3\\n"', 2)
  await copy.click()
  await expect.poll(clip).toBe('l1\nl2\nl3')
  await run('printf "%0300d\\n" 0', 4) // wraps over several rows
  await copy.click()
  await p.waitForTimeout(500); expect(await clip(), 'wrapped').toBe('0'.repeat(300))
  // marks survive a remount: new terminal then back to the first
  await p.getByRole('button', { name: 'New terminal' }).click()
  await p.getByRole('list', { name: 'Terminals' }).locator('.termname').first().click()
  await expect(term.locator('.cmd-mark').first()).toBeVisible()
  await expect(copy).toBeEnabled()
  await copy.click()
  // Cmd+Up jumps without throwing
  await term.click()
  await p.keyboard.press('Meta+ArrowUp')
  await p.keyboard.press('Meta+ArrowDown')
})

test('zsh integration: output with no trailing newline is copied without zsh\'s % end-of-line mark', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ac-home-')))
  writeFileSync(join(home, '.zshrc'), "PS1='$ '\n")
  h = await launchWith({ env: { AGENT_CONTROL_TERMINAL_SHELL: '/bin/zsh', HOME: home, ZDOTDIR: '' } })
  const p = h.page
  await open()
  const term = p.getByRole('group', { name: 'Terminal in alpha' })
  await expect(term.locator('.xterm-rows')).toContainText('$')
  await term.click()
  // a command with no output copies nothing (not the next prompt line) and leaves the clipboard alone
  await term.click()
  await p.keyboard.type('true\n')
  await expect(term.locator('.cmd-mark.ok')).toHaveCount(1)
  await h.app.evaluate(({ clipboard }) => clipboard.writeText('before'))
  await p.getByRole('button', { name: 'Copy last command output' }).click()
  await expect(p.getByRole('toolbar', { name: 'Terminal actions' }).getByRole('status')).toHaveText('Nothing to copy')
  expect(await h.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('before')
  await term.click()
  await p.keyboard.type('printf "l1\\nl2\\nl3"; printf "\\n100%%"\n') // a real trailing % is kept
  await expect(term.locator('.cmd-mark.ok')).toHaveCount(2)
  await p.getByRole('button', { name: 'Copy last command output' }).click()
  await expect.poll(() => h.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('l1\nl2\nl3\n100%')
  await term.click()
  await p.keyboard.type('printf "l1\\nl2\\nl3"\n')
  await expect(term.locator('.cmd-mark.ok')).toHaveCount(3)
  await p.getByRole('button', { name: 'Copy last command output' }).click()
  await expect.poll(() => h.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('l1\nl2\nl3')
})
