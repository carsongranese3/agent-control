// Own copies and Hand off (specs/top-ten.md 9 and 10). The git rules themselves: tests/unit/copies.test.ts.
import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { alive, api, closeApp, expandPanel, launchWith, refocus, ROOT, sessions, sleep, startUI, stubLog, tab, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const start = async (undoMs = 1500, more?: (repo: string) => void) => {
  h = await launchWith({
    env: { ...GIT_ENV, AGENT_CONTROL_UNDO_MS: String(undoMs) },
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main')
      writeFileSync(join(a, 'a.txt'), 'one\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
      more?.(a)
    }
  })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  return join(h.reposRoot, 'alpha')
}
const tick = () => sessions(h).getByRole('checkbox', { name: 'Own copy' })
/** From alpha's project view: a chat in its own copy, with a conversation and finished. */
async function inCopy(name: string) {
  await tick().check()
  await sessions(h).getByRole('textbox', { name: 'Chat name' }).fill(name)
  await sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText(name)
  await expect(tick()).not.toBeChecked()
  const c = (await api.chats(h)).find((x) => x.title === name)!
  await talk(c.id)
  return { ...c, dir: join(h.reposRoot, 'alpha', c.copy!.dir) }
}
const status = async (id: string) => { const c = (await api.chats(h)).find((x) => x.id === id); return c && `${c.status} ${c.needsReason ?? ''}` }
async function talk(id: string) {
  await expect.poll(async () => (await api.chats(h)).find((x) => x.id === id)?.noTyping).toBeFalsy()
  await api.write(h, id, ':work\n')
  await expect.poll(() => status(id)).toBe('working ')
  await api.write(h, id, ':stop\n')
  await expect.poll(() => status(id)).toBe('needs_you finished')
}
const openAlpha = () => h.page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'Open alpha', exact: true }).click()
const kept = () => h.page.getByRole('region', { name: /Kept copies/ })
const records = () => { try { return JSON.parse(readFileSync(join(h.userData, 'worktrees.json'), 'utf8')).copies as { id: string }[] } catch { return [] } }
const endChat = () => h.page.getByRole('button', { name: 'End chat' }).click()

test('two chats in copies don’t see each other; Changes, printed paths and Merge work in the copy; an empty one goes by itself', async () => {
  const repo = await start()
  await openAlpha()
  const one = await inCopy('one')
  const two = await inCopy('two')
  await expect.poll(() => stubLog(h).map((l) => l.cwd)).toEqual([one.dir, two.dir])
  writeFileSync(join(two.dir, 'a.txt'), 'two\n'); writeFileSync(join(two.dir, 'only-two.txt'), 'x\n')
  expect(readFileSync(join(one.dir, 'a.txt'), 'utf8')).toBe('one\n')
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n')
  expect(git(repo, 'status', '--porcelain', '-uall')).toBe('')

  await expect(h.page.locator('.copybar .pill')).toHaveText(two.copy!.branch)
  await expect(h.page.getByRole('button', { name: /^Discard/ })).toHaveCount(0) // not while its chat is open
  await h.page.getByRole('button', { name: 'Changes in two' }).click()
  const changes = h.page.getByRole('region', { name: 'Changes in this copy' })
  await expect(changes.locator('.dl.add').first()).toHaveText('1+two')
  await expect(changes).toContainText('only-two.txt')
  await h.page.keyboard.press('Escape')
  await expect(changes).toHaveCount(0)
  await expect(h.page.locator('#chat-term')).toBeFocused()

  // a path it prints is the copy's file
  await api.write(h, two.id, 'see ./a.txt:1\n')
  const at = h.page.locator('.xterm-rows > div', { hasText: 'echo: see ./a.txt:1' }).last()
  await expect(at).toBeVisible()
  const b = (await at.boundingBox())!
  await expect.poll(async () => { // xterm finds links on hover (ours ask main first), then the click activates
    await h.page.mouse.move(b.x + 100, b.y + 7); await h.page.mouse.move(b.x + 110, b.y + 7); await sleep(200)
    await h.page.mouse.click(b.x + 110, b.y + 7)
    return h.page.locator('pre.code').count()
  }).toBe(1)
  await expect(h.page.locator('pre.code')).toHaveText('two\n')
  await expect(h.page.locator('.ppath')).toHaveText(`${two.copy!.dir}/a.txt`)
  await h.page.keyboard.press('Escape')

  await expect(h.page.locator('pre.code')).toHaveCount(0)
  await sleep(700) // the header is back: Merge takes no click until it has been still for half a second
  await h.page.getByRole('button', { name: 'Merge two' }).click()
  const msg = h.page.getByRole('textbox', { name: 'Commit message' })
  await expect(msg).toHaveAttribute('placeholder', /2 uncommitted files/)
  await msg.fill('Make it two')
  await msg.press('Enter')
  await expect(h.page.locator('.copyacts').getByRole('status')).toHaveText('Merged')
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('two\n')
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('Make it two')
  expect(existsSync(two.dir)).toBe(true) // its chat is open

  // End chat: nothing is left in it, so it goes, but only once Undo is over
  await endChat()
  await sleep(500)
  expect(existsSync(two.dir)).toBe(true)
  await expect.poll(() => existsSync(two.dir), { timeout: 10_000 }).toBe(false)
  expect(existsSync(one.dir)).toBe(true)
  expect(records()).toHaveLength(1)
})

