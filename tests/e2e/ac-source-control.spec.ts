// Source control like VS Code's (specs/source-control-vscode.md). The git rules themselves: tests/unit/git-vscode.test.ts; the lanes: tests/unit/gitGraph.test.ts.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, closeApp, expandPanel, launchWith, refocus, sessions, tab, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

/** alpha on main with an upstream (a bare origin) and `other`, a second clone to push from. Opens alpha with Source control open. */
const start = async (change?: (a: string, other: string) => void) => {
  h = await launchWith({
    env: GIT_ENV,
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      const bare = join(f.tmp, 'origin.git'); mkdirSync(bare); git(bare, 'init', '-q', '--bare', '-b', 'main')
      git(a, 'init', '-q', '-b', 'main')
      mkdirSync(join(a, 'src/lib'), { recursive: true })
      writeFileSync(join(a, 'a.txt'), 'one\n'); writeFileSync(join(a, 'b.txt'), 'b\n'); writeFileSync(join(a, 'src/lib/util.ts'), 'export const x = 1\n'); writeFileSync(join(a, 'gone.txt'), 'g\n')
      git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1'); git(a, 'remote', 'add', 'origin', bare); git(a, 'push', '-qu', 'origin', 'main')
      const other = join(f.tmp, 'other'); git(f.tmp, 'clone', '-q', bare, other)
      change?.(a, other)
    }
  })
  await tab(h, 'Projects'); await btn('Open alpha').click(); await expandPanel(h, 'Source control')
  return { repo: join(h.reposRoot, 'alpha'), other: join(h.tmp, 'other') }
}
const btn = (name: string | RegExp) => h.page.getByRole('button', { name, exact: true })
const group = (name: string) => h.page.getByRole('group', { name, exact: true })
const ask = () => h.page.getByRole('dialog')
const item = (name: string) => h.page.getByRole('menuitem', { name, exact: true })
const status = (repo: string) => git(repo, 'status', '--porcelain').split('\n').filter(Boolean).sort()
const dirty = (a: string) => { writeFileSync(join(a, 'a.txt'), 'two\n'); writeFileSync(join(a, 'src/lib/util.ts'), 'export const x = 2\n'); rmSync(join(a, 'gone.txt')); writeFileSync(join(a, 'new.txt'), 'n\n') }
/** A row's or header's buttons show on hover. */
const act = async (over: string | RegExp, name: string) => { await btn(over).hover(); await btn(name).click() }

