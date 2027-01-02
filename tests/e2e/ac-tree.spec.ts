import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeApp, expandPanel, launchWith, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

// specs/file-explorer.md, pass 1
test('files tree like VS Code: order, compact folders, focus apart from selection, type to jump, icons, header buttons', async () => {
  h = await launchWith({
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha')
      mkdirSync(join(a, 'deep', 'only', 'one'), { recursive: true })
      mkdirSync(join(a, 'src'), { recursive: true })
      writeFileSync(join(a, 'deep', 'only', 'one', 'x.txt'), 'x')
      for (const n of ['a10.txt', 'a2.txt', 'notes.md', 'src/main.ts', 'src/zz.json']) writeFileSync(join(a, n), 'x')
    }
  })
  const p = h.page
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  const row = (name: string) => p.getByRole('treeitem', { name, exact: true })
  const focused = () => p.evaluate(() => document.activeElement?.id)

  // numbers sort in number order, and rows are 22px
  await expect(row('a2.txt')).toBeVisible()
  const names = await p.locator('.tree .tname').allTextContents()
  expect(names.indexOf('a2.txt')).toBeLessThan(names.indexOf('a10.txt'))
  expect((await row('a2.txt').boundingBox())!.height).toBe(22)

  // a chain of single folders becomes one row
  await row('deep').click()
  await expect(row('deep/only/one')).toHaveAttribute('aria-expanded', 'true')
  await expect(row('x.txt')).toHaveAttribute('aria-level', '2')
  await expect.poll(() => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tree:')).map((k) => localStorage.getItem(k)))).toEqual(['["deep","deep/only","deep/only/one"]'])

  // a click selects the file and shows it; the keyboard stays in the tree, and arrows move only the focus
  await row('a2.txt').click()
  await expect(row('a2.txt')).toHaveAttribute('aria-selected', 'true')
  expect(await focused()).toBe('ti:a2.txt')
  await p.keyboard.press('ArrowDown')
  expect(await focused()).toBe('ti:a10.txt')
  await expect(row('a2.txt')).toHaveAttribute('aria-selected', 'true')
  await expect(row('a10.txt')).toHaveAttribute('aria-selected', 'false')

  // typing jumps to the next name with that prefix
  await p.keyboard.type('no')
  expect(await focused()).toBe('ti:notes.md')

  // the chevron opens a folder without selecting it; a file has a Seti icon
  await row('src').locator('.tcaret').click()
  await expect(row('src')).toHaveAttribute('aria-expanded', 'true')
  await expect(row('src')).toHaveAttribute('aria-selected', 'false')
  await expect(row('main.ts').locator('.ticon')).not.toBeEmpty()
  expect(await p.evaluate(() => document.fonts.check('16px seti'))).toBe(true)
  await p.screenshot({ path: join(h.tmp, 'tree.png') })
  console.log('screenshot', join(h.tmp, 'tree.png'))

  // ⌘← and the header button close every folder
  await row('src').focus()
  await p.keyboard.press('Meta+ArrowLeft')
  await expect(row('main.ts')).toHaveCount(0)
  await row('src').click()
  await expect(row('main.ts')).toBeVisible()
  await p.getByRole('button', { name: 'Collapse folders' }).click()
  await expect(row('main.ts')).toHaveCount(0)
  await expect(row('x.txt')).toHaveCount(0)
  await expect(p.getByRole('button', { name: 'Refresh files' })).toBeVisible()
})

// Edge cases (QA gate)
const openAlpha = async () => {
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
}
const trow = (name: string) => h.page.getByRole('treeitem', { name, exact: true })
const focusedId = () => h.page.evaluate(() => document.activeElement?.id)
const refresh = async () => {
  await trow('a.txt').hover()
  await h.page.getByRole('button', { name: 'Refresh files' }).click()
}
const inView = (name: string) => trow(name).evaluate((el) => {
  const b = el.getBoundingClientRect(), s = el.closest('.filesbody')!.getBoundingClientRect()
  return b.top >= s.top && b.bottom <= s.bottom
})
const fill = (f: { reposRoot: string }) => {
  const a = join(f.reposRoot, 'alpha')
  mkdirSync(join(a, 'deep', 'nest'), { recursive: true })
  writeFileSync(join(a, 'deep', 'nest', 'target.txt'), 'x')
  writeFileSync(join(a, 'a.txt'), 'x')
  writeFileSync(join(a, 'README.md'), '[go](deep/nest/target.txt)\n')
  for (let i = 0; i < 60; i++) writeFileSync(join(a, `f${i}.txt`), 'x')
  return a
}

test('tree follows a file opened from the README, and the pane itself never scrolls', async () => {
  h = await launchWith({ setup: (f) => { fill(f) } })
  await openAlpha()
  await expect(trow('a.txt')).toBeVisible()
  await h.page.getByRole('link', { name: 'go', exact: true }).click()
  await expect(trow('target.txt')).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => inView('target.txt')).toBe(true)
  expect(await h.page.locator('.pane.files').evaluate((e) => e.scrollTop)).toBe(0)
  expect(await h.page.evaluate(() => [...document.fonts].find((f) => f.family.includes('seti'))?.status)).toBe('loaded')
})

