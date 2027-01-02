// Round five A: git and copies (specs/round-five.md A1-A4). The git rules themselves: tests/unit/git-round-five.test.ts and copies.test.ts.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, closeApp, expandPanel, launchWith, refocus, sessions, sleep, tab, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

/** alpha on main with an upstream (a bare origin) and `other`, a second clone to push from. */
const start = async (change?: (a: string, other: string) => void) => {
  h = await launchWith({
    env: GIT_ENV,
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      const bare = join(f.tmp, 'origin.git'); mkdirSync(bare); git(bare, 'init', '-q', '--bare', '-b', 'main')
      git(a, 'init', '-q', '-b', 'main')
      writeFileSync(join(a, 'a.txt'), 'one\n'); writeFileSync(join(a, 'b.txt'), 'b\n')
      git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1'); git(a, 'remote', 'add', 'origin', bare); git(a, 'push', '-qu', 'origin', 'main')
      const other = join(f.tmp, 'other'); git(f.tmp, 'clone', '-q', bare, other)
      change?.(a, other)
    }
  })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  return { repo: join(h.reposRoot, 'alpha'), other: join(h.tmp, 'other') }
}
const btn = (name: string | RegExp) => h.page.getByRole('button', { name, exact: true })
const openAlpha = async () => { await tab(h, 'Projects'); await btn('Open alpha').click(); await expandPanel(h, 'Source control') }
const commits = () => h.page.getByRole('list', { name: 'Commits' })
const graphHead = () => h.page.getByRole('heading', { name: /^Graph/ })
/** Pull, from the Graph header (its buttons show on hover). */
const pull = async () => { await graphHead().hover(); await btn('Pull').click() }
const trashed = () => h.app.evaluate(() => (globalThis as any).__agentControlTest.files.trashed as string[])

test('A2 + A4: behind 2 shows ↓2 on the card and Pull ↓2; Pull fast-forwards; a Graph row opens its commit; a diverged Pull fails without a merge', async () => {
  const { repo, other } = await start((a, o) => {
    writeFileSync(join(o, 'a.txt'), 'two\n'); git(o, 'commit', '-qam', 'c2')
    writeFileSync(join(o, 'a.txt'), 'three\n'); writeFileSync(join(o, 'b.txt'), 'bee\n'); git(o, 'commit', '-qam', 'c3'); git(o, 'push', '-q')
    git(a, 'fetch', '-q')
  })
  await tab(h, 'Projects')
  await expect(btn('Open alpha').locator('.gitcount')).toHaveText('↓2')
  await openAlpha()
  await expect(commits()).toContainText('Incoming Changes') // the Graph lists what is not pulled yet
  await pull()
  await expect(btn('Commit')).toBeDisabled() // nothing left to sync
  await expect(commits()).not.toContainText('Incoming Changes')
  await expect(commits()).toContainText('c3')
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('three\n')

  // A4: the commit that changed two files, both under their headers; Esc closes it
  const head = git(repo, 'rev-parse', 'HEAD').trim(), short = head.slice(0, 7)
  await btn(`c3, commit ${short}`).hover()
  await btn(`Open changes of commit ${short}`).click()
  const view = h.page.getByRole('region', { name: `Commit c3 · ${short}`, exact: true })
  await expect(view.locator('.dl.hunk').filter({ hasText: /^[ab]\.txt$/ })).toHaveText(['a.txt', 'b.txt'])
  await expect(view.locator('.dl.add')).toHaveText(['1+three', '1+bee'])
  await h.page.keyboard.press('Escape')
  await expect(view).toHaveCount(0)
  await btn(`c3, commit ${short}`).click({ button: 'right' })
  await expect(h.page.getByRole('menuitem', { name: 'Copy Commit Hash' })).toBeVisible()
  await h.page.keyboard.press('Escape')
  await expect(h.page.getByRole('menu')).toHaveCount(0)
  for (const bad of ['zzzzzzz', head.slice(0, 6), 'HEAD', '0'.repeat(40)]) {
    expect(await h.page.evaluate((x) => window.agentControl.gitShow('default', 'alpha', x), bad)).toEqual({ state: 'invalid' })
  }

  // diverged: an error, no merge commit
  writeFileSync(join(repo, 'b.txt'), 'mine\n'); git(repo, 'commit', '-qam', 'mine')
  writeFileSync(join(other, 'a.txt'), 'four\n'); git(other, 'commit', '-qam', 'c4'); git(other, 'push', '-q'); git(repo, 'fetch', '-q')
  await refocus(h)
  await expect(btn('Sync Changes 1↓ 1↑')).toBeVisible()
  await pull()
  await expect(h.page.getByRole('region', { name: 'Source control' }).getByRole('alert')).toContainText(/fast-forward/i)
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('mine')
  expect(existsSync(join(repo, '.git', 'MERGE_HEAD'))).toBe(false)
})

