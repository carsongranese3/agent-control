import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { api, closeApp, launchWith, stubLog, tab, type Harness } from './helpers'

// api.md §9: token isolation between chats, Browsers kept alive off-screen, parked layers inert, stale mcp files cleared.
let h: Harness
let server: Server
let base = ''
let hits: Record<string, number> = {}
test.beforeAll(async () => {
  server = createServer((q, r) => {
    hits[q.url!] = (hits[q.url!] ?? 0) + 1
    r.setHeader('content-type', 'text/html')
    r.end(`<title>${q.url}</title><h1>${q.url}</h1><script>window.mark = '${q.url}-' + Math.random()</script>`)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(() => server.close())
test.beforeEach(() => { hits = {} })
test.afterEach(async () => { if (h) await closeApp(h) })

const mcpFor = (hh: Harness) => async (chatId: string, tool: string, args: object = {}) => {
  const before = (await api.scrollback(hh, chatId)).data.split(/\r?\n/).filter((l) => l.startsWith('MCP_RESULT ')).length
  await api.write(hh, chatId, `:mcp ${tool} ${JSON.stringify(args)}\n`)
  let line = ''
  await expect.poll(async () => {
    line = (await api.scrollback(hh, chatId)).data.split(/\r?\n/).filter((l) => l.startsWith('MCP_RESULT '))[before] ?? ''
    return line
  }, { timeout: 30000 }).not.toBe('')
  const r = JSON.parse(line.slice('MCP_RESULT '.length))
  return { ...r.result, text: (r.result?.content?.[0]?.text ?? '') as string, raw: r }
}

test('chats only reach their own project; Browsers keep their pages when the view changes; parked layers are inert', async () => {
  h = await launchWith()
  const p = h.page
  const mcp = mcpFor(h)
  const c1 = await api.start(h, 'alpha', 'a')
  const c2 = await api.start(h, 'Beta', 'b')

  // never-opened project: browser_open works with the user's view unchanged (still the board, no Browser tab shown)
  const o1 = await mcp(c1.id, 'browser_open', { url: `${base}/a` })
  expect(o1.text).toMatch(/^Opened tab \d+: .*\/a \(\/a\)$/)
  const o2 = await mcp(c2.id, 'browser_open', { url: `${base}/b` })
  expect(o2.text).toMatch(/\/b \(\/b\)$/)
  await expect(p.getByRole('tab', { name: 'Browser' })).toHaveCount(0)

  // isolation: each chat sees only its own project's tabs, and a foreign tab id is refused or resolved inside its own project
  expect((await mcp(c1.id, 'browser_tabs')).text).toContain(`${base}/a`)
  expect((await mcp(c1.id, 'browser_tabs')).text).not.toContain('/b')
  expect((await mcp(c2.id, 'browser_tabs')).text).not.toContain('/a')
  expect((await mcp(c2.id, 'browser_eval', { script: 'location.pathname' })).text).toBe('"/b"')
  expect((await mcp(c1.id, 'browser_eval', { script: 'location.pathname' })).text).toBe('"/a"')

  // parked screenshot is a real image
  const shot = await mcp(c1.id, 'browser_screenshot')
  expect(Number(/base64 (\d+) chars/.exec(shot.content[0].data)![1])).toBeGreaterThan(2000)

  // keep-alive: a page-side marker survives leaving and returning, and switching between two projects; no reload (hit count stays 1)
  const mark = (await mcp(c1.id, 'browser_eval', { script: 'window.mark' })).text
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await p.getByRole('tab', { name: 'Browser' }).click()
  await expect(p.locator('.blayer:not([data-parked])').getByRole('textbox', { name: 'Address' })).toHaveValue(`${base}/a`)
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open Beta', exact: true }).click()
  await p.getByRole('tab', { name: 'Browser' }).click()
  await expect(p.locator('.blayer:not([data-parked])').getByRole('textbox', { name: 'Address' })).toHaveValue(`${base}/b`)
  expect((await mcp(c2.id, 'browser_eval', { script: 'location.pathname' })).text).toBe('"/b"')
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await p.getByRole('tab', { name: 'Browser' }).click()
  expect((await mcp(c1.id, 'browser_eval', { script: 'window.mark' })).text).toBe(mark)
  expect(hits['/a']).toBe(1)
  expect(hits['/b']).toBe(1)

  // the visible UI is not covered by parked layers: Beta's Browser is parked now, clicks and Tab focus stay on alpha's UI
  const parked = await p.evaluate(() => {
    const ls = [...document.querySelectorAll<HTMLElement>('.blayer[data-parked]')]
    return ls.map((l) => ({ inert: l.inert, pe: getComputedStyle(l).pointerEvents, op: getComputedStyle(l).opacity }))
  })
  expect(parked.length).toBeGreaterThan(0)
  for (const l of parked) expect(l).toEqual({ inert: true, pe: 'none', op: '0' })
  for (let i = 0; i < 40; i++) {
    await p.keyboard.press('Tab')
    expect(await p.evaluate(() => !!document.activeElement?.closest('.blayer[data-parked]'))).toBe(false)
  }
  const top = await p.evaluate(() => { const e = document.elementFromPoint(5, 5); return !!e?.closest('.blayer[data-parked]') })
  expect(top).toBe(false)

  // Full screen fills the window, Esc leaves; layer follows a window resize
  const layer = p.locator('.blayer:not([data-parked])')
  await layer.getByRole('button', { name: /Full screen/ }).click()
  await expect(p.locator('.browser.full')).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(p.locator('.browser.full')).toHaveCount(0)
  const align = async () => p.evaluate(() => {
    const l = document.querySelector('.blayer:not([data-parked])')!.getBoundingClientRect()
    const v = document.querySelector('.blayer:not([data-parked]) .bview:not([hidden])')!.getBoundingClientRect()
    return { right: Math.round(l.right), vw: Math.round(v.right), inside: v.right <= l.right + 1 && v.bottom <= l.bottom + 1 && l.right <= innerWidth + 1 }
  })
  await expect(layer).toHaveCount(1)
  const w = await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  await h.app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds({ ...b, width: b.width - 200 }), w)
  await expect.poll(async () => (await align()).inside).toBe(true)
  await p.screenshot({ path: join(h.tmp, 'resized.png') })
})

test('a chat cannot open file:, javascript: or agent-file: URLs', async () => {
  h = await launchWith()
  const mcp = mcpFor(h)
  const c = await api.start(h, 'alpha', 'a')
  for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'agent-file://x/y', 'data:text/html,hi', 'nope']) {
    const r = await mcp(c.id, 'browser_open', { url: u })
    expect(r.isError, u).toBe(true)
    expect(r.text, u).toBe('Only http(s) URLs can be opened.')
  }
  // bad arguments are protocol errors, unknown tab id is a tool error
  expect((await mcp(c.id, 'browser_read', { tabId: 'x' })).raw.error.code).toBe(-32602)
  await mcp(c.id, 'browser_open', { url: `${base}/z` })
  expect((await mcp(c.id, 'browser_click', { selector: '#nothing' })).text).toBe('No element matches #nothing.')
  expect((await mcp(c.id, 'browser_eval', { script: 'throw new Error("boom")' })).isError).toBe(true)
})

test('stale mcp config files from a previous run are cleared at launch', async () => {
  h = await launchWith({ setup: (f) => { mkdirSync(join(f.userData, 'mcp'), { recursive: true }); writeFileSync(join(f.userData, 'mcp', 'stale.json'), '{}') } })
  await expect.poll(() => existsSync(join(h.userData, 'mcp'))).toBe(true)
  expect(existsSync(join(h.userData, 'mcp', 'stale.json'))).toBe(false)
})

test('Show browsers Claude opens: a chat\'s page brings its Browser tab on screen; Playwright runs headed; agents read the flag', async () => {
  h = await launchWith({ setup: (f) => { mkdirSync(f.userData, { recursive: true }); writeFileSync(join(f.userData, 'roots.json'), JSON.stringify({ roots: [], entries: {}, showBrowser: true })) } })
  const p = h.page
  const c = await api.start(h, 'alpha', 'a')
  await expect.poll(() => stubLog(h).length).toBe(1)
  const [l] = stubLog(h)
  expect(l.show).toBe('1')
  expect(l.headless).toBe('false')
  expect(l.argv[l.argv.indexOf('--append-system-prompt') + 1]).toContain('AGENT_CONTROL_SHOW_BROWSER=1')
  // the user is on the board; the chat's browser_open opens alpha with its Browser tab selected
  expect((await mcpFor(h)(c.id, 'browser_open', { url: `${base}/shown` })).text).toMatch(/\/shown/)
  await expect(p.getByRole('tab', { name: 'Browser' })).toHaveAttribute('aria-selected', 'true')
  await expect(p.locator('.blayer:not([data-parked])').getByRole('textbox', { name: 'Address' })).toHaveValue(`${base}/shown`)
  // turning it off in Settings: the next browser_open leaves the view alone
  await p.getByRole('button', { name: 'Settings' }).click()
  const sw = p.getByRole('switch', { name: 'Show browsers Claude opens' })
  await expect(sw).toBeChecked()
  await sw.click()
  await expect(sw).not.toBeChecked()
  await mcpFor(h)(c.id, 'browser_open', { url: `${base}/hidden` })
  await expect(p.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
})