test('a copy with work is kept and listed; a conflict is said and changes nothing; Discard asks first', async () => {
  const repo = await start(300)
  await openAlpha()
  const c = await inCopy('work')
  writeFileSync(join(c.dir, 'a.txt'), 'copy\n'); git(c.dir, 'commit', '-qam', 'w'); writeFileSync(join(c.dir, '.env'), 'S'); writeFileSync(join(c.dir, 'n.txt'), 'n')
  writeFileSync(join(repo, 'a.txt'), 'main\n'); git(repo, 'commit', '-qam', 'm')
  await endChat()
  await openAlpha()
  await expect(kept()).toContainText('2 changed · 1 commit')
  await sleep(1500)
  expect(existsSync(c.dir)).toBe(true)
  await kept().getByRole('button', { name: 'Merge work' }).click()
  await expect(kept().getByRole('alert')).toContainText('.env')
  rmSync(join(c.dir, '.env')); rmSync(join(c.dir, 'n.txt'))
  await kept().getByRole('button', { name: 'Merge work' }).click()
  await expect(kept().getByRole('alert')).toContainText('conflicts')
  expect(git(repo, 'status', '--porcelain')).toBe('')
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('main\n')

  writeFileSync(join(c.dir, 'n.txt'), 'n')
  const discard = kept().getByRole('button', { name: 'Discard work' })
  await discard.click()
  await expect(h.page.getByRole('dialog')).toContainText('Discard 1 uncommitted file and 1 commit of “work”?')
  await h.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  expect(existsSync(join(c.dir, 'n.txt'))).toBe(true)
  await discard.click()
  await h.page.getByRole('dialog').getByRole('button', { name: 'Discard' }).click()
  await expect(kept()).toHaveCount(0)
  expect(existsSync(c.dir)).toBe(false)
  expect(git(repo, 'branch').trim()).toBe('* main')
})

