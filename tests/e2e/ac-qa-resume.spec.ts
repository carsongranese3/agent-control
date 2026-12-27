// QA gate for specs/next-four.md C with D, B and A.
import { expect, test, _electron as electron } from '@playwright/test'
import { readFileSync, renameSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { api, card, closeApp, launch, ROOT, sleep, stubLog, type Harness } from './helpers'

const titles = (h: Harness): string[] => { try { return JSON.parse(readFileSync(join(h.userData, 'open-chats.json'), 'utf8')).chats.map((r: { title: string }) => r.title).sort() } catch { return [] } }
const hooks = () => { try { return execFileSync('/usr/bin/pgrep', ['-f', join(ROOT, 'resources/hook/ask.sh')]).toString().trim().split('\n').length } catch { return 0 } }
const ready = (h: Harness) => expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)

async function relaunch(h: Harness): Promise<Harness> {
  const app = await electron.launch({
    args: [ROOT, `--user-data-dir=${h.userData}`],
    env: { ...process.env, NODE_ENV: 'test', AGENT_CONTROL_REPOS_ROOT: h.reposRoot, AGENT_CONTROL_HQ_DIR: join(h.tmp, 'hq'), AGENT_CONTROL_CLAUDE_DIR: join(h.tmp, 'claude-home'),
      AGENT_CONTROL_SHELL_ENV: 'inherit', AGENT_CONTROL_TERMINAL_SHELL: '/bin/sh', STUB_LOG: h.log, AGENT_CONTROL_GH: join(ROOT, 'tests/fixtures/gh-bin/gh'),
      GH_STUB_LOG: join(h.tmp, 'gh.log'), PATH: `${join(ROOT, 'tests/fixtures')}:${process.env.PATH}` }
  })
  return { ...h, app, page: await app.firstWindow() }
}
async function talked(h: Harness, repo: string, name: string) {
  const c = await api.startWorking(h, repo, name)
  await expect.poll(() => titles(h)).toContain(name)
  return c
}
const section = (h: Harness) => h.page.getByRole('region', { name: /Open when the app last closed/ })
const LONG = 'a very long chat title that goes on and on well past anything' + 'z'.repeat(16)

test('quit with a request waiting; relaunch has no asks; Resume all with one failing; Dismiss stays dismissed', async () => {
  let h = await launch()
  try {
    await ready(h)
    const one = await talked(h, 'alpha', 'one')
    await talked(h, 'Beta', 'two')
    await talked(h, 'gamma', LONG)
    await api.write(h, one.id, ':ask\n')
    await expect.poll(async () => (await api.chats(h)).find((c) => c.id === one.id)?.asks?.length).toBe(1)
    await closeApp(h)
    await expect.poll(hooks).toBe(0)
    renameSync(join(h.reposRoot, 'Beta'), join(h.tmp, 'Beta-away'))

    h = await relaunch(h)
    await ready(h)
    await h.page.setViewportSize({ width: 900, height: 700 })
    await expect(section(h).getByRole('listitem')).toHaveCount(3)
    await expect(h.page.getByRole('button', { name: 'Allow' })).toHaveCount(0)
    expect(await h.page.evaluate(() => document.querySelector('main')!.scrollWidth - document.querySelector('main')!.clientWidth)).toBeLessThanOrEqual(0)

    await section(h).getByRole('button', { name: 'Resume all' }).click()
    await expect(section(h).getByRole('listitem')).toHaveCount(1)
    await expect(section(h).getByRole('alert')).toHaveText('That repo is gone')
    expect((await api.chats(h)).map((c) => c.title).sort()).toHaveLength(2)
    expect((await api.chats(h)).filter((c) => c.asks)).toEqual([])

    await section(h).getByRole('button', { name: 'Dismiss two' }).press('Enter')
    await expect(section(h)).toHaveCount(0)
    await expect(h.page.locator('#board-h1')).toBeFocused()
    await closeApp(h)
    h = await relaunch(h)
    await expect(section(h).getByRole('listitem')).toHaveCount(2)
    expect(titles(h)).not.toContain('two')
  } finally { await closeApp(h) }
})

