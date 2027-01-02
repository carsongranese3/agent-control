import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeApp, expandPanel, launchWith, tab, type Harness } from './helpers'

let h: Harness, a = ''
test.afterEach(async () => { if (h) await closeApp(h) })

// specs/file-explorer.md, pass 2. Everything happens in the test's own temp repo; the Trash, Finder and clipboard are stand-ins.
const T = () => h.app.evaluate(() => (globalThis as any).__agentControlTest.files as { trashed: string[]; revealed: string[]; copied: string[] })
const row = (name: string) => h.page.getByRole('treeitem', { name, exact: true })
const item = (name: string) => h.page.getByRole('menuitem', { name })
const open = async () => {
  h = await launchWith({
    setup: (f) => {
      a = join(f.reposRoot, 'alpha')
      mkdirSync(join(a, 'src', 'lib'), { recursive: true }); mkdirSync(join(a, 'docs'))
      for (const n of ['a.txt', 'b.txt', 'docs/guide.md', 'src/main.ts', 'src/lib/util.ts']) writeFileSync(join(a, n), n)
    }
  })
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  await expect(row('a.txt')).toBeVisible()
}

test('new file and folder: the name box, its checks, nested names, and Esc', async () => {
  await open()
  const p = h.page
  // header button, in the focused folder
  await row('docs').click()
  await p.getByRole('button', { name: 'New file' }).click()
  const box = p.getByRole('textbox', { name: 'New file name' })
  await expect(box).toBeFocused()
  await box.fill('guide.md')
  await expect(p.getByRole('alert')).toContainText('already exists at this location')
  await box.press('Enter') // an error blocks Enter
  await expect(box).toBeVisible()
  await box.fill(' pad.md')
  await expect(p.getByRole('alert')).toContainText('whitespace')
  await box.fill('.env')
  await box.press('Enter')
  await expect(p.getByRole('alert')).toContainText('leaves alone') // main refuses hidden names
  expect(existsSync(join(a, 'docs', '.env'))).toBe(false)
  await box.fill('more/deep/note.md')
  await box.press('Enter')
  await expect(row('note.md')).toHaveAttribute('aria-selected', 'true')
  expect(readFileSync(join(a, 'docs', 'more', 'deep', 'note.md'), 'utf8')).toBe('')
  await expect(p.getByRole('button', { name: 'Close preview' })).toBeVisible() // a new file opens

  // right-click a folder: New Folder; Esc cancels and goes no further
  await row('src').click({ button: 'right' })
  await item('New Folder…').click()
  const fbox = p.getByRole('textbox', { name: 'New folder name' })
  await fbox.fill('gone')
  await fbox.press('Escape')
  await expect(fbox).toHaveCount(0)
  await expect(p.getByRole('button', { name: 'Close preview' })).toBeVisible() // Esc only left the box
  expect(existsSync(join(a, 'src', 'gone'))).toBe(false)
  await row('src').click({ button: 'right' })
  await item('New Folder…').click()
  await fbox.fill('made')
  await fbox.press('Enter')
  await expect(row('made')).toBeFocused()
  expect(existsSync(join(a, 'src', 'made'))).toBe(true)
  // a file's menu has no New File and no Paste
  await row('a.txt').click({ button: 'right' })
  await expect(item('Rename…')).toBeVisible()
  await expect(item('New File…')).toHaveCount(0)
  await expect(item('Paste')).toHaveCount(0)
  await p.keyboard.press('Escape')
  await expect(p.getByRole('menu')).toHaveCount(0)
})

