import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, closeApp, expandPanel, launchWith, sessions, sleep, tab, type Harness } from './helpers'

// specs/top-ten.md 1 (⌘J) and 4 (Send to chat)
let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const start = () => launchWith({ setup: (f) => {
  writeFileSync(join(f.reposRoot, 'alpha', 'n.txt'), 'one\ntwo\nthree\nfour\n')
  writeFileSync(join(f.reposRoot, 'alpha', 'm.md'), '# Title\n\nSome prose here.\n')
} })
const term = () => h.page.locator('#chat-term')
const title = (t: string) => expect(h.page.locator('#chat-h1')).toHaveText(t)
const send = () => h.page.getByRole('button', { name: 'Send to chat' })
const screen = async (id: string) => (await api.scrollback(h, id)).data
const ready = (id: string) => expect.poll(() => screen(id)).toContain('stub claude ready')
const lane = (id: string, reason: string) => expect.poll(async () => (await api.chats(h)).find((c) => c.id === id)?.needsReason).toBe(reason)
/** Puts a chat in a group, and leaves a gap so the next one waits less long. */
const put = async (id: string, line: string, reason: string) => { await ready(id); await api.write(h, id, `${line}\n`); await lane(id, reason); await sleep(20) }
const openFile = async (name: string) => {
  await expandPanel(h, 'Files')
  await h.page.getByRole('treeitem', { name }).click()
  await expect(h.page.getByRole('button', { name: 'Close preview' })).toBeVisible()
}
const openChat = async (name: string) => { await sessions(h).getByRole('button', { name: `Open ${name}` }).click(); await expect(term()).toBeFocused() }
/** Selects from `a` to the end of `b` in an element's text, as a drag would leave it. */
const select = (sel: string, a: string, b = a) => h.page.locator(sel).first().evaluate((el, [x, y]) => {
  // end: the point after that character; a start at a node's end moves to the next node's start (each line of a file is its own element)
  const at = (n: number, end = false): [Node, number] => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let t = w.nextNode(); t; t = w.nextNode()) { const len = t.textContent!.length; if (end ? n <= len : n < len) return [t, n]; n -= len }
    throw new Error('not found')
  }
  const text = el.textContent!, s = at(text.indexOf(x)), e = at(text.indexOf(y) + y.length, true)
  getSelection()!.setBaseAndExtent(...s, ...e)
}, [a, b])

test('⌘J: needs an answer first, then the longest finished not read yet; skips the chat on screen; nothing reaches a terminal; says when nothing is left', async () => {
  h = await start()
  const p = h.page
  const fin1 = await api.start(h, 'gamma', 'fin1'), fin2 = await api.start(h, 'alpha', 'fin2'), perm = await api.start(h, 'Beta', 'perm')
  await put(fin1.id, ':stop', 'finished')
  await put(fin2.id, ':stop', 'finished')
  await put(perm.id, ':perm', 'permission')
  const before = await Promise.all([fin1, fin2, perm].map((c) => screen(c.id)))
  await p.keyboard.press('Meta+j')
  await title('perm')
  await expect(term()).toBeFocused()
  await p.keyboard.press('Meta+j') // from inside a terminal
  await title('fin1')
  await expect(term()).toBeFocused()
  await p.keyboard.press('Enter') // still guarded, like any chat just opened
  expect(await Promise.all([fin1, fin2, perm].map((c) => screen(c.id)))).toEqual(before)

  for (const t of ['fin2', 'perm']) { await p.keyboard.press('Meta+j'); await title(t) } // every waiting chat in turn; the finished ones are read now (round five F3), so round again is perm alone

  await p.keyboard.press('Meta+k') // not over the search box
  await expect(p.getByRole('dialog', { name: 'Search' })).toBeVisible()
  await p.keyboard.press('Meta+j')
  await expect(p.getByRole('dialog', { name: 'Search' })).toBeVisible()
  await p.keyboard.press('Escape')
  await title('perm')

  await p.evaluate((ids) => ids.forEach((i) => window.agentControl.endChat(i)), [fin1.id, fin2.id])
  await expect.poll(async () => (await api.chats(h)).length).toBe(1)
  await sleep(300) // main's list; the page hears of it a moment later
  await p.keyboard.press('Meta+j')
  await expect(p.getByRole('status').filter({ hasText: 'Nothing else needs you' })).toBeVisible()
  await title('perm')
  await expect(p.getByText('Nothing else needs you')).toHaveCount(0, { timeout: 5000 })
})

