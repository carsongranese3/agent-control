// Own copies and Hand off (specs/top-ten.md 9 and 10). The git rules themselves: tests/unit/copies.test.ts.
import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { alive, api, closeApp, launchWith, ROOT, sessions, sleep, startUI, stubLog, tab, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const start = async (undoMs = 1500) => {
  h = await launchWith({
    env: { ...GIT_ENV, AGENT_CONTROL_UNDO_MS: String(undoMs) },
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main')
      writeFileSync(join(a, 'a.txt'), 'one\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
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
