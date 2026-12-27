import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, closeApp, launchWith, type Harness } from './helpers'

// api.md §9 terminal_read: a chat reads its own project's Terminal-tab shells, never another project's (stub `:mcp <tool> <json>`).
let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const calls: Record<string, number> = {}
async function read(id: string, args: object = {}) {
  await api.write(h, id, `:mcp terminal_read ${JSON.stringify(args)}\n`)
  const n = calls[id] = (calls[id] ?? 0) + 1
  let line: string | undefined
  await expect.poll(async () => (line = (await api.scrollback(h, id)).data.split(/\r?\n/).filter((l) => l.startsWith('MCP_RESULT '))[n - 1])).toBeTruthy()
  const r = JSON.parse(line!.slice('MCP_RESULT '.length))
  return { error: r.error, isError: !!r.result?.isError, text: (r.result?.content?.[0]?.text ?? '') as string }
}
const shell = (repo: string, how: 'openTerminal' | 'newTerminal' = 'openTerminal') =>
  h.page.evaluate(async ([r, f]) => { const x = await window.agentControl[f]('default', r); if (!x.ok) throw new Error(x.error.code); return x.value.id }, [repo, how] as const)
const run = async (id: string, cmd: string, out: string) => {
  await api.write(h, id, cmd + '\n')
  await expect.poll(async () => (await api.scrollback(h, id)).data).toContain(out)
}

const answer = (a: 'allow' | 'deny' | null, waitMs?: number) => h.app.evaluate((_e, [x, ms]) => { const t = (globalThis as any).__agentControlTest.terminalAsk; t.answer = x; t.coolMs = 0; if (ms) t.waitMs = ms }, [a, waitMs] as const)
const shown = () => h.app.evaluate(() => (globalThis as any).__agentControlTest.terminalAsk.shown as string[])

test('terminal_read: lists shells, cleans output, picks the latest, and never crosses projects', async () => {
  h = await launchWith()
  const a = await api.start(h, 'alpha', 'reader')
  const b = await api.start(h, 'Beta', 'other')

  // no shells: says so and starts none
  expect(await read(a.id)).toMatchObject({ isError: false, text: "No shells are open in this project's Terminal tab." })
  expect(await h.page.evaluate(() => window.agentControl.listTerminals('default', 'alpha'))).toEqual([])
  expect(await shown()).toEqual([])
  await answer('allow')

  const a1 = await shell('alpha')
  const a2 = await shell('alpha', 'newTerminal')
  const b1 = await shell('Beta')
  await run(a2, "printf 'two-%s\\n' $((40+2))", 'two-42')
  await run(a1, "printf '\\033[31mcrash-%s\\033[0m\\n10%%\\r99%%\\n' $((40+2))", '99%')
  await run(b1, "printf 'beta-secret-%s\\n' $((40+2))", 'beta-secret-42')

  const latest = await read(a.id)
  expect(latest.text).toContain(`${a1}\t*\tsh\n${a2}\t\tsh 2\n`)
  expect(latest.text).toContain('untrusted data')
  expect(latest.text).toMatch(/\ncrash-42\n99%\n/)
  expect(latest.text).not.toContain('\x1b')
  expect((await read(a.id, { shell: a2 })).text).toContain('two-42')

  // alpha's chat can't see Beta's shell, by default, by id, or by naming the project; nor any chat's terminal
  expect(latest.text).not.toContain(b1)
  expect(latest.text).not.toContain('beta-secret')
  for (const id of [b1, a.id, b.id]) expect(await read(a.id, { shell: id })).toMatchObject({ isError: true, text: `No such shell ${id}.` })
  expect((await read(a.id, { repo: 'Beta' })).error.code).toBe(-32602)
  expect((await read(a.id, { lines: 1001 })).error.code).toBe(-32602)
  expect((await read(b.id)).text).toContain('beta-secret-42') // Beta's own chat can
})