test('open folders are remembered; a removed folder and bad stored JSON are harmless', async () => {
  let a = ''
  h = await launchWith({ setup: (f) => { a = fill(f) } })
  await openAlpha()
  await trow('deep').click()
  await expect(trow('target.txt')).toBeVisible()
  await h.page.reload()
  await h.page.waitForSelector('html[data-ready]', { state: 'attached' })
  await openAlpha()
  await expect(trow('target.txt')).toBeVisible()
  rmSync(join(a, 'deep'), { recursive: true })
  await h.page.reload()
  await h.page.waitForSelector('html[data-ready]', { state: 'attached' })
  await openAlpha()
  await expect(trow('a.txt')).toBeVisible()
  await expect(h.page.getByText('Loading…')).toHaveCount(0)
  for (const bad of ['{nope', '5', '{}', 'null']) {
    await h.page.evaluate((v) => Object.keys(localStorage).filter((k) => k.startsWith('tree:')).forEach((k) => localStorage.setItem(k, v)), bad)
    await h.page.reload()
    await h.page.waitForSelector('html[data-ready]', { state: 'attached' })
    await openAlpha()
    await expect(trow('a.txt')).toBeVisible()
  }
})

test('Refresh picks up a new file; a compact chain breaks when a second child appears', async () => {
  let a = ''
  h = await launchWith({ setup: (f) => { a = fill(f) } })
  await openAlpha()
  await trow('deep').click()
  await expect(trow('target.txt')).toBeVisible()
  writeFileSync(join(a, 'aaa-new.txt'), 'x')
  writeFileSync(join(a, 'deep', 'second.txt'), 'x')
  await refresh()
  await expect(trow('aaa-new.txt')).toBeVisible()
  await expect(trow('second.txt')).toBeVisible()
  await expect(trow('deep')).toHaveAttribute('aria-expanded', 'true')
  await expect(trow('nest')).toBeVisible()
  // what was on screen as expanded should stay expanded
  await expect(trow('nest')).toHaveAttribute('aria-expanded', 'true')
})

test('PageDown, PageUp, Home, End, and a symlinked folder', async () => {
  h = await launchWith({
    setup: (f) => { const a = fill(f); symlinkSync('deep', join(a, 'link')); symlinkSync('..', join(a, 'deep', 'nest', 'up')) }
  })
  await openAlpha()
  await trow('a.txt').click()
  await h.page.keyboard.press('Home')
  expect(await focusedId()).toBe('ti:deep')
  await h.page.keyboard.press('PageDown')
  const after = await focusedId()
  expect(after).not.toBe('ti:deep')
  await h.page.keyboard.press('PageUp')
  expect(await focusedId()).toBe('ti:deep')
  await h.page.keyboard.press('End')
  expect(await focusedId()).toBe('ti:README.md')
  await trow('link').click()
  await expect(trow('link/nest')).toHaveAttribute('aria-expanded', 'true') // compact through the link; the looping 'up' link is not followed
  await expect(trow('up')).toHaveAttribute('aria-expanded', 'false')
})

test('spec row 14: Refresh shows the open file again after its folders were collapsed', async () => {
  h = await launchWith({ setup: (f) => { fill(f) } })
  await openAlpha()
  await trow('deep').click()
  await trow('target.txt').click()
  await trow('a.txt').hover()
  await h.page.getByRole('button', { name: 'Collapse folders' }).click()
  await refresh()
  await expect(trow('target.txt')).toBeVisible()
})

test('spec row 15: the selected (open) file keeps its git colour when the tree has no keyboard', async () => {
  h = await launchWith({
    setup: (f) => {
      const a = fill(f)
      rmSync(join(a, '..', 'alpha', '.git'), { recursive: true })
      execFileSync('git', ['init', '-q'], { cwd: a })
    }
  })
  await openAlpha()
  await expect(trow('a.txt')).toHaveClass(/git-add/)
  const color = () => trow('a.txt').evaluate((e) => getComputedStyle(e).color)
  const before = await color()
  await trow('a.txt').click()
  await trow('a.txt').evaluate((e) => (e as HTMLElement).blur())
  await h.page.screenshot({ path: join(h.tmp, 'selected.png') })
  console.log('screenshot', join(h.tmp, 'selected.png'))
  expect(await color()).toBe(before)
})

test('a file named constructor does not blank the window', async () => {
  h = await launchWith({ setup: (f) => { const a = fill(f); writeFileSync(join(a, 'constructor'), 'x') } })
  const errors: string[] = []
  h.page.on('pageerror', (e) => errors.push(e.message))
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await h.page.waitForTimeout(1500)
  expect(errors).toEqual([])
  await expect(h.page.getByRole('navigation', { name: 'Sections' })).toBeVisible()
})

test('reveal waits for a shut Files pane, then centres the open file; Refresh then scrolls back to it', async () => {
  h = await launchWith({ setup: (f) => { const a = fill(f); writeFileSync(join(a, 'README.md'), '[go](f59.txt)\n') } })
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await h.page.getByRole('button', { name: 'Files', exact: true }).click() // shut it: Files starts open
  await h.page.getByRole('link', { name: 'go', exact: true }).click()
  await expandPanel(h, 'Files')
  await expect.poll(() => inView('f59.txt')).toBe(true)
  await h.page.locator('.filesbody').evaluate((e) => { e.scrollTop = 0 })
  await h.page.locator('.filesbody').hover()
  await h.page.getByRole('button', { name: 'Refresh files' }).click()
  await h.page.waitForTimeout(1000)
  expect(await inView('f59.txt')).toBe(true)
})
