// Round five, group E (specs/round-five.md E1 to E4): load failures, browser_network, browser_wait and hover, run_status.
// The pure rules (reason wording, the network buffer, the wait's arguments): tests/unit/roundFiveE.test.ts.
import { expect, test } from '@playwright/test'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { api, closeApp, launchWith, newChatIn, type Harness } from './helpers'

const PAGE = `<title>t</title><h1>Hello</h1>
<button id="b" onmouseover="window.over=(window.over||0)+1" onclick="window.clicks=(window.clicks||0)+1">Go</button>
<script>
  fetch('/missing').catch(() => {})
  setTimeout(() => { const p = document.createElement('p'); p.id = 'late'; p.textContent = 'Late text'; document.body.append(p) }, 300)
</script>`
const serve = (q: IncomingMessage, r: ServerResponse) => {
  if (q.url === '/missing') { r.statusCode = 404; return void r.end('no') }
  r.setHeader('content-type', 'text/html')
  r.end(PAGE)
}
const listen = (port = 0) => new Promise<Server>((ok, no) => { const s = createServer(serve); s.once('error', no); s.listen(port, '127.0.0.1', () => ok(s)) })
const portOf = (s: Server) => (s.address() as AddressInfo).port

let h: Harness
let server: Server
let base = ''
test.beforeAll(async () => { server = await listen(); base = `http://127.0.0.1:${portOf(server)}` })
test.afterAll(() => server.close())
test.afterEach(async () => { if (h) await closeApp(h) })

/** Calls a tool as chat `id` through the stub's `:mcp` line; each chat counts its own results. */
const counts = new Map<string, number>()
const mcp = async (id: string, tool: string, args: object = {}) => {
  await api.write(h, id, `:mcp ${tool} ${JSON.stringify(args)}\n`)
  const n = (counts.get(id) ?? 0) + 1
  counts.set(id, n)
  let line = ''
  await expect.poll(async () => {
    line = (await api.scrollback(h, id)).data.split(/\r?\n/).filter((l) => l.startsWith('MCP_RESULT '))[n - 1] ?? ''
    return line
  }, { timeout: 30000 }).not.toBe('')
  const r = JSON.parse(line.slice('MCP_RESULT '.length))
  return { ...r.result, text: (r.result?.content?.[0]?.text ?? '') as string, raw: r }
}
const layer = () => h.page.locator('.blayer:not([data-parked])')
const showBrowser = () => h.page.getByRole('tablist', { name: 'Centre view' }).getByRole('tab', { name: 'Browser', exact: true }).click()

test('E1: a closed port answers Could not load, the tab shows the message and Retry, and Retry loads the page once the server is up', async () => {
  h = await launchWith()
  await newChatIn(h, 'alpha', undefined, 'c1')
  const id = (await api.chats(h))[0].id
  const gone = await listen()
  const port = portOf(gone)
  await new Promise((ok) => gone.close(ok)) // a port nothing listens on
  const url = `http://127.0.0.1:${port}/`

  const r = await mcp(id, 'browser_open', { url })
  expect(r.isError).toBe(true)
  expect(r.text).toBe(`Could not load ${url}: connection refused`)

  await showBrowser()
  const msg = layer().getByRole('alert')
  await expect(msg).toContainText(`Couldn't reach 127.0.0.1:${port}`)
  await expect(msg).toContainText('connection refused')

  const back = await listen(port)
  try {
    await msg.getByRole('button', { name: 'Retry' }).click()
    await expect(layer().getByRole('alert')).toHaveCount(0)
    await expect.poll(async () => (await mcp(id, 'browser_eval', { script: 'document.title' })).text).toBe('"t"')
    // a good load through the tool is no error
    expect((await mcp(id, 'browser_open', { url: `${base}/ok` })).text).toMatch(/^Opened tab \d+: /)
  } finally { back.close() }
})

