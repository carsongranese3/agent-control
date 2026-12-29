// Round four, builder D (specs/round-four.md 5, 10): Pause a chat, idle memory, the context meter.
import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { alive, api, card, closeApp, launchWith, ROOT, stubLog, T, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const boot = async (o?: Parameters<typeof launchWith>[0]) => {
  h = await launchWith(o)
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
}
const say = (id: string, line: string) => api.write(h, id, line + '\n')
const chat = async (id: string) => (await api.chats(h)).find((c) => c.id === id)
const status = async (id: string) => { const c = await chat(id); return c && `${c.status} ${c.needsReason ?? ''}` }
const pause = (id: string) => h.page.evaluate((i) => window.agentControl.pauseChat(i), id)
const records = (): Array<{ id: string; title: string; sessionId: string; paused?: true; copy?: string }> => {
  try { return JSON.parse(readFileSync(join(h.userData, 'open-chats.json'), 'utf8')).chats } catch { return [] }
}
const resumeList = () => h.page.getByRole('region', { name: /^Pick back up/ })
const session = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1]
/** A chat with a conversation, Finished. */
async function finished(repo: string, name: string) {
  const c = await api.startWorking(h, repo, name)
  await say(c.id, ':stop')
  await expect.poll(() => status(c.id)).toBe('needs_you finished')
  return c
}
/** The same app again on the same data folder. */
async function relaunch() {
  const app = await electron.launch({
    args: [ROOT, `--user-data-dir=${h.userData}`],
    env: { ...process.env, NODE_ENV: 'test', AGENT_CONTROL_REPOS_ROOT: h.reposRoot, AGENT_CONTROL_HQ_DIR: join(h.tmp, 'hq'), AGENT_CONTROL_CLAUDE_DIR: join(h.tmp, 'claude-home'),
      AGENT_CONTROL_SHELL_ENV: 'inherit', AGENT_CONTROL_TERMINAL_SHELL: '/bin/sh', STUB_LOG: h.log, AGENT_CONTROL_GH: join(ROOT, 'tests/fixtures/gh-bin/gh'),
      GH_STUB_LOG: join(h.tmp, 'gh.log'), PATH: `${join(ROOT, 'tests/fixtures')}:${process.env.PATH}` }
  })
  h = { ...h, app, page: await app.firstWindow() }
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
}