test('Undo and Resume after a restart go back into the copy; one that is gone is said, never started in the main folder', async () => {
  const repo = await start(4000)
  await openAlpha()
  const c = await inCopy('again')
  await endChat()
  await h.page.locator('.undobar').getByRole('button', { name: 'Undo' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('again')
  expect(stubLog(h).at(-1)!.cwd).toBe(c.dir)
  await sleep(4500) // the first end's check finds it in use
  expect(existsSync(c.dir)).toBe(true)
  expect((await api.chats(h))[0].copy).toEqual(c.copy)

  await closeApp(h)
  const app = await electron.launch({
    args: [ROOT, `--user-data-dir=${h.userData}`],
    env: { ...process.env, ...GIT_ENV, NODE_ENV: 'test', AGENT_CONTROL_REPOS_ROOT: h.reposRoot, AGENT_CONTROL_HQ_DIR: join(h.tmp, 'hq'), AGENT_CONTROL_CLAUDE_DIR: join(h.tmp, 'claude-home'),
      AGENT_CONTROL_SHELL_ENV: 'inherit', AGENT_CONTROL_TERMINAL_SHELL: '/bin/sh', STUB_LOG: h.log, AGENT_CONTROL_GH: join(ROOT, 'tests/fixtures/gh-bin/gh'), GH_STUB_LOG: join(h.tmp, 'gh.log'),
      PATH: `${join(ROOT, 'tests/fixtures')}:${process.env.PATH}` }
  })
  h = { ...h, app, page: await app.firstWindow() }
  const resume = h.page.getByRole('button', { name: 'Resume again' })
  await expect(resume).toBeVisible()
  await sleep(500)
  expect(existsSync(c.dir)).toBe(true) // the launch check leaves it: its chat can be resumed
  const away = join(h.tmp, 'away'), n = stubLog(h).length
  renameSync(c.dir, away)
  await resume.click()
  await expect(h.page.getByRole('region', { name: /Pick back up/ }).getByRole('alert')).toContainText('copy')
  expect(stubLog(h)).toHaveLength(n)
  renameSync(away, c.dir)
  await resume.click()
  await expect(h.page.locator('#chat-h1')).toHaveText('again')
  expect(stubLog(h).at(-1)!.cwd).toBe(c.dir)
  expect(git(repo, 'status', '--porcelain', '-uall')).toBe('')
})

test('Own copy: from the board, off where it can’t work, and New chat without it starts in the repo', async () => {
  const repo = await start()
  await h.page.getByRole('checkbox', { name: 'Own copy' }).check()
  await startUI(h, 'alpha', 'boarded')
  await expect(h.page.locator('.copybar .pill')).toHaveText(/^chat\/boarded-/)
  await plainChat('plain')
  await expect.poll(() => stubLog(h).map((l) => l.cwd === repo)).toEqual([false, true])
  await expect(h.page.locator('.copybar')).toHaveCount(0)
  // Beta's .git is an empty folder
  const r = await h.page.evaluate(async () => [await window.agentControl.startChat('default', 'Beta', 'x', undefined, undefined, true), await window.agentControl.startChat('claude', 'Claude', 'x', undefined, undefined, true)])
  expect(r.map((x) => x.ok)).toEqual([false, false])
  await tab(h, 'Chats')
  await h.page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'Open Beta', exact: true }).click()
  await expect(tick()).toBeDisabled()
  expect(stubLog(h)).toHaveLength(2)
})
async function plainChat(name: string) {
  await sessions(h).getByRole('textbox', { name: 'Chat name' }).fill(name)
  await sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText(name)
}

// ---- Hand off
const btn = () => h.page.getByRole('button', { name: /^(Hand off|Handing off…)$/ })
async function tool(id: string, a: object) {
  const from = (await api.scrollback(h, id)).end
  await api.write(h, id, `:mcp hand_off ${JSON.stringify(a)}\n`)
  let out = ''
  await expect.poll(async () => { const s = await api.scrollback(h, id); out = s.data.slice(s.data.length - (s.end - from)); return out }).toContain('MCP_RESULT')
  return out
}

