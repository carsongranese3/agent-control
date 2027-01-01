import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeApp, expandPanel, launchWith, stubLog, tab, type Harness } from './helpers'

let h: Harness, a = ''
test.afterEach(async () => { if (h) await closeApp(h) })

// specs/round-five.md D. Everything is in the test's own temp repos; Open in default app is recorded, never launched.
const WORDS = 'apple\nbanana apple\n\ncherry\nAPPLE pie\n'
const open = async (repo = 'alpha') => {
  h = await launchWith({
    setup: (f) => {
      a = join(f.reposRoot, 'alpha')
      const put = (n: string, t: string | Buffer = n) => { mkdirSync(join(a, n, '..'), { recursive: true }); writeFileSync(join(a, n), t) }
      put('src/renderer/Board.tsx'); put('src/main/index.ts'); put('words.txt', WORDS); put('.gitignore', 'node_modules\n')
      put('node_modules/x/index.js'); put('.env', 'SECRET=1')
      put('a.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1, 2])); put('run.command', Buffer.from([0x23, 0x21, 0, 1]))
      writeFileSync(join(f.tmp, 'far.pdf'), 'x')
      symlinkSync(join(f.tmp, 'far.pdf'), join(a, 'out.pdf'))
      execFileSync('git', ['init', '-q'], { cwd: a }) // alpha is a real repo; Beta and gamma only look like one
    }
  })
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: `Open ${repo}`, exact: true }).click()
  await expect(h.page.getByRole('tablist', { name: 'Centre view' })).toBeVisible() // ⌘P lives in the project view: wait for it
}
const opened = () => h.app.evaluate(() => (globalThis as any).__agentControlTest.opened as string[])
const files = () => h.page.getByRole('dialog', { name: 'Go to file' })
const row = (name: string) => h.page.getByRole('treeitem', { name, exact: true })

test('D1: ⌘P finds a file of the project on screen, never an ignored or hidden one; Enter opens it, Esc closes', async () => {
  await open()
  const p = h.page
  await p.keyboard.press('Meta+p')
  const box = files().getByRole('combobox', { name: 'Go to file' })
  await expect(box).toBeFocused()
  await box.fill('boa')
  await expect(files().getByRole('option', { name: /Board\.tsx/ })).toHaveAttribute('aria-selected', 'true')
  await box.fill('index') // src/main/index.ts, not node_modules/x/index.js
  await expect(files().getByRole('option')).toHaveCount(1)
  await expect(files().getByRole('option')).toContainText('src/main')
  await box.fill('env')
  await expect(files().getByText('No matches.')).toBeVisible()
  await box.fill('boa')
  await p.keyboard.press('Enter')
  await expect(files()).toBeHidden()
  await expect(p.locator('[data-preview] .ppath')).toHaveText('src/renderer/Board.tsx')
  await p.keyboard.press('Meta+p')
  await expect(files()).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(files()).toBeHidden()
  await expect(p.locator('[data-preview]')).toBeVisible() // that Esc went no further
})

test('D1: a folder git can\'t list says so, and ⌘P does nothing outside a project', async () => {
  await open('Beta')
  const p = h.page
  await p.keyboard.press('Meta+p')
  await expect(files().getByText('No files to search here')).toBeVisible()
  await p.keyboard.press('Escape')
  await tab(h, 'Chats')
  await p.keyboard.press('Meta+p')
  await expect(files()).toHaveCount(0)
})

