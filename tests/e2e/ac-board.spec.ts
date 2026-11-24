import { expect, test } from '@playwright/test'
import { api, card, closeApp, launchWith, tab, type Harness, newChatIn, cardNewChat } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const h1 = () => h.page.getByRole('heading', { level: 1 })
const term = () => h.page.getByRole('group', { name: 'Embedded claude terminal' })
const open = (title: string) => card(h, title).getByRole('button', { name: new RegExp(title) }).first()
const back = () => h.page.getByRole('button', { name: /All chats/ })

test('AC12 sidebar counts and the subline', async () => {
  h = await launchWith({})
  await api.start(h, 'alpha', 'a1'); await api.start(h, 'alpha', 'a2'); await api.start(h, 'Beta', 'b1')
  await expect(h.page.getByRole('button', { name: 'Open alpha', exact: true })).toContainText('2')
  await expect(h.page.getByRole('button', { name: 'Open Beta', exact: true })).toContainText('1')
  await expect(h.page.getByRole('button', { name: 'Open gamma', exact: true })).toHaveText('gamma')
  await expect(h.page.getByText('3 chats open')).toBeVisible()
})

test('AC12b subline wording and lane empty notes', async () => {
  h = await launchWith({})
  await expect(h.page.getByText('No chats open')).toBeVisible()
  await expect(h.page.getByText('Nothing waiting on you.')).toBeVisible()
  await expect(h.page.getByText('No chats working.')).toBeVisible()
  await expect(h1()).toHaveText('Nothing needs you')
  await api.startWorking(h, 'alpha', 'one')
  await expect(h.page.getByText('1 chat open')).toBeVisible()
  await expect(h.page.getByRole('heading', { level: 2, name: /Working/ })).toContainText('1')
})

test('AC13 open a card: title/repo pill; typing reaches the stub; board-time output is in the scrollback', async () => {
  h = await launchWith({})
  const c = await api.start(h, 'alpha', 'hello chat')
  await open('hello chat').click()
  await expect(h1()).toHaveText('hello chat')
  await expect(h.page.locator('.pill', { hasText: 'alpha' })).toBeVisible()
  await term().click()
  await h.page.keyboard.type('hello')
  await h.page.keyboard.press('Enter')
  await expect(term()).toContainText('echo: hello')
  await back().click()
  await expect(h.page.getByRole('textbox', { name: 'Chat name' })).toBeVisible()
  await api.write(h, c.id, 'while-away\n')
  await expect.poll(async () => (await api.scrollback(h, c.id)).data).toContain('echo: while-away')
  await open('hello chat').click()
  await expect(term()).toContainText('echo: while-away')
  await expect(term()).toContainText('echo: hello')
  await expect(term()).toContainText('stub claude ready')
})

test('AC14 Back by button and by Esc outside the terminal; Esc inside the terminal stays and reaches the pty', async () => {
  h = await launchWith({})
  const c = await api.start(h, 'alpha', 'esc test')
  await open('esc test').click()
  await expect(h1()).toHaveText('esc test')
  await back().click()
  await expect(h.page.locator('#board-h1')).toBeFocused()
  await open('esc test').click()
  await expect(h.page.locator('#chat-h1')).toBeFocused()
  // Esc inside the terminal
  await term().click()
  await h.page.keyboard.press('Escape')
  await expect(h1()).toHaveText('esc test')
  await expect(term()).toBeVisible()
  await expect.poll(async () => (await api.scrollback(h, c.id)).data).toContain('^[') // tty echoed the raw ESC byte
  // Esc outside the terminal
  await h.page.locator('#chat-h1').focus()
  await h.page.keyboard.press('Escape')
  await expect(h.page.locator('#board-h1')).toBeFocused()
  await expect(h.page.getByText('Where the project stands')).toHaveCount(0)
  expect(await api.chats(h)).toHaveLength(1) // chat keeps running
})