test('rename with Enter selects the name without its extension; the open file follows; delete goes to the Trash after a confirm', async () => {
  await open()
  const p = h.page
  await row('a.txt').click()
  await expect(p.getByRole('button', { name: 'Close preview' })).toBeVisible()
  await p.keyboard.press('Enter')
  const box = p.getByRole('textbox', { name: 'New name for a.txt' })
  await expect(box).toBeFocused()
  expect(await box.evaluate((e: HTMLInputElement) => e.value.slice(e.selectionStart!, e.selectionEnd!))).toBe('a')
  await p.keyboard.type('renamed')
  await p.keyboard.press('Enter')
  await expect(row('renamed.txt')).toBeFocused()
  await expect(row('renamed.txt')).toHaveAttribute('aria-selected', 'true')
  expect(readFileSync(join(a, 'renamed.txt'), 'utf8')).toBe('a.txt')
  expect(existsSync(join(a, 'a.txt'))).toBe(false)
  await expect(p.locator('.centre')).toContainText('renamed.txt') // the preview moved to the new name
  // taken name
  await p.keyboard.press('F2')
  await p.getByRole('textbox', { name: 'New name for renamed.txt' }).fill('b.txt')
  await expect(p.getByRole('alert')).toContainText('already exists')
  await p.keyboard.press('Escape')
  await expect(row('renamed.txt')).toBeFocused()

  // delete: Cancel keeps it, Move to Trash removes it and focus goes to the next row
  await row('b.txt').focus()
  await p.keyboard.press('Meta+Backspace')
  await expect(p.getByRole('dialog')).toContainText("Are you sure you want to delete 'b.txt'?")
  await p.getByRole('button', { name: 'Cancel' }).click()
  expect(existsSync(join(a, 'b.txt'))).toBe(true)
  await p.keyboard.press('Meta+Backspace')
  await p.getByRole('button', { name: 'Move to Trash' }).click()
  await expect(row('b.txt')).toHaveCount(0)
  expect(existsSync(join(a, 'b.txt'))).toBe(false)
  expect((await T()).trashed).toEqual([join(a, 'b.txt')])
  await expect(row('renamed.txt')).toBeFocused()
})

