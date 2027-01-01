import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, closeApp, expandPanel, launchWith, newChatIn, refocus, tab, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const start = async (change: (a: string) => void) => {
  h = await launchWith({
    env: GIT_ENV,
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      const bare = join(f.tmp, 'origin.git'); mkdirSync(bare); git(bare, 'init', '-q', '--bare')
      git(a, 'init', '-q', '-b', 'main')
      writeFileSync(join(a, 'a.txt'), 'one\ntwo\n'); writeFileSync(join(a, 'gone.txt'), 'bye\n'); writeFileSync(join(a, 'old.txt'), 'p\nq\nr\n')
      git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1'); git(a, 'remote', 'add', 'origin', bare); git(a, 'push', '-qu', 'origin', 'main')
      change(a)
    }
  })
  return join(h.reposRoot, 'alpha')
}
const row = (name: string) => h.page.getByRole('button', { name, exact: true })
const diff = (name: string) => h.page.getByRole('region', { name: `Diff of ${name}`, exact: true })

test('a Changes row opens its diff: staged, unstaged, untracked, deleted, renamed, binary, too long', async () => {
  await start((a) => {
    renameSync(join(a, 'old.txt'), join(a, 'moved.txt')); git(a, 'add', 'old.txt', 'moved.txt')
    writeFileSync(join(a, 'a.txt'), 'one\n2\n'); git(a, 'add', 'a.txt'); writeFileSync(join(a, 'a.txt'), 'one\n3\n')
    rmSync(join(a, 'gone.txt'))
    writeFileSync(join(a, 'new.txt'), '<b>hi</b>\n'); writeFileSync(join(a, 'bin.dat'), Buffer.from([0, 1])); writeFileSync(join(a, 'big.txt'), 'some text\n'.repeat(40_000))
  })
  await tab(h, 'Projects')
  await row('Open alpha').click()
  await expandPanel(h, 'Source control')

  await row('a.txt, M, staged').click()
  await expect(diff('a.txt, staged').locator('.dl.del')).toHaveText('2-two')
  await expect(diff('a.txt, staged').locator('.dl.add')).toHaveText('2+2')
  await row('a.txt, M').click()
  await expect(diff('a.txt').locator('.dl.del')).toHaveText('2-2')
  await expect(diff('a.txt').locator('.dl.add')).toHaveText('2+3')
  await h.page.screenshot({ path: join(h.tmp, 'diff.png') })
  console.log('screenshot', join(h.tmp, 'diff.png'))

  await diff('a.txt').getByRole('button', { name: 'Open file' }).click()
  await expect(h.page.locator('pre.code')).toHaveText('one\n3\n')
  await expect(diff('a.txt')).toHaveCount(0)

  await row('new.txt, U').click()
  await expect(diff('new.txt').locator('.dl.add')).toHaveText('1+<b>hi</b>')
  await row('gone.txt, D').click()
  await expect(diff('gone.txt').locator('.dl.del')).toHaveText('1-bye')
  await expect(diff('gone.txt').getByRole('button', { name: 'Open file' })).toHaveCount(0)
  await row('moved.txt, R, staged').click()
  await expect(diff('moved.txt, staged').locator('.code')).toHaveText('old.txt → moved.txt')
  await row('bin.dat, U').click()
  await expect(diff('bin.dat')).toContainText('Binary file, not shown.')
  await row('big.txt, U').click()
  await expect(diff('big.txt')).toContainText('Showing the first 256 KB of this diff.')
  await diff('big.txt').getByRole('button', { name: /^Close/ }).click()
  await expect(h.page.locator('#project-h1')).toBeVisible()
})