test('A1-A6: groups, row and group buttons, the row menu, and several rows at once', async () => {
  const { repo } = await start(dirty)
  // one group while nothing is staged; the deleted file's name is struck through and each letter is in its colour
  await expect(group('Changes').getByRole('button', { name: /, [MDU]$/ })).toHaveCount(4)
  await expect(group('Staged Changes')).toHaveCount(0)
  await expect(btn('Changes, 4 files')).toBeVisible()
  await expect(btn('gone.txt, D').locator('.gname')).toHaveCSS('text-decoration-line', 'line-through')
  await expect(btn('a.txt, M').locator('.gname')).toHaveCSS('text-decoration-line', 'none')
  const letter = (row: string) => h.page.locator('.gcrow', { has: btn(row) }).locator('.tstat')
  await expect(letter('a.txt, M')).toHaveCSS('color', 'rgb(229, 186, 125)')
  await expect(letter('new.txt, U')).toHaveCSS('color', 'rgb(115, 201, 145)')
  await expect(letter('gone.txt, D')).toHaveCSS('color', 'rgb(244, 135, 113)')
  await expect(btn('a.txt, M')).toHaveCSS('height', '22px')

  // a row's Stage, then its Unstage
  await act('a.txt, M', 'Stage a.txt')
  await expect(group('Staged Changes').getByRole('button', { name: 'a.txt, M, staged', exact: true })).toBeVisible()
  expect(status(repo)).toContain('M  a.txt')
  await act('a.txt, M, staged', 'Unstage a.txt')
  await expect(group('Staged Changes')).toHaveCount(0)
  expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('two\n')

  // ⌘-click picks a second row; a row button then acts on both
  await btn('a.txt, M').click()
  await btn('new.txt, U').click({ modifiers: ['Meta'] })
  await act('new.txt, U', 'Stage new.txt')
  await expect(group('Staged Changes').getByRole('button')).toHaveCount(3) // the header and two rows
  expect(status(repo)).toEqual([' D gone.txt', ' M src/lib/util.ts', 'A  new.txt', 'M  a.txt'])
  await btn('gone.txt, D').hover()
  await h.page.locator('.gitpanel').screenshot({ path: 'test-results/source-control-changes.png' })

  // the groups' own buttons
  await act('Staged Changes, 2 files', 'Unstage All Changes')
  await expect(group('Staged Changes')).toHaveCount(0)
  await act('Changes, 4 files', 'Stage All Changes')
  await expect(btn('Changes, 0 files')).toBeVisible() // Changes stays, empty
  await act('Staged Changes, 4 files', 'Open Staged Changes')
  await expect(h.page.getByRole('region', { name: 'Staged changes', exact: true }).locator('.dl.hunk').filter({ hasNotText: '@@' })).toHaveText(['a.txt', 'gone.txt', 'new.txt', 'src/lib/util.ts'])
  await h.page.keyboard.press('Escape')
  await act('Staged Changes, 4 files', 'Unstage All Changes')

  // the row's menu: Open File, and Add to .gitignore
  await btn('new.txt, U').click({ button: 'right' })
  await expect(h.page.getByRole('menuitem')).toHaveText(['Open Changes', 'Open File', 'Discard Changes', 'Stage Changes', 'Add to .gitignore', 'Reveal in Finder'])
  await item('Add to .gitignore').click()
  await expect(btn('.gitignore, U')).toBeVisible()
  await expect(btn('new.txt, U')).toHaveCount(0)
  expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('/new.txt\n')
  await act('a.txt, M', 'Open file a.txt')
  await expect(h.page.locator('.ppath')).toHaveText('a.txt')
  await h.page.keyboard.press('Escape')

  // ↓ moves from the header to the first row
  await btn('Changes, 4 files').focus()
  await h.page.keyboard.press('ArrowDown')
  await expect(btn('.gitignore, U')).toBeFocused()
})

test('A7: discarding several rows asks once, in VS Code’s words; a deleted file is restored', async () => {
  const { repo } = await start(dirty)
  await act('gone.txt, D', 'Discard changes to gone.txt')
  await expect(ask()).toContainText("Are you sure you want to restore 'gone.txt'?")
  await ask().getByRole('button', { name: 'Restore File' }).click()
  await expect(btn('gone.txt, D')).toHaveCount(0)
  expect(existsSync(join(repo, 'gone.txt'))).toBe(true)

  await act('Changes, 3 files', 'Discard All Changes')
  await expect(ask()).toContainText('Are you sure you want to discard ALL changes in 3 files?')
  await ask().getByRole('button', { name: 'Cancel' }).click()
  expect(status(repo)).toHaveLength(3)
  await act('Changes, 3 files', 'Discard All Changes')
  await ask().getByRole('button', { name: 'Discard All 3 Files' }).click()
  await expect(btn('Changes, 0 files')).toBeVisible()
  expect(status(repo)).toEqual([])
  expect(existsSync(join(repo, 'new.txt'))).toBe(false) // the untracked one went to the Trash
})