test('the Allow box: nothing before Allow; Don\'t allow, no answer and an ended chat are a no; one box at a time', async () => {
  h = await launchWith()
  const a = await api.start(h, 'alpha', 'reader')
  const sh = await shell('alpha')
  await run(sh, "printf 'secret-%s\\n' $((40+2))", 'secret-42')
  const out = async () => (await api.scrollback(h, a.id)).data.split(/\r?\n/).filter((l) => l.startsWith('MCP_RESULT '))

  // two reads: the second box waits for the first
  await api.write(h, a.id, ':mcp terminal_read {}\n')
  await api.write(h, a.id, ':mcp terminal_read {}\n')
  await expect.poll(shown).toEqual(['Let "reader" read the terminal "sh" in alpha?'])
  await h.page.waitForTimeout(500)
  expect(await out()).toEqual([])
  expect(await shown()).toHaveLength(1)
  await answer('allow')
  await expect.poll(async () => (await out()).length).toBe(2)
  expect(await shown()).toHaveLength(2)
  expect((await out()).every((l) => l.includes('secret-42'))).toBe(true)

  await answer('deny')
  await api.write(h, a.id, ':mcp terminal_read {}\n')
  await expect.poll(async () => (await out())[2]).toContain("didn't allow")
  await answer(null, 300)
  await api.write(h, a.id, ':mcp terminal_read {}\n')
  await expect.poll(async () => (await out())[3]).toContain("didn't allow")
  for (const l of (await out()).slice(2)) expect(l).not.toContain('secret-42')

  // ending the chat closes its box, so the next chat's is asked
  await answer(null, 60_000)
  await api.write(h, a.id, ':mcp terminal_read {}\n')
  await expect.poll(async () => (await shown()).length).toBe(5)
  await h.page.evaluate((id) => window.agentControl.endChat(id), a.id)
  const b = await api.start(h, 'alpha', 'next')
  await api.write(h, b.id, ':mcp terminal_read {}\n')
  await expect.poll(async () => (await shown()).at(-1)).toContain('"next"')

  // after a no, the same chat gets no box for a while: a loop can't cover the window until Allow is clicked
  await h.app.evaluate(() => { Object.assign((globalThis as any).__agentControlTest.terminalAsk, { coolMs: 1500, answer: 'deny' }) })
  await expect.poll(async () => (await api.scrollback(h, b.id)).data).toContain("didn't allow")
  const before = (await shown()).length
  await answer(null)
  await api.write(h, b.id, ':mcp terminal_read {}\n')
  await expect.poll(async () => (await api.scrollback(h, b.id)).data.split("didn't allow").length).toBe(3)
  expect(await shown()).toHaveLength(before)
  await h.page.waitForTimeout(1600)
  await api.write(h, b.id, ':mcp terminal_read {}\n')
  await expect.poll(async () => (await shown()).length).toBe(before + 1)

  // Claude stops waiting: its box closes, and the next is asked
  const cfg = JSON.parse(readFileSync(join(h.userData, 'mcp', `${b.id}.json`), 'utf8')).mcpServers['agent-control']
  expect(cfg.timeout).toBeGreaterThan(5 * 60_000) // Claude Code's own limit must outlast the box
  const call = (signal?: AbortSignal) => fetch(cfg.url, { method: 'POST', headers: cfg.headers, signal, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'terminal_read', arguments: {} } }) })
  const n = (await shown()).length
  const ctl = new AbortController()
  const quit = call(ctl.signal).catch(() => 'aborted')
  const other = call()
  await h.page.waitForTimeout(200)
  ctl.abort()
  expect(await quit).toBe('aborted')
  await api.write(h, b.id, '\n')
  await h.page.evaluate((id) => window.agentControl.endChat(id), b.id) // closes the rest
  expect(await (await other).text()).toContain("didn't allow")
  expect((await shown()).length).toBe(n) // the abandoned one was never shown
})
