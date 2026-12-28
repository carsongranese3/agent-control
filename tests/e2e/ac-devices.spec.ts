import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { api, closeApp, expandPanel, launchWith, newChatIn, tab, type Harness } from './helpers'

// api.md §9 Devices: the Browser's device picker emulates a phone/tablet in the guest, rotates, and Desktop clears it.
let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const seen = (hh: Harness) => hh.app.evaluate(async ({ webContents }) => {
  const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')
  return g ? g.executeJavaScript(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, ua: navigator.userAgent, touch: navigator.maxTouchPoints, mark: window.mark })`).catch(() => null) : null
})

test('device picker: iPhone viewport, UA, touch and DPR; rotate keeps the page; Desktop restores', async () => {
  h = await launchWith({
    setup: (f) => writeFileSync(join(f.reposRoot, 'alpha', 'page.html'),
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>dev</title><script>window.mark = Math.random(); window.hits = 0</script><body style="margin:0"><button style="position:fixed;left:0;right:0;bottom:0;height:50vh" onclick="hits++">tap</button></body>')
  })
  await tab(h, 'Projects')
  const p = h.page
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  await p.getByRole('tree').getByRole('treeitem', { name: 'page.html' }).click()
  await p.getByRole('button', { name: 'Open in browser' }).click()
  await expect.poll(async () => (await seen(h))?.w ?? 0, { timeout: 10000 }).toBeGreaterThan(500)
  const desk = (await seen(h))!
  expect(desk.ua).not.toContain('iPhone')
  await expect(p.getByRole('button', { name: 'Rotate' })).toBeDisabled()

  await p.getByRole('combobox', { name: 'Device' }).selectOption({ label: 'iPhone 15' })
  await expect.poll(async () => (await seen(h))?.ua ?? '', { timeout: 10000 }).toContain('iPhone')
  expect(await seen(h)).toMatchObject({ w: 393, h: 852, dpr: 3, touch: 5 })
  const frame = await p.locator('.blayer:not([data-parked]) .bview').boundingBox()
  expect(frame!.height).toBeLessThanOrEqual(await p.locator('.blayer:not([data-parked]) .bstage').evaluate((e) => e.clientHeight)) // scaled to fit

  // a real click on the scaled frame lands where it looks: bottom half hits the button, top half misses
  const clicks = async () => h.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === 'webview')!.executeJavaScript('hits'))
  const click = (y: number) => p.mouse.click(frame!.x + frame!.width / 2, frame!.y + frame!.height * y)
  // the first click after a device change can be lost while the emulation settles: click the button until one lands
  await expect.poll(async () => { if (!(await clicks())) await click(0.8); return clicks() }).toBe(1)
  await click(0.25)
  await p.waitForTimeout(300)
  expect(await clicks()).toBe(1)

  const mark = (await seen(h))!.mark
  await p.getByRole('button', { name: 'Rotate' }).click()
  await expect.poll(async () => (await seen(h))?.w).toBe(852)
  expect((await seen(h))!.mark).toBe(mark) // rotate does not reload

  await p.getByRole('combobox', { name: 'Device' }).selectOption({ label: 'Desktop' })
  await expect.poll(async () => (await seen(h))?.ua ?? 'iPhone', { timeout: 10000 }).not.toContain('iPhone')
  await expect.poll(async () => (await seen(h))?.w, { timeout: 10000 }).toBe(desk.w)
})

// every guest's view of itself, by URL path
const guests = (hh: Harness) => hh.app.evaluate(async ({ webContents }) => Promise.all(webContents.getAllWebContents().filter((w) => w.getType() === 'webview')
  .map((w) => w.executeJavaScript(`({ path: location.pathname, w: innerWidth, ua: navigator.userAgent })`).catch(() => null))))
const PAGE = (t: string) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t}</title><body>${t}</body>`

test('each tab keeps its own device; the picker follows the active tab', async () => {
  h = await launchWith({ setup: (f) => { writeFileSync(join(f.reposRoot, 'alpha', 'a.html'), PAGE('a')); writeFileSync(join(f.reposRoot, 'alpha', 'b.html'), PAGE('b')) } })
  await tab(h, 'Projects')
  const p = h.page
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  await p.getByRole('tree').getByRole('treeitem', { name: 'a.html' }).click()
  await p.getByRole('button', { name: 'Open in browser' }).click()
  const device = p.getByRole('combobox', { name: 'Device' })
  await device.selectOption({ label: 'iPhone 15' })
  await expect.poll(async () => (await guests(h)).find((g) => g?.path === '/a.html')?.w, { timeout: 10000 }).toBe(393)

  const addr = p.getByRole('textbox', { name: 'Address' })
  const bUrl = (await addr.inputValue()).replace('a.html', 'b.html')
  await p.getByRole('button', { name: 'New tab' }).click()
  await expect(device).toHaveValue('') // a new tab starts on Desktop
  await addr.fill(bUrl); await addr.press('Enter')
  await expect.poll(async () => (await guests(h)).find((g) => g?.path === '/b.html')?.w ?? 0, { timeout: 10000 }).toBeGreaterThan(500)
  await device.selectOption({ label: 'Pixel 8' })
  await expect.poll(async () => (await guests(h)).find((g) => g?.path === '/b.html')?.w, { timeout: 10000 }).toBe(412)
  expect((await guests(h)).find((g) => g?.path === '/a.html')?.w).toBe(393) // the other tab is untouched

  await p.getByRole('tab', { name: 'a', exact: true }).click()
  await expect(device).toHaveValue('iphone15')
  await p.getByRole('button', { name: 'Rotate' }).click()
  await expect.poll(async () => (await guests(h)).find((g) => g?.path === '/a.html')?.w).toBe(852)
  expect((await guests(h)).find((g) => g?.path === '/b.html')?.w).toBe(412)
})

test('Claude picks a tab\'s device with browser_open; browser_tabs lists it', async () => {
  const server: Server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(PAGE(q.url!.slice(1) || 'root')) })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    h = await launchWith()
    await newChatIn(h, 'alpha', undefined, 'c1')
    const id = (await api.chats(h))[0].id
    let n = 0
    const mcp = async (tool: string, args: object = {}) => {
      await api.write(h, id, `:mcp ${tool} ${JSON.stringify(args)}\n`)
      n++
      let line = ''
      await expect.poll(async () => (line = (await api.scrollback(h, id)).data.split(/\r?\n/).filter((l) => l.startsWith('MCP_RESULT '))[n - 1] ?? ''), { timeout: 30000 }).not.toBe('')
      const r = JSON.parse(line.slice('MCP_RESULT '.length))
      return { isError: !!r.result?.isError || !!r.error, text: (r.result?.content?.[0]?.text ?? r.error?.message ?? '') as string }
    }
    const o1 = await mcp('browser_open', { url: `${base}/one`, device: 'pixel8' })
    expect(o1.text).toMatch(/^Opened tab (\d+): .*\/one .* as Pixel 8$/)
    const t1 = Number(o1.text.match(/tab (\d+)/)![1])
    expect((await guests(h)).find((g) => g?.path === '/one')).toMatchObject({ w: 412 })

    const o2 = await mcp('browser_open', { url: `${base}/two`, newTab: true })
    expect(o2.text).not.toContain(' as ')
    expect((await guests(h)).find((g) => g?.path === '/two')!.w).toBeGreaterThan(500)

    // an existing tab switches device and still lands on the new URL
    const o3 = await mcp('browser_open', { url: `${base}/three`, tabId: t1, device: 'ipadmini', landscape: true })
    expect(o3.text).toContain('as iPad mini, landscape')
    expect((await guests(h)).find((g) => g?.path === '/three')).toMatchObject({ w: 1133 })
    expect((await guests(h)).find((g) => g?.path === '/three')!.ua).toContain('iPad')

    const tabs = (await mcp('browser_tabs')).text.split('\n')
    expect(tabs.find((l) => l.startsWith(`${t1}\t`))).toMatch(/\tipadmini landscape$/)
    expect(tabs.find((l) => l.includes('/two'))).toMatch(/\tdesktop$/)
    await expect(h.page.locator('.blayer:not([data-parked])').getByRole('combobox', { name: 'Device' })).toHaveCount(0) // Browser not on screen: tools work hidden

    const bad = await mcp('browser_open', { url: `${base}/x`, device: 'nokia' })
    expect(bad.isError).toBe(true)

    const o4 = await mcp('browser_open', { url: `${base}/four`, tabId: t1, device: 'desktop' })
    expect(o4.text).not.toContain(' as ')
    await expect.poll(async () => (await guests(h)).find((g) => g?.path === '/four')?.ua ?? 'iPad').not.toContain('iPad')
  } finally { server.close() }
})