test('A9-A12: the message box grows; Commit asks when nothing is staged; Amend, Commit & Push and Sync', async () => {
  const { repo, other } = await start(dirty)
  const msg = h.page.getByRole('textbox', { name: 'Commit message' })
  await expect(msg).toHaveAttribute('placeholder', 'Message (⌘Enter to commit on "main")')
  await expect(msg).toHaveCSS('height', '26px')
  await msg.fill('one\ntwo\nthree')
  expect((await msg.boundingBox())!.height).toBeGreaterThan(60)
  await msg.fill('first')

  // nothing staged: Never stops offering, and only staged changes count from then on
  await btn('Commit').click()
  await expect(ask()).toContainText('There are no staged changes to commit.')
  await ask().getByRole('button', { name: 'Never' }).click()
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('c1')
  await expect(btn('Commit')).toBeDisabled()
  await act('a.txt, M', 'Stage a.txt')
  await expect(btn('Commit')).toBeEnabled()
  await msg.press('Meta+Enter')
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s').trim()).toBe('first')
  await expect(msg).toHaveValue('')
  expect(status(repo)).toHaveLength(3) // only the staged file went in

  // Commit (Amend) with no message keeps the last one; Commit & Push pushes
  await act('new.txt, U', 'Stage new.txt')
  await btn('More Actions...').click()
  await expect(h.page.getByRole('menuitem')).toHaveText(['Commit', 'Commit (Amend)', 'Commit & Push', 'Commit & Sync'])
  await item('Commit (Amend)').click()
  await expect.poll(() => git(repo, 'show', '--stat', '--format=%s', 'HEAD')).toContain('new.txt')
  expect(git(repo, 'log', '--format=%s').trim().split('\n')).toEqual(['first', 'c1'])
  await act('src/lib/util.ts, M', 'Stage src/lib/util.ts')
  await msg.fill('second')
  await btn('More Actions...').click()
  await item('Commit & Push').click()
  await expect.poll(() => git(join(h.tmp, 'origin.git'), 'log', '-1', '--format=%s', 'main').trim()).toBe('second')

  // behind 1: Sync Changes asks the first time, then pulls
  writeFileSync(join(other, 'b.txt'), 'theirs\n'); git(other, 'pull', '-q'); git(other, 'commit', '-qam', 'theirs'); git(other, 'push', '-q'); git(repo, 'fetch', '-q')
  await act('gone.txt, D', 'Stage gone.txt'); await msg.fill('third'); await msg.press('Meta+Enter') // nothing left that could be committed
  await refocus(h)
  await btn('Sync Changes 1↓ 1↑').click()
  await expect(ask()).toContainText('This action will pull and push commits from and to "origin/main".')
  await ask().getByRole('button', { name: 'OK', exact: true }).click()
  await expect(h.page.getByRole('region', { name: 'Source control' }).getByRole('alert')).toContainText(/fast-forward/i) // diverged: nothing is merged or pushed
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('third')
})

test('A13: tree view folds folders and acts on a folder; the choice is remembered', async () => {
  const { repo } = await start(dirty)
  const more = async (name: string) => { await h.page.getByRole('heading', { name: /^Changes/ }).hover(); await btn('Views and More Actions...').click(); await h.page.getByRole('menuitemradio', { name }).click() }
  await expect(btn('src/lib/util.ts, M').locator('.gdir')).toHaveText('src/lib')
  await more('View as Tree')
  await expect(btn('src/lib')).toHaveAttribute('aria-expanded', 'true') // one row for the chain
  await expect(btn('src/lib/util.ts, M').locator('.gdir')).toHaveCount(0)
  await btn('src/lib').click()
  await expect(btn('src/lib/util.ts, M')).toHaveCount(0)
  await act('src/lib', 'Stage everything in src/lib')
  await expect.poll(() => status(repo)).toContain('M  src/lib/util.ts')
  expect(await h.page.evaluate(() => localStorage.getItem('ac:git:view'))).toBe('tree')
  await more('View as List')
  await more('Sort Changes by Name')
  await expect(group('Changes').locator('.gname')).toHaveText(['a.txt', 'gone.txt', 'new.txt'])
})