test('copy, cut and paste; several rows; Copy Path and Reveal in Finder', async () => {
  await open()
  const p = h.page
  // copy and paste in place gives VS Code's names
  await row('a.txt').focus()
  await p.keyboard.press('Meta+c')
  await p.keyboard.press('Meta+v')
  await expect(row('a copy.txt')).toBeVisible()
  await row('a.txt').focus()
  await p.keyboard.press('Meta+v')
  await expect(row('a copy 2.txt')).toBeVisible()
  // ⌘-click picks a second row; cut dims both; Esc cancels the cut without going Back
  await row('a.txt').click()
  await row('b.txt').click({ modifiers: ['Meta'] })
  await expect(row('a.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row('b.txt')).toHaveAttribute('aria-selected', 'true')
  await row('b.txt').focus()
  await p.keyboard.press('Meta+x')
  await expect(row('a.txt')).toHaveClass(/cut/)
  await expect(row('b.txt')).toHaveClass(/cut/)
  await p.keyboard.press('Escape')
  await expect(row('a.txt')).not.toHaveClass(/cut/)
  await expect(row('a.txt')).toBeVisible()
  // cut both, paste into docs from its menu
  await p.keyboard.press('Meta+x')
  await row('docs').click({ button: 'right' })
  await item('Paste').click()
  await expect(row('a.txt')).toHaveAttribute('aria-level', '2')
  expect(existsSync(join(a, 'docs', 'a.txt')) && existsSync(join(a, 'docs', 'b.txt')) && !existsSync(join(a, 'a.txt'))).toBe(true)
  await expect(row('b.txt')).not.toHaveClass(/cut/)
  // ⇧ arrows grow the selection
  await row('guide.md').focus()
  await row('guide.md').click()
  await p.keyboard.press('Shift+ArrowUp')
  expect(await p.getByRole('treeitem', { selected: true }).count()).toBe(2)
  // paths and Finder go through main
  await row('docs').click({ button: 'right' })
  await item('Copy Path').click()
  await row('guide.md').click({ button: 'right' })
  await item('Copy Relative Path').click()
  await row('docs').click({ button: 'right' })
  await item('Reveal in Finder').click()
  await expect.poll(async () => (await T())).toMatchObject({ copied: [join(a, 'docs'), 'docs/guide.md'], revealed: [join(a, 'docs')] })
})

test('drag a file onto a folder moves it after a confirm; a folder cannot go into itself', async () => {
  await open()
  const p = h.page
  await row('b.txt').dragTo(row('src'))
  await expect(p.getByRole('dialog')).toContainText("Are you sure you want to move 'b.txt' into 'src'?")
  await p.getByRole('button', { name: 'Move' }).click()
  await expect.poll(() => existsSync(join(a, 'src', 'b.txt')) && !existsSync(join(a, 'b.txt'))).toBe(true)
  await expect(row('b.txt')).toHaveAttribute('aria-level', '2')
  // onto a file means that file's folder
  await row('a.txt').dragTo(row('main.ts'))
  await p.getByRole('button', { name: 'Move' }).click()
  await expect.poll(() => existsSync(join(a, 'src', 'a.txt'))).toBe(true)
  // into itself: nothing is asked, nothing moves
  await row('src').dragTo(row('lib'))
  await p.waitForTimeout(300)
  await expect(p.getByRole('dialog')).toHaveCount(0)
  expect(existsSync(join(a, 'src', 'lib', 'util.ts'))).toBe(true)
})

// ---- gate probes (QA)
const where = () => h.page.evaluate(() => { const e = document.activeElement as HTMLElement; return e === document.body ? 'BODY' : e.title || e.getAttribute('aria-label') || e.textContent || e.tagName })

test('probe: compact rows act on the last folder', async () => {
  await open()
  const p = h.page
  mkdirSync(join(a, 'c1', 'c2', 'c3'), { recursive: true }); writeFileSync(join(a, 'c1', 'c2', 'c3', 'f.txt'), 'f')
  await p.getByRole('button', { name: 'Refresh files' }).click()
  await row('c1').click()
  const chain = row('c1/c2/c3')
  await expect(chain).toBeVisible()
  await chain.focus()
  await p.getByRole('button', { name: 'New file' }).click()
  await p.getByRole('textbox', { name: 'New file name' }).fill('in.txt')
  await p.keyboard.press('Enter')
  await expect.poll(() => existsSync(join(a, 'c1/c2/c3/in.txt'))).toBe(true)
  await expect(row('in.txt')).toBeFocused() // let the create settle before moving the focus
  await chain.focus()
  await p.keyboard.press('F2')
  await p.getByRole('textbox', { name: 'New name for c3' }).fill('z3')
  await p.keyboard.press('Enter')
  await expect(row('c1/c2/z3')).toBeFocused()
  await expect(row('f.txt')).toBeVisible()
  await p.keyboard.press('Meta+Backspace')
  await expect(p.getByRole('dialog')).toContainText("delete 'z3'")
  await p.getByRole('button', { name: 'Move to Trash' }).click()
  await expect.poll(() => existsSync(join(a, 'c1/c2/z3'))).toBe(false)
  expect(existsSync(join(a, 'c1/c2'))).toBe(true)
})

test('probe: a new folder inside an empty folder is selected and focused', async () => {
  await open()
  const p = h.page
  mkdirSync(join(a, 'empty'))
  await p.getByRole('button', { name: 'Refresh files' }).click()
  await row('empty').click()
  await p.getByRole('button', { name: 'New folder' }).click()
  await p.getByRole('textbox', { name: 'New folder name' }).fill('kid')
  await p.keyboard.press('Enter')
  await expect(row('empty/kid')).toBeVisible()
  await expect.soft(row('empty/kid')).toHaveAttribute('aria-selected', 'true', { timeout: 2000 })
  expect(await where()).toContain('empty/kid')
})

test('probe: clicking another row while renaming keeps the focus where it was clicked', async () => {
  await open()
  const p = h.page
  await row('a.txt').focus()
  await p.keyboard.press('F2')
  await row('b.txt').click()
  await p.waitForTimeout(300)
  expect.soft(await where()).toBe('alpha/b.txt')
  await row('a.txt').focus()
  await p.keyboard.press('F2')
  await p.getByRole('button', { name: 'Refresh files' }).focus()
  await p.waitForTimeout(300)
  expect(await where()).toBe('Refresh files')
})

test('probe: the menu never drops focus to body', async () => {
  await open()
  const p = h.page
  await row('a.txt').click({ button: 'right' })
  await item('Copy').first().click()
  await p.waitForTimeout(200)
  expect.soft(await where(), 'after Copy').not.toBe('BODY')
  await row('b.txt').click({ button: 'right' })
  await item('Delete').click()
  await p.getByRole('button', { name: 'Cancel' }).click()
  await p.waitForTimeout(200)
  expect(await where(), 'after Delete > Cancel').not.toBe('BODY')
})

test('probe: right-click on the empty pane under the rows opens the folder menu', async () => {
  await open()
  const p = h.page
  await p.waitForTimeout(400) // Files starts open, so nothing else waits out the project view's opening transition: until it ends the pointer hits <html>
  const pane = (await p.locator('.files').boundingBox())!
  const at = { x: pane.x + 60, y: pane.y + pane.height - 120 }
  console.log('element under the pointer:', await p.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y)!; return `${e.tagName}.${e.className}` }, at))
  await p.mouse.click(at.x, at.y, { button: 'right' })
  await expect(p.getByRole('menu', { name: 'Actions for alpha' })).toBeVisible({ timeout: 2000 })
})

