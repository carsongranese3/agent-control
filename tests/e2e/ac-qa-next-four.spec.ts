// QA gate for specs/next-four.md: how the four features behave together.
import { expect, test } from '@playwright/test'
import { api, card, closeApp, launchWith, sleep, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const boot = async () => {
  h = await launchWith({})
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
}
const h1 = () => h.page.locator('#chat-h1')
const endChat = () => h.page.getByRole('button', { name: 'End chat' })
const open = (title: string) => card(h, title).getByRole('button', { name: `Open ${title}`, exact: true }).click()
const asks = async (id: string) => (await api.chats(h)).find((c) => c.id === id)?.asks?.length ?? 0
const screen = async (id: string) => (await api.scrollback(h, id)).data
const titles = async () => (await api.chats(h)).map((c) => c.title).sort()

/** A to end, B next in line and waiting on a real permission prompt, C behind it. */
async function three() {
  await boot()
  const b = await api.startWorking(h, 'alpha', 'bee')
  await api.write(h, b.id, ':ask\n')
  await expect.poll(() => asks(b.id)).toBe(1)
  await api.start(h, 'alpha', 'sea')
  await api.start(h, 'alpha', 'aye')
  await sleep(300)
  await open('aye')
  await expect(h.page.locator('#chat-term')).toBeFocused()
  return { b, before: await screen(b.id) }
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`double-click on End chat ends one chat only (motion: ${reducedMotion})`, async () => {
    const { b, before } = await three()
    await h.page.emulateMedia({ reducedMotion })
    await endChat().dblclick()
    await expect(h1()).toHaveText('bee')
    await sleep(1000)
    expect(await titles()).toEqual(['bee', 'sea'])
    expect(await asks(b.id)).toBe(1)
    expect(await screen(b.id)).toBe(before)
  })

  test(`held Enter on End chat never reaches the next chat's permission prompt (motion: ${reducedMotion})`, async () => {
    const { b, before } = await three()
    await h.page.emulateMedia({ reducedMotion })
    await endChat().focus()
    // the first down is the press, every later one is an auto-repeat (repeat = true)
    for (let i = 0; i < 6; i++) await h.page.keyboard.down('Enter') // no wait: while the view is still changing
    for (let i = 0; i < 60; i++) { await h.page.keyboard.down('Enter'); await sleep(30) }
    await h.page.keyboard.up('Enter')
    await expect(h1()).toHaveText('bee')
    await sleep(500)
    expect(await titles()).toEqual(['bee', 'sea'])
    expect(await asks(b.id)).toBe(1)
    expect(await screen(b.id)).toBe(before)
  })
}

test('Enter pressed again right after End chat by keyboard is swallowed', async () => {
  const { b, before } = await three()
  await endChat().focus()
  await h.page.keyboard.press('Enter')
  await expect(h.page.locator('#chat-term')).toBeFocused()
  await h.page.keyboard.press('Enter')
  await sleep(300)
  expect(await asks(b.id)).toBe(1)
  expect(await screen(b.id)).toBe(before)
  expect(await titles()).toEqual(['bee', 'sea'])
})

test('⌘K over an Allow / Deny card: Enter and Esc in the box never press Allow', async () => {
  await boot()
  const b = await api.startWorking(h, 'alpha', 'bee')
  await api.write(h, b.id, ':ask\n')
  const allow = card(h, 'bee').getByRole('button', { name: 'Allow', exact: true })
  await expect(allow).toBeVisible()
  await sleep(700)
  for (const q of ['Chats', 'bee']) {
    await tab(h, 'Chats')
    await allow.focus()
    await h.page.keyboard.press('Meta+k')
    await h.page.getByRole('combobox', { name: 'Search' }).fill(q)
    await h.page.keyboard.press('Enter')
    await sleep(600)
    expect(await asks(b.id)).toBe(1)
  }
  await expect(h1()).toHaveText('bee')
  await expect(h.page.locator('#chat-term')).toBeFocused()
  expect(await asks(b.id)).toBe(1)
})