test('B: the Graph draws lanes, marks Incoming and Outgoing, expands a commit to its files, and pages', async () => {
  const { repo } = await start((a, o) => {
    writeFileSync(join(o, 'b.txt'), 'theirs\n'); git(o, 'commit', '-qam', 'theirs'); git(o, 'push', '-q'); git(a, 'fetch', '-q')
    for (let i = 0; i < 55; i++) git(a, 'commit', '-q', '--allow-empty', '-m', `e${i}`)
    writeFileSync(join(a, 'a.txt'), 'mine\n'); writeFileSync(join(a, 'new.txt'), 'n\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'mine')
  })
  const commits = h.page.getByRole('list', { name: 'Commits' })
  const head = git(repo, 'rev-parse', 'HEAD').trim(), short = head.slice(0, 7)
  await expect(commits.locator('.gc').first()).toContainText('Outgoing Changes')
  await expect(commits.locator('.gc.head')).toContainText('mine')
  await expect(commits.locator('.gc.head .gpill')).toHaveText('main') // the branch's pill
  await expect(commits.locator('.gc.head svg circle')).toHaveCount(2) // HEAD: a ring
  await expect(btn(`mine, commit ${short}`)).toHaveCSS('height', '22px')

  // click: its files; a file: that file's diff in the commit; Open Changes: the whole commit
  await btn(`mine, commit ${short}`).click()
  const files = h.page.getByRole('list', { name: `Files changed in commit ${short}` })
  await expect(files.getByRole('button')).toHaveCount(2)
  await btn(`new.txt, A, in commit ${short}`).click()
  const one = h.page.getByRole('region', { name: `Commit new.txt · ${short}`, exact: true })
  await expect(one.locator('.dl.add .dt')).toHaveText(['n'])
  await h.page.keyboard.press('Escape')
  await act(`mine, commit ${short}`, `Open changes of commit ${short}`)
  await expect(h.page.getByRole('region', { name: `Commit mine · ${short}`, exact: true }).locator('.dl.add .dt')).toHaveText(['mine', 'n'])
  await h.page.keyboard.press('Escape')
  await btn(`mine, commit ${short}`).click()
  await expect(files).toHaveCount(0)

  // the hover card
  await btn(`mine, commit ${short}`).hover()
  await expect(h.page.getByRole('tooltip')).toContainText('2 files changed, +2 −1')

  // the rest of the history loads when the list's end scrolls into view, down to the commit both sides share, with Incoming above it
  await expect(commits).not.toContainText('c1')
  await commits.locator('.gnote').last().scrollIntoViewIfNeeded()
  await expect(commits).toContainText('c1')
  await expect(commits).toContainText('Incoming Changes')
  await expect(commits.locator('.gc', { hasText: 'theirs' }).locator('.gpill')).toHaveText('origin/main')

  // the header: Fetch, Pull, Push, and Go to Current History Item
  await h.page.getByRole('heading', { name: /^Graph/ }).hover()
  await expect(btn('Fetch From All Remotes')).toBeEnabled()
  await expect(btn('Push')).toBeEnabled()
  await btn('Go to Current History Item').click()
  await expect(btn(`mine, commit ${short}`)).toBeFocused()
  await h.page.screenshot({ path: 'test-results/source-control.png' })
})

// ---- QA: real-world states (specs/source-control-vscode.md A, B, D)
const panel = () => h.page.getByRole('region', { name: 'Source control' })
const msgBox = () => h.page.getByRole('textbox', { name: 'Commit message' })
const headHover = (name: 'Changes' | 'Graph') => h.page.getByRole('heading', { name: new RegExp(`^${name}`) }).hover()

test('D: a repo with no commits and no remote: Stage, Unstage, empty Graph, Amend says why', async () => {
  const { repo } = await start((a) => { rmSync(join(a, '.git'), { recursive: true }); git(a, 'init', '-q', '-b', 'main') })
  await expect(panel()).toContainText('No commits yet.')
  await expect(btn('Publish Branch')).toHaveCount(0)
  await act('a.txt, U', 'Stage a.txt')
  await expect(btn('a.txt, A, staged')).toBeVisible()
  await act('a.txt, A, staged', 'Unstage a.txt')
  await expect(btn('a.txt, U')).toBeVisible()
  expect(existsSync(join(repo, 'a.txt'))).toBe(true)
  await act('a.txt, U', 'Stage a.txt')
  await expect(btn('a.txt, A, staged')).toBeVisible() // a menu opened before the reread keeps the old rows
  await headHover('Graph')
  await expect(btn('Push')).toBeDisabled()
  await expect(btn('Fetch From All Remotes')).toBeDisabled()
  await btn('More Actions...').click()
  await item('Commit (Amend)').click()
  await expect(panel().getByRole('alert')).toContainText(/nothing to amend/i)
  await msgBox().fill('root'); await msgBox().press('Meta+Enter')
  await expect(h.page.getByRole('list', { name: 'Commits' })).toContainText('root')
})

test('A10: detached HEAD offers no Publish or Sync; a branch with no upstream offers Publish Branch', async () => {
  const { repo } = await start((a) => { git(a, 'checkout', '-q', '--detach') })
  await expect(msgBox()).toHaveAttribute('placeholder', 'Message (⌘Enter to commit)')
  await expect(btn('Commit')).toBeDisabled()
  await expect(btn('Publish Branch')).toHaveCount(0)
  git(repo, 'checkout', '-q', '-b', 'feature'); await refocus(h)
  await btn('Publish Branch').click()
  await expect.poll(() => git(repo, 'for-each-ref', '--format=%(upstream:short)', 'refs/heads/feature').trim()).toBe('origin/feature')
  await expect(btn('Commit')).toBeDisabled()
})

const conflicted = (a: string) => {
  git(a, 'checkout', '-q', '-b', 'x'); writeFileSync(join(a, 'a.txt'), 'x\n'); git(a, 'commit', '-qam', 'x side')
  git(a, 'checkout', '-q', 'main'); writeFileSync(join(a, 'a.txt'), 'mine\n'); git(a, 'commit', '-qam', 'main side')
  try { git(a, 'merge', '-q', 'x') } catch { /* the conflict wanted */ }
}

test('A1, A3, A5, A8: a merge conflict has its own group, a ! letter, and staging asks', async () => {
  const { repo } = await start(conflicted)
  await expect(group('Merge Changes').getByRole('button', { name: 'a.txt, !', exact: true })).toBeVisible()
  await expect(h.page.locator('.gcrow', { has: btn('a.txt, !') }).locator('.tstat')).toHaveAttribute('title', 'Conflict')
  await expect(btn('Discard changes to a.txt')).toHaveCount(0)
  await btn('a.txt, !').click({ button: 'right' })
  await expect.soft(h.page.getByRole('menuitem'), 'A5: merge row menu').toHaveText(['Open Changes', 'Open File', 'Stage Changes', 'Reveal in Finder'])
  await h.page.keyboard.press('Escape')
  writeFileSync(join(repo, 'a.txt'), 'both\n')
  await act('a.txt, !', 'Stage a.txt')
  await expect(ask()).toContainText('Are you sure you want to stage a.txt with merge conflicts?')
  await ask().getByRole('button', { name: 'Yes' }).click()
  await expect(group('Merge Changes')).toHaveCount(0)
  await msgBox().fill('merged'); await msgBox().press('Meta+Enter')
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s').trim()).toBe('merged')
})

test('D: a merge resolved to our side can still be committed', async () => {
  const { repo } = await start(conflicted)
  writeFileSync(join(repo, 'a.txt'), 'mine\n')
  await act('a.txt, !', 'Stage a.txt')
  await ask().getByRole('button', { name: 'Yes' }).click()
  await expect(group('Merge Changes')).toHaveCount(0)
  expect(existsSync(join(repo, '.git/MERGE_HEAD'))).toBe(true)
  await msgBox().fill('merged')
  await expect(btn('Commit'), 'a merge in progress must be committable').toBeEnabled()
})

test('A3, A7: discarding the Changes row of a staged-and-modified file keeps what is staged', async () => {
  const { repo } = await start((a) => { writeFileSync(join(a, 'a.txt'), 'staged\n'); git(a, 'add', 'a.txt'); writeFileSync(join(a, 'a.txt'), 'later\n') })
  await expect(group('Staged Changes').getByRole('button', { name: 'a.txt, M, staged', exact: true })).toBeVisible()
  await act('a.txt, M', 'Discard changes to a.txt')
  await expect(ask()).toContainText("Are you sure you want to discard changes in 'a.txt'?")
  await ask().getByRole('button', { name: 'Discard File' }).click()
  await expect(btn('a.txt, M')).toHaveCount(0)
  expect({ disk: readFileSync(join(repo, 'a.txt'), 'utf8'), status: status(repo) }).toEqual({ disk: 'staged\n', status: ['M  a.txt'] })
})

test('A2, A4: a staged rename shows R and unstages cleanly', async () => {
  const { repo } = await start((a) => { git(a, 'mv', 'b.txt', 'renamed.txt') })
  await expect(h.page.locator('.gcrow', { has: btn('renamed.txt, R, staged') }).locator('.tstat')).toHaveAttribute('title', 'Index Renamed')
  await act('renamed.txt, R, staged', 'Unstage renamed.txt')
  await expect(group('Staged Changes')).toHaveCount(0)
  expect(status(repo)).toEqual([' D b.txt', '?? renamed.txt'])
})

test('A11: the question has three answers, Esc commits nothing, Always stops asking', async () => {
  const { repo } = await start(dirty)
  await msgBox().fill('one'); await btn('Commit').click()
  await expect(ask().getByRole('button')).toHaveText(['Cancel', 'Never', 'Always', 'Yes'])
  await h.page.screenshot({ path: 'test-results/sc-question.png' })
  await h.page.keyboard.press('Escape')
  expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('c1')
  await btn('Commit').click(); await ask().getByRole('button', { name: 'Always' }).click()
  await expect.poll(() => status(repo)).toEqual([])
  expect(await h.page.evaluate(() => localStorage.getItem('ac:git:smartCommit'))).toBe('always')
  writeFileSync(join(repo, 'a.txt'), 'three\n'); await refocus(h)
  await expect(btn('a.txt, M')).toBeVisible() // or the click can land on the same button as it turns into Sync Changes
  await msgBox().fill('two'); await btn('Commit').click()
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s').trim()).toBe('two')
  await expect(ask()).toHaveCount(0)
})

test('keyboard: a header menu opens with Enter, arrows move in it, Esc returns to its button', async () => {
  await start(dirty)
  await btn('Changes').focus()
  for (let i = 0; i < 4 && !(await h.page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Views and More Actions...')); i++) await h.page.keyboard.press('Tab')
  await expect(btn('Views and More Actions...')).toBeFocused()
  await h.page.keyboard.press('Enter')
  await expect(item('Open All Changes')).toBeFocused()
  await h.page.keyboard.press('ArrowDown')
  await expect.soft(h.page.getByRole('menuitemradio', { name: 'View as List' }), '↓ in the menu').toBeFocused()
  await h.page.keyboard.press('Escape')
  await expect(h.page.getByRole('menu')).toHaveCount(0)
  await expect(btn('Views and More Actions...'), 'Esc returns focus').toBeFocused()
})

test('keyboard: Esc on the More Actions and row menus returns focus', async () => {
  await start(dirty)
  await btn('More Actions...').focus(); await h.page.keyboard.press('Enter')
  await expect(item('Commit')).toBeFocused()
  await h.page.screenshot({ path: 'test-results/sc-more-actions.png' })
  await h.page.keyboard.press('Escape')
  await expect(btn('More Actions...')).toBeFocused()
  await btn('a.txt, M').click({ button: 'right' })
  await h.page.screenshot({ path: 'test-results/sc-row-menu.png' })
  await h.page.keyboard.press('Escape')
  await expect(btn('a.txt, M')).toBeFocused()
})

test('long names and many files stay inside the narrow pane', async () => {
  const long = 'a-very-long-file-name-'.repeat(8) + '.ts'
  await start((a) => { mkdirSync(join(a, 'src/lib/deeply/nested/folder'), { recursive: true }); writeFileSync(join(a, 'src/lib/deeply/nested/folder', long), 'x\n'); for (let i = 0; i < 300; i++) writeFileSync(join(a, `f${String(i).padStart(3, '0')}.txt`), 'x\n') })
  await expect(btn('Changes, 301 files')).toBeVisible()
  const row = btn(`src/lib/deeply/nested/folder/${long}, U`)
  await row.scrollIntoViewIfNeeded(); await row.hover()
  const p = (await h.page.locator('.gitpanel').boundingBox())!
  for (const b of [btn(`Stage src/lib/deeply/nested/folder/${long}`), h.page.locator('.gcrow', { has: row }).locator('.tstat')]) {
    await expect(b).toBeVisible()
    const r = (await b.boundingBox())!
    expect(r.x + r.width).toBeLessThanOrEqual(p.x + p.width + 0.5)
  }
  await act('Changes, 301 files', 'Stage All Changes')
  await expect(btn('Staged Changes, 301 files')).toBeVisible({ timeout: 15_000 })
})

const merged = (a: string) => {
  git(a, 'checkout', '-q', '-b', 'topic'); writeFileSync(join(a, 't.txt'), 't\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'topic work')
  git(a, 'checkout', '-q', 'main'); writeFileSync(join(a, 'b.txt'), 'm\n'); git(a, 'commit', '-qam', 'main work')
  git(a, 'merge', '-q', '--no-ff', 'topic', '-m', 'merge topic'); git(a, 'push', '-q')
  writeFileSync(join(a, 'a.txt'), 'x\n'); git(a, 'commit', '-qam', 'unpushed with a rather long subject line that must be cut', '-m', 'and a body line')
}

test('B2-B6: a merge draws two lanes; tree view; the card never covers the commit menu', async () => {
  await start((a) => { merged(a); dirty(a) })
  const commits = h.page.getByRole('list', { name: 'Commits' })
  const m = commits.getByRole('button', { name: /^merge topic, commit/ })
  await expect(m.locator('svg circle')).toHaveCount(2)
  await headHover('Changes'); await btn('Views and More Actions...').click(); await h.page.getByRole('menuitemradio', { name: 'View as Tree' }).click()
  await btn('src/lib').hover()
  await h.page.screenshot({ path: 'test-results/sc-tree-graph.png' })
  await m.hover()
  await expect(h.page.getByRole('tooltip')).toBeVisible()
  await m.click({ button: 'right' })
  await expect(h.page.getByRole('menuitem')).toHaveText(['Open Changes', 'Copy Commit Hash', 'Copy Commit Message'])
  await h.page.waitForTimeout(700)
  await h.page.screenshot({ path: 'test-results/sc-commit-menu.png' })
  const covered = await h.page.evaluate(() => {
    const card = document.querySelector('.ghover'), menu = document.querySelector('[role=menu]')!
    if (!card) return false
    const a = card.getBoundingClientRect(), b = menu.getBoundingClientRect()
    const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    return overlap && Number(getComputedStyle(card).zIndex) > Number(getComputedStyle(menu).zIndex)
  })
  expect(covered, 'the hover card is drawn over the open context menu').toBe(false)
})

test('B6: no hover card comes back over the menu when the pointer returns to the row', async () => {
  await start(merged)
  const b = (await h.page.getByRole('button', { name: /^unpushed .*, commit/ }).boundingBox())!
  const x = b.x + b.width * 0.9, y = b.y + b.height / 2
  await h.page.mouse.click(x, y, { button: 'right' })
  await h.page.mouse.move(x + 40, y + 40, { steps: 5 }) // into the menu
  await h.page.mouse.move(x - 30, y, { steps: 5 }) // and back over the row, the menu still open
  await h.page.waitForTimeout(900) // the card's delay is 500ms
  await expect(h.page.getByRole('menu')).toBeVisible()
  await expect(h.page.getByRole('tooltip')).toHaveCount(0)
})

test('B6: Copy Commit Message copies the whole message', async () => {
  await start(merged)
  await h.page.evaluate(() => { navigator.clipboard.writeText = async (t) => { (window as any).__copied = t } }) // never the user's clipboard
  await h.page.getByRole('button', { name: /^unpushed .*, commit/ }).click({ button: 'right' })
  await item('Copy Commit Message').click()
  await expect.poll(() => h.page.evaluate(() => (window as any).__copied)).toContain('and a body line')
})

test('A10, B8: a chat’s own copy has no Fetch, Pull, Push, Sync or Publish', async () => {
  const { repo } = await start()
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  await sessions(h).getByRole('checkbox', { name: 'Own copy' }).check()
  await sessions(h).getByRole('textbox', { name: 'Chat name' }).fill('one')
  await sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('one')
  const dir = join(repo, (await api.chats(h)).find((x) => x.title === 'one')!.copy!.dir)
  await expect(h.page.locator('.copybar')).toBeVisible()
  await expandPanel(h, 'Source control')
  writeFileSync(join(dir, 'a.txt'), 'copy\n'); await refocus(h)
  await btn('More Actions...').click()
  await expect(h.page.getByRole('menuitem')).toHaveText(['Commit', 'Commit (Amend)'])
  await h.page.keyboard.press('Escape')
  await headHover('Graph')
  await expect(btn('Go to Current History Item')).toBeVisible()
  for (const n of ['Fetch From All Remotes', 'Pull', 'Push', 'Publish Branch, from the Graph header', 'Publish Branch']) await expect(btn(n)).toHaveCount(0)
  await msgBox().fill('in copy'); await btn('Commit').click()
  await ask().getByRole('button', { name: 'Yes' }).click()
  await expect.poll(() => git(dir, 'log', '-1', '--format=%s').trim()).toBe('in copy')
  await expect(btn('Commit')).toBeDisabled()
})

test('A3: discarding after an emptied file was staged and edited again keeps the staged version', async () => {
  const { repo } = await start((a) => { writeFileSync(join(a, 'a.txt'), ''); git(a, 'add', 'a.txt'); writeFileSync(join(a, 'a.txt'), 'later\n') })
  await act('a.txt, M', 'Discard changes to a.txt')
  await ask().getByRole('button', { name: 'Discard File' }).click()
  await expect(btn('a.txt, M')).toHaveCount(0)
  expect({ disk: readFileSync(join(repo, 'a.txt'), 'utf8'), status: status(repo) }).toEqual({ disk: '', status: ['M  a.txt'] })
})

test('A7: a file removed from the index and rewritten is offered to the Trash, not as a discard', async () => {
  await start((a) => { git(a, 'rm', '-q', '--cached', 'a.txt'); writeFileSync(join(a, 'a.txt'), 'rewritten\n') })
  await act('a.txt, U', 'Discard changes to a.txt')
  await expect(ask()).toContainText("DELETE the following untracked file: 'a.txt'")
  await expect(ask().getByRole('button', { name: 'Move to Trash' })).toBeVisible()
  await ask().getByRole('button', { name: 'Cancel' }).click()
})

test('D: Commit concludes a merge with nothing staged and leaves other edits unstaged', async () => {
  const { repo } = await start(conflicted)
  writeFileSync(join(repo, 'a.txt'), 'mine\n')
  await act('a.txt, !', 'Stage a.txt')
  await ask().getByRole('button', { name: 'Yes' }).click()
  await expect(group('Merge Changes')).toHaveCount(0)
  writeFileSync(join(repo, 'b.txt'), 'unrelated\n'); await refocus(h)
  await expect(btn('b.txt, M')).toBeVisible()
  await msgBox().fill('concluded'); await btn('Commit').click()
  await expect.poll(() => git(repo, 'log', '-1', '--format=%s').trim()).toBe('concluded')
  expect({ merge: existsSync(join(repo, '.git/MERGE_HEAD')), status: status(repo) }).toEqual({ merge: false, status: [' M b.txt'] })
})
