import { expect, test } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, newChatIn, sessions, tab, type Harness } from './helpers'

// QA probes for specs/chat-browser.md A and B: switches, races and hostile pages.
let h: Harness
let server: Server
let base = ''
const errors: string[] = []
test.beforeAll(async () => {
  server = createServer((q, r) => {
    const go = () => {
      r.setHeader('content-type', 'text/html')
      r.end(`<title>page${q.url}</title><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;height:3000px"><button id="save" style="position:absolute;left:100px;top:100px;width:120px;height:40px">Save</button>
        <script>window.clicks = 0; document.addEventListener('click', () => window.clicks++); addEventListener('keydown', (e) => { if (e.key === 'Escape') window.escaped = true })</script>`)
    }
    if (q.url!.startsWith('/slow')) setTimeout(go, 1500); else go()
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(() => server.close())
test.afterEach(async () => { if (h) await closeApp(h) })

const watch = () => { errors.length = 0; h.page.on('pageerror', (e) => errors.push(e.message)); h.page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) }) }
const layer = () => h.page.locator('.blayer:not([data-parked])')
const address = () => layer().getByRole('textbox', { name: 'Address' })
const browserTab = () => h.page.getByRole('tab', { name: 'Browser' })
const openPage = async (path: string) => { await address().fill(base + path); await address().press('Enter'); await expect(layer().getByRole('tab', { name: `page${path}` })).toBeVisible({ timeout: 10000 }) }
const guest = (path: string, code: string) => h.app.evaluate(async ({ webContents }, [p, c]) => {
  const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && w.getURL().endsWith(p))
  return g ? g.executeJavaScript(c) : 'gone'
}, [path, code]).catch((e) => { if (/frame was disposed/.test(String(e))) return 'closing'; throw e }) // caught mid-close: a poll looks again
const input = (path: string, evs: object[]) => h.app.evaluate(({ webContents }, [p, list]) => {
  const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && w.getURL().endsWith(p as string))!
  for (const x of list as object[]) g.sendInputEvent(x as never)
}, [path, evs] as const)
const click = (path: string, x = 150, y = 120) => input(path, [{ type: 'mouseMove', x, y }, { type: 'mouseDown', x, y, button: 'left', clickCount: 1 }, { type: 'mouseUp', x, y, button: 'left', clickCount: 1 }])
const overlay = (path: string) => guest(path, `!!document.querySelector('[popover]')`)
const point = () => layer().getByRole('button', { name: 'Point' })
const note = () => layer().getByRole('textbox', { name: 'What should change?' })
const scroll = async (id: string) => (await api.scrollback(h, id)).data
const chat = async (title: string) => (await api.chats(h)).find((c) => c.title === title)!
async function oneChat(path: string, title = 'c1') {
  h = await launchWith(); watch()
  await newChatIn(h, 'alpha', undefined, title)
  await expect.poll(() => chat(title)).toBeTruthy()
  await browserTab().click()
  await openPage(path)
  return chat(title)
}
/** New chat from the Sessions pane (workspace open) or the sidebar (board). */
async function newChat(n: string) {
  const s = sessions(h)
  if (await s.isVisible()) { await s.getByRole('textbox', { name: 'Chat name' }).fill(n); await s.getByRole('button', { name: 'New chat in alpha' }).click() }
  else await newChatIn(h, 'alpha', undefined, n)
  await expect.poll(() => chat(n)).toBeTruthy()
}
const startPick = async (path: string) => { await point().click(); await expect.poll(() => overlay(path)).toBe(true) }

test('leaving the Browser tab ends a pick (the overlay must not stay on the page)', async () => {
  await oneChat('/a')
  await startPick('/a')
  await h.page.getByRole('tab', { name: 'Chats' }).click()
  await expect.poll(() => overlay('/a'), { timeout: 3000 }).toBe(false)
})

