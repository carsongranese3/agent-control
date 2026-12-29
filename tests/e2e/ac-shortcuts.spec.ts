// The shortcuts popup: opened with ⌘/ from anywhere, a chat's terminal included.
import { expect, test } from '@playwright/test'
import { closeApp, launchWith, newChatIn, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

test('⌘/ toggles the shortcuts popup, from the board and from a chat; the Settings button and ⌘K open it too', async () => {
  h = await launchWith({})
  const popup = h.page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await h.page.keyboard.press('Meta+/')
  await expect(popup.getByRole('row', { name: /⌘J.*next chat that needs an answer/ })).toBeVisible()
  await expect(popup.getByText('Every other key in a chat goes to Claude.')).toBeVisible()
  await h.page.keyboard.press('Escape')
  await expect(popup).toBeHidden()

  await newChatIn(h, 'alpha')
  const term = h.page.locator('.xterm-helper-textarea').first()
  await term.focus()
  await h.page.keyboard.press('Meta+/')
  await expect(popup).toBeVisible()
  await h.page.keyboard.press('Meta+/')
  await expect(popup).toBeHidden()
  await expect(term).toBeFocused()

  await h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Settings' }).click()
  await h.page.getByRole('button', { name: /^Keyboard shortcuts/ }).click()
  await expect(popup).toBeVisible()
  await h.page.keyboard.press('Escape')
  await h.page.keyboard.press('Meta+k')
  await h.page.getByRole('combobox', { name: 'Search' }).fill('shortcuts')
  await h.page.keyboard.press('Enter')
  await expect(popup).toBeVisible()
})
