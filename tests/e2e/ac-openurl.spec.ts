import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, newChatIn, tab, type Harness } from './helpers'

let h: Harness
let server: Server
let base = ''
test.beforeAll(async () => {
  server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<title>page${q.url}</title>`) })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(() => server.close())
test.afterEach(async () => { if (h) await closeApp(h) })

const guestTitle = () => h.app.evaluate(async ({ webContents }) => {
  const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')
  return g ? g.executeJavaScript('document.title').catch(() => null) : null
})

test('chat links open in the Browser tab: `open <url>` from the chat, a clicked link, and Page waiting when elsewhere', async () => {
  h = await launchWith()
  const p = h.page
  await newChatIn(h, 'alpha', undefined, 'c1')
  await expect(p.getByRole('tab', { name: 'Chats' })).toBeVisible()
  const id = (await api.chats(h))[0].id
  const browserTab = p.getByRole('tab', { name: 'Browser' })

  // 1. The chat runs `open <url>`: the shim on PATH sends it to this chat's Browser tab.
  await api.write(h, id, `:open ${base}/one\n`)
  await expect(browserTab).toHaveAttribute('aria-selected', 'true')
  await expect.poll(guestTitle, { timeout: 10000 }).toBe('page/one')

  // 2. Clicking a URL printed in the terminal opens it there too.
  await p.getByRole('tab', { name: 'Chats' }).click()
  await api.write(h, id, `${base}/two\n`) // the tty echoes the line: a row that is just the URL
  const row = p.locator('.xterm-rows > div').filter({ hasText: new RegExp(`^${base.replace(/\./g, '\\.')}/two\\s*$`) }).first()
  const bb = (await row.boundingBox())!
  await p.mouse.move(bb.x + 30, bb.y + bb.height / 2) // xterm finds links on hover, then the click activates
  await p.mouse.move(bb.x + 40, bb.y + bb.height / 2)
  await p.mouse.click(bb.x + 40, bb.y + bb.height / 2)
  await expect(browserTab).toHaveAttribute('aria-selected', 'true')
  await expect.poll(guestTitle).toBe('page/two')

  // 3. Opened while you're on the board: the card says Page waiting; opening the chat shows it.
  await p.getByRole('tab', { name: 'Chats' }).click()
  await api.write(h, id, `:open ${base}/three 1500\n`)
  await p.locator('#chat-h1').focus()
  await p.keyboard.press('Escape') // chat -> project
  await p.keyboard.press('Escape') // project -> board
  await tab(h, 'Chats')
  await expect(card(h, 'c1').getByText('Page waiting')).toBeVisible({ timeout: 5000 })
  await card(h, 'c1').getByRole('button', { name: 'Open c1' }).click()
  await expect(browserTab).toHaveAttribute('aria-selected', 'true')
  await expect.poll(guestTitle, { timeout: 10000 }).toBe('page/three')
})

test('`open <file>.html` inside the chat\'s project opens in the Browser tab, by relative or absolute path', async () => {
  h = await launchWith({ setup: (f) => {
    mkdirSync(join(f.reposRoot, 'alpha', 'docs'))
    writeFileSync(join(f.reposRoot, 'alpha', 'page.html'), '<title>local one</title>')
    writeFileSync(join(f.reposRoot, 'alpha', 'docs', 'two.html'), '<title>local two</title>')
  } })
  await newChatIn(h, 'alpha', undefined, 'c1')
  const id = (await api.chats(h))[0].id
  const box = () => h.app.evaluate(() => (globalThis as any).__agentControlTest.terminalAsk)
  const answer = (a: 'allow' | 'deny' | null) => h.app.evaluate((_e, x) => { Object.assign((globalThis as any).__agentControlTest.terminalAsk, { answer: x, coolMs: 0 }) }, a)
  // nothing loads until the user allows it: the page could read the project's files
  await api.write(h, id, ':open page.html\n') // the chat runs in the repo
  await expect.poll(async () => (await box()).shown).toEqual(['Let "c1" open the page "page.html" in alpha?'])
  await answer('deny')
  await h.page.waitForTimeout(500)
  expect(await guestTitle()).not.toBe('local one')
  await answer('allow')
  await api.write(h, id, ':open page.html\n')
  await expect.poll(guestTitle, { timeout: 10000 }).toBe('local one')
  await expect(h.page.getByRole('textbox', { name: 'Address' })).toHaveValue(/^agent-file:\/\/[0-9a-f]{16}\/page\.html$/)
  await api.write(h, id, `:open ${join(h.reposRoot, 'alpha', 'docs', 'two.html')}\n`)
  await expect.poll(guestTitle, { timeout: 10000 }).toBe('local two')
})

test('Browser tabs: an open request adds a tab, the same URL focuses it, tabs switch, and closing the last leaves a New tab', async () => {
  h = await launchWith()
  const p = h.page
  await newChatIn(h, 'alpha', undefined, 'c1')
  const id = (await api.chats(h))[0].id
  const tabs = p.getByRole('tablist', { name: 'Browser tabs' })
  await api.write(h, id, `:open ${base}/a\n`)
  await expect(tabs.getByRole('tab', { name: 'page/a' })).toHaveAttribute('aria-selected', 'true', { timeout: 10000 })
  await api.write(h, id, `:open ${base}/b\n`)
  await expect(tabs.getByRole('tab', { name: 'page/b' })).toHaveAttribute('aria-selected', 'true', { timeout: 10000 })
  await expect(tabs.getByRole('tab')).toHaveCount(2)
  await tabs.getByRole('tab', { name: 'page/a' }).click()
  await expect(p.getByRole('textbox', { name: 'Address' })).toHaveValue(`${base}/a`)
  await api.write(h, id, `:open ${base}/b\n`) // same URL as tab b: focuses it, no third tab
  await expect(tabs.getByRole('tab', { name: 'page/b' })).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.getByRole('tab')).toHaveCount(2)
  await p.getByRole('button', { name: 'New tab' }).click()
  await expect(tabs.getByRole('tab', { name: 'New tab' })).toHaveAttribute('aria-selected', 'true')
  await p.getByRole('button', { name: 'Close New tab' }).click()
  await p.getByRole('button', { name: 'Close page/a' }).click()
  await p.getByRole('button', { name: 'Close page/b' }).click()
  await expect(tabs.getByRole('tab')).toHaveCount(1)
  await expect(tabs.getByRole('tab', { name: 'New tab' })).toBeVisible()
  await expect(p.getByText('Enter a URL')).toBeVisible()
})
