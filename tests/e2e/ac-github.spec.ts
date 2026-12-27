import { expect, test } from '@playwright/test'
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp, ghLog, launchWith, refocus, sleep, stubLog, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const iso = (n: number) => new Date(Date.UTC(2026, 10, 20) - n * 864e5).toISOString()
const REPOS = [
  { name: 'alpha', d: 'The first one' }, { name: 'beta' }, { name: 'gamma' }, { name: 'delta' },
  { name: 'notes' }, { name: 'omega' }, { name: '.github' }, { name: 'secret', isPrivate: true }
].map((r, i) => ({
  name: r.name, nameWithOwner: `me/${r.name}`, description: r.d ?? null, isPrivate: !!r.isPrivate, isFork: false, isArchived: false, pushedAt: iso(i + 1)
}))

function stubRepos(list: unknown[] = REPOS) {
  const f = join(realpathSync(mkdtempSync(join(tmpdir(), 'ac-gh-'))), 'repos.json')
  writeFileSync(f, JSON.stringify(list))
  return f
}

const origin = (root: string, dir: string, url: string) =>
  writeFileSync(join(root, dir, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`)

const launchGh = (env: Record<string, string> = {}, list?: unknown[]) => launchWith({
  repos: ['alpha', 'beta2', 'gamma', 'delta'],
  env: { GH_STUB_REPOS: stubRepos(list), ...env },
  setup: (f) => {
    origin(f.reposRoot, 'alpha', 'https://github.com/me/alpha.git')
    origin(f.reposRoot, 'beta2', 'git@github.com:me/beta.git')
    origin(f.reposRoot, 'delta', 'https://github.com/someone/delta')
  }
})

const listCalls = () => ghLog(h).filter((c) => c.argv[0] === 'repo' && c.argv[1] === 'list')
const cloneCalls = () => ghLog(h).filter((c) => c.argv[0] === 'repo' && c.argv[1] === 'clone')
const gh = (name: string) => h.page.locator('.ghcard').filter({ has: h.page.locator('.pname', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) })
const h1 = () => h.page.locator('#board-h1')
const gtest = (h: Harness) => h.app.evaluate(() => (globalThis as any).__agentControlTest.github as { desktopInstalled: boolean; opened: string[] })
const cloneApi = (id: unknown) => h.page.evaluate((i) => window.agentControl.cloneGitHubRepo(i as string), id)

test('GH-AC1 GitHub is a real tab: h1 focused, aria-current, sidebar hidden, Toggle sidebar disabled', async () => {
  h = await launchGh()
  const rail = h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'GitHub' })
  await expect(rail).not.toHaveAttribute('aria-disabled', 'true')
  await tab(h, 'GitHub')
  await expect(h1()).toHaveText('GitHub')
  await expect(h1()).toBeFocused()
  await expect(rail).toHaveAttribute('aria-current', 'page')
  await expect(h.page.getByRole('complementary', { name: 'Projects' })).toBeHidden()
  await expect(h.page.getByRole('button', { name: 'Toggle sidebar' })).toHaveAttribute('aria-disabled', 'true')
})

test('GH-AC2 newest first, subline, private pill, one list call without an owner', async () => {
  h = await launchGh()
  await tab(h, 'GitHub')
  await expect(h.page.locator('.sub')).toHaveText('8 repos · me · 3 local')
  await expect(h.page.locator('.ghcard .pname')).toHaveText(REPOS.map((r) => r.name))
  await expect(gh('secret').locator('.pill', { hasText: 'private' })).toBeVisible()
  await expect(gh('alpha').locator('.pill', { hasText: 'private' })).toHaveCount(0)
  await expect(gh('alpha')).toContainText('The first one')
  await expect(gh('alpha')).toContainText(/pushed/)
  const calls = listCalls()
  expect(calls).toHaveLength(1)
  expect(calls[0].argv).toContain('--json')
  expect(calls[0].argv).toContain('--limit')
  expect(calls[0].argv[2].startsWith('--')).toBe(true)
})

test('GH-AC3 local marks, blocked notes, Clone buttons', async () => {
  h = await launchGh()
  await tab(h, 'GitHub')
  for (const n of ['alpha', 'beta', 'gamma']) {
    await expect(h.page.getByRole('button', { name: `Open ${n}`, exact: true })).toBeVisible()
    await expect(gh(n).locator('.pill', { hasText: 'local' })).toBeVisible()
  }
  for (const n of ['delta', 'notes']) {
    await expect(gh(n)).toContainText(`A folder named ${n} is already in`)
    await expect(h.page.getByRole('button', { name: `Clone ${n}` })).toHaveCount(0)
  }
  await expect(gh('.github')).toContainText("Can't clone: names starting with . are hidden here.")
  await expect(h.page.getByRole('button', { name: 'Clone omega' })).toBeVisible()
  await expect(h.page.getByRole('button', { name: 'Clone secret' })).toBeVisible()
})

test('GH-AC4 Open beta opens project beta2; Back is labelled GitHub and returns focus to the h1', async () => {
  h = await launchGh()
  await tab(h, 'GitHub')
  await h.page.getByRole('button', { name: 'Open beta', exact: true }).click()
  await expect(h.page.locator('#project-h1')).toHaveText('beta2')
  await expect(h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'GitHub' })).toHaveAttribute('aria-current', 'page')
  await h.page.getByRole('main').getByRole('button', { name: /GitHub/ }).click()
  await expect(h1()).toHaveText('GitHub')
  await expect(h1()).toBeFocused()
  expect(cloneCalls()).toHaveLength(0)
  expect(stubLog(h)).toHaveLength(0)
})

test('GH-AC5 signed out, gh missing, network error with Retry', async () => {
  h = await launchGh({ GH_STUB_MODE: 'signedout' })
  await tab(h, 'GitHub')
  await expect(h.page.getByRole('status').filter({ hasText: "You're not signed in to the GitHub CLI" })).toContainText('gh auth login')
  await closeApp(h)

  h = await launchGh({ AGENT_CONTROL_GH: '' })
  await tab(h, 'GitHub')
  await expect(h.page.getByRole('status').filter({ hasText: 'not found' })).toContainText('brew install gh')
  await closeApp(h)

  const modeFile = join(realpathSync(mkdtempSync(join(tmpdir(), 'ac-gh-'))), 'mode')
  writeFileSync(modeFile, 'network')
  h = await launchGh({ GH_STUB_MODE_FILE: modeFile })
  await tab(h, 'GitHub')
  await expect(h.page.getByRole('status').filter({ hasText: "Couldn't load your GitHub repos: error connecting to api.github.com" })).toBeVisible()
  writeFileSync(modeFile, '')
  await h.page.getByRole('button', { name: 'Retry' }).click()
  await expect(h.page.locator('.ghcard')).toHaveCount(8)
  await expect(h.page.getByRole('button', { name: 'Retry' })).toHaveCount(0)
})

test('GH-AC6 empty account', async () => {
  h = await launchGh({}, [])
  await tab(h, 'GitHub')
  await expect(h.page.getByText('No repos on your GitHub account.')).toBeVisible()
  await expect(h.page.locator('.ghcard')).toHaveCount(0)
})

test('GH-AC7 window focus re-lists only while the GitHub tab is shown', async () => {
  h = await launchGh()
  await tab(h, 'GitHub')
  await expect(h.page.locator('.ghcard')).toHaveCount(8)
  const before = listCalls().length
  await refocus(h)
  await expect.poll(() => listCalls().length).toBeGreaterThan(before)
  await tab(h, 'Chats')
  await new Promise((r) => setTimeout(r, 500)) // a real window focus may still land
  const n = listCalls().length
  await refocus(h)
  await new Promise((r) => setTimeout(r, 700))
  expect(listCalls()).toHaveLength(n)
})

test('GH-AC8 clone: Cloning state survives a tab switch, then local, note, Desktop URL, Projects lists it', async () => {
  h = await launchGh({ GH_STUB_CLONE_DELAY_MS: '1500' })
  await tab(h, 'GitHub')
  await h.page.getByRole('button', { name: 'Clone omega' }).click()
  const busy = h.page.getByRole('button', { name: 'Cloning omega' })
  await expect(busy).toBeDisabled()
  await expect(gh('omega')).toHaveAttribute('aria-busy', 'true')
  await tab(h, 'Projects')
  await tab(h, 'GitHub')
  await expect(h.page.getByRole('button', { name: 'Cloning omega' })).toBeDisabled()
  await expect(h.page.getByRole('button', { name: 'Open omega', exact: true })).toBeVisible({ timeout: 10_000 })
  await expect(gh('omega')).toContainText('Cloned and added to GitHub Desktop.')
  await expect(h.page.getByRole('button', { name: 'Open omega', exact: true })).toBeFocused()
  const c = cloneCalls()
  expect(c).toHaveLength(1)
  expect(c[0].argv).toEqual(['repo', 'clone', 'me/omega', join(h.reposRoot, 'omega')])
  expect((await gtest(h)).opened).toEqual(['x-github-client://openLocalRepo/' + encodeURIComponent(join(h.reposRoot, 'omega'))])
  await tab(h, 'Projects')
  await expect(h.page.getByRole('button', { name: 'Open omega', exact: true })).toBeVisible()
})

test('GH-AC9 GitHub Desktop not installed: clone works, nothing opened, note says so', async () => {
  h = await launchGh()
  await h.app.evaluate(() => { (globalThis as any).__agentControlTest.github.desktopInstalled = false })
  await tab(h, 'GitHub')
  await h.page.getByRole('button', { name: 'Clone omega' }).click()
  await expect(gh('omega')).toContainText("Cloned. GitHub Desktop isn't installed, so it wasn't added there.")
  expect((await gtest(h)).opened).toEqual([])
})

test('GH-AC10 failed clone shows an alert and brings Clone back', async () => {
  h = await launchGh({ GH_STUB_CLONE_FAIL: 'me/secret' })
  await tab(h, 'GitHub')
  await h.page.getByRole('button', { name: 'Clone secret' }).click()
  await expect(gh('secret').getByRole('alert')).toHaveText('Clone failed: fatal: repository not found')
  await expect(h.page.getByRole('button', { name: 'Clone secret' })).toBeEnabled()
  expect(existsSync(join(h.reposRoot, 'secret'))).toBe(false)
})

test('a clone that fails while you are on another tab is still shown when you come back; once seen, it goes', async () => {
  h = await launchGh({ GH_STUB_CLONE_FAIL: 'me/secret', GH_STUB_CLONE_DELAY_MS: '700' })
  await tab(h, 'GitHub')
  await h.page.getByRole('button', { name: 'Clone secret' }).click()
  await tab(h, 'Projects')
  await expect.poll(() => cloneCalls().length).toBe(1)
  await sleep(1500) // it fails out of sight
  await tab(h, 'GitHub')
  await expect(gh('secret').getByRole('alert')).toHaveText('Clone failed: fatal: repository not found')
  await tab(h, 'Projects')
  await tab(h, 'GitHub')
  await expect(gh('secret')).toBeVisible()
  await expect(gh('secret').getByRole('alert')).toHaveCount(0)
})

test('GH-AC11 two rapid clones of one repo: one runs, the other is CLONE_IN_PROGRESS', async () => {
  h = await launchGh({ GH_STUB_CLONE_DELAY_MS: '800' })
  await tab(h, 'GitHub')
  await expect(h.page.locator('.ghcard')).toHaveCount(8)
  const r = await h.page.evaluate(() => Promise.all([window.agentControl.cloneGitHubRepo('me/omega'), window.agentControl.cloneGitHubRepo('me/omega')]))
  expect(r.filter((x) => x.ok)).toHaveLength(1)
  expect(r.filter((x) => !x.ok).map((x) => !x.ok && x.error.code)).toEqual(['CLONE_IN_PROGRESS'])
  expect(cloneCalls()).toHaveLength(1)
})

test('GH-AC12 forged ids are refused and spawn nothing', async () => {
  h = await launchGh()
  await tab(h, 'GitHub')
  await expect(h.page.locator('.ghcard')).toHaveCount(8)
  for (const id of ['../x', 'me/../../x', '/tmp/x', 'https://github.com/me/omega', 'other/omega', 42, 'me/.github']) {
    const r = await cloneApi(id)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(['UNKNOWN_GITHUB_REPO', 'INVALID_ARGUMENT', 'INVALID_REPO']).toContain(r.error.code)
  }
  expect(cloneCalls()).toHaveLength(0)
})

test('GH-AC13 folder created after the list loads: TARGET_EXISTS and the card re-lists blocked', async () => {
  h = await launchGh()
  await tab(h, 'GitHub')
  await expect(h.page.getByRole('button', { name: 'Clone omega' })).toBeVisible()
  mkdirSync(join(h.reposRoot, 'omega'))
  await h.page.getByRole('button', { name: 'Clone omega' }).click()
  await expect(gh('omega')).toContainText('A folder named omega is already in')
  await expect(h.page.getByRole('button', { name: 'Clone omega' })).toHaveCount(0)
  expect(cloneCalls()).toHaveLength(0)
})

test('GH-AC14 quit during a clone asks; Cancel keeps it, Quit kills it and exits', async () => {
  h = await launchGh({ GH_STUB_CLONE_DELAY_MS: '5000' })
  await tab(h, 'GitHub')
  await h.page.getByRole('button', { name: 'Clone omega' }).click()
  await expect.poll(() => cloneCalls().length).toBe(1)
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.requestQuit())
  await expect.poll(() => h.app.evaluate(() => (globalThis as any).__agentControlTest.quitDialog.shown as string[])).toEqual([expect.stringMatching(/^Quit and cancel 1 clones?\?$/)])
  await expect(h.page.getByRole('button', { name: 'Cloning omega' })).toBeDisabled()
  const running = () => { try { return execSync('pgrep -f "gh-bin/gh repo clone"').toString().trim() !== '' } catch { return false } }
  expect(running()).toBe(true)
  await h.app.evaluate(() => { (globalThis as any).__agentControlTest.quitDialog.answer = 'quit' })
  const closed = h.app.waitForEvent('close')
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.requestQuit())
  await closed
  await expect.poll(running).toBe(false)
})

test('GH extra: Esc from a project opened from GitHub goes back to the GitHub tab', async () => {
  h = await launchGh()
  await tab(h, 'GitHub')
  await h.page.locator('button.ghcard[aria-label="Open alpha"]').click() // the sidebar has its own hidden "Open alpha"
  await expect(h.page.locator('#project-h1')).toHaveText('alpha')
  await expect(h.page.locator('#project-h1')).toBeFocused()
  await h.page.keyboard.press('Escape')
  await expect(h1()).toHaveText('GitHub')
})

test('GH extra: clone finishes while on another tab; two different repos clone in parallel; note clears on reopen', async () => {
  h = await launchGh({ GH_STUB_CLONE_DELAY_MS: '1200' })
  await tab(h, 'GitHub')
  await h.page.getByRole('button', { name: 'Clone omega' }).click()
  await h.page.getByRole('button', { name: 'Clone secret' }).click()
  await expect(h.page.getByRole('button', { name: /^Cloning / })).toHaveCount(2)
  await tab(h, 'Projects')
  await expect.poll(() => existsSync(join(h.reposRoot, 'omega', '.git')) && existsSync(join(h.reposRoot, 'secret', '.git')), { timeout: 10_000 }).toBe(true)
  await expect.poll(async () => (await gtest(h)).opened.length).toBe(2)
  await tab(h, 'GitHub')
  await expect(h.page.getByRole('button', { name: 'Open omega', exact: true })).toBeVisible()
  await expect(h.page.getByRole('button', { name: 'Open secret', exact: true })).toBeVisible()
  await expect(h.page.locator('.ghcard').filter({ hasText: 'Cloned and added' })).toHaveCount(0)
  expect(cloneCalls()).toHaveLength(2)
})

test('GH lists: the tab opens on list cards; a list opens its repos, Back and Esc return to the lists', async () => {
  const lf = join(realpathSync(mkdtempSync(join(tmpdir(), 'ac-gh-'))), 'lists.json')
  const node = (name: string, ids: string[]) => ({ name, items: { nodes: ids.map((nameWithOwner) => ({ nameWithOwner })) } })
  writeFileSync(lf, JSON.stringify({ data: { viewer: { lists: { nodes: [node('Work', ['me/alpha', 'me/beta']), node('Empty', []), node('Tools', ['me/alpha', 'me/omega'])] } } } }))
  h = await launchGh({ GH_STUB_LISTS: lf })
  await h.page.setViewportSize({ width: 1280, height: 820 })
  await tab(h, 'GitHub')
  const listCard = (n: string) => h.page.getByRole('button', { name: `Open list ${n}`, exact: true })
  await expect(listCard('Work')).toContainText('2 repos')
  await expect(h.page.getByRole('button', { name: /^Open list / }).first()).toHaveAccessibleName('Open list All repos')
  await expect(listCard('All repos')).toContainText('8 repos')
  await expect(listCard('Tools')).toBeVisible()
  await expect(listCard('Not in a list')).toBeVisible()
  await expect(listCard('Empty')).toHaveCount(0)
  await expect(h.page.getByRole('button', { name: 'Open alpha' })).toHaveCount(0) // no repo cards on the lists page
  await sleep(500)
  await h.page.screenshot({ path: 'test-results/screens/github-lists.png' })

  await listCard('Tools').click()
  await expect(h.page.getByRole('heading', { level: 1, name: 'Tools' })).toBeVisible()
  await expect(h.page.getByRole('button', { name: 'Open alpha' })).toBeVisible()
  await expect(h.page.getByRole('button', { name: 'Clone omega' })).toBeVisible()
  await expect(h.page.getByRole('button', { name: 'Open beta' })).toHaveCount(0)
  await sleep(500)
  await h.page.screenshot({ path: 'test-results/screens/github-list.png' })

  // A repo opened from a list goes Back to that list
  await h.page.getByRole('button', { name: 'Open alpha' }).click()
  await expect(h.page.locator('#project-h1')).toBeVisible()
  await h.page.keyboard.press('Escape')
  await expect(h.page.getByRole('heading', { level: 1, name: 'Tools' })).toBeVisible()
  await h.page.keyboard.press('Escape')
  await expect(listCard('Work')).toBeVisible()

  await listCard('All repos').click()
  await expect(h.page.getByRole('button', { name: 'Open alpha' })).toBeVisible()
  await expect(h.page.getByRole('button', { name: 'Clone secret' })).toBeVisible()
  await h.page.keyboard.press('Escape')
  await listCard('Not in a list').click()
  await expect(h.page.getByRole('button', { name: 'Clone secret' })).toBeVisible()
  await expect(h.page.getByRole('button', { name: 'Open alpha' })).toHaveCount(0)
  await h.page.getByRole('button', { name: /All lists/ }).click()
  await expect(listCard('Tools')).toBeVisible()
})

test('GH lists: the lists call failing gives the flat grid, no sections and no error banner', async () => {
  h = await launchGh({ GH_STUB_MODE: 'listsfail' })
  await tab(h, 'GitHub')
  await expect(gh('alpha')).toBeVisible()
  await expect(gh('omega')).toBeVisible()
  await expect(h.page.getByRole('region', { name: /^Not in a list/ })).toHaveCount(0)
  await expect(h.page.locator('.lane h2')).toHaveCount(0)
  await expect(h.page.getByRole('alert')).toHaveCount(0)
  expect(ghLog(h).some((c) => c.argv[0] === 'api' && c.argv[1] === 'graphql' && c.argv.includes('-f'))).toBe(true)
})

test('GH lists: a clone in one list shows in the other; control chars and long names are cleaned', async () => {
  const lf = join(realpathSync(mkdtempSync(join(tmpdir(), 'ac-gh-'))), 'lists.json')
  const node = (name: string, ids: string[]) => ({ name, items: { nodes: ids.map((nameWithOwner) => ({ nameWithOwner })) } })
  writeFileSync(lf, JSON.stringify({ data: { viewer: { lists: { nodes: [node('Wo\u0007rk\n', ['me/omega']), node('T' + 'x'.repeat(300), ['me/omega']), node('\u0001\u0002', ['me/beta'])] } } } }))
  h = await launchGh({ GH_STUB_LISTS: lf })
  await tab(h, 'GitHub')
  await expect(h.page.getByRole('button', { name: 'Open list Not in a list', exact: true })).toBeVisible()
  const names = await h.page.getByRole('button', { name: /^Open list / }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')!))
  expect(names).toContain('Open list Work')
  expect(names.every((t) => t.length < 120)).toBe(true)
  expect(names.length).toBe(4) // All repos, Work, the long one, Not in a list; the control-only name is dropped
  await h.page.getByRole('button', { name: 'Open list Work', exact: true }).click()
  await h.page.getByRole('button', { name: 'Clone omega' }).click()
  await expect(h.page.getByRole('button', { name: 'Open omega' })).toBeVisible()
  await h.page.keyboard.press('Escape')
  await h.page.getByRole('button', { name: /^Open list Tx/ }).click()
  await expect(h.page.getByRole('button', { name: 'Open omega' })).toBeVisible()
  await expect(h.page.getByRole('button', { name: 'Clone omega' })).toHaveCount(0)
})