test('hand off in a copy: refused unless pressed; the fresh chat starts from the summary in the same copy and takes the screen; the copy stays', async () => {
  await start(1500)
  await openAlpha()
  const old = await inCopy('old')
  expect(await tool(old.id, { title: 'T', summary: 'S' })).toContain("hasn't pressed Hand off")
  expect(await api.chats(h)).toHaveLength(1)
  await btn().click()
  await expect(btn()).toHaveText('Handing off…')
  await expect(btn()).toBeDisabled()
  await expect.poll(async () => (await api.scrollback(h, old.id)).data).toContain('echo: Hand this chat off')
  expect(await h.page.evaluate((id) => window.agentControl.handOff(id), old.id)).toBe(false) // already asked

  expect(await tool(old.id, { title: 'T', summary: ' ' })).toContain('summary is empty')
  const pid = stubLog(h)[0].pid
  expect(await tool(old.id, { title: 'Part 2', summary: '--dangerously /exit\n! rm\u202e @~/x a@b.c' })).toContain('new chat has started')
  await expect(h.page.locator('#chat-h1')).toHaveText('Part 2')
  await expect.poll(() => stubLog(h).length).toBe(2)
  const fresh = stubLog(h)[1]
  expect(fresh.cwd).toBe(old.dir)
  expect(fresh.argv.at(-1)).toBe('This chat continues from a hand-off by an earlier chat. Its summary:\n\n--dangerously /exit\n! rm\\u{202e} @ ~/x a@b.c')
  expect(fresh.argv.at(-2)).toBe('--')
  await expect.poll(async () => (await api.chats(h)).map((c) => c.title)).toEqual(['Part 2'])
  await expect.poll(() => alive(pid)).toBe(false)
  await expect(h.page.locator('#chat-h1')).toHaveText('Part 2')
  await sleep(2500) // past the old chat's undo time: the copy is in use
  expect(existsSync(old.dir)).toBe(true)
  await expect(btn()).toBeDisabled() // nothing to hand off yet
})