test('probe: a drag onto a closed folder that was opened before shows the moved row at once', async () => {
  await open()
  const p = h.page
  await row('docs').click(); await expect(row('guide.md')).toBeVisible(); await row('docs').click()
  await row('a.txt').dragTo(row('docs'))
  await p.getByRole('button', { name: 'Move' }).click()
  await expect(row('a.txt')).toHaveAttribute('aria-level', '2', { timeout: 1500 })
})

test('probe: renaming a folder keeps it selected while the preview follows its file', async () => {
  await open()
  const p = h.page
  await row('docs').click()
  await row('guide.md').click()
  await expect(p.getByRole('button', { name: 'Close preview' })).toBeVisible()
  await row('docs').focus()
  await p.keyboard.press('F2')
  await p.getByRole('textbox', { name: 'New name for docs' }).fill('manual')
  await p.keyboard.press('Enter')
  await expect(p.locator('.centre')).toContainText('manual')
  await p.waitForTimeout(500)
  expect(await p.getByRole('treeitem', { selected: true }).getAttribute('title')).toBe('alpha/manual')
})

test('probe: a move into a collapsed folder shows and focuses the moved row', async () => {
  await open()
  const p = h.page
  await row('docs').click(); await expect(row('guide.md')).toBeVisible(); await row('docs').click()
  await row('a.txt').focus()
  await p.keyboard.press('Meta+x')
  await row('docs').click({ button: 'right' })
  await item('Paste').click()
  await expect(row('a.txt')).toBeFocused({ timeout: 2500 })
})

test('probe: copy a folder and paste with it still focused', async () => {
  await open()
  const p = h.page
  await row('docs').focus()
  await p.keyboard.press('Meta+c')
  await p.keyboard.press('Meta+v')
  await expect(row('docs copy')).toBeVisible({ timeout: 2000 })
})

test('probe: rename while the preview has unsaved edits', async () => {
  await open()
  const p = h.page
  await row('a.txt').click()
  await p.getByRole('button', { name: /^Edit/ }).click()
  await p.locator('.centre textarea').fill('unsaved words')
  await row('a.txt').focus()
  await p.keyboard.press('F2')
  // the edits would be lost with the old name: the tree asks for a save or discard first, and nothing is renamed
  await expect(p.getByRole('alert')).toContainText('Save or discard your changes to a.txt first.')
  await expect(p.getByRole('textbox', { name: 'New name for a.txt' })).toHaveCount(0)
  await p.keyboard.press('Meta+Backspace')
  await expect(p.getByRole('dialog')).toHaveCount(0)
  expect(existsSync(join(a, 'a.txt'))).toBe(true)
})

test('probe: copying a folder with non-ASCII names does not take the app down', async () => {
  await open()
  const p = h.page
  mkdirSync(join(a, 'café ü')); writeFileSync(join(a, 'café ü', 'naïve 日本.txt'), 'x')
  await p.getByRole('button', { name: 'Refresh files' }).click()
  const res = await p.evaluate(() => window.agentControl.moveEntries('default', 'alpha', ['café ü'], '', true))
  expect(res).toEqual({ ok: true, paths: ['café ü copy'] })
  expect(readFileSync(join(a, 'café ü copy', 'naïve 日本.txt'), 'utf8')).toBe('x')
})
