// Round four, builder C: All changes in one view (7), Dev server status (8) and the Set up tooltip (specs/round-four.md).
// The diff, mark-parsing and address rules themselves: tests/unit/git-diff.test.ts and tests/unit/run.test.ts.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { api, closeApp, expandPanel, launchWith, refocus, sessions, tab, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
let server: Server
let base = ''
test.beforeAll(async () => {
  server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<title>page${q.url}</title>`) })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(() => server.close())
test.afterEach(async () => { if (h) await closeApp(h) })

const openAlpha = async () => { await tab(h, 'Projects'); await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click() }
const all = () => h.page.getByRole('region', { name: 'All changes', exact: true })
/** Open All Changes, in the Changes header's Views and More Actions menu (its buttons show on hover). */
const openAll = async () => {
  await h.page.getByRole('heading', { name: /^Changes/ }).hover()
  await h.page.getByRole('button', { name: 'Views and More Actions...' }).click()
  await h.page.getByRole('menuitem', { name: 'Open All Changes' }).click()
}
const run = () => h.page.locator('.centre').getByRole('button', { name: 'Run alpha' })
const menu = () => h.page.getByRole('menu', { name: 'Run this repo' })
const term = () => h.page.getByRole('group', { name: 'Terminal in alpha' })
/** Run this repo sits on the Project tab's top row; running it shows the Terminal tab. */
const show = (name: 'Project' | 'Terminal') => h.page.getByRole('tablist', { name: 'Centre view' }).getByRole('tab', { name, exact: true }).click()

test('All changes: staged, unstaged and untracked files in one diff with headers, no hidden file; also in a copy; Set up shows its command', async () => {
  h = await launchWith({
    env: GIT_ENV,
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main')
      writeFileSync(join(a, 'a.txt'), 'one\n'); writeFileSync(join(a, 'b.txt'), 'bee\n'); writeFileSync(join(a, 'CLAUDE.md'), '# alpha\n\n## Commands\n- Install: `echo set-$((6*7))`\n')
      git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
    }
  })
  const a = join(h.reposRoot, 'alpha')
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  await openAlpha()
  await expandPanel(h, 'Source control')
  expect(await h.page.evaluate(() => window.agentControl.gitDiffAll('default', 'alpha'))).toEqual({ state: 'none' })

  writeFileSync(join(a, 'a.txt'), 'two\n'); git(a, 'add', 'a.txt')
  writeFileSync(join(a, 'b.txt'), 'wasp\n')
  writeFileSync(join(a, 'new.txt'), 'fresh\n')
  writeFileSync(join(a, '.env'), 'KEY=SECRET\n')
  await refocus(h)
  await openAll()
  await expect(all().locator('.dl.hunk').filter({ hasNotText: '@@' })).toHaveText(['a.txt', 'b.txt', 'new.txt'])
  await expect(all().locator('.dl.add .dt')).toHaveText(['two', 'wasp', 'fresh'])
  await expect(all().locator('.dl.del .dt')).toHaveText(['one', 'bee'])
  await expect(all()).not.toContainText('SECRET')
  await expect(all()).not.toContainText('.env')
  // it follows the working tree, and Esc closes it
  writeFileSync(join(a, 'new.txt'), 'fresher\n')
  await refocus(h)
  await expect(all().locator('.dl.add .dt')).toHaveText(['two', 'wasp', 'fresher'])
  await h.page.keyboard.press('Escape')
  await expect(all()).toHaveCount(0)

  // in a chat's own copy: the copy's changes, not the repo's
  await sessions(h).getByRole('checkbox', { name: 'Own copy' }).check()
  await sessions(h).getByRole('textbox', { name: 'Chat name' }).fill('own')
  await sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('own')
  const c = (await api.chats(h)).find((x) => x.title === 'own')!
  writeFileSync(join(a, c.copy!.dir, 'only.txt'), 'mine\n')
  await refocus(h)
  await expandPanel(h, 'Source control')
  await openAll()
  await expect(all().locator('.dl.hunk').filter({ hasNotText: '@@' })).toHaveText(['only.txt'])
  await expect(all().locator('.dl.add .dt')).toHaveText(['mine'])
  expect(await h.page.evaluate(() => window.agentControl.gitDiffAll('default', 'alpha', '00000000-0000-4000-8000-000000000000'))).toEqual({ state: 'invalid' })
  await all().getByRole('button', { name: /Close/ }).click()

  // Set up names the command it types
  await expect(h.page.getByRole('button', { name: 'Set up', exact: true })).toHaveAttribute('title', "Types into this copy's Terminal: echo set-$((6*7))")
})

test('Dev server status: a dot while the command runs; Stop, Restart and Open <address> in the menu; never an address on another host', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ac-home-'))) // never the user's zsh profile
  writeFileSync(join(home, '.zshrc'), "PS1='$ '\n")
  h = await launchWith({ env: { AGENT_CONTROL_TERMINAL_SHELL: '/bin/zsh', HOME: home, ZDOTDIR: '' } })
  const p = h.page
  const command = `echo up-$((6*7)) http://example.com:4321/ ${base}/ready && sleep 60`
  writeFileSync(join(h.reposRoot, 'alpha', 'CLAUDE.md'), `# alpha\n\n## Commands\n- Run dev: \`${command}\`\n`)
  await openAlpha()
  await expect(run()).toHaveAttribute('title', command)
  await expect(run()).toHaveAccessibleName('Run alpha')
  expect(await p.evaluate(() => window.agentControl.runState('default', 'alpha'))).toEqual({ running: false, url: null })

  // main refuses a command that isn't one plain line
  for (const bad of ['', 'a\nb', 'a\u0003', 'x'.repeat(501)]) {
    expect(await p.evaluate((c) => window.agentControl.runStart('default', 'alpha', c), bad)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
  }
  expect(await p.evaluate(() => window.agentControl.listTerminals('default', 'alpha'))).toEqual([]) // and opened no shell for it

  await run().click()
  await expect(p.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true')
  await expect(term().locator('.xterm-rows')).toContainText('up-42')
  await show('Project')
  await expect(run()).toHaveAccessibleName('Run alpha, running')
  await expect(run().locator('.rundot')).toHaveCount(1)
  await expect(run()).toHaveAttribute('title', command)
  await expect.poll(() => p.evaluate(() => window.agentControl.runState('default', 'alpha'))).toEqual({ running: true, url: `${base}/ready` })

  // while running a click opens the menu instead of typing the command again
  await run().click()
  await expect(menu().getByRole('menuitem')).toHaveText(['Stop', 'Restart', `Open ${base}/ready`])
  await expect(menu()).not.toContainText('example.com')
  await p.keyboard.press('Escape')
  await expect(menu()).toHaveCount(0)

  // Restart: Ctrl+C, then the same command again
  await run().click()
  await menu().getByRole('menuitem', { name: 'Restart' }).click()
  await show('Terminal')
  await expect(term().locator('.xterm-rows')).toHaveText(/up-42[\s\S]*up-42/)
  await show('Project')
  await expect(run()).toHaveAccessibleName('Run alpha, running')

  // Open <address> lands in the Browser tab
  await run().click()
  await menu().getByRole('menuitem', { name: `Open ${base}/ready` }).click()
  await expect(p.getByRole('tab', { name: 'Browser', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(p.locator('.blayer:not([data-parked])').getByRole('textbox', { name: 'Address' })).toHaveValue(`${base}/ready`, { timeout: 10000 })
  await show('Project')

  // Stop ends it: no dot, and the button runs the command again
  await run().click()
  await menu().getByRole('menuitem', { name: 'Stop' }).click()
  await expect(run()).toHaveAccessibleName('Run alpha')
  await expect(run().locator('.rundot')).toHaveCount(0)
  expect(await p.evaluate(() => window.agentControl.runState('default', 'alpha'))).toEqual({ running: false, url: null })

  // the state goes with the shell
  await run().click()
  await show('Project')
  await expect(run()).toHaveAccessibleName('Run alpha, running')
  const [shell] = await p.evaluate(() => window.agentControl.listTerminals('default', 'alpha'))
  await p.evaluate((id) => window.agentControl.killTerminal(id), shell.id)
  await expect(run()).toHaveAccessibleName('Run alpha')
})

test('a shell without shell integration never shows the dot', async () => {
  h = await launchWith() // /bin/sh: no command marks
  writeFileSync(join(h.reposRoot, 'alpha', 'CLAUDE.md'), '# alpha\n\n## Commands\n- Run dev: `echo up-$((6*7)) http://localhost:4321/ && sleep 5`\n')
  await openAlpha()
  await run().click()
  await expect(term().locator('.xterm-rows')).toContainText('up-42')
  await show('Project')
  await expect(run()).toHaveAccessibleName('Run alpha')
  await expect(run().locator('.rundot')).toHaveCount(0)
  expect(await h.page.evaluate(() => window.agentControl.runState('default', 'alpha'))).toEqual({ running: false, url: null })
})

test('Dev server status: the dot goes when the command ends by itself, and stays off for another command typed into that shell', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ac-home-'))) // never the user's zsh profile
  writeFileSync(join(home, '.zshrc'), "PS1='$ '\n")
  h = await launchWith({ env: { AGENT_CONTROL_TERMINAL_SHELL: '/bin/zsh', HOME: home, ZDOTDIR: '' } })
  writeFileSync(join(h.reposRoot, 'alpha', 'CLAUDE.md'), '# alpha\n\n## Commands\n- Run dev: `echo up-$((6*7)) && sleep 2`\n')
  const state = () => h.page.evaluate(() => window.agentControl.runState('default', 'alpha'))
  await openAlpha()
  await run().click()
  await expect.poll(async () => (await state()).running).toBe(true)
  await expect.poll(async () => (await state()).running).toBe(false) // ended by itself
  await term().click()
  await h.page.keyboard.type('echo mine-$((1+1)) && sleep 30\n')
  await expect(term().locator('.xterm-rows')).toContainText('mine-2')
  await h.page.waitForTimeout(500)
  expect((await state()).running).toBe(false) // not Run this repo's command: no dot, no Stop or Restart for it
})

test('a command is never typed into a shell that is busy: Run this repo takes a new shell', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ac-home-'))) // never the user's zsh profile
  writeFileSync(join(home, '.zshrc'), "PS1='$ '\n")
  h = await launchWith({ env: { AGENT_CONTROL_TERMINAL_SHELL: '/bin/zsh', HOME: home, ZDOTDIR: '' } })
  writeFileSync(join(h.reposRoot, 'alpha', 'CLAUDE.md'), '# alpha\n\n## Commands\n- Run dev: `echo up-$((6*7))`\n')
  const shells = () => h.page.evaluate(() => window.agentControl.listTerminals('default', 'alpha'))
  const first = await h.page.evaluate(() => window.agentControl.openTerminal('default', 'alpha'))
  if (!first.ok) throw new Error('no shell')
  await h.page.evaluate((id) => window.agentControl.ptyWrite(id, 'cat\n'), first.value.id) // cat would swallow whatever is typed next
  await h.page.waitForTimeout(1000)
  const r = await h.page.evaluate(() => window.agentControl.runStart('default', 'alpha', 'echo up-$((6*7))'))
  expect(r.ok && r.value.id).not.toBe(first.value.id)
  expect(await shells()).toHaveLength(2)
  await expect.poll(async () => (await h.page.evaluate((id) => window.agentControl.ptyScrollback(id), first.value.id)).data).not.toContain('up-42')
})