test('two chats asking: a second click where Deny was never answers the other chat', async () => {
  await boot()
  const a = await api.startWorking(h, 'alpha', 'aye')
  await api.write(h, a.id, ':ask\n')
  await expect.poll(() => asks(a.id)).toBe(1)
  const b = await api.startWorking(h, 'alpha', 'bee')
  await api.write(h, b.id, ':ask\n')
  await expect.poll(() => asks(b.id)).toBe(1)
  await h.page.setViewportSize({ width: 900, height: 800 }) // one column: the second card moves into the first's place
  const deny = card(h, 'aye').getByRole('button', { name: 'Deny', exact: true })
  await sleep(1700) // the resize moved the card: its next tick (1 s) sees that, then clicks count again after 500 ms
  const box = (await deny.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await h.page.mouse.click(x, y)
  for (let i = 0; i < 4; i++) { await sleep(100); await h.page.mouse.click(x, y) }
  await sleep(500)
  expect(await asks(a.id)).toBe(0)
  expect(await asks(b.id)).toBe(1)
})

test('a long request shows whole at the 900px minimum width', async () => {
  await boot()
  const a = await api.startWorking(h, 'alpha', 'aye')
  await h.page.setViewportSize({ width: 900, height: 800 })
  const command = 'echo harmless ' + 'x '.repeat(200) + '; rm -rf ~/important'
  await api.write(h, a.id, ':askfor ' + JSON.stringify({ tool_input: { command } }) + '\n')
  const pre = card(h, 'aye').locator('.perm pre')
  await expect(pre).toBeVisible()
  expect(await pre.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0)
})

test('⌘K opened over a full-screen Browser: Esc closes only the box', async () => {
  await boot()
  await api.start(h, 'alpha', 'aye')
  await open('aye')
  await h.page.getByRole('tab', { name: 'Browser' }).click()
  const layer = h.page.locator('.blayer:not([data-parked])')
  await layer.getByRole('button', { name: /full screen/i }).click()
  const exit = layer.getByRole('button', { name: /exit full screen/i })
  await expect(exit).toBeVisible()
  await h.page.keyboard.press('Meta+k')
  await expect(h.page.getByRole('dialog', { name: 'Search' })).toBeVisible()
  await h.page.keyboard.press('Escape')
  await expect(h.page.getByRole('dialog', { name: 'Search' })).toBeHidden()
  await expect(exit).toBeVisible()
})

test('⌘K in a project Terminal shell sends the shell nothing', async () => {
  await boot()
  await h.page.locator('button[aria-label="Open alpha"]').first().click()
  await h.page.getByRole('tab', { name: 'Terminal' }).click()
  const rows = h.page.locator('.xterm-rows')
  await expect(rows).toContainText('$')
  await h.page.locator('.xterm-helper-textarea').focus()
  await h.page.keyboard.type('cat -v')
  await h.page.keyboard.press('Enter')
  await sleep(500)
  const before = await rows.innerText()
  await h.page.keyboard.press('Meta+k')
  await h.page.getByRole('combobox', { name: 'Search' }).fill('zzz')
  await h.page.keyboard.press('Enter')
  await h.page.keyboard.press('ArrowDown')
  await h.page.keyboard.press('Meta+k')
  await expect(h.page.locator('.xterm-helper-textarea')).toBeFocused()
  await sleep(500)
  expect(await rows.innerText()).toBe(before)
})

test('after Allow by keyboard: focus goes to the heading and the card says Working while the command runs', async () => {
  await closeApp(h).catch(() => {})
  h = await launchWith({ env: { ASK_RUN_MS: '8000' } })
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  const a = await api.startWorking(h, 'alpha', 'aye')
  await api.write(h, a.id, ':ask\n')
  const allow = card(h, 'aye').getByRole('button', { name: 'Allow', exact: true })
  await expect(allow).toBeVisible()
  await sleep(700)
  await allow.focus()
  await h.page.keyboard.press('Enter')
  await expect(allow).toHaveCount(0)
  await sleep(500)
  await expect(h.page.locator('#board-h1')).toBeFocused()
  await expect(h.page.locator('section.lane', { hasText: 'Working' })).toContainText('aye')
})

test('a click right after the resume list shrinks (no Board re-render) does not press the Allow that moved under it', async () => {
  await boot()
  const a = await api.startWorking(h, 'alpha', 'aye')
  await api.write(h, a.id, ':ask\n')
  const allow = card(h, 'aye').getByRole('button', { name: 'Allow', exact: true })
  await expect(allow).toBeVisible()
  await sleep(700)
  // stand-in for any layout change above the lanes that Board does not re-render for (Resumable has its own state)
  const hit = await allow.evaluate((b: HTMLElement) => new Promise<boolean>((done) => {
    const spacer = document.createElement('div')
    spacer.style.cssText = 'height:60px;flex:none'
    // click in the same task as the shift, before the 1 s clock can re-render the card
    new MutationObserver((_, o) => { o.disconnect(); b.closest('.lane')!.before(spacer); b.click(); done(true) })
      .observe(document.body, { subtree: true, childList: true, characterData: true })
    b.closest('article')!.after(document.createTextNode(''))
  }))
  expect(hit).toBe(true)
  await sleep(500)
  expect(await asks(a.id)).toBe(1)
})

test('accessible names of two Allow buttons, and contrast of the card text', async () => {
  await boot()
  for (const n of ['aye', 'bee']) {
    const c = await api.startWorking(h, 'alpha', n)
    await api.write(h, c.id, ':askfor ' + JSON.stringify({ tool_name: 'Write', tool_input: { file_path: '/x/y.txt', content: 'secret' } }) + '\n')
  }
  await expect(h.page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(2)
  await expect(card(h, 'aye').getByRole('group', { name: 'The change' })).toHaveText('+secret') // round four: the change is shown
  for (const n of ['aye', 'bee']) await expect(h.page.getByRole('group', { name: `Permission request: Write, ${n}` })).toBeVisible()
  const ratios = await h.page.evaluate(() => {
    const rgb = (s: string) => s.match(/[\d.]+/g)!.slice(0, 3).map(Number)
    const lum = (s: string) => rgb(s).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0)
    const bg = (e: Element | null): string => { const c = getComputedStyle(e!).backgroundColor; return /^rgba\(.*, 0(\.[01]\d*)?\)$/.test(c) ? bg(e!.parentElement) : c } // a faint tint (the diff lines) counts as what is under it
    return [...document.querySelectorAll('.perm span, .perm pre, .perm button')].map((e) => { const [a, b] = [lum(getComputedStyle(e).color), lum(bg(e))]; return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) })
  })
  expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5)
})