test('A2: no upstream, no Pull; a chat in its own copy has no Pull either', async () => {
  const { repo } = await start((a) => git(a, 'branch', '--unset-upstream'))
  await openAlpha()
  await expect(btn('Publish Branch')).toBeVisible()
  await graphHead().hover()
  await expect(btn('Pull')).toBeDisabled()
  git(repo, 'branch', '-u', 'origin/main'); await refocus(h)
  await graphHead().hover()
  await expect(btn('Pull')).toBeEnabled()
  await sessions(h).getByRole('checkbox', { name: 'Own copy' }).check()
  await sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()
  await expect(h.page.locator('.incopy').first()).toBeVisible()
  await expandPanel(h, 'Source control')
  await expect(btn('Commit')).toBeVisible()
  await graphHead().hover()
  await expect(btn('Refresh graph')).toBeVisible()
  await expect(btn(/^(Pull|Push|Fetch From All Remotes)$/)).toHaveCount(0)
})

test('A3: Discard changes asks first; a modified and a staged file go back, an untracked one goes to the Trash, an unlisted path is refused', async () => {
  const { repo } = await start((a) => {
    writeFileSync(join(a, 'a.txt'), 'edited\n')
    writeFileSync(join(a, 'b.txt'), 'staged\n'); git(a, 'add', 'b.txt')
    writeFileSync(join(a, 'new.txt'), 'new\n')
  })
  await openAlpha()
  const ask = h.page.getByRole('dialog')
  await btn('a.txt, M').hover()
  await btn('Discard changes to a.txt').click()
  await expect(ask).toContainText("Are you sure you want to discard changes in 'a.txt'?")
  await ask.getByRole('button', { name: 'Cancel' }).click()
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('edited\n')
  await expect(btn('a.txt, M')).toBeVisible()

  await btn('a.txt, M').hover()
  await btn('Discard changes to a.txt').click()
  await ask.getByRole('button', { name: 'Discard File' }).click()
  await expect(btn('a.txt, M')).toHaveCount(0)
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n')

  await btn('b.txt, M, staged').click({ button: 'right' }) // a staged row is unstaged first, as in VS Code
  await h.page.getByRole('menuitem', { name: 'Unstage Changes' }).click()
  await btn('b.txt, M').click({ button: 'right' }) // the row's right-click
  await h.page.getByRole('menuitem', { name: 'Discard Changes' }).click()
  await ask.getByRole('button', { name: 'Discard File' }).click()
  await expect(btn('b.txt, M')).toHaveCount(0)
  expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('b\n')

  await btn('new.txt, U').hover()
  await btn('Discard changes to new.txt').click()
  await expect(ask).toContainText('Trash')
  await ask.getByRole('button', { name: 'Move to Trash' }).click()
  await expect(btn('new.txt, U')).toHaveCount(0)
  expect((await trashed()).map((f) => f.slice(f.lastIndexOf('/') + 1))).toEqual(['new.txt'])
  expect(existsSync(join(repo, 'new.txt'))).toBe(false)
  expect(git(repo, 'status', '--porcelain')).toBe('')

  for (const p of ['a.txt', '../a.txt', '.git/config', '']) {
    expect(await h.page.evaluate((x) => window.agentControl.gitDiscard('default', 'alpha', x), p)).toMatchObject({ ok: false })
  }
  expect(await trashed()).toHaveLength(1)
})

test('A1: a Merge the repo’s own uncommitted file blocks names it and offers Commit them first', async () => {
  const { repo } = await start()
  await tab(h, 'Projects'); await btn('Open alpha').click()
  await sessions(h).getByRole('checkbox', { name: 'Own copy' }).check()
  await sessions(h).getByRole('textbox', { name: 'Chat name' }).fill('work')
  await sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('work')
  const c = (await api.chats(h)).find((x) => x.title === 'work')!
  const state = async () => { const x = (await api.chats(h)).find((y) => y.id === c.id); return x && `${x.status} ${x.needsReason ?? ''}` }
  await expect.poll(async () => (await api.chats(h)).find((x) => x.id === c.id)?.noTyping).toBeFalsy()
  await api.write(h, c.id, ':work\n'); await expect.poll(state).toBe('working ')
  await api.write(h, c.id, ':stop\n'); await expect.poll(state).toBe('needs_you finished')
  const dir = join(repo, c.copy!.dir)
  writeFileSync(join(dir, 'a.txt'), 'theirs\n'); git(dir, 'commit', '-qam', 'work')
  writeFileSync(join(repo, 'a.txt'), 'mine\n')

  await sleep(700) // Merge takes no click until it has been still for half a second
  await btn('Merge work').click()
  await expect(h.page.getByRole('alert').filter({ hasText: 'Merge would overwrite' })).toHaveText('Merge would overwrite uncommitted changes in alpha:')
  await expect(h.page.getByRole('list', { name: 'Uncommitted files in the repo' })).toHaveText('a.txt')
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('mine\n')
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('c1')
  expect(git(dir, 'log', '-1', '--format=%s').trim()).toBe('work')

  await btn('Commit them first').click()
  await expect(h.page.locator('#project-h1')).toBeVisible()
  await expect(btn('Source control')).toHaveAttribute('aria-expanded', 'true')
  await expect(h.page.locator('.incopy')).toHaveCount(0) // the repo's own Source control, not the copy's
  await expect(btn('a.txt, M')).toBeVisible()
})