test('Esc in the chat terminal reaches claude while a pick or note is left on the Browser tab', async () => {
  const c = await oneChat('/a')
  const escThen = async (word: string) => {
    await h.page.getByRole('tab', { name: 'Chats' }).click()
    await h.page.locator('.xterm:visible textarea').focus()
    await h.page.waitForTimeout(500) // the Chats tab guards Enter for a moment
    const from = (await scroll(c.id)).length
    await h.page.keyboard.press('Escape'); await h.page.keyboard.type(word); await h.page.keyboard.press('Enter')
    await expect.poll(() => scroll(c.id)).toContain(`echo: `)
    await expect.poll(async () => (await scroll(c.id)).slice(from)).toContain(word)
    return JSON.stringify((await scroll(c.id)).slice(from))
  }
  const control = await escThen('control')
  expect(control, 'without a pick the Escape byte reaches the pty').toMatch(/u001b|\^\[/)
  await browserTab().click()
  await startPick('/a'); await click('/a')
  await expect(note()).toBeFocused()
  await note().fill('half written')
  expect(await escThen('after'), 'with a note left on the Browser tab').toMatch(/u001b|\^\[/)
  await browserTab().click()
  await expect(note()).toHaveValue('half written') // it waited
})

test('browser_click by the chat during a pick is not swallowed as the user\'s pick', async () => {
  const c = await oneChat('/a')
  await startPick('/a')
  await api.write(h, c.id, `:mcp browser_click {"selector":"#save"}\n`)
  await expect.poll(() => scroll(c.id)).toContain('The user is pointing at something') // refused, so the user keeps their pick
  await h.page.waitForTimeout(500)
  expect({ pageClicks: await guest('/a', 'window.clicks'), noteBar: await note().count(), overlay: await overlay('/a') }).toEqual({ pageClicks: 0, noteBar: 0, overlay: true })
})

test('a click made by the page itself does not complete the pick', async () => {
  await oneChat('/a')
  await startPick('/a')
  await guest('/a', `document.querySelector('#save').click()`)
  await h.page.waitForTimeout(2000)
  expect({ noteBar: await note().count(), overlay: await overlay('/a') }).toEqual({ noteBar: 0, overlay: true })
})

test('navigation during a pick, a scrolled page, a modal dialog, an open outside-click menu, an iframe, tab 2', async () => {
  test.slow()
  const c = await oneChat('/a')
  // navigation ends it
  await startPick('/a')
  await guest('/a', `location.href = '/b'`)
  await expect(point()).toHaveAttribute('aria-pressed', 'false')
  await expect(layer().locator('.bpoint')).toHaveCount(0)
  await expect.poll(() => guest('/b', 'document.readyState')).toBe('complete')

  const send = async (path: string, text: string) => {
    await expect(note()).toBeFocused()
    await note().fill(text); await note().press('Enter')
    await expect(note()).toHaveCount(0)
    await expect.poll(async () => (await scroll(c.id)).replace(/\r?\n/g, '')).toContain(text)
    await h.page.waitForTimeout(900)
    const s = (await scroll(c.id)).replace(/\r?\n/g, '')
    return s.slice(s.lastIndexOf(text), s.lastIndexOf(text) + 500)
  }
  // scrolled page
  await guest('/b', `document.querySelector('#save').style.top = '1100px'; scrollTo(0, 1000)`)
  await startPick('/b'); await click('/b')
  expect(await send('/b', 'scrolled-note')).toMatch(/#save.*at 100,100/)
  // modal dialog that closes on backdrop click
  await guest('/b', `scrollTo(0,0); const d = document.createElement('dialog'); d.innerHTML = '<button id="in">Inside</button>'; d.style.cssText='position:fixed;left:50px;top:50px;margin:0;width:200px;height:150px;padding:20px;transform:translateX(5px)'; document.body.append(d); d.showModal(); d.addEventListener('click', (e) => { if (e.target === d) d.close() })`)
  const r = await guest('/b', `(() => { const r = document.querySelector('#in').getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)] })()`) as number[]
  await startPick('/b'); await click('/b', r[0], r[1])
  expect(await send('/b', 'dialog-note')).toContain('#in')
  expect(await guest('/b', `document.querySelector('dialog').open`)).toBe(true)
  await guest('/b', `document.querySelector('dialog').remove()`)
  // menu that closes on an outside pointerdown/mousedown/click
  await guest('/b', `const m = document.createElement('div'); m.id = 'menu'; m.textContent = 'Menu item'; m.style.cssText = 'position:fixed;left:20px;top:200px;width:200px;height:40px'; document.body.append(m); for (const t of ['pointerdown','mousedown','click']) document.addEventListener(t, (e) => { if (!m.contains(e.target)) m.remove() })`)
  await startPick('/b'); await click('/b', 60, 215)
  expect(await send('/b', 'menu-note')).toContain('#menu')
  expect(await guest('/b', `!!document.querySelector('#menu')`)).toBe(true)
  // iframe
  await guest('/b', `const f = document.createElement('iframe'); f.srcdoc = '<button>deep</button>'; f.style.cssText='position:fixed;left:300px;top:20px;width:150px;height:100px;border:0'; document.body.append(f); 1`)
  await h.page.waitForTimeout(300)
  await startPick('/b'); await click('/b', 340, 60)
  expect(await send('/b', 'frame-note')).toContain('embedded frame, clicked at 40,40 inside it: iframe')
  // tab 2
  await layer().getByRole('button', { name: 'New tab' }).click()
  await openPage('/two')
  await startPick('/two'); await click('/two')
  expect(await send('/two', 'second-tab-note')).toMatch(/tab 2, .*\/two"/)
  // switching tabs ends a pick
  await startPick('/two')
  await layer().getByRole('tab', { name: 'page/b' }).click()
  await expect.poll(() => overlay('/two')).toBe(false)
  await expect(layer().locator('.bpoint')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('Point on an emulated device picks what was clicked and names the device', async () => {
  const c = await oneChat('/a')
  await layer().getByRole('combobox', { name: 'Device' }).selectOption('iphone15')
  await expect.poll(() => guest('/a', 'innerWidth')).toBe(393)
  await startPick('/a'); await click('/a')
  await expect(layer().getByText('button "Save"')).toBeVisible()
  await note().fill('phone-note'); await note().press('Enter')
  await expect.poll(async () => (await scroll(c.id)).replace(/\r?\n/g, '')).toMatch(/phone-note.*#save.*120x40 px at 100,100.*as iPhone 15/)
})

test('keyboard: Enter on Point, Esc returns focus, sending returns focus, names', async () => {
  await oneChat('/a')
  await point().focus(); await h.page.keyboard.press('Enter')
  await expect.poll(() => overlay('/a')).toBe(true)
  await h.page.keyboard.press('Escape')
  await expect(point()).toBeFocused()
  await expect.poll(() => overlay('/a')).toBe(false)
  await h.page.keyboard.press('Enter'); await expect.poll(() => overlay('/a')).toBe(true); await click('/a')
  await expect(layer().getByRole('form', { name: 'Point' })).toBeVisible()
  await expect(layer().getByRole('button', { name: 'Send' })).toBeDisabled()
  await note().fill('   '); await note().press('Enter'); await expect(note()).toBeVisible()
  await note().fill('kb'); await note().press('Tab')
  await expect(layer().getByRole('button', { name: 'Send' })).toBeFocused()
  await h.page.keyboard.press('Enter')
  await expect(note()).toHaveCount(0)
  await expect(point()).toBeFocused()
})

test('several held notes are each submitted, in order, once the prompt is answered; a Working chat gets one at once', async () => {
  test.slow()
  const c = await oneChat('/a')
  await api.write(h, c.id, ':work\n')
  await startPick('/a'); await click('/a'); await note().fill('working-note'); await note().press('Enter')
  await expect.poll(() => scroll(c.id)).toMatch(/echo: About[\s\S]*working-note[\s\S]*points/)
  await h.page.waitForTimeout(900)
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await chat('c1')).needsReason).toBe('permission')
  for (const t of ['held-one', 'held-two', 'held-three']) {
    await startPick('/a'); await click('/a'); await note().fill(t); await note().press('Enter')
    await expect(layer().getByRole('status')).toContainText('permission prompt')
  }
  expect(await scroll(c.id)).not.toContain('held-')
  await api.write(h, c.id, ':work\n')
  await expect.poll(async () => (await scroll(c.id)).split('echo: About').length - 1, { timeout: 8000 }).toBe(4)
  const s = (await scroll(c.id)).replace(/\r?\n/g, '')
  expect(s.indexOf('held-one')).toBeLessThan(s.indexOf('held-two'))
  expect(s.indexOf('held-two')).toBeLessThan(s.indexOf('held-three'))
  expect(readdirSync(join(h.userData, 'points', c.id))).toHaveLength(4)
})

test('a chat ended or exited while picking, holding a note, or loading leaves nothing behind', async () => {
  test.slow()
  let c = await oneChat('/a')
  // exit non-zero while picking: overlay gone, pages kept, Point disabled, tools off; the project's only chat, dismissed, gives them back
  await startPick('/a')
  await api.write(h, c.id, ':exit 2\n')
  await expect.poll(async () => (await chat('c1')).status).toBe('exited')
  await expect.poll(() => overlay('/a')).toBe(false)
  await expect(point()).toBeDisabled()
  await expect(point()).toHaveAttribute('title', 'This chat exited')
  expect(await guest('/a', '1')).toBe(1)
  await h.page.evaluate((id) => window.agentControl.dismissChat(id), c.id)
  await h.page.waitForTimeout(300)
  expect(await guest('/a', '1')).toBe(1)
  // exit with a held note: note and screenshot dropped
  await newChat('c2'); c = await chat('c2')
  await browserTab().click(); await openPage('/b')
  await api.write(h, c.id, ':perm\n'); await expect.poll(async () => (await chat('c2')).needsReason).toBe('permission')
  await startPick('/b'); await click('/b'); await note().fill('dropped'); await note().press('Enter')
  await expect(layer().getByRole('status')).toBeVisible()
  await api.write(h, c.id, ':exit 3\n')
  await expect(layer().getByRole('status')).toHaveCount(0)
  await expect.poll(() => existsSync(join(h.userData, 'points', c.id))).toBe(false)
  // end while its page is still loading
  await newChat('c3'); c = await chat('c3')
  await api.write(h, c.id, `:mcp browser_open {"url":"${base}/slow"}\n`)
  await h.page.waitForTimeout(500)
  await h.page.evaluate((id) => window.agentControl.endChat(id), c.id)
  await h.page.waitForTimeout(2000)
  expect(await guest('/slow', '1')).toBe('gone')
  expect(errors.filter((e) => !/ERR_|GUEST_VIEW/.test(e))).toEqual([])
})

test('quick switching between two chats keeps each Browser and its tabs; a pick does not follow', async () => {
  test.slow()
  h = await launchWith(); watch()
  const start = async (n: string) => { await newChat(n); await browserTab().click() }
  await start('c1'); await openPage('/one'); await layer().getByRole('button', { name: 'New tab' }).click(); await openPage('/one2')
  await guest('/one', 'window.mark = 1'); await guest('/one2', 'window.mark = 2')
  await start('c2'); await openPage('/two')
  await startPick('/two')
  const s = sessions(h)
  for (let i = 0; i < 6; i++) await s.getByRole('button', { name: `Open c${(i % 2) + 1}` }).click()
  await expect.poll(() => overlay('/two')).toBe(false)
  await browserTab().click()
  await expect(layer().locator('.bchat')).toHaveText('c2')
  await expect(layer().locator('.bpoint')).toHaveCount(0)
  await s.getByRole('button', { name: 'Open c1' }).click(); await browserTab().click()
  await expect(address()).toHaveValue(`${base}/one2`)
  expect(await guest('/one', 'window.mark')).toBe(1)
  expect(await guest('/one2', 'window.mark')).toBe(2)
  // full screen: Esc leaves it, without going Back
  await layer().getByRole('button', { name: 'Full screen' }).click()
  await h.page.keyboard.press('Escape')
  await expect(layer().getByRole('button', { name: 'Full screen' })).toBeVisible()
  await expect(browserTab()).toHaveAttribute('aria-selected', 'true')
  expect(errors).toEqual([])
})

test('Show browsers waits for unsaved edits before switching to the other chat of the same project', async () => {
  h = await launchWith({ setup: (f) => writeFileSync(join(f.reposRoot, 'alpha', 'a.txt'), 'hello') })
  await h.page.evaluate(() => window.agentControl.setShowBrowser(true))
  const a = await api.start(h, 'alpha', 'a')
  await api.start(h, 'alpha', 'b')
  await tab(h, 'Chats')
  await card(h, 'b').getByRole('button', { name: 'Open b' }).click()
  await h.page.getByRole('button', { name: 'Files', exact: true }).click()
  await h.page.getByText('a.txt').click()
  await h.page.getByRole('button', { name: /Edit/ }).click()
  await h.page.getByRole('textbox', { name: 'File contents' }).fill('unsaved text')
  await api.write(h, a.id, `:mcp browser_open {"url":"${base}/shown"}\n`)
  await expect.poll(async () => await scroll(a.id), { timeout: 20000 }).toContain('MCP_RESULT')
  await h.page.waitForTimeout(500)
  await expect(h.page.getByRole('textbox', { name: 'File contents' })).toHaveValue('unsaved text')
  await h.page.keyboard.press('Meta+s')
  await expect(browserTab()).toHaveAttribute('aria-selected', 'true')
  await expect(layer().locator('.bchat')).toHaveText('a')
})

test('a first chat whose claude cannot start leaves the project Browser page in place', async () => {
  h = await launchWith({
    path: (f) => { const bin = join(f.tmp, 'bin'); mkdirSync(bin); writeFileSync(join(bin, 'claude'), '#!/bin/sh\nif [ "$1" = --version ]; then echo "2.1.335 (Claude Code)"; exit 0; fi\nsleep 1; exit 1\n'); chmodSync(join(bin, 'claude'), 0o755); return `${bin}:${process.env.PATH}` }
  })
  await h.page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'Open alpha', exact: true }).click()
  await browserTab().click()
  await openPage('/keep')
  await sessions(h).getByRole('button', { name: 'New chat in alpha' }).click()
  await expect.poll(async () => (await api.chats(h))[0]?.status).toBe('exited')
  expect(await guest('/keep', '1')).toBe(1)
  await h.page.evaluate(async () => window.agentControl.dismissChat((await window.agentControl.listChats())[0].id))
  await h.page.waitForTimeout(500)
  expect(await guest('/keep', '1'), 'page after dismissing the failed chat').toBe(1)
})

test('B6: screenshots are gone after quit, and a leftover folder is cleared at launch', async () => {
  const c = await oneChat('/a')
  await startPick('/a'); await click('/a'); await note().fill('x-note'); await note().press('Enter')
  const dir = join(h.userData, 'points')
  await expect.poll(() => existsSync(join(dir, c.id))).toBe(true)
  await closeApp(h)
  expect(existsSync(dir)).toBe(false)
  h = await launchWith({ setup: (f) => { mkdirSync(join(f.userData, 'points', 'left'), { recursive: true }) } })
  await expect(h.page.getByRole('heading', { level: 1 })).toBeVisible()
  expect(existsSync(join(h.userData, 'points'))).toBe(false)
})
