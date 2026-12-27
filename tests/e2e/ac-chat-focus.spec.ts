import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, expandPanel, launchWith, sessions, sleep, type Harness } from './helpers'

// v1 Q5 (changed 2026-12-26): opening a chat puts focus in its terminal; an exited one keeps the h1.
let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const input = () => h.page.locator('.xterm-helper-textarea')
const open = (t: string) => card(h, t).getByRole('button', { name: new RegExp(t) }).first()

test('Sessions rows and the Chats tab focus the terminal; updates never steal focus; an exited chat focuses its h1', async () => {
  h = await launchWith()
  const p = h.page
  const one = await api.start(h, 'alpha', 'one')
  await api.start(h, 'alpha', 'two')
  await open('one').click()
  await expect(input()).toBeFocused()
  await sessions(h).getByRole('button', { name: 'Open two' }).click()
  await expect(p.locator('#chat-h1')).toHaveText('two')
  await expect(input()).toBeFocused()
  await sessions(h).getByRole('button', { name: 'Open two' }).click() // already open: back into its terminal
  await expect(input()).toBeFocused()
  await p.getByRole('tab', { name: 'Project' }).click()
  await p.getByRole('tab', { name: 'Chats' }).click()
  await expect(input()).toBeFocused()

  // ⌘Esc leaves, and output or a status change does not pull focus back
  await p.keyboard.press('Meta+Escape')
  await expect(p.locator('#chat-h1')).toBeFocused()
  await sessions(h).getByRole('button', { name: 'Open one' }).click()
  await expect(p.locator('#chat-h1')).toHaveText('one')
  await expect(input()).toBeFocused()
  const name = sessions(h).getByRole('textbox', { name: 'Chat name' })
  await name.click()
  await api.write(h, one.id, ':work\n')
  await expect(p.locator('.headcard .pill', { hasText: 'Working' })).toBeVisible()
  await p.keyboard.type('typing')
  await expect(name).toHaveValue('typing')

  await api.write(h, one.id, ':exit 3\n')
  await expect(p.getByText('This chat exited (code 3).')).toBeVisible()
  await expect(name).toBeFocused()
  await p.getByRole('button', { name: /All chats/ }).click()
  await open('one').click()
  await expect(p.locator('#chat-h1')).toBeFocused()
})

test('a held Enter that opens a chat sends nothing to it; a later Enter does; a second Esc after closing a preview is ignored', async () => {
  h = await launchWith({ setup: (f) => writeFileSync(join(f.reposRoot, 'alpha', 'a.txt'), 'x') })
  const p = h.page
  const c = await api.start(h, 'alpha', 'held')
  const out = async () => (await api.scrollback(h, c.id)).data
  await expect.poll(out).toContain('stub claude ready')
  await api.write(h, c.id, ':perm\n')
  await expect(card(h, 'held')).toContainText('Asking permission')
  const before = await out()
  await open('held').focus()
  await p.keyboard.down('Enter')
  await expect(input()).toBeFocused()
  for (let i = 0; i < 10; i++) { await p.keyboard.down('Enter'); await sleep(80) } // auto-repeat, past the 500 ms
  await p.keyboard.up('Enter')
  await sleep(300)
  expect(await out()).toBe(before)
  await p.keyboard.type('yes') // other keys go through
  await p.keyboard.press('Enter')
  await expect.poll(out).toContain('echo: yes')

  await expandPanel(h, 'Files')
  const row = p.getByRole('treeitem', { name: 'a.txt' })
  await row.click()
  await expect(p.getByRole('button', { name: 'Close preview' })).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(input()).toBeFocused()
  await p.keyboard.down('Escape') // pressed again, then held
  for (let i = 0; i < 8; i++) { await p.keyboard.down('Escape'); await sleep(80) }
  await p.keyboard.up('Escape')
  await sleep(300)
  expect(await out()).not.toContain('^[')
  await p.keyboard.press('Escape')
  await expect.poll(out).toContain('^[')

  // clicking into the terminal is the user's own focus: Enter works at once
  await row.click()
  await p.getByRole('button', { name: 'Close preview' }).click()
  await expect(input()).toBeFocused()
  await p.getByRole('group', { name: 'Embedded claude terminal' }).click()
  await p.keyboard.type('now')
  await p.keyboard.press('Enter')
  await expect.poll(out).toContain('now\r\n')
})

test('a notification for the chat already open brings it out from behind a tab or a preview, never dropping unsaved edits', async () => {
  h = await launchWith({ setup: (f) => writeFileSync(join(f.reposRoot, 'alpha', 'a.txt'), 'x') })
  const p = h.page
  const c = await api.startWorking(h, 'alpha', 'behind')
  await api.write(h, c.id, ':perm\n')
  const click = () => h.app.evaluate(() => (globalThis as any).__agentControlTest.notifications[0].click())
  await expect.poll(() => h.app.evaluate(() => (globalThis as any).__agentControlTest.notifications.length)).toBe(1)
  await open('behind').click()
  await expect(input()).toBeFocused()
  for (const t of ['Project', 'Terminal', 'Browser']) {
    await p.getByRole('tab', { name: t, exact: true }).click()
    await expect(p.locator('#chat-h1')).toBeHidden()
    await click()
    await expect(p.locator('#chat-h1')).toBeVisible()
    await expect(p.locator('#chat-term')).toBeFocused()
  }
  await expandPanel(h, 'Files')
  await p.getByRole('treeitem', { name: 'a.txt' }).click()
  await expect(p.locator('#chat-h1')).toBeHidden()
  await click()
  await expect(p.locator('#chat-term')).toBeFocused()

  await p.getByRole('treeitem', { name: 'a.txt' }).click()
  await p.getByRole('button', { name: 'Edit file' }).click()
  await p.getByRole('textbox', { name: 'File contents' }).fill('my edit')
  await click()
  await sleep(600)
  await expect(p.getByRole('textbox', { name: 'File contents' })).toHaveValue('my edit')
})
