import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { api, closeApp, launchWith, newChatIn, type Harness } from './helpers'

// api.md §9: a chat's Claude drives its project's Browser through the MCP server (stub `:mcp <tool> <json>`).
let h: Harness
let server: Server
let base = ''
test.beforeAll(async () => {
  server = createServer((_q, r) => {
    r.setHeader('content-type', 'text/html')
    r.end(`<title>t</title><h1>Hello</h1><button onclick="document.title='clicked';console.log('hi')">Go</button><input id="i" aria-label="Name">`)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(() => server.close())
test.afterEach(async () => { if (h) await closeApp(h) })

test('browser tools: open, tabs, read, eval, click, console, type, screenshot; auth and file hygiene', async () => {
  h = await launchWith()
  await newChatIn(h, 'alpha', undefined, 'c1')
  const id = (await api.chats(h))[0].id
  let n = 0
  const mcp = async (tool: string, args: object = {}) => {
    await api.write(h, id, `:mcp ${tool} ${JSON.stringify(args)}\n`)
    n++
    let line = ''
    await expect.poll(async () => {
      const lines = (await api.scrollback(h, id)).data.split(/\r?\n/).filter((l) => l.startsWith('MCP_RESULT '))
      line = lines[n - 1] ?? ''
      return line
    }, { timeout: 30000 }).not.toBe('')
    const r = JSON.parse(line.slice('MCP_RESULT '.length))
    return { ...r.result, text: (r.result?.content?.[0]?.text ?? '') as string, raw: r }
  }

  // config file, 0600; per-chat token; auth rules
  const cfgPath = join(h.userData, 'mcp', `${id}.json`)
  expect(statSync(cfgPath).mode & 0o777).toBe(0o600)
  expect(statSync(join(h.userData, 'mcp')).mode & 0o777).toBe(0o700)
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')).mcpServers['agent-control']
  const post = (headers: Record<string, string>) => fetch(cfg.url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' })
  expect((await post({})).status).toBe(401)
  expect((await post(cfg.headers)).status).toBe(200)
  expect((await post({ ...cfg.headers, Origin: 'http://evil.example' })).status).toBe(403)
  expect((await fetch(cfg.url, { method: 'GET', headers: cfg.headers })).status).toBe(405)

  expect((await mcp('browser_open', { url: 'file:///etc/passwd' })).isError).toBe(true)
  const opened = await mcp('browser_open', { url: `${base}/one` })
  expect(opened.text).toMatch(new RegExp(`^Opened tab \\d+: ${base}/one \\(t\\)$`))
  const tabId = Number(/tab (\d+)/.exec(opened.text)![1])

  expect((await mcp('browser_tabs')).text).toBe(`${tabId}\t*\t${base}/one\tt\tdesktop`)
  const read = await mcp('browser_read')
  expect(read.text).toContain('Hello')
  expect(read.text).toMatch(/\[e1\] button\s+"Go"/)
  expect(read.text).toMatch(/\[e2\] input\s+"Name"/)
  expect((await mcp('browser_eval', { script: '1 + 1' })).text).toBe('2')
  expect((await mcp('browser_eval', { script: 'document.title' })).text).toBe('"t"')
  expect((await mcp('browser_click', { ref: 'e1' })).text).toBe('Clicked e1')
  expect((await mcp('browser_eval', { script: 'document.title' })).text).toBe('"clicked"')
  expect((await mcp('browser_console')).text).toContain('[log] hi')
  expect((await mcp('browser_type', { selector: '#i', text: 'abc' })).text).toBe('Typed into #i')
  expect((await mcp('browser_eval', { script: 'document.getElementById("i").value' })).text).toBe('"abc"')
  expect((await mcp('browser_press_key', { key: 'Backspace' })).text).toBe('Pressed Backspace')
  expect((await mcp('browser_eval', { script: 'document.getElementById("i").value' })).text).toBe('"ab"')
  expect((await mcp('browser_click', { ref: 'e99' })).text).toBe('Unknown ref e99. Call browser_read again.')
  expect((await mcp('browser_read', { tabId: 999 })).text).toBe('No such tab 999.')

  // off-screen or not, the capture is a real image (open question in §9)
  const shot = await mcp('browser_screenshot')
  expect(shot.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' })
  expect(Number(/base64 (\d+) chars/.exec(shot.content[0].data)![1])).toBeGreaterThan(2000)

  // the token and file go when the chat ends
  await h.page.evaluate((i) => window.agentControl.endChat(i), id)
  await expect.poll(() => existsSync(cfgPath)).toBe(false)
  expect((await post(cfg.headers)).status).toBe(401)
})
