import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeApp, expandPanel, launchWith, tab, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
// 1x1 transparent PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV } })

test('editor: caret, highlight, image, git panel, commit, browser tab', async () => {
  h = await launchWith({
    env: GIT_ENV,
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha')
      rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main')
      mkdirSync(join(a, 'src'))
      writeFileSync(join(a, 'src/app.ts'), 'const x = 1\n')
      writeFileSync(join(a, 'notes.txt'), 'one\n')
      writeFileSync(join(a, 'logo.png'), PNG)
      git(a, 'add', '-A'); git(a, 'commit', '-qm', 'first commit')
      writeFileSync(join(a, 'notes.txt'), 'two\n')
    }
  })
  await tab(h, 'Projects')

  // non-git repo
  await h.page.getByRole('button', { name: 'Open Beta', exact: true }).click()
  await expect(h.page.getByText('Not a git repository')).toBeVisible()
  await h.page.keyboard.press('Escape')

  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  // Files starts open, Source control collapsed, as independent sections
  await expect(h.page.getByRole('button', { name: 'Files', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(h.page.getByRole('button', { name: 'Source control', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await expandPanel(h, 'Files'); await expandPanel(h, 'Source control')
  const tree = h.page.getByRole('tree')

  // caret rotates, aria-expanded stays
  const src = tree.getByRole('treeitem', { name: 'src' })
  await expect(src).toHaveAttribute('aria-expanded', 'false')
  await src.click()
  await expect(src).toHaveAttribute('aria-expanded', 'true')
  await expect(src.locator('.tcaret')).toHaveCSS('transform', /matrix/)
  await h.page.waitForTimeout(250)
  await h.page.screenshot({ path: join(h.tmp, 'tree-git.png') })

  // Files collapses like the Source control section.
  const filesBtn = h.page.getByRole('button', { name: 'Files', exact: true })
  await filesBtn.click()
  await expect(filesBtn).toHaveAttribute('aria-expanded', 'false')
  await expect(tree).toBeHidden()
  await h.page.screenshot({ path: join(h.tmp, 'files-shut.png') })
  await filesBtn.click()
  await expect(tree).toBeVisible()

  // git: Changes lists the modified file, the tree row is coloured, Graph shows the commit
  const changes = h.page.getByRole('button', { name: 'notes.txt, M' })
  await expect(changes).toBeVisible()
  await expect(tree.getByRole('treeitem', { name: 'notes.txt' })).toHaveClass(/git-mod/)
  await expect(h.page.getByRole('list', { name: 'Commits' })).toContainText('first commit')

  // highlighted code
  await tree.getByRole('treeitem', { name: 'app.ts' }).click()
  await expect(h.page.locator('pre.code span.hljs-keyword')).toHaveText('const')
  await expect(h.page.locator('pre.code')).toHaveText('const x = 1\n')
  await h.page.screenshot({ path: join(h.tmp, 'code.png') })

  // image
  await tree.getByRole('treeitem', { name: 'logo.png' }).click()
  await expect(h.page.locator('img.pimg')).toHaveAttribute('src', /^data:image\/png;base64,/)
  await h.page.keyboard.press('Escape')

  // commit with the keyboard
  const msg = h.page.getByRole('textbox', { name: 'Commit message' })
  await expect(h.page.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled()
  await msg.fill('second commit')
  await expect(h.page.getByRole('button', { name: 'Commit', exact: true })).toBeEnabled()
  await msg.press('Meta+Enter')
  await h.page.getByRole('dialog').getByRole('button', { name: 'Yes' }).click() // nothing staged: stage everything and commit
  await expect(h.page.getByRole('list', { name: 'Commits' })).toContainText('second commit')
  await expect(h.page.getByRole('button', { name: 'notes.txt, M' })).toHaveCount(0)
  await h.page.screenshot({ path: join(h.tmp, 'committed.png') })
  console.log('screenshots in', h.tmp)

  // browser tab (no network)
  await h.page.getByRole('tab', { name: 'Browser' }).click()
  const onScreen = h.page.locator('.blayer:not([data-parked])') // earlier projects' Browsers stay alive off-screen
  await expect(onScreen.getByText('Enter a URL')).toBeVisible()
  await expect(onScreen.getByRole('button', { name: 'Back' })).toBeVisible()
  await h.page.getByRole('tab', { name: 'Project' }).click()
  await expect(h.page.locator('#project-h1')).toBeVisible()
})