test('the diff follows the panel; Esc closes it and focus goes back; unsaved edits ask first', async () => {
  const a = await start((d) => writeFileSync(join(d, 'a.txt'), 'one\n2\n'))
  await tab(h, 'Projects')
  await row('Open alpha').click()
  await expandPanel(h, 'Files'); await expandPanel(h, 'Source control')
  await row('a.txt, M').focus(); await h.page.keyboard.press('Enter')
  await expect(diff('a.txt').locator('.dl.add')).toHaveText('2+2')
  writeFileSync(join(a, 'a.txt'), 'one\nnewer\n'); await refocus(h)
  await expect(diff('a.txt').locator('.dl.add')).toHaveText('2+newer')
  git(a, 'checkout', '-q', 'a.txt'); await refocus(h)
  await expect(diff('a.txt')).toContainText('Nothing has changed here any more.')
  writeFileSync(join(a, 'a.txt'), 'one\n2\n'); await refocus(h)
  await expect(diff('a.txt').locator('.dl.add')).toHaveText('2+2')
  await h.page.keyboard.press('Escape')
  await expect(diff('a.txt')).toHaveCount(0)
  await expect(h.page.locator('#project-h1')).toBeVisible() // closed the diff, did not go Back
  await expect(row('a.txt, M')).toBeFocused()

  await h.page.getByRole('treeitem', { name: 'a.txt' }).click()
  await row('Edit file').click()
  await h.page.getByRole('textbox', { name: 'File contents' }).fill('edited\n')
  await row('a.txt, M').click()
  await expect(h.page.getByRole('button', { name: 'Discard', exact: true })).toBeVisible()
  await expect(diff('a.txt')).toHaveCount(0)
  await h.page.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(diff('a.txt')).toBeVisible()
})

test('a diff over a chat: Esc returns to its terminal', async () => {
  await start((d) => writeFileSync(join(d, 'a.txt'), 'one\n2\n'))
  await newChatIn(h, 'alpha', undefined, 'my chat')
  await expect(h.page.locator('.xterm').first()).toBeVisible()
  await expandPanel(h, 'Source control')
  await row('a.txt, M').click()
  await expect(diff('a.txt')).toBeVisible()
  await expect(h.page.locator('.xterm').first()).toBeHidden()

  await diff('a.txt').locator('.diff').evaluate((d) => { const t = d.querySelectorAll('.dl:not(.hunk) .dt'); getSelection()!.setBaseAndExtent(t[0], 0, t[t.length - 1], t[t.length - 1].childNodes.length) })
  await h.page.getByRole('button', { name: 'Send to chat' }).click()
  await expect(diff('a.txt')).toHaveCount(0)
  const id = (await api.chats(h))[0].id
  await expect.poll(async () => (await api.scrollback(h, id)).data).toMatch(/\[200~a\.txt:1-2\r?\n[\s\S]*one\r?\n[\s\S]*2\^\[\[201~/) // no line numbers or signs in it

  await row('a.txt, M').click()
  await expect(diff('a.txt')).toBeVisible()
  await h.page.keyboard.press('Escape')
  await expect(diff('a.txt')).toHaveCount(0)
  await expect(h.page.locator('.xterm-helper-textarea').first()).toBeFocused()
})

test('project cards show uncommitted and unpushed work, and refresh on focus', async () => {
  const a = await start((d) => { git(d, 'commit', '-q', '--allow-empty', '-m', 'c2'); writeFileSync(join(d, 'a.txt'), 'x\n'); writeFileSync(join(d, 'n.txt'), 'x\n') })
  await tab(h, 'Projects')
  await expect(row('Open alpha')).toContainText('2 changed · 1 to push')
  await expect(row('Open Beta').locator('.gitcount')).toHaveCount(0) // git can't read it
  await h.page.screenshot({ path: join(h.tmp, 'cards.png') })
  console.log('screenshot', join(h.tmp, 'cards.png'))
  git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c3'); await refocus(h)
  await expect(row('Open alpha').locator('.gitcount')).toHaveText('2 to push')
  git(a, 'push', '-q'); await refocus(h)
  await expect(row('Open alpha').locator('.gitcount')).toHaveCount(0)
})
