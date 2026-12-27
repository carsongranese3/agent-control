import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { api, card, closeApp, expandPanel, launchWith, newChatIn, sessions, sleep, tab, type Harness } from './helpers'

let h: Harness
let server: Server
let base = ''
test.beforeAll(async () => {
  server = createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>page</title>') })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(() => server.close())
test.afterEach(async () => { if (h) await closeApp(h) })

const file = () => join(h.reposRoot, 'alpha', 'n.txt')
const onDisk = () => readFileSync(file(), 'utf8')
const box = () => h.page.getByRole('textbox', { name: 'File contents' })
const dialog = () => h.page.getByRole('dialog', { name: 'Save changes to n.txt?' })
const answer = async (a: 'Save' | 'Discard' | 'Cancel') => { await dialog().getByRole('button', { name: a, exact: true }).click(); await expect(dialog()).toBeHidden() }
const row = (n: string) => h.page.getByRole('tree').getByRole('treeitem', { name: n })
const centre = (n: string | RegExp) => h.page.getByRole('tablist', { name: 'Centre view' }).getByRole('tab', { name: n })

const launchFiles = () => launchWith({
  setup: (f) => {
    writeFileSync(join(f.reposRoot, 'alpha', 'n.txt'), 'old\n')
    writeFileSync(join(f.reposRoot, 'alpha', 'other.txt'), 'other\n')
    writeFileSync(join(f.reposRoot, 'alpha', 'CLAUDE.md'), '- Run dev: `echo ran`\n')
  }
})
/** Opens n.txt (if it isn't the preview already) and types `text` over it. */
async function edit(text: string) {
  if (!(await h.page.locator('.preview').count())) { await expandPanel(h, 'Files'); await row('n.txt').click() }
  if (!(await box().count())) await h.page.getByRole('button', { name: 'Edit file' }).click()
  await box().fill(text)
  await expect(h.page.getByText('• unsaved')).toBeVisible()
}

test('every way out of a preview with unsaved edits asks first; Cancel keeps them, Discard drops them, Save writes them', async () => {
  h = await launchFiles()
  const p = h.page
  await newChatIn(h, 'alpha', undefined, 'c1')
  await expect(centre(/^Chats/)).toHaveAttribute('aria-selected', 'true')
  await edit('mine')
  const outs: Array<[string, () => Promise<void>]> = [
    ['another file', () => row('other.txt').click()],
    ['centre tab', () => centre('Browser').click()],
    ['session', () => sessions(h).getByRole('button', { name: 'Open c1' }).click()],
    ['New chat', () => sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()],
    ['rail tab', () => tab(h, 'Projects')],
    ['rail Settings', () => p.getByRole('button', { name: 'Settings' }).click()],
    ['Back', () => p.locator('.preview').getByRole('button', { name: /^alpha/ }).click()],
    ['Close preview', () => p.getByRole('button', { name: 'Close preview' }).click()],
    ['Esc', async () => { await box().press('Escape'); await p.keyboard.press('Escape') }]
  ]
  for (const [name, out] of outs) await test.step(name, async () => {
    await out()
    await expect(dialog()).toBeVisible()
    await expect(dialog().getByRole('button', { name: 'Cancel' })).toBeFocused()
    await answer('Cancel')
    await expect(box()).toHaveValue('mine')
  })
  expect(await api.chats(h)).toHaveLength(1) // New chat was cancelled too

  // Esc in the dialog cancels it, and only it
  await centre('Project').click()
  await expect(dialog()).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(dialog()).toBeHidden()
  await expect(box()).toHaveValue('mine')

  // Discard does what was asked and leaves the file alone
  await row('other.txt').click()
  await answer('Discard')
  await expect(p.locator('.preview pre.code')).toHaveText('other\n')
  expect(onDisk()).toBe('old\n')

  // Save writes it, then does what was asked
  await row('n.txt').click()
  await edit('saved')
  await centre(/^Chats/).click()
  await answer('Save')
  await expect(p.locator('.chatbody .xterm')).toBeVisible()
  await expect(p.locator('.preview')).toHaveCount(0)
  expect(onDisk()).toBe('saved')
})

test('the preview covers Run this repo and End chat; a notification click asks', async () => {
  h = await launchFiles()
  await newChatIn(h, 'alpha', undefined, 'c1')
  await expect(centre(/^Chats/)).toHaveAttribute('aria-selected', 'true')
  const c2 = await api.startWorking(h, 'Beta', 'c2')
  await edit('mine')
  await expect(h.page.getByRole('button', { name: 'End chat' })).toBeHidden()
  await expect(h.page.getByRole('button', { name: 'Run alpha' })).toHaveCount(0)
  await api.write(h, c2.id, ':perm\n')
  const click = () => h.app.evaluate(() => { const n = (globalThis as any).__agentControlTest.notifications; n[n.length - 1]?.click(); return n.length })
  await expect.poll(click).toBe(1)
  await answer('Cancel')
  await expect(box()).toHaveValue('mine')
  await click()
  await answer('Discard')
  await expect(h.page.locator('#chat-h1')).toHaveText('c2')
})

test('what the user did not do never closes unsaved edits: the page waits, and the chat ending leaves its project open', async () => {
  h = await launchFiles()
  const p = h.page
  await h.page.evaluate(() => window.agentControl.setShowBrowser(true))
  await newChatIn(h, 'alpha', undefined, 'c1')
  await expect(centre(/^Chats/)).toHaveAttribute('aria-selected', 'true')
  const id = (await api.chats(h))[0].id
  const other = await api.start(h, 'Beta', 'c2')
  await edit('mine')
  await api.write(h, id, `:open ${base}/one\n`)
  await sleep(1500)
  await expect(box()).toHaveValue('mine')
  await expect(dialog()).toBeHidden()
  await box().press('Meta+s') // clean: now it shows
  await expect(centre('Browser')).toHaveAttribute('aria-selected', 'true')
  await expect(p.locator('.preview')).toHaveCount(0)
  expect(onDisk()).toBe('mine')

  // another project's chat asks to be shown, and this chat exits
  await edit('again')
  await api.write(h, other.id, `:open ${base}/two\n`)
  await api.write(h, id, ':exit 0\n')
  await expect.poll(async () => (await api.chats(h)).length).toBe(1)
  await sleep(1000)
  await expect(box()).toHaveValue('again')
  await p.getByRole('button', { name: 'Close preview' }).click()
  await answer('Save')
  expect(onDisk()).toBe('again')
  await expect(p.locator('#project-h1')).toHaveText('Beta')
  await expect(centre('Browser')).toHaveAttribute('aria-selected', 'true')
})

test('a clean preview and the tree follow the disk; saving over a newer file asks Reload / Overwrite / Cancel', async () => {
  h = await launchFiles()
  const p = h.page
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  await row('n.txt').click()
  await expect(p.locator('pre.code')).toHaveText('old\n')
  writeFileSync(file(), 'theirs\n')
  writeFileSync(join(h.reposRoot, 'alpha', 'new.txt'), '')
  await expect(p.locator('pre.code')).toHaveText('theirs\n', { timeout: 8000 })
  await expect(row('new.txt')).toBeVisible({ timeout: 8000 })

  const conflict = p.getByRole('dialog', { name: 'n.txt changed on disk while you were editing.' })
  await edit('mine')
  writeFileSync(file(), 'theirs 2\n')
  await sleep(5500) // a refresh passes: the edits stay
  await expect(box()).toHaveValue('mine')
  await box().press('Meta+s')
  await conflict.getByRole('button', { name: 'Cancel' }).click()
  await expect(box()).toHaveValue('mine')
  expect(onDisk()).toBe('theirs 2\n')
  await box().press('Meta+s')
  await conflict.getByRole('button', { name: 'Overwrite' }).click()
  await expect(p.getByText('• unsaved')).toHaveCount(0)
  expect(onDisk()).toBe('mine')

  // the same question when saving on the way out; Reload stays on the file
  await box().fill('mine 2')
  writeFileSync(file(), 'theirs 3\n')
  await p.getByRole('button', { name: 'Close preview' }).click()
  await answer('Save')
  await conflict.getByRole('button', { name: 'Reload' }).click()
  await expect(box()).toHaveValue('theirs 3\n')
  await expect(p.getByText('• unsaved')).toHaveCount(0)
  expect(onDisk()).toBe('theirs 3\n')
})
