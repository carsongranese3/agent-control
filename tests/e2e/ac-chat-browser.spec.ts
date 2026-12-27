import { expect, test } from '@playwright/test'
import { copyFileSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, newChatIn, sessions, tab, type Harness } from './helpers'

// specs/chat-browser.md A and B: a Browser per chat, and Point.
let h: Harness
let server: Server
let base = ''
let hits: Record<string, number> = {}
test.beforeAll(async () => {
  server = createServer((q, r) => {
    hits[q.url!] = (hits[q.url!] ?? 0) + 1
    r.setHeader('content-type', 'text/html')
    r.end(`<title>page${q.url}</title><body style="margin:0"><input id="t" style="display:block"><button id="save" style="position:absolute;left:100px;top:100px;width:120px;height:40px">Save &#27;[201~</button>
      <script>window.clicks = 0; document.addEventListener('click', () => window.clicks++, true); addEventListener('keydown', (e) => { if (e.key === 'Escape') window.escaped = true })</script>`)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(() => server.close())
test.beforeEach(() => { hits = {} })
test.afterEach(async () => { if (h) await closeApp(h) })

async function mcp(chatId: string, tool: string, args: object = {}) {
  const results = async () => (await api.scrollback(h, chatId)).data.split(/\r?\n/).filter((l) => l.startsWith('MCP_RESULT '))
  const before = (await results()).length
  await api.write(h, chatId, `:mcp ${tool} ${JSON.stringify(args)}\n`)
  await expect.poll(async () => (await results()).length, { timeout: 30000 }).toBe(before + 1)
  return (JSON.parse((await results())[before].slice('MCP_RESULT '.length)).result?.content?.[0]?.text ?? '') as string
}
const layer = () => h.page.locator('.blayer:not([data-parked])')
const address = () => layer().getByRole('textbox', { name: 'Address' })
const browserTab = () => h.page.getByRole('tab', { name: 'Browser' })
const openPage = async (path: string) => { await address().fill(base + path); await address().press('Enter'); await expect(layer().getByRole('tab', { name: `page${path}` })).toBeVisible({ timeout: 10000 }) }
/** Runs code in the guest on that path. */
const guest = (path: string, code: string) => h.app.evaluate(async ({ webContents }, [p, c]) => {
  const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && w.getURL().endsWith(p))
  return g ? g.executeJavaScript(c) : 'gone'
}, [path, code]).catch((e) => { if (/frame was disposed/.test(String(e))) return 'closing'; throw e }) // caught mid-close: a poll looks again
const chat = async (title: string) => (await api.chats(h)).find((c) => c.title === title)!

test('the first chat takes the project Browser over; every chat has its own; ending one closes its pages', async () => {
  h = await launchWith()
  const p = h.page
  await p.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'Open alpha', exact: true }).click()
  await browserTab().click()
  await openPage('/mine')
  await guest('/mine', `document.querySelector('#t').value = 'typed'`)
  await expect(layer().getByRole('button', { name: 'Point' })).toBeDisabled()
  await expect(layer().getByRole('button', { name: 'Point' })).toHaveAttribute('title', 'Open a chat first')

  // A2: taken over as it is, no reload
  const s = sessions(h)
  const start = async (name: string) => { await s.getByRole('textbox', { name: 'Chat name' }).fill(name); await s.getByRole('button', { name: 'New chat in alpha' }).click(); await expect.poll(() => chat(name)).toBeTruthy() }
  await start('c1')
  const c1 = await chat('c1')
  expect(await mcp(c1.id, 'browser_tabs')).toContain(`${base}/mine`)
  await browserTab().click()
  await expect(address()).toHaveValue(`${base}/mine`)
  await expect(layer().locator('.bchat')).toHaveText('c1')
  expect(await guest('/mine', `document.querySelector('#t').value`)).toBe('typed')
  expect(hits['/mine']).toBe(1)

  // A3, A1: the second chat starts empty and stays apart
  await start('c2')
  const c2 = await chat('c2')
  expect(c2.browserId).not.toBe(c1.browserId)
  await browserTab().click()
  await expect(address()).toHaveValue('')
  await expect(layer().getByText('Enter a URL')).toBeVisible()
  await mcp(c2.id, 'browser_open', { url: `${base}/two` })
  await expect(address()).toHaveValue(`${base}/two`)
  expect(await mcp(c1.id, 'browser_tabs')).not.toContain('/two')
  expect(await mcp(c2.id, 'browser_tabs')).not.toContain('/mine')

  // a page the other chat opens waits for it, and says so
  await api.write(h, c1.id, `:open ${base}/later\n`)
  await expect(s.getByRole('button', { name: 'Open c1' }).getByText('Page waiting')).toBeVisible()
  await expect(address()).toHaveValue(`${base}/two`)
  await s.getByRole('button', { name: 'Open c1' }).click()
  await expect(browserTab()).toHaveAttribute('aria-selected', 'true')
  await expect(address()).toHaveValue(`${base}/later`)
  await layer().getByRole('tab', { name: 'page/mine' }).click()
  expect(await guest('/mine', `document.querySelector('#t').value`)).toBe('typed')

  // coming back to a chat doesn't open its last page again
  await s.getByRole('button', { name: 'Open c2' }).click()
  await s.getByRole('button', { name: 'Open c1' }).click()
  await expect(h.page.getByRole('tab', { name: 'Chats' })).toHaveAttribute('aria-selected', 'true')
  expect(hits['/later']).toBe(1)

  // A5: the project view shows the chat last opened there
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await browserTab().click()
  await expect(layer().locator('.bchat')).toHaveText('c1')

  // A4: a chat's pages go with it; without chats the project has a new, empty Browser
  await p.evaluate((id) => window.agentControl.endChat(id), c1.id)
  await expect.poll(() => guest('/mine', '1')).toBe('gone')
  await expect(layer().locator('.bchat')).toHaveText('c2')
  expect(await guest('/two', '1')).toBe(1)
  await p.evaluate((id) => window.agentControl.endChat(id), c2.id)
  await expect.poll(() => guest('/two', '1')).toBe('gone')
  await expect(layer().locator('.bchat')).toHaveCount(0)
  await expect(address()).toHaveValue('')
})

test('startChat never hands over a Browser that is another chat\'s, another project\'s, or not an id', async () => {
  h = await launchWith()
  const start = (repo: string, b: unknown) => h.page.evaluate(async ([r, id]) => { const x = await window.agentControl.startChat('default', r as string, undefined, undefined, id as string); if (!x.ok) throw new Error(x.error.code); return x.value }, [repo, b])
  await expect(h.page.getByRole('heading', { level: 1 })).toBeVisible() // the window listens by now
  const a = await start('alpha', undefined)
  expect(await mcp(a.id, 'browser_open', { url: `${base}/secret` })).toContain('Opened tab')
  for (const [repo, id] of [['alpha', a.browserId], ['Beta', a.browserId], ['alpha', 'x'], ['alpha', 5]] as const) expect((await start(repo, id)).browserId).not.toBe(id)
  await h.page.evaluate((id) => window.agentControl.endChat(id), a.id)
  expect((await start('alpha', a.browserId)).browserId).not.toBe(a.browserId) // nor an ended chat's
})

test('Point: the note, element and screenshot reach the chat; the page never sees the click; Esc cancels', async () => {
  h = await launchWith()
  const p = h.page
  await newChatIn(h, 'alpha', undefined, 'c1')
  await expect.poll(() => chat('c1')).toBeTruthy()
  const c = await chat('c1')
  await browserTab().click()
  await openPage('/p')
  const point = layer().getByRole('button', { name: 'Point' })
  const input = (e: object[]) => h.app.evaluate(({ webContents }, evs) => { const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')!; for (const x of evs) g.sendInputEvent(x as never) }, e)
  const click = () => input([{ type: 'mouseMove', x: 150, y: 120 }, { type: 'mouseDown', x: 150, y: 120, button: 'left', clickCount: 1 }, { type: 'mouseUp', x: 150, y: 120, button: 'left', clickCount: 1 }])
  const overlay = () => guest('/p', `!!document.querySelector('[popover]')`)
  const note = layer().getByRole('textbox', { name: 'What should change?' })
  const seen = async () => (await api.scrollback(h, c.id)).data
  const pickIt = async () => { await point.click(); await expect.poll(overlay).toBe(true); await click(); await expect(note).toBeFocused() }

  // B2: Esc in the page, then in the app; neither reaches the page nor goes Back
  await point.click()
  await expect.poll(overlay).toBe(true)
  await input([{ type: 'keyDown', keyCode: 'Escape' }])
  await expect(point).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(overlay).toBe(false)
  expect(await guest('/p', 'window.escaped')).toBeFalsy()
  await point.click()
  await expect.poll(overlay).toBe(true)
  await guest('/p', `dispatchEvent(new MouseEvent('click', { clientX: 5, clientY: 5, bubbles: true })); 1`) // a page can't pick for the user
  await p.waitForTimeout(300)
  await expect(note).toHaveCount(0)
  await point.click()
  await pickIt()
  await expect(layer().getByText('button "Save')).toBeVisible()
  await expect.poll(overlay).toBe(false) // the outline is gone from the page once it is in the screenshot
  await p.keyboard.press('Escape')
  await expect(note).toHaveCount(0)
  expect(await guest('/p', 'window.clicks')).toBe(0)
  await expect(browserTab()).toHaveAttribute('aria-selected', 'true')

  // B1, B4
  await pickIt()
  await note.press('Enter') // empty: nothing sent
  await note.fill('move it left')
  await note.press('Enter')
  await expect(note).toHaveCount(0)
  await expect.poll(seen).toMatch(/points\/.*\.png/)
  const out = (await seen()).replace(/\r?\n/g, '')
  expect(out).toContain('About the page in your Browser: move it left (I pointed at the element: button')
  expect(out).toContain('#save')
  expect(out).toContain('/p"')
  expect(await guest('/p', 'window.clicks')).toBe(0)
  const dir = join(h.userData, 'points', c.id)
  const [png] = readdirSync(dir)
  expect(statSync(join(dir, png)).mode & 0o777).toBe(0o600)
  expect(statSync(join(dir, png)).size).toBeGreaterThan(500)

  // B1: dragging marks an area instead, in any direction; the page sees none of it
  await p.waitForTimeout(900) // the first note's Enter comes 600 ms after its text
  const r = await guest('/p', `(() => { const b = document.querySelector('#save').getBoundingClientRect(); return [b.left - 8, b.top - 8, b.right + 12, b.bottom + 10].map(Math.round) })()`) as number[]
  const drag = (x1: number, y1: number, x2: number, y2: number) => input([{ type: 'mouseMove', x: x1, y: y1 }, { type: 'mouseDown', x: x1, y: y1, button: 'left', clickCount: 1 },
    ...[0.5, 1].map((k) => ({ type: 'mouseMove', x: Math.round(x1 + (x2 - x1) * k), y: Math.round(y1 + (y2 - y1) * k), button: 'left', modifiers: ['leftButtonDown'] })), { type: 'mouseUp', x: x2, y: y2, button: 'left', clickCount: 1 }])
  await point.click()
  await expect.poll(overlay).toBe(true)
  await drag(r[2], r[3], r[0], r[1])
  await expect(note).toBeFocused()
  await expect(layer().getByText(`area ${r[2] - r[0]}x${r[3] - r[1]} "Save`)).toBeVisible()
  await expect.poll(overlay).toBe(false)
  await note.fill('more room here')
  await note.press('Enter')
  await expect.poll(async () => (await seen()).replace(/\r?\n/g, '')).toContain(`more room here (I marked an area ${r[2] - r[0]}x${r[3] - r[1]} "Save`)
  await expect.poll(() => readdirSync(dir).length).toBe(2)
  if (process.env.POINT_SHOT) copyFileSync(join(dir, readdirSync(dir).find((f) => f !== png)!), process.env.POINT_SHOT)
  expect(await guest('/p', 'window.clicks')).toBe(0)
  // a shaky click is still a click
  await point.click()
  await expect.poll(overlay).toBe(true)
  await drag(150, 120, 152, 121)
  await expect(layer().getByText('button "Save')).toBeVisible()
  await p.keyboard.press('Escape')

  // B3: held while the chat waits on a permission prompt
  await p.waitForTimeout(900) // the first note's Enter comes 600 ms after its text
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await chat('c1')).needsReason).toBe('permission')
  await pickIt()
  await note.fill('held note')
  await note.press('Enter')
  await expect(layer().getByRole('status')).toContainText('once you\'ve answered what it\'s asking')
  await p.waitForTimeout(800)
  expect(await seen()).not.toContain('held note')
  await api.write(h, c.id, ':work\n')
  await expect.poll(seen).toContain('held note')
  await expect(layer().getByRole('status')).toHaveCount(0)

  // another agent's hook turns the chat Working while the prompt is still up: the note's Enter would approve it
  await p.waitForTimeout(900)
  await api.write(h, c.id, ':ask\n')
  await expect.poll(async () => (await chat('c1')).needsReason).toBe('permission')
  await pickIt()
  await note.fill('second held note')
  await note.press('Enter')
  await api.write(h, c.id, ':askkill\n') // the board no longer holds the ask (that would keep the chat in Needs you), the terminal's prompt is still up
  await expect.poll(async () => (await chat('c1')).asks).toBeUndefined()
  await api.write(h, c.id, ':bashfail ls\n')
  await expect.poll(async () => (await chat('c1')).status).toBe('working')
  await p.waitForTimeout(800)
  expect(await seen()).not.toContain('second held note')
  await expect(layer().getByRole('status')).toBeVisible()
  await api.write(h, c.id, ':answer\n')
  await expect.poll(seen).toContain('second held note')

  // B6
  await p.evaluate((id) => window.agentControl.endChat(id), c.id)
  await expect.poll(() => existsSync(dir)).toBe(false)
})

test('Point: a chat still asking whether to trust the folder gets no typing', async () => {
  h = await launchWith({ setup: (f) => writeFileSync(join(f.reposRoot, 'alpha', '.untrusted'), '') })
  await newChatIn(h, 'alpha', undefined, 'c1')
  await expect.poll(() => chat('c1')).toBeTruthy()
  const c = await chat('c1')
  const seen = async () => (await api.scrollback(h, c.id)).data
  await browserTab().click()
  await openPage('/p')
  await layer().getByRole('button', { name: 'Point' }).click()
  await expect.poll(() => guest('/p', `!!document.querySelector('[popover]')`)).toBe(true)
  await h.app.evaluate(({ webContents }) => { const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')!
    for (const type of ['mouseDown', 'mouseUp'] as const) g.sendInputEvent({ type, x: 150, y: 120, button: 'left', clickCount: 1 }) })
  const note = layer().getByRole('textbox', { name: 'What should change?' })
  await note.fill('too early')
  await note.press('Enter')
  await expect(layer().getByRole('status')).toBeVisible()
  await h.page.waitForTimeout(800)
  expect(await seen()).not.toContain('too early')
  await api.write(h, c.id, ':trust\n')
  await expect.poll(seen).toContain('too early')
})

test('Show browsers brings the chat itself on screen, not only its project', async () => {
  h = await launchWith()
  await h.page.evaluate(() => window.agentControl.setShowBrowser(true))
  const a = await api.start(h, 'alpha', 'a')
  await api.start(h, 'alpha', 'b')
  await tab(h, 'Chats')
  await card(h, 'b').getByRole('button', { name: 'Open b' }).click()
  await mcp(a.id, 'browser_open', { url: `${base}/shown` })
  await expect(browserTab()).toHaveAttribute('aria-selected', 'true')
  await expect(layer().locator('.bchat')).toHaveText('a')
  await expect(address()).toHaveValue(`${base}/shown`)
})
