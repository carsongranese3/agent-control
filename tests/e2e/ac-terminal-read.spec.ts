import { expect, test } from '@playwright/test'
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

test('terminal_read: lists shells, cleans output, picks the latest, and never crosses projects', async () => {
  h = await launchWith()
  const a = await api.start(h, 'alpha', 'reader')
  const b = await api.start(h, 'Beta', 'other')

  // no shells: says so and starts none
  expect(await read(a.id)).toMatchObject({ isError: false, text: "No shells are open in this project's Terminal tab." })
  expect(await h.page.evaluate(() => window.agentControl.listTerminals('default', 'alpha'))).toEqual([])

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