test('AC16 normal motion: startViewTransition is used and card/header share card-<id>', async () => {
  h = await launchWith({})
  const c = await api.start(h, 'alpha', 'vt test')
  await h.page.evaluate(() => {
    const w = window as unknown as { __vt: number }
    w.__vt = 0
    const orig = document.startViewTransition.bind(document)
    document.startViewTransition = ((cb: ViewTransitionUpdateCallback) => { w.__vt++; return orig(cb) }) as typeof document.startViewTransition
  })
  const vtName = (sel: string) => h.page.locator(sel).evaluate((e) => getComputedStyle(e).viewTransitionName)
  expect(await vtName('article.card')).toBe(`card-${c.id}`)
  await open('vt test').click()
  await expect(h.page.locator('#chat-h1')).toBeFocused()
  expect(await vtName('.headcard')).toBe(`card-${c.id}`)
  expect(await h.page.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBe(1)
  await back().click()
  await expect(h.page.locator('#board-h1')).toBeFocused()
  expect(await h.page.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBe(2)
  expect(await vtName('article.card')).toBe(`card-${c.id}`)
  // the project card's name morphs into a new chat's header
  await tab(h, 'Projects')
  const proj = await h.page.locator('.proj').first().evaluate((e) => getComputedStyle(e).viewTransitionName)
  expect(proj).toBe('proj-default-alpha')
})

test('AC16b reduced motion: no view transition, views still swap and focus still moves; no pulsing', async () => {
  h = await launchWith({})
  await h.page.emulateMedia({ reducedMotion: 'reduce' })
  await api.startWorking(h, 'alpha', 'rm test')
  await h.page.evaluate(() => {
    const w = window as unknown as { __vt: number }
    w.__vt = 0
    const orig = document.startViewTransition.bind(document)
    document.startViewTransition = ((cb: ViewTransitionUpdateCallback) => { w.__vt++; return orig(cb) }) as typeof document.startViewTransition
  })
  await expect(h.page.locator('.dot.pulse').first()).toHaveCSS('animation-name', 'none')
  await open('rm test').click()
  await expect(h1()).toHaveText('rm test')
  await expect(h.page.locator('#chat-h1')).toBeFocused()
  await back().click()
  await expect(h.page.locator('#board-h1')).toBeFocused()
  expect(await h.page.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBe(0)
  await newChatIn(h, 'Beta')
  await expect(h.page.locator('.xterm-helper-textarea')).toBeFocused()
})

test('AC17c rail tabs: Chats shows the lanes, Projects shows the project boxes; Back returns to the tab you left', async () => {
  h = await launchWith({})
  const rail = (n: string) => h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: n })
  await expect(rail('Chats')).toHaveAttribute('aria-current', 'page')
  await expect(h.page.getByRole('heading', { level: 2, name: /^Needs you/ })).toBeVisible()
  await expect(h.page.locator('.proj')).toHaveCount(0)
  await tab(h, 'Projects')
  await expect(rail('Projects')).toHaveAttribute('aria-current', 'page')
  await expect(rail('Chats')).not.toHaveAttribute('aria-current', 'page')
  await expect(h.page.locator('#board-h1')).toHaveText('Projects')
  await expect(h.page.locator('#board-h1')).toBeFocused()
  await expect(h.page.locator('.proj')).toHaveCount(3)
  await expect(h.page.getByRole('heading', { level: 2, name: /^Needs you/ })).toHaveCount(0)
  await expect(h.page.getByRole('textbox', { name: 'Chat name' })).toHaveCount(0)
  await cardNewChat(h, 'alpha')
  await expect(h.page.locator('#chat-h1')).toHaveText('New chat')
  await expect(rail('Projects')).toHaveAttribute('aria-current', 'page') // the chat came from this tab
  await h.page.getByRole('button', { name: /^alpha/ }).click() // Back: chat -> project view -> Projects
  await expect(h.page.locator('#project-h1')).toBeFocused()
  await h.page.getByRole('button', { name: /All projects/ }).click()
  await expect(h.page.locator('#board-h1')).toHaveText('Projects')
  await tab(h, 'Chats')
  await expect(h.page.locator('.proj')).toHaveCount(0)
  await expect(card(h, 'New chat')).toBeVisible()
  // a rail tab from inside a chat leaves the chat for that tab
  await open('New chat').click()
  await tab(h, 'Projects')
  await expect(h.page.locator('#board-h1')).toHaveText('Projects')
})

test('AC17 GitHub rail placeholder is aria-disabled and inert; entries with no folder offer to choose one', async () => {
  h = await launchWith({})
  await api.start(h, 'alpha', 'rail')
  await open('rail').click()
  await expect(h1()).toHaveText('rail')
  const nav = h.page.getByRole('navigation', { name: 'Sections' })
  const b = nav.getByRole('button', { name: 'GitHub' })
  await expect(b).toHaveAttribute('aria-disabled', 'true')
  await expect(b).toHaveAttribute('tabindex', '-1')
  await expect(b).toHaveAttribute('title', 'Coming later')
  await b.click({ force: true }) // Playwright treats aria-disabled as not actionable
  await expect(h1()).toHaveText('rail') // view unchanged
  for (const n of ['Claude', 'Skills', 'Agents', 'Plugins']) await expect(nav.getByRole('button', { name: `Choose ${n} folder` })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Chats' })).toHaveAttribute('aria-current', 'page')
})
