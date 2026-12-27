import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, expandPanel, launchWith, newChatIn, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const h1 = () => h.page.locator('#chat-h1')
const endChat = () => h.page.getByRole('button', { name: 'End chat' })
const open = (title: string) => card(h, title).getByRole('button', { name: new RegExp(title) }).first().click()

test('End chat and Dismiss open the next chat, terminal focused; only another project Working left -> Chats board', async () => {
  h = await launchWith({})
  await api.startWorking(h, 'Beta', 'far working')
  const far = await api.start(h, 'gamma', 'far waiting')
  await api.start(h, 'alpha', 'first')
  const dead = await api.start(h, 'alpha', 'dead')
  await api.write(h, dead.id, ':exit 3\n')
  await open('first')
  await endChat().click()
  await expect(h1()).toHaveText('dead') // same project before the older chat of another
  await expect(h1()).toBeFocused() // exited: no terminal input to type into
  await h.page.getByRole('button', { name: 'Dismiss' }).click()
  await expect(h1()).toHaveText('far waiting')
  await expect(h.page.locator('#chat-term')).toBeFocused()
  await expect.poll(async () => (await api.chats(h)).map((c) => c.title).sort()).toEqual(['far waiting', 'far working'])
  // prev is null: Back goes to the tab's page
  await h.page.getByRole('button', { name: /^All chats/ }).click()
  await expect(h.page.locator('#board-h1')).toBeVisible()

  // from the Projects tab, "the board" still means the Chats board
  await tab(h, 'Projects')
  await h.page.getByRole('button', { name: 'Open gamma', exact: true }).click()
  await h.page.getByRole('button', { name: 'Open far waiting' }).click()
  await expect(h1()).toHaveText('far waiting')
  await endChat().click()
  await expect(h.page.locator('#board-h1')).toBeFocused()
  await expect(card(h, 'far working')).toBeVisible()
  expect((await api.chats(h)).map((c) => c.id)).not.toContain(far.id)
})

test('Cancel on unsaved edits ends nothing; Discard ends and moves on', async () => {
  h = await launchWith({ setup: (f) => writeFileSync(join(f.reposRoot, 'alpha', 'n.txt'), 'old\n') })
  await api.start(h, 'alpha', 'other')
  await newChatIn(h, 'alpha', undefined, 'edited')
  await expandPanel(h, 'Files')
  await h.page.getByRole('tree').getByRole('treeitem', { name: 'n.txt' }).click()
  await h.page.getByRole('button', { name: 'Edit file' }).click()
  const box = h.page.getByRole('textbox', { name: 'File contents' })
  await box.fill('mine')
  const dialog = h.page.getByRole('dialog', { name: 'Save changes to n.txt?' })
  // the preview covers End chat, so click it underneath
  const end = () => h.page.locator('button', { hasText: 'End chat' }).dispatchEvent('click')
  await end()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(box).toHaveValue('mine')
  expect(await api.chats(h)).toHaveLength(2)
  await end()
  await dialog.getByRole('button', { name: 'Discard' }).click()
  await expect(h1()).toHaveText('other')
  await expect(h.page.locator('#chat-term')).toBeFocused()
  await expect.poll(async () => (await api.chats(h)).map((c) => c.title)).toEqual(['other'])
})