test('R4-5 Pause on the board row ends the process, lists the chat first as Paused with no Undo bar, and Resume brings the same session back', async () => {
  await boot()
  const other = await finished('Beta', 'other one')
  const c = await finished('alpha', 'park me')
  const pid = (await T(h)).pids[c.id]
  const sid = session(stubLog(h).find((l) => l.chatId === c.id)!.argv, '--session-id')
  await card(h, 'park me').getByRole('button', { name: 'Pause park me' }).click()
  await expect(card(h, 'park me')).toHaveCount(0)
  await expect.poll(() => alive(pid)).toBe(false)
  await expect(h.page.locator('.undobar').getByRole('button', { name: 'Undo' })).toHaveCount(0)
  const item = resumeList().getByRole('listitem')
  await expect(item).toHaveCount(1)
  await expect(item).toContainText('park me')
  await expect(item).toContainText('Paused')
  expect(records().find((r) => r.id === c.id)).toMatchObject({ sessionId: sid, paused: true })
  expect(await h.page.evaluate(() => window.agentControl.listResumable())).toMatchObject([{ id: c.id, paused: true }])
  expect((await api.chats(h)).map((x) => x.id)).toEqual([other.id]) // the other chat is untouched
  await resumeList().getByRole('button', { name: 'Resume park me' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('park me')
  await expect.poll(() => session(stubLog(h).at(-1)!.argv, '--resume')).toBe(sid) // the header shows before the new process has logged
  const back = stubLog(h).at(-1)!
  expect(back.cwd).toBe(join(h.reposRoot, 'alpha'))
  expect(records().some((r) => r.paused)).toBe(false)
  expect(await h.page.evaluate(() => window.agentControl.listResumable())).toEqual([])
})

test('R4-5 Pause is refused while Working, while a permission request is open, before the first prompt and for an unknown chat', async () => {
  await boot()
  const w = await api.startWorking(h, 'alpha', 'busy')
  const fresh = await api.start(h, 'Beta', 'fresh')
  await expect.poll(() => status(fresh.id)).toBe('needs_you new')
  expect(await pause(w.id)).toBe(false)
  expect(await pause(fresh.id)).toBe(false)
  expect(await pause('00000000-0000-4000-8000-000000000000')).toBe(false)
  expect(await pause('nope')).toBe(false)
  await expect(card(h, 'busy').getByRole('button', { name: /^Pause/ })).toHaveCount(0)
  await expect(card(h, 'fresh').getByRole('button', { name: /^Pause/ })).toHaveCount(0)
  await say(w.id, ':ask')
  await expect.poll(() => status(w.id)).toBe('needs_you permission')
  expect(await pause(w.id)).toBe(false)
  await say(w.id, ':answer')
  await say(w.id, ':stopwith ' + JSON.stringify({ last_assistant_message: 'Shall I go on?', background_tasks: [] }))
  await expect.poll(() => status(w.id)).toBe('needs_you asked')
  const pids = (await T(h)).pids
  expect(alive(pids[w.id]) && alive(pids[fresh.id])).toBe(true)
  expect(await pause(w.id)).toBe(true) // Asked a question can be paused
  await expect.poll(() => alive(pids[w.id])).toBe(false)
  expect(records().find((r) => r.id === w.id)?.paused).toBe(true)
})

test('R4-5 Pause in the chat header moves on like End chat; paused chats survive a restart, listed before the chats that were open', async () => {
  await boot()
  const a = await finished('alpha', 'first')
  const b = await finished('alpha', 'second')
  const c = await finished('gamma', 'still open')
  await card(h, 'second').getByRole('button', { name: 'Open second' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('second')
  await h.page.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('first') // the same project's next chat
  await expect(h.page.locator('.undobar').getByRole('button', { name: 'Undo' })).toHaveCount(0)
  await expect.poll(() => records().find((r) => r.id === b.id)?.paused).toBe(true)
  const sid = records().find((r) => r.id === b.id)!.sessionId
  await closeApp(h)
  await relaunch()
  const list = await h.page.evaluate(() => window.agentControl.listResumable())
  expect(list.map((r) => [r.title, !!r.paused])).toEqual([['second', true], ['first', false], ['still open', false]])
  expect(stubLog(h).filter((l) => l.argv.includes('--resume'))).toHaveLength(0) // nothing starts until a click
  await expect(resumeList().getByRole('listitem').first()).toContainText('Paused')
  await resumeList().getByRole('button', { name: 'Resume second' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('second')
  await expect.poll(() => session(stubLog(h).at(-1)!.argv, '--resume')).toBe(sid)
  expect([a.id, c.id].every((id) => records().some((r) => r.id === id))).toBe(true)
})

test("R4-5 a paused chat's own copy is kept, and Resume runs in it", async () => {
  await boot({
    env: { ...GIT_ENV, AGENT_CONTROL_UNDO_MS: '300' },
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main')
      writeFileSync(join(a, 'a.txt'), 'one\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
    }
  })
  const r = await h.page.evaluate(() => window.agentControl.startChat('default', 'alpha', 'copied', undefined, undefined, true))
  if (!r.ok) throw new Error(r.error.message)
  const c = r.value
  const dir = join(h.reposRoot, 'alpha', c.copy!.dir)
  await expect.poll(async () => (await chat(c.id))?.noTyping).toBeFalsy()
  await say(c.id, ':work'); await expect.poll(() => status(c.id)).toBe('working ')
  await say(c.id, ':stop'); await expect.poll(() => status(c.id)).toBe('needs_you finished')
  expect(await pause(c.id)).toBe(true)
  await expect.poll(async () => (await api.chats(h)).length).toBe(0)
  await h.page.waitForTimeout(1200) // past the Undo time, when an ended chat's empty copy is removed
  expect(existsSync(dir)).toBe(true)
  expect(records().find((x) => x.id === c.id)).toMatchObject({ paused: true, copy: c.copy!.id })
  const back = await h.page.evaluate((id) => window.agentControl.resumeChat(id), c.id)
  expect(back).toMatchObject({ ok: true, value: { copy: { id: c.copy!.id, branch: c.copy!.branch } } })
  expect(stubLog(h).at(-1)!.cwd).toBe(dir)
})

test('R4-10 the context meter comes from the transcript at Stop, on the row and in the chat header; amber from 70, red from 85; the hook can name the window', async () => {
  await boot()
  const c = await api.startWorking(h, 'alpha', 'filling up')
  expect((await chat(c.id))?.context).toBeUndefined() // nothing before the first Stop
  await expect(card(h, 'filling up').getByRole('meter')).toHaveCount(0)
  await say(c.id, ':usage 126000')
  await expect.poll(async () => (await chat(c.id))?.context).toBe(63)
  const meter = card(h, 'filling up').getByRole('meter', { name: 'Context' })
  await expect(meter).toHaveText('63%')
  await expect(meter).toHaveAttribute('title', 'Context 63% full. Hand off before it fills.')
  await expect(meter).toHaveAttribute('aria-valuenow', '63')
  await expect(meter).not.toHaveAttribute('data-level', /./)
  await say(c.id, ':work'); await say(c.id, ':usage 140000')
  await expect(meter).toHaveText('70%')
  await expect(meter).toHaveAttribute('data-level', 'high')
  await say(c.id, ':work'); await say(c.id, ':usage 170000')
  await expect(meter).toHaveText('85%')
  await expect(meter).toHaveAttribute('data-level', 'full')
  await say(c.id, ':work'); await say(c.id, ':usage 900000')
  await expect(meter).toHaveText('100%') // capped
  await say(c.id, ':work'); await say(c.id, ':usage 500000 1000000') // the Stop hook says the window is 1M
  await expect(meter).toHaveText('50%')
  await card(h, 'filling up').getByRole('button', { name: 'Open filling up' }).click()
  await expect(h.page.locator('.headcard').getByRole('meter', { name: 'Context' })).toHaveText('50%')
  await say(c.id, ':work'); await say(c.id, ':stop') // a Stop with no transcript: unknown again
  await expect.poll(async () => { const x = await chat(c.id); return x && 'context' in x }).toBe(false)
  await expect(h.page.locator('.headcard').getByRole('meter')).toHaveCount(0)
})

test('the Usage page (rail, above Settings) lists every open chat with its model and context, fullest first; a row opens its chat; ⌘K finds it', async () => {
  await boot()
  const a = await api.startWorking(h, 'alpha', 'half full')
  const b = await api.startWorking(h, 'Beta', 'nearly full')
  await api.startWorking(h, 'gamma', 'no reading')
  await say(a.id, ':usage 100000'); await say(b.id, ':usage 180000')
  await expect.poll(async () => (await chat(b.id))?.model).toBe('claude-stub')
  const rail = h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button')
  expect((await rail.allTextContents()).slice(-2)).toEqual(['Usage', 'Settings'])
  await rail.filter({ hasText: 'Usage' }).click()
  await expect(h.page.getByRole('heading', { level: 1, name: 'Usage' })).toBeFocused()
  const rows = h.page.getByRole('table', { name: 'Open chats' }).locator('tbody tr')
  await expect(rows).toHaveText([/nearly full.*Beta.*claude-stub.*90%/, /half full.*alpha.*claude-stub.*50%/, /no reading.*gamma.*Not known yet.*Not known yet/])
  await expect(rows.nth(0).getByRole('meter', { name: 'Context' })).toHaveAttribute('data-level', 'full')
  await rows.nth(1).getByRole('button', { name: 'Open half full' }).click()
  await expect(h.page.locator('.headcard').getByRole('meter', { name: 'Context' })).toHaveText('50%')
  await h.page.keyboard.press('Meta+Escape'); await h.page.keyboard.press('Escape') // leave the terminal, then Back: to the page it came from
  await expect(h.page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible()
  await h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Chats/ }).click()
  await h.page.keyboard.press('Meta+k')
  await h.page.getByRole('combobox', { name: 'Search' }).fill('Usage')
  await h.page.keyboard.press('Enter')
  await expect(h.page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible()
})

test('the Usage page: empty state, and a crashed chat stays listed with its last reading and still opens', async () => {
  await boot()
  await h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Usage' }).click()
  await expect(h.page.getByText('No open chats.')).toBeVisible()
  await expect(h.page.getByRole('table')).toHaveCount(0)
  const c = await api.startWorking(h, 'alpha', 'goes down')
  await say(c.id, ':usage 100000')
  await expect.poll(async () => (await chat(c.id))?.context).toBe(50)
  await say(c.id, ':exit 1')
  await expect.poll(async () => (await chat(c.id))?.status).toBe('exited')
  const row = h.page.getByRole('table', { name: 'Open chats' }).locator('tbody tr')
  await expect(row).toHaveText([/goes down.*alpha.*claude-stub.*50%/])
  await row.getByRole('button', { name: 'Open goes down' }).press('Enter')
  await expect(h.page.getByRole('heading', { level: 1, name: 'goes down' })).toBeVisible()
})
