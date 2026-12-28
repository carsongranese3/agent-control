// The shortcut list: on the Settings page, opened with ⌘/ from anywhere, a chat's terminal included.
import { expect, test } from '@playwright/test'
import { closeApp, launchWith, newChatIn, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

test('⌘/ opens the shortcut list on the Settings page, from the board and from a chat', async () => {
  h = await launchWith({})
  const list = h.page.getByRole('table').filter({ hasText: 'Show this list' })
  await h.page.keyboard.press('Meta+/')
  await expect(h.page.getByRole('heading', { level: 2, name: 'Keyboard shortcuts' })).toBeFocused()
  await expect(list.getByRole('row', { name: /⌘J.*next chat that needs an answer/ })).toBeVisible()

  await tab(h, 'Chats') // Settings has no project list
  await newChatIn(h, 'alpha')
  await h.page.locator('.xterm-helper-textarea').first().focus()
  await h.page.keyboard.press('Meta+/')
  await expect(h.page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await expect(list).toBeVisible()
})