test('D2: line numbers stay out of a copy; ⌘F marks matches, Enter moves, Esc closes the bar before the preview', async () => {
  await open()
  const p = h.page
  await expandPanel(h, 'Files')
  await row('words.txt').click()
  const code = p.locator('[data-preview] pre.code')
  await expect(code.locator('.ln')).toHaveCount(5)
  const copied = await code.evaluate((el) => { const s = getSelection()!; s.selectAllChildren(el); return s.toString() })
  expect(copied.replace(/\n$/, '')).toBe(WORDS.replace(/\n$/, ''))

  await p.keyboard.press('Meta+f')
  const bar = p.getByRole('search', { name: 'Find in file' })
  const input = bar.getByRole('textbox', { name: 'Find' })
  await expect(input).toBeFocused()
  await input.fill('apple')
  await expect(bar.getByRole('status')).toHaveText('1 of 3')
  expect(await p.evaluate(() => [CSS.highlights.get('find')?.size, CSS.highlights.get('find-at')?.size])).toEqual([3, 1])
  await p.keyboard.press('Enter')
  await expect(bar.getByRole('status')).toHaveText('2 of 3')
  await p.keyboard.press('Shift+Enter')
  await p.keyboard.press('Shift+Enter')
  await expect(bar.getByRole('status')).toHaveText('3 of 3')
  await bar.getByRole('button', { name: 'Next match' }).click()
  await expect(bar.getByRole('status')).toHaveText('1 of 3')
  await input.fill('zzz')
  await expect(bar.getByRole('status')).toHaveText('No results')
  await p.keyboard.press('Escape')
  await expect(bar).toHaveCount(0)
  await expect(p.locator('[data-preview]')).toBeVisible()
  expect(await p.evaluate(() => CSS.highlights.has('find'))).toBe(false)
  await p.keyboard.press('Escape')
  await expect(p.locator('[data-preview]')).toHaveCount(0)
})

test('D3: Open in default app for documents and media only, from the preview and the tree; main refuses the rest', async () => {
  await open()
  const p = h.page
  await expandPanel(h, 'Files')
  await row('a.pdf').click()
  await expect(p.getByText('Binary file, not shown.')).toBeVisible()
  await p.getByRole('button', { name: 'Open in default app' }).click()
  await expect.poll(opened).toEqual([join(a, 'a.pdf')])
  await row('a.pdf').click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Open in default app' }).click()
  await expect.poll(opened).toEqual([join(a, 'a.pdf'), join(a, 'a.pdf')])

  await row('run.command').click()
  await expect(p.getByText('Binary file, not shown.')).toBeVisible()
  await expect(p.getByRole('button', { name: 'Open in default app' })).toHaveCount(0)
  await row('run.command').click({ button: 'right' })
  await expect(p.getByRole('menuitem', { name: 'Reveal in Finder' })).toBeVisible()
  await expect(p.getByRole('menuitem', { name: 'Open in default app' })).toHaveCount(0)
  await p.keyboard.press('Escape')
  // whatever the renderer sends
  const answers = await p.evaluate(() => Promise.all(['run.command', '.env', 'out.pdf', 'src', '../alpha/a.pdf', 'gone.pdf'].map((f) => window.agentControl.openEntry('default', 'alpha', f))))
  expect(answers).toEqual([false, false, false, false, false, false])
  expect(await opened()).toHaveLength(2)
})

test('D4: ⌘K offers New chat in a matching project, after the project, and starts it there', async () => {
  await open('Beta')
  const p = h.page
  const search = p.getByRole('dialog', { name: 'Search' })
  await p.keyboard.press('Meta+k')
  await expect(search.getByRole('option', { name: /^New chat in/ })).toHaveCount(0) // nothing typed: projects only
  await search.getByRole('combobox', { name: 'Search' }).fill('gamma')
  await expect(search.getByRole('group', { name: 'Projects' }).getByRole('option')).toHaveText([/^gamma/, /^New chat in gamma/])
  await p.keyboard.press('ArrowDown')
  await expect(search.getByRole('option', { name: /^New chat in gamma/ })).toHaveAttribute('aria-selected', 'true')
  await p.keyboard.press('Enter')
  await expect(p.locator('#chat-term')).toBeFocused()
  await expect.poll(() => stubLog(h).filter((l) => l.cwd.endsWith('/gamma')).length).toBe(1)
  await expect(p.getByRole('heading', { level: 2, name: 'Sessions in gamma' })).toBeVisible()
})