test('⌘J asks about unsaved edits first', async () => {
  h = await start()
  const p = h.page
  const a = await api.start(h, 'alpha', 'here'), b = await api.start(h, 'Beta', 'there')
  await put(b.id, ':perm', 'permission') // it must still be waiting after it was opened once: a Finished chat is read by then (round five F3)
  await p.keyboard.press('Meta+j')
  await title('there')
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await openChat('here')
  await openFile('n.txt')
  await p.getByRole('button', { name: 'Edit file' }).click()
  const file = p.getByRole('textbox', { name: 'File contents' })
  await file.fill('mine')
  await p.keyboard.press('Meta+j')
  const q = p.getByRole('dialog', { name: 'Save changes to n.txt?' })
  await expect(q).toBeVisible()
  await p.keyboard.press('Meta+j') // not over the question either
  await q.getByRole('button', { name: 'Cancel' }).click()
  await expect(file).toHaveValue('mine')
  await p.keyboard.type('!') // and typing goes on where it was
  await expect(file).toHaveValue('mine!')
  await p.keyboard.press('Meta+j')
  await q.getByRole('button', { name: 'Discard' }).click()
  await title('there')
  expect(a.id).not.toBe(b.id)
})

test('Send to chat from a file: lines, the chat last opened, keyboard, Esc, a prompt, unsaved edits', async () => {
  h = await start()
  const p = h.page
  const c = await api.start(h, 'alpha', 'target')
  await ready(c.id)
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await openFile('n.txt')
  await select('pre.code', 'two')
  await sleep(200)
  await expect(send()).toHaveCount(0) // no chat was opened here yet
  await p.keyboard.press('Escape')
  await openChat('target')

  await openFile('n.txt')
  // a real drag, from line 2 into line 3
  const box = (await p.locator('pre.code').boundingBox())!
  const y = (line: number) => box.y + 15 + 18 * (line - 0.5)
  const pad = await p.locator('pre.code .ln').first().evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft)) // the line-number gutter (round five D2)
  await p.mouse.move(box.x + pad + 1, y(2))
  await p.mouse.down()
  await p.mouse.move(box.x + pad + 200, y(3), { steps: 4 })
  await expect(send()).toHaveCount(0) // not under a moving mouse
  await p.mouse.up()
  await expect(send()).toBeVisible()
  const at = (await send().boundingBox())!
  expect(at.y).toBeGreaterThan(y(3))
  expect(at.y).toBeLessThan(y(3) + 40)

  await p.keyboard.press('Escape') // the button first, then the preview
  await expect(send()).toHaveCount(0)
  await expect(p.getByRole('button', { name: 'Close preview' })).toBeVisible()
  await select('pre.code', 'two', 'three')
  await expect(send()).toHaveCount(0) // the same selection stays dismissed
  await p.evaluate(() => getSelection()!.removeAllRanges())
  await sleep(100)
  await select('pre.code', 'two', 'three')
  await expect(send()).toBeVisible()

  await api.write(h, c.id, ':perm\n')
  await expect(send()).toBeDisabled()
  await expect(send()).toHaveAttribute('title', "Answer what it's asking first")
  expect(await p.evaluate((id) => window.agentControl.sendToChat(id, 'x'), c.id)).toBe(false) // main checks too
  await api.write(h, c.id, ':work\n')
  await expect(send()).toBeEnabled()

  await p.keyboard.press('Tab')
  await expect(send()).toBeFocused()
  expect(await p.evaluate(() => getSelection()!.toString())).toBe('two\nthree')
  await p.keyboard.press('Enter')
  await expect(term()).toBeFocused()
  await expect(p.locator('.preview')).toHaveCount(0)
  await expect.poll(() => screen(c.id)).toMatch(/\[200~n\.txt:2-3\r?\n[\s\S]*two\r?\n[\s\S]*three\^\[\[201~/)
  await sleep(300)
  expect(await screen(c.id)).not.toContain('echo: three') // the stub echoes a line only once Enter ends it

  // the edit box, with unsaved edits
  await openFile('n.txt')
  await p.getByRole('button', { name: 'Edit file' }).click()
  const file = p.getByRole('textbox', { name: 'File contents' })
  await file.fill('one\nmine\nthree\n')
  await file.press('Meta+ArrowUp')
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('Shift+Meta+ArrowRight')
  await expect(send()).toBeVisible()
  await p.keyboard.press('Tab')
  await expect(send()).toBeFocused()
  await p.keyboard.press('Escape') // back in the edit box, still editing
  await expect(file).toBeFocused()
  await p.keyboard.press('ArrowLeft')
  await p.keyboard.press('Shift+Meta+ArrowRight')
  await send().click()
  const q = p.getByRole('dialog', { name: 'Save changes to n.txt?' })
  await q.getByRole('button', { name: 'Cancel' }).click()
  await expect(file).toHaveValue('one\nmine\nthree\n')
  expect(await screen(c.id)).not.toContain('mine')
  await send().click()
  await q.getByRole('button', { name: 'Discard' }).click()
  await expect(term()).toBeFocused()
  await expect.poll(() => screen(c.id)).toMatch(/\[200~n\.txt:2\r?\n[\s\S]*mine\^\[\[201~/)

  await openFile('m.md') // rendered: the file, no line
  await select('.md p', 'prose')
  await send().click()
  await expect.poll(() => screen(c.id)).toMatch(/\[200~m\.md\r?\n[\s\S]*prose\^\[\[201~/)
})

test('Send to chat from a report and a project terminal; an embedded paste end cannot escape', async () => {
  h = await start()
  const p = h.page
  const c = await api.startWorking(h, 'alpha', 'target')
  await api.write(h, c.id, ':sub qa-agent 1 the verdict is GO\n')
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await openChat('target')
  const pane = p.getByRole('region', { name: 'Subagents' })
  await pane.getByRole('button', { name: /^Finished/ }).click()
  await pane.getByRole('button', { name: 'qa-agent: stub qa-agent task, done' }).click()
  await select('.pbody p', 'verdict')
  await send().click()
  await expect(p.getByRole('region', { name: 'Subagent report' })).toHaveCount(0)
  await expect(term()).toBeFocused()
  await expect.poll(() => screen(c.id)).toMatch(/\[200~verdict\^\[\[201~$/)

  await p.getByRole('tab', { name: 'Terminal' }).click()
  const shell = p.locator('.tpane .xterm-helper-textarea')
  await expect(shell).toBeFocused()
  await p.keyboard.type('echo shell-$((40+2))-out')
  await p.keyboard.press('Enter')
  const line = p.locator('.tpane .xterm-rows > div', { hasText: /^shell-42-out/ })
  await expect(line).toBeVisible()
  const l = (await line.boundingBox())!
  await p.mouse.dblclick(l.x + 10, l.y + 8) // xterm's own layers cover the row
  await expect(send()).toBeVisible()
  const b = (await send().boundingBox())!
  expect(b.y - l.y).toBeGreaterThan(10)
  expect(b.y - l.y).toBeLessThan(50)
  await send().click()
  await expect(term()).toBeFocused()
  await expect.poll(() => screen(c.id)).toMatch(/\[200~shell-42-out\^\[\[201~$/)
  await p.getByRole('tab', { name: 'Terminal' }).click()
  await expect(send()).toHaveCount(0) // the selection was cleared

  // the contract for a diff: rows carry their line number, unselectable gutters stay out, and a row only touched at its start doesn't count
  await p.locator('.centre').evaluate((el) => {
    const d = document.createElement('div')
    d.id = 'fake'
    d.dataset.send = 'src/d.ts'
    d.innerHTML = '<div data-line="10"><i style="user-select:none">10</i><b>ten</b></div><div><b>gone</b></div><div data-line="11"><i style="user-select:none">11</i><b>eleven</b></div><div data-line="12"><b>twelve</b></div>'
    el.append(d)
    const b = d.querySelectorAll('b')
    getSelection()!.setBaseAndExtent(b[0].firstChild!, 0, b[3].firstChild!, 0)
  })
  await send().click()
  await expect.poll(() => screen(c.id)).toMatch(/\[200~src\/d\.ts:10-11\r?\n[\s\S]*ten\r?\n[\s\S]*gone\r?\n[\s\S]*eleven\^\[\[201~/)
  await p.evaluate(() => document.getElementById('fake')!.remove())

  const raw = (t: unknown, from?: unknown) => p.evaluate(([i, x, f]) => window.agentControl.sendToChat(i as string, x as string, f as never), [c.id, t, from] as const)
  expect(await raw('a\x1b[201~\rb')).toBe(true)
  await expect.poll(() => screen(c.id)).toMatch(/\[200~a\[201~\r?\n[\s\S]*b\^\[\[201~/)
  for (const [t, f] of [['', undefined], ['x'.repeat(20_001), undefined], [5, undefined], ['x', { path: '../x' }], ['x', { path: 'a\nb' }]]) expect(await raw(t, f)).toBe(false)
  expect(await p.evaluate(() => window.agentControl.sendToChat('nope', 'x'))).toBe(false)
})
