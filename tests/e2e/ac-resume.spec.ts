// Resume chats after a restart (specs/next-four.md C).
import { expect, test } from '@playwright/test'
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { _electron as electron } from '@playwright/test'
import { api, closeApp, launch, ROOT, sleep, stubLog, type Harness } from './helpers'

const records = (h: Harness): Array<{ title: string; sessionId: string }> => {
  try { return JSON.parse(readFileSync(join(h.userData, 'open-chats.json'), 'utf8')).chats } catch { return [] }
}
const titles = (h: Harness) => records(h).map((r) => r.title).sort()

/** The same app again on the same data folder. */
async function relaunch(h: Harness): Promise<Harness> {
  const app = await electron.launch({
    args: [ROOT, `--user-data-dir=${h.userData}`],
    env: { ...process.env, NODE_ENV: 'test', AGENT_CONTROL_REPOS_ROOT: h.reposRoot, AGENT_CONTROL_HQ_DIR: join(h.tmp, 'hq'), AGENT_CONTROL_CLAUDE_DIR: join(h.tmp, 'claude-home'),
      AGENT_CONTROL_SHELL_ENV: 'inherit', AGENT_CONTROL_TERMINAL_SHELL: '/bin/sh', STUB_LOG: h.log, AGENT_CONTROL_GH: join(ROOT, 'tests/fixtures/gh-bin/gh'),
      GH_STUB_LOG: join(h.tmp, 'gh.log'), PATH: `${join(ROOT, 'tests/fixtures')}:${process.env.PATH}` }
  })
  return { ...h, app, page: await app.firstWindow() }
}

/** A chat that has had a prompt, so it has something to resume. */
async function talked(h: Harness, repo: string, name: string) {
  const c = await api.startWorking(h, repo, name)
  await expect.poll(() => titles(h)).toContain(name)
  return c
}

test('quit keeps open chats, nothing starts on relaunch, Resume and Dismiss work; ended chats are not offered', async () => {
  let h = await launch()
  try {
    await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
    await talked(h, 'alpha', 'one')
    await talked(h, 'Beta', 'two')
    const ended = await talked(h, 'gamma', 'ended')
    const exited = await talked(h, 'gamma', 'self-exit')
    await api.start(h, 'gamma', 'never prompted')
    await h.page.evaluate((id) => window.agentControl.endChat(id), ended.id)
    await api.write(h, exited.id, ':exit 0\n')
    await expect.poll(() => titles(h)).toEqual(['one', 'two'])
    expect(statSync(join(h.userData, 'open-chats.json')).mode & 0o777).toBe(0o600)
    const sessionOf = Object.fromEntries(records(h).map((r) => [r.title, r.sessionId]))
    const first = stubLog(h)[0].argv
    expect(first.slice(-2)).toEqual(['--session-id', sessionOf.one])
    expect(first).not.toContain('--resume')

    await closeApp(h)
    expect(titles(h)).toEqual(['one', 'two'])
    const started = stubLog(h).length
    h = await relaunch(h)
    const sec = h.page.getByRole('region', { name: /Open when the app last closed/ })
    await expect(sec.getByRole('listitem')).toHaveCount(2)
    await expect(sec.getByRole('button', { name: 'Resume all' })).toBeVisible()
    await expect(sec.getByRole('button', { name: 'Dismiss all' })).toBeVisible()
    await sleep(500)
    expect(stubLog(h)).toHaveLength(started)
    expect(await api.chats(h)).toEqual([])

    await sec.getByRole('button', { name: 'Dismiss two' }).click()
    await expect(sec.getByRole('listitem')).toHaveCount(1)
    await expect(sec.getByRole('button', { name: 'Resume all' })).toHaveCount(0)

    // two clicks, one chat
    const rec = (await h.page.evaluate(() => window.agentControl.listResumable()))[0]
    expect(Object.keys(rec).sort()).toEqual(['closedAt', 'id', 'repo', 'root', 'title'])
    const res = await h.page.evaluate((id) => Promise.all([window.agentControl.resumeChat(id), window.agentControl.resumeChat(id)]), rec.id)
    expect(res[0]).toMatchObject({ ok: true }) // the second gets the same chat, or "no longer in the list" if the first had finished
    await expect.poll(() => stubLog(h).length).toBe(started + 1)
    await sleep(300)
    expect(stubLog(h)).toHaveLength(started + 1)
    const l = stubLog(h)[started]
    expect(l.argv.slice(-2)).toEqual(['--resume', sessionOf.one])
    expect(l.argv).not.toContain('--session-id')
    expect(l.argv[0]).toBe('--settings')
    expect(l.argv).toContain('--mcp-config')
    expect(l.argv).toContain('--append-system-prompt')
    expect(l.cwd).toBe(join(h.reposRoot, 'alpha'))
    expect((await api.chats(h)).map((c) => c.title)).toEqual(['one'])
    await expect(sec).toHaveCount(0)
    expect(titles(h)).toEqual(['one']) // still offered after another quit

    await closeApp(h)
    h = await relaunch(h)
    // the button opens the chat
    await h.page.getByRole('button', { name: 'Resume one' }).click()
    await expect(h.page.locator('.xterm-rows')).toContainText('stub claude ready')
  } finally { await closeApp(h) }
})

test('a SIGKILLed app loses nothing; a gone repo keeps its row with an error; a gone session leaves no row', async () => {
  let h = await launch()
  try {
    await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
    await talked(h, 'alpha', 'moved')
    const two = await talked(h, 'Beta', 'lost')
    await api.write(h, two.id, ':clear\n')
    await expect.poll(() => titles(h)).toEqual(['moved'])
    await api.write(h, two.id, ':work\n')
    await expect.poll(() => titles(h)).toEqual(['lost', 'moved'])
    const proc = h.app.process()
    const dead = new Promise((r) => proc.once('exit', r))
    proc.kill('SIGKILL')
    await dead
    renameSync(join(h.reposRoot, 'alpha'), join(h.tmp, 'alpha-away'))
    writeFileSync(join(h.reposRoot, 'Beta', '.gone'), '')

    h = await relaunch(h)
    const sec = h.page.getByRole('region', { name: /Open when the app last closed/ })
    await expect(sec.getByRole('listitem')).toHaveCount(2)
    await sec.getByRole('button', { name: 'Resume moved' }).click()
    await expect(sec.getByRole('alert')).toHaveText('That repo is gone')
    await expect(sec.getByRole('listitem')).toHaveCount(2)

    const lost = (await h.page.evaluate(() => window.agentControl.listResumable())).find((r) => r.title === 'lost')!
    await h.page.evaluate((id) => window.agentControl.resumeChat(id), lost.id)
    await expect.poll(async () => (await api.chats(h)).map((c) => c.status)).toEqual(['exited'])
    await expect.poll(() => titles(h)).toEqual(['moved'])
    await expect(sec.getByRole('listitem')).toHaveCount(1)

    await sec.getByRole('button', { name: 'Dismiss moved' }).click()
    await expect(sec).toHaveCount(0)
    expect(records(h)).toEqual([])
  } finally {
    await closeApp(h)
  }
})