test('a hand-off that can’t start leaves the old chat open and may be tried again; another view stays where it is', async () => {
  const repo = await start(8000)
  await openAlpha()
  await plainChat('old')
  const { id } = (await api.chats(h))[0]
  await talk(id)
  await api.write(h, id, ':work\n')
  await expect(btn()).toHaveAttribute('title', 'Claude is still working')
  await api.write(h, id, ':stop\n')
  await btn().click()
  await expect.poll(async () => (await api.scrollback(h, id)).data).toContain('echo: Hand this chat off')
  renameSync(repo, repo + '-x')
  expect(await tool(id, { title: 'T', summary: 'S' })).toContain('could not start')
  renameSync(repo + '-x', repo)
  expect(await api.chats(h)).toHaveLength(1)
  await tab(h, 'Chats')
  await expect(h.page.locator('#board-h1')).toBeVisible()
  expect(await tool(id, { title: 'T', summary: 'S' })).toContain('new chat has started')
  await expect.poll(async () => (await api.chats(h)).map((c) => c.title)).toEqual(['T'])
  await expect(h.page.locator('#board-h1')).toBeVisible()
  await h.page.locator('.undobar').getByRole('button', { name: 'Undo' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('old')
  await expect.poll(async () => (await api.chats(h)).map((c) => c.title).sort()).toEqual(['T', 'old'])
  expect(readdirSync(repo)).not.toContain('.claude')
})

test('once the asked-for turn ends, hand_off is refused again until the next press', async () => {
  await start(1500)
  await openAlpha()
  await plainChat('old')
  const { id } = (await api.chats(h))[0]
  await talk(id)
  await btn().click()
  await expect.poll(async () => (await api.scrollback(h, id)).data).toContain('echo: Hand this chat off')
  await api.write(h, id, ':work\n:stop\n')
  await expect(btn()).toHaveText('Hand off')
  await expect(btn()).toBeEnabled()
  expect(await tool(id, { title: 'T', summary: 'S' })).toContain("hasn't pressed Hand off")
  expect((await api.chats(h)).map((c) => c.title)).toEqual(['old'])
})

// ---- Round four (specs/round-four.md 2, 6, 11)
const NO_COPY = '00000000-0000-4000-8000-000000000000'
const shellCount = async () => Object.keys(await h.app.evaluate(() => (globalThis as any).__agentControlTest.shellPids())).length
const term = () => h.page.getByRole('group', { name: 'Terminal in alpha' })

test('in a copy’s chat the file tree, Source control, the Terminal tab and Run this repo act on the copy; an unknown copy id is refused', async () => {
  const repo = await start(1500, (a) => { writeFileSync(join(a, 'CLAUDE.md'), '# alpha\n\n## Commands\n- Run dev: `echo ran-$((6*7))`\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'brief') })
  await openAlpha()
  const c = await inCopy('own')
  writeFileSync(join(c.dir, 'only.txt'), 'x\n')
  await refocus(h)
  await expect(h.page.locator('.incopy').first()).toHaveText(`In copy ${c.copy!.branch}`)

  // the tree and Changes are the copy's; the project itself has nothing changed
  await expandPanel(h, 'Files')
  await expect(h.page.getByRole('treeitem', { name: 'only.txt' })).toBeVisible()
  await expandPanel(h, 'Source control')
  await expect(h.page.getByRole('button', { name: 'only.txt, U', exact: true })).toBeVisible()
  const own = (fn: string, ...a: unknown[]) => h.page.evaluate(([f, id, more]) => (window.agentControl as any)[f]('default', 'alpha', ...more, id), [fn, c.copy!.id, a] as const)
  expect((await h.page.evaluate(() => window.agentControl.gitStatus('default', 'alpha')) as { changes: unknown[] }).changes).toEqual([])
  expect((await own('gitStatus')).changes).toEqual([{ path: 'only.txt', status: 'U', staged: false }])
  expect((await own('readFile', 'only.txt')).text).toBe('x\n')
  expect((await h.page.evaluate(() => window.agentControl.readFile('default', 'alpha', 'only.txt'))).state).toBe('gone')

  // a row's diff and its file open from the copy
  await h.page.getByRole('button', { name: 'only.txt, U', exact: true }).click()
  await expect(h.page.getByRole('region', { name: 'Diff of only.txt', exact: true }).locator('.dl.add')).toHaveText('1+x')
  await h.page.getByRole('region', { name: 'Diff of only.txt', exact: true }).getByRole('button', { name: 'Open file' }).click()
  await expect(h.page.locator('.ppath')).toHaveText(`${c.copy!.dir}/only.txt`)
  await h.page.keyboard.press('Escape')

  // Commit commits on the copy's branch; Push is never offered there
  await h.page.locator('#git-msg').fill('in the copy')
  await h.page.getByRole('button', { name: 'Commit', exact: true }).click()
  await h.page.getByRole('dialog').getByRole('button', { name: 'Yes' }).click() // nothing staged: stage everything and commit
  await expect.poll(() => git(c.dir, 'log', '-1', '--format=%s %D').trim()).toBe(`in the copy HEAD -> ${c.copy!.branch}`)
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('brief')
  await expect(h.page.locator('.gcommit .gbtn:not(.gmore)')).toHaveText('Commit')
  await expect(h.page.locator('.gcommit .gbtn:not(.gmore)')).toBeDisabled()

  // the Terminal tab opens a shell in the copy, listed apart from the repo's
  await h.page.getByRole('tab', { name: 'Terminal' }).click()
  await expect(term()).toBeVisible()
  await term().click()
  await h.page.keyboard.type('pwd\n')
  await expect(term().locator('.xterm-rows')).toContainText(c.dir)
  expect(await own('listTerminals')).toHaveLength(1)
  expect(await h.page.evaluate(() => window.agentControl.listTerminals('default', 'alpha'))).toEqual([])
  await h.page.getByRole('button', { name: 'New terminal' }).click()
  await expect.poll(async () => (await own('listTerminals')).length).toBe(2)

  // Run this repo types into the copy's first shell
  await h.page.getByRole('tab', { name: 'Chats' }).click()
  await h.page.locator('.centre').getByRole('button', { name: 'Run alpha' }).click()
  await h.page.getByRole('list', { name: 'Terminals' }).getByRole('button', { name: 'sh', exact: true }).click()
  await expect(term().locator('.xterm-rows')).toContainText('ran-42')
  expect(await h.page.evaluate(() => window.agentControl.listTerminals('default', 'alpha'))).toEqual([])

  // an id main doesn't hold: every call's invalid result, nothing started
  const bad = (fn: string, ...a: unknown[]) => h.page.evaluate(([f, id, more]) => (window.agentControl as any)[f]('default', 'alpha', ...more, id), [fn, NO_COPY, a] as const)
  expect(await bad('listDir', '')).toEqual({ state: 'invalid' })
  expect(await bad('readFile', 'a.txt')).toEqual({ state: 'invalid' })
  expect(await bad('gitStatus')).toEqual({ state: 'invalid' })
  expect(await bad('gitDiff', 'a.txt', false)).toEqual({ state: 'invalid' })
  expect(await bad('gitCommit', 'm')).toMatchObject({ ok: false })
  expect(await bad('openTerminal')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
  expect(await bad('newTerminal', undefined)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
  expect(await bad('listTerminals')).toEqual([])
  expect(await bad('resolveTerminalLink', 'a.txt', undefined)).toBe(null)
  expect(await h.page.evaluate((id) => window.agentControl.gitStatus('default', 'Beta', id), c.copy!.id)).toEqual({ state: 'invalid' }) // another project's copy
  expect(await shellCount()).toBe(2)

  // the copy goes (nothing uncommitted, but a commit keeps it): Discard removes it and its shells
  await h.page.getByRole('tab', { name: 'Chats' }).click()
  await endChat()
  await openAlpha()
  await kept().getByRole('button', { name: 'Discard own' }).click()
  await h.page.getByRole('dialog').getByRole('button', { name: 'Discard' }).click()
  await expect.poll(shellCount).toBe(0)
  expect(existsSync(c.dir)).toBe(false)
})

test('a conflict names the clashing files; Ask Claude to fix it types the request into the copy’s chat, never while it works', async () => {
  const repo = await start(300)
  await openAlpha()
  const c = await inCopy('clash')
  writeFileSync(join(c.dir, 'a.txt'), 'copy\n'); git(c.dir, 'commit', '-qam', 'w')
  writeFileSync(join(repo, 'a.txt'), 'main\n'); git(repo, 'commit', '-qam', 'm')
  const fix = () => h.page.getByRole('button', { name: 'Ask Claude to fix it' })
  expect(await h.page.evaluate((id) => window.agentControl.fixConflict(id), c.copy!.id)).toBe(false) // nothing clashed yet
  await sleep(700) // Merge takes no click until it has been still for half a second
  await h.page.getByRole('button', { name: 'Merge clash' }).click()
  await expect(h.page.locator('.copyacts').getByRole('alert')).toContainText('Nothing was merged. Clashing: a.txt.')
  expect(git(repo, 'status', '--porcelain')).toBe('')
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('main\n')
  await expect(fix()).toBeVisible()

  await api.write(h, c.id, ':work\n')
  await expect.poll(() => status(c.id)).toBe('working ')
  await expect(fix()).toHaveCount(0)
  expect(await h.page.evaluate((id) => window.agentControl.fixConflict(id), c.copy!.id)).toBe(false)
  await api.write(h, c.id, ':stop\n')
  await expect.poll(() => status(c.id)).toBe('needs_you finished')
  expect(await h.page.evaluate(() => window.agentControl.fixConflict('nope'))).toBe(false)

  await fix().click()
  await expect.poll(async () => (await api.scrollback(h, c.id)).data).toContain('echo: Merge main into this branch and resolve the conflicts in these files (names only): "a.txt". Do not push.')
  await expect(h.page.locator('.copyacts').getByRole('status')).toContainText('Asked Claude to fix it')
  await expect(fix()).toHaveCount(0)

  // a kept copy has no chat to ask
  await endChat()
  await openAlpha()
  await expect(kept()).toContainText('1 commit')
  await sleep(700)
  await kept().getByRole('button', { name: 'Merge clash' }).click()
  await expect(kept().getByRole('alert')).toContainText('Clashing: a.txt.')
  await expect(fix()).toHaveCount(0)
  expect(await h.page.evaluate((id) => window.agentControl.fixConflict(id), c.copy!.id)).toBe(false)
})

test('a new copy links the repo’s ignored .env files; Set up types the install command into its Terminal once; the links go with the copy', async () => {
  const repo = await start(1500, (a) => {
    writeFileSync(join(a, '.gitignore'), '.env\n.env.*\n!.env.example\n'); writeFileSync(join(a, '.env.example'), 'E=\n')
    writeFileSync(join(a, 'CLAUDE.md'), '# alpha\n\n## Commands\n- Install: `echo set-$((2*4))-up`\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'brief')
    writeFileSync(join(a, '.env'), 'S=1\n'); writeFileSync(join(a, '.env.local'), 'L=1\n')
  })
  await openAlpha()
  await expect(h.page.locator('.owncopy')).toHaveAttribute('title', /Secrets files \(\.env\) are shared with the repo: an edit in the copy changes the repo's\./)
  const c = await inCopy('env')
  for (const f of ['.env', '.env.local']) { expect(lstatSync(join(c.dir, f)).isSymbolicLink()).toBe(true); expect(readlinkSync(join(c.dir, f))).toBe(join(repo, f)) }
  expect(lstatSync(join(c.dir, '.env.example')).isFile()).toBe(true)
  expect((records() as any[])[0].links).toEqual(['.env', '.env.local'])
  expect((await h.page.evaluate(() => window.agentControl.listCopies('default', 'alpha')))[0]).toMatchObject({ links: 2, changed: 0, ignored: 0 })
  // hidden as in the repo: the tree and the file viewer never show them
  expect(await h.page.evaluate((id) => window.agentControl.readFile('default', 'alpha', '.env', id), c.copy!.id)).toEqual({ state: 'invalid' })

  const setUp = h.page.locator('.copybar').getByRole('button', { name: 'Set up' })
  await setUp.click()
  await expect(h.page.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true')
  await expect(term().locator('.xterm-rows')).toContainText('set-8-up')
  await term().click()
  await h.page.keyboard.type('pwd\n')
  await expect(term().locator('.xterm-rows')).toContainText(c.dir)
  await h.page.getByRole('tab', { name: 'Chats' }).click()
  await expect(setUp).toHaveCount(0)
  expect((records() as any[])[0].setUp).toBe(true)
  expect(await h.page.evaluate(() => window.agentControl.setUpCopy('nope', 'npm install'))).toBe(false)

  // only links in it: it goes by itself once Undo is over, with its shell; the repo's files stay
  await endChat()
  await expect.poll(() => existsSync(c.dir), { timeout: 10_000 }).toBe(false)
  await expect.poll(shellCount).toBe(0)
  expect(records()).toEqual([])
  expect([readFileSync(join(repo, '.env'), 'utf8'), readFileSync(join(repo, '.env.local'), 'utf8')]).toEqual(['S=1\n', 'L=1\n'])
})

test('Set up refuses a command that changed since the tooltip, then offers the new one', async () => {
  const brief = (cmd: string) => `# alpha\n\n## Commands\n- Install: \`${cmd}\`\n`
  const repo = await start(1500, (a) => { writeFileSync(join(a, 'CLAUDE.md'), brief('echo old-$((1+1))')); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'brief') })
  await openAlpha()
  await inCopy('setup')
  const setUp = h.page.locator('.copybar').getByRole('button', { name: 'Set up' })
  await expect(setUp).toHaveAttribute('title', /echo old-/)
  writeFileSync(join(repo, 'CLAUDE.md'), brief('echo new-$((2+2))'))
  await setUp.click()
  await expect(h.page.locator('.copybar').getByRole('alert')).toBeVisible()
  expect(await shellCount()).toBe(0) // nothing typed
  await expect(setUp).toHaveAttribute('title', /echo new-/)
})