test('⌘K finds and opens a resumed chat, and End chat moves on to a just-resumed one without typing into it', async () => {
  test.setTimeout(90_000)
  let h = await launch()
  try {
    await ready(h)
    await talked(h, 'alpha', 'old one')
    await closeApp(h)
    h = await relaunch(h)
    await ready(h)
    await h.page.evaluate(async () => { const [r] = await window.agentControl.listResumable(); await window.agentControl.resumeChat(r.id) })
    const [resumed] = await api.chats(h)
    const fresh = await api.start(h, 'alpha', 'fresh')
    await expect(card(h, 'fresh')).toBeVisible() // the preload answers before React has mounted
    await h.page.keyboard.press('Meta+k')
    await h.page.getByRole('combobox', { name: 'Search' }).fill('old one')
    await h.page.keyboard.press('Enter')
    await expect(h.page.locator('#chat-h1')).toHaveText('old one')
    await expect(h.page.locator('#chat-term')).toBeFocused()

    await h.page.keyboard.press('Meta+k')
    await h.page.getByRole('combobox', { name: 'Search' }).fill('fresh')
    await h.page.keyboard.press('Enter')
    await expect(h.page.locator('#chat-h1')).toHaveText('fresh')
    await expect.poll(async () => (await api.scrollback(h, resumed.id)).data).toContain('stub claude ready')
    const before = (await api.scrollback(h, resumed.id)).data
    await h.page.getByRole('button', { name: 'End chat' }).focus()
    for (let i = 0; i < 30; i++) { await h.page.keyboard.down('Enter'); await sleep(30) }
    await h.page.keyboard.up('Enter')
    await expect(h.page.locator('#chat-h1')).toHaveText('old one')
    expect((await api.scrollback(h, resumed.id)).data).toBe(before)
    expect((await api.chats(h)).map((c) => c.id)).toEqual([resumed.id])
    expect((await api.chats(h)).map((c) => c.id)).not.toContain(fresh.id)
    expect(stubLog(h).filter((l) => l.argv.includes('--resume'))).toHaveLength(1) // the two starts may log in either order

    // long title in the box at the minimum width
    await h.page.setViewportSize({ width: 900, height: 600 })
    await api.start(h, 'alpha', LONG)
    await h.page.keyboard.press('Meta+k')
    const dlg = h.page.getByRole('dialog', { name: 'Search' })
    await expect(dlg).toBeVisible()
    expect(await dlg.evaluate((d) => { const l = d.querySelector('.sresults')!; return l.scrollWidth - l.clientWidth })).toBeLessThanOrEqual(0)
  } finally { await closeApp(h) }
})

for (const reducedMotion of ['reduce', 'no-preference'] as const) {
  test(`double-click on End chat of the last chat never hits Dismiss all on the board (motion: ${reducedMotion})`, async () => {
    let h = await launch()
    try {
      await ready(h)
      await talked(h, 'alpha', 'kept a')
      await talked(h, 'Beta', 'kept b')
      await closeApp(h)
      h = await relaunch(h)
      await ready(h)
      await h.page.setViewportSize({ width: 900, height: 600 }) // the window's minimum
      await h.page.emulateMedia({ reducedMotion })
      await api.start(h, 'gamma', 'only')
      await card(h, 'only').getByRole('button', { name: 'Open only' }).click()
      await expect(h.page.locator('#chat-term')).toBeFocused()
      await sleep(700)
      const box = (await h.page.getByRole('button', { name: 'End chat' }).boundingBox())!
      // a normal double-click: the second press 120 ms after the first, same spot
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
      await h.page.mouse.click(x, y, { clickCount: 1 })
      await sleep(120)
      await h.page.mouse.down({ clickCount: 2 }) // click({ clickCount: 2 }) would be two more clicks
      await h.page.mouse.up({ clickCount: 2 })
      await sleep(1000)
      expect(await api.chats(h)).toEqual([])
      expect(titles(h)).toEqual(['kept a', 'kept b'])
    } finally { await closeApp(h) }
  })
}
