import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, closeApp, expandPanel, launchWith, newChatIn, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const launchSearch = () => launchWith({
  setup: (f) => {
    writeFileSync(join(f.reposRoot, 'alpha', 'n.txt'), 'old\n')
    const skill = join(f.tmp, 'claude-home', 'skills', 'feature')
    mkdirSync(skill, { recursive: true })
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: feature\ndescription: Add a feature.\n---\n# feature skill body\n')
  }
})
const dialog = () => h.page.getByRole('dialog', { name: 'Search' })
const input = () => dialog().getByRole('combobox', { name: 'Search' })
const options = () => dialog().getByRole('option')
const selected = () => dialog().getByRole('option', { selected: true })
const term = () => h.page.locator('#chat-term')
const open = async () => { await h.page.keyboard.press('Meta+k'); await expect(input()).toBeFocused() }
const find = async (q: string) => { await open(); await input().fill(q) }
/** What the pty echoed: the stub echoes every input line, and the tty echoes each character. */
const screen = async (id: string) => (await api.scrollback(h, id)).data

test('opens from the board and a terminal, ⌘K or Esc closes it and focus returns; nothing reaches the pty', async () => {
  h = await launchSearch()
  const p = h.page
  const projects = p.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Projects' })
  await tab(h, 'Projects')
  await projects.focus()
  await open()
  await expect(options()).toHaveText([/^alpha/, /^Beta/, /^gamma/])
  await p.keyboard.press('Meta+k')
  await expect(dialog()).toBeHidden()
  await expect(projects).toBeFocused()

  await tab(h, 'Chats')
  await newChatIn(h, 'alpha', undefined, 'c1')
  await expect(term()).toBeFocused()
  const [chat] = await api.chats(h)
  await expect.poll(() => screen(chat.id)).toContain('stub claude ready')
  const before = await screen(chat.id)
  await open()
  await p.keyboard.press('Meta+k')
  await expect(dialog()).toBeHidden()
  await expect(term()).toBeFocused()
  await open()
  await p.keyboard.press('Escape')
  await expect(dialog()).toBeHidden()
  await expect(term()).toBeFocused()
  await expect(p.getByRole('tablist', { name: 'Centre view' })).toBeVisible() // Esc did not also go Back
  expect(await screen(chat.id)).toBe(before)
})

test('keyboard picks a chat, a project, a skill and Settings; the picking Enter stays out of the terminal', async () => {
  h = await launchSearch()
  const p = h.page
  const c1 = await api.start(h, 'alpha', 'first chat')
  const c2 = await api.start(h, 'gamma', 'second chat')
  await expect.poll(() => screen(c2.id)).toContain('stub claude ready')
  const before = await screen(c2.id)

  await open()
  await expect(selected()).toHaveText(/^first chat/)
  await p.keyboard.press('ArrowDown')
  await expect(selected()).toHaveText(/^second chat/)
  await expect(input()).toHaveAttribute('aria-activedescendant', (await selected().getAttribute('id'))!)
  await p.keyboard.press('Enter')
  await expect(dialog()).toBeHidden()
  await expect(p.getByRole('heading', { name: 'second chat', exact: true })).toBeVisible()
  await expect(term()).toBeFocused()
  expect(await screen(c2.id)).toBe(before)

  await find('bet')
  await p.keyboard.press('Enter')
  await expect(p.getByRole('heading', { level: 1, name: 'Beta' })).toBeFocused()

  await find('feature')
  await expect(selected()).toHaveText('feature')
  await p.keyboard.press('Enter')
  await expect(p.locator('.preview')).toContainText('feature skill body')
  // again from inside that very view, on another centre tab
  await p.getByRole('button', { name: 'Close preview' }).click()
  await find('feature')
  await p.keyboard.press('Enter')
  await expect(p.locator('.preview')).toContainText('feature skill body')

  await find('login')
  await p.keyboard.press('Enter')
  await expect(p.getByRole('heading', { level: 1, name: 'Settings' })).toBeFocused()

  // every setting on the Settings page can be found by its name
  const names = await p.locator('.settings').locator('select, [role=switch]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).labels![0].textContent!))
  for (const n of names) {
    await find(n)
    await expect(options()).toHaveText([n])
    await p.keyboard.press('Escape')
  }

  await find('zzz')
  await expect(dialog().getByText('No matches.')).toBeVisible()
  await input().fill('first')
  await options().first().click()
  await expect(p.getByRole('heading', { name: 'first chat', exact: true })).toBeVisible()
  await expect(term()).toBeFocused()
  expect(c1.id).not.toBe(c2.id)
})

test('unsaved edits are still asked about, and the box does not open over that question', async () => {
  h = await launchSearch()
  const p = h.page
  await newChatIn(h, 'alpha', undefined, 'c1')
  await expandPanel(h, 'Files')
  await p.getByRole('tree').getByRole('treeitem', { name: 'n.txt' }).click()
  await p.getByRole('button', { name: 'Edit file' }).click()
  const file = p.getByRole('textbox', { name: 'File contents' })
  await file.fill('mine')
  const question = p.getByRole('dialog', { name: 'Save changes to n.txt?' })
  for (const q of ['c1', 'alpha', 'Settings']) {
    await file.focus()
    await find(q)
    if (q === 'alpha') await dialog().getByRole('group', { name: 'Projects' }).getByRole('option').first().click() // the project; New chat in alpha follows it
    else await p.keyboard.press('Enter')
    await expect(question).toBeVisible()
    await p.keyboard.press('Meta+k')
    await expect(dialog()).toBeHidden()
    await question.getByRole('button', { name: 'Cancel' }).click()
    await expect(file).toHaveValue('mine')
  }
  await file.focus()
  await p.keyboard.press('Meta+k')
  await expect(dialog()).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(dialog()).toBeHidden()
  await p.keyboard.type('!') // typing goes on in the edit box
  await expect(file).toHaveValue(/!/)
  await find('alpha')
  await dialog().getByRole('group', { name: 'Projects' }).getByRole('option').first().click() // the project; New chat in alpha follows it
  await question.getByRole('button', { name: 'Discard' }).click()
  await expect(p.getByRole('heading', { level: 1, name: 'alpha' })).toBeVisible()
})