test('E2 and E3: browser_network lists the 404 and keeps chats apart; browser_wait finds late text, times out and checks its arguments; hover does not click', async () => {
  h = await launchWith()
  await newChatIn(h, 'alpha', undefined, 'c1')
  await api.start(h, 'Beta', 'c2') // by the api: the sidebar isn't on screen inside c1
  const chats = await api.chats(h)
  const one = chats.find((c) => c.repo === 'alpha')!.id, two = chats.find((c) => c.repo === 'Beta')!.id

  const opened = await mcp(one, 'browser_open', { url: `${base}/page` })
  const tabId = Number(/tab (\d+)/.exec(opened.text)![1])

  // E3: text that appears after 300 ms; never; both or neither argument
  expect((await mcp(one, 'browser_wait', { text: 'Late text' })).text).toBe('found')
  expect((await mcp(one, 'browser_wait', { selector: '#late' })).text).toBe('found')
  expect((await mcp(one, 'browser_wait', { text: 'Hello', gone: true, timeoutMs: 300 })).text).toBe('timed out after 300 ms')
  expect((await mcp(one, 'browser_wait', { text: 'never there', timeoutMs: 400 })).text).toBe('timed out after 400 ms')
  expect((await mcp(one, 'browser_wait', {})).raw.error).toMatchObject({ code: -32602, message: 'Give exactly one of text or selector' })
  expect((await mcp(one, 'browser_wait', { text: 'a', selector: 'b' })).raw.error.code).toBe(-32602)
  expect((await mcp(one, 'browser_wait', { text: 'a', timeoutMs: 20001 })).raw.error.code).toBe(-32602)

  // E2: the page fetched /missing
  await expect.poll(async () => (await mcp(one, 'browser_network')).text).toMatch(/ 404 /)
  const all: string[] = (await mcp(one, 'browser_network')).text.split('\n')
  expect(all[0]).toMatch(new RegExp(`^GET 200 mainFrame \\d+ms ${base}/page$`)) // oldest first
  expect(all.some((l) => new RegExp(`^GET 404 xhr \\d+ms ${base}/missing$`).test(l))).toBe(true)
  expect(all.join('\n')).not.toMatch(/cookie|content-type/i) // no headers
  const failed = (await mcp(one, 'browser_network', { failedOnly: true })).text.split('\n')
  expect(failed).toHaveLength(1)
  expect(failed[0]).toContain('/missing')

  // another chat: its own Browser, so neither this tab nor its requests
  expect((await mcp(two, 'browser_network', { tabId })).text).not.toContain(base)
  expect((await mcp(two, 'browser_network')).text).toBe('No requests.')

  // hover: mouseover and no click; a plain click still clicks
  expect((await mcp(one, 'browser_click', { selector: '#b', hover: true })).text).toBe('Hovered #b')
  await expect.poll(async () => (await mcp(one, 'browser_eval', { script: '[window.over || 0, window.clicks || 0]' })).text).toBe('[1,0]')
  expect((await mcp(one, 'browser_click', { selector: '#b' })).text).toBe('Clicked #b')
  await expect.poll(async () => (await mcp(one, 'browser_eval', { script: 'window.clicks || 0' })).text).toBe('1')
})

test('E4: run_status is false and null until Run this repo prints an address, then both are set; only those two fields', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ac-home-'))) // never the user's zsh profile
  writeFileSync(join(home, '.zshrc'), "PS1='$ '\n")
  h = await launchWith({ env: { AGENT_CONTROL_TERMINAL_SHELL: '/bin/zsh', HOME: home, ZDOTDIR: '' } })
  await newChatIn(h, 'alpha', undefined, 'c1')
  await api.start(h, 'Beta', 'c2') // by the api: the sidebar isn't on screen inside c1
  const chats = await api.chats(h)
  const one = chats.find((c) => c.repo === 'alpha')!.id, two = chats.find((c) => c.repo === 'Beta')!.id

  expect((await mcp(one, 'run_status')).text).toBe('{"running":false,"url":null}')
  expect((await mcp(one, 'run_status', { root: 'default' })).raw.error.code).toBe(-32602) // the token picks the project, never an argument

  const r = await h.page.evaluate(() => window.agentControl.runStart('default', 'alpha', 'echo http://localhost:5173; sleep 60'))
  expect(r.ok).toBe(true)
  await expect.poll(async () => (await mcp(one, 'run_status')).text, { timeout: 20000 }).toBe('{"running":true,"url":"http://localhost:5173"}')
  expect((await mcp(two, 'run_status')).text).toBe('{"running":false,"url":null}') // another project's chat

  await h.page.evaluate(() => window.agentControl.runStop('default', 'alpha'))
  await expect.poll(async () => (await mcp(one, 'run_status')).text, { timeout: 20000 }).toBe('{"running":false,"url":null}')
})
