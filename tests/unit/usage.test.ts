import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { modelName, modelRows, resetText, tokenText, updatedText } from '../../src/renderer/usageData'
import { createLimits, readDays, readStats, readStatusLine, takeLimits } from '../../src/main/usage'

const tmp = () => mkdtempSync(join(tmpdir(), 'ac-usage-'))
const NOW = 1_800_000_000_000, LATER = NOW / 1000 + 3600, PAST = NOW / 1000 - 1
const rates = (five?: [unknown, unknown], seven?: [unknown, unknown]) => ({ rate_limits: {
  ...(five && { five_hour: { used_percentage: five[0], resets_at: five[1] } }),
  ...(seven && { seven_day: { used_percentage: seven[0], resets_at: seven[1] } }) } })

describe('tokens', () => {
  it('30 days ending at lastComputedDate, missing days empty, bad numbers and long ids dropped', () => {
    const days = readDays({ lastComputedDate: '2026-03-02', dailyModelTokens: [
      { date: '2026-03-01', tokensByModel: { a: 5, b: -1, c: 'x', d: Infinity, ['m'.repeat(81)]: 1 } },
      { date: '2026-01-01', tokensByModel: { a: 9 } }, { date: '2026-13-40', tokensByModel: { a: 1 } }, null, { date: '2026-03-02' }] })
    expect(days).toHaveLength(30)
    expect(days[0]).toEqual({ date: '2026-02-01', tokens: {} })
    expect(days.slice(-2)).toEqual([{ date: '2026-03-01', tokens: { a: 5 } }, { date: '2026-03-02', tokens: {} }])
  })
  it('without lastComputedDate the newest date ends it', () => {
    expect(readDays({ dailyModelTokens: [{ date: '2026-03-05', tokensByModel: {} }, { date: '2026-03-01', tokensByModel: {} }] }).at(-1)!.date).toBe('2026-03-05')
  })
  it('anything else is nothing', () => {
    for (const j of [null, 5, {}, { dailyModelTokens: [] }, { dailyModelTokens: 'x' }]) expect(readDays(j)).toEqual([])
    const f = join(tmp(), 's.json')
    expect(readStats(f)).toEqual([])
    writeFileSync(f, '{nope'); expect(readStats(f)).toEqual([])
    writeFileSync(f, JSON.stringify({ lastComputedDate: '2026-03-02', dailyModelTokens: [], pad: 'x'.repeat(2 * 1024 * 1024) })); expect(readStats(f)).toEqual([])
  })
})

describe('limits', () => {
  it('takes only windows in range that are not over', () => {
    expect(takeLimits(rates([0, LATER], [100, LATER]), NOW)).toEqual({ fiveHour: { used: 0, resetsAt: LATER }, sevenDay: { used: 100, resetsAt: LATER } })
    for (const w of [[101, LATER], [-1, LATER], ['5', LATER], [NaN, LATER], [5, PAST], [5, Infinity], [5, '9']] as [unknown, unknown][]) expect(takeLimits(rates(w), NOW)).toEqual({})
    for (const d of [null, 'x', {}, { rate_limits: null }]) expect(takeLimits(d, NOW)).toEqual({})
  })
  it('keeps the other window, saves 0600 on a change only, drops a passed window when read', () => {
    const f = join(tmp(), 'usage.json')
    let changes = 0
    const s = createLimits(f, () => changes++)
    s.report({}, NOW); expect(s.get(NOW)).toEqual({})
    s.report(rates([10, LATER], [20, LATER + 9000]), NOW)
    s.report(rates([11, LATER]), NOW + 1)
    s.report(rates([11, LATER]), NOW + 2)
    expect(changes).toBe(2)
    expect(s.get(NOW + 2)).toEqual({ fiveHour: { used: 11, resetsAt: LATER }, sevenDay: { used: 20, resetsAt: LATER + 9000 }, asOf: NOW + 2 })
    expect(statSync(f).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(f, 'utf8')).asOf).toBe(NOW + 1)
    expect(createLimits(f, () => {}).get((LATER + 1) * 1000)).toEqual({ sevenDay: { used: 20, resetsAt: LATER + 9000 }, asOf: NOW + 1 })
  })
})

describe('status line', () => {
  it("reads the user's command, only for type command and at most 4096 chars", () => {
    const f = join(tmp(), 'settings.json')
    const read = (statusLine: unknown) => { writeFileSync(f, JSON.stringify({ statusLine })); return readStatusLine(f) }
    expect(read({ type: 'command', command: 'me', padding: 0 })).toEqual({ line: { type: 'command', command: 'me', padding: 0 }, command: 'me' })
    expect(read({ type: 'command', command: 'x'.repeat(4097) }).command).toBeUndefined()
    expect(read({ type: 'other', command: 'me' })).toEqual({})
    expect(readStatusLine(join(tmp(), 'none'))).toEqual({})
  })
  const sh = (env: Record<string, string>, input: string, cmd?: string) => spawnSync('/bin/sh', ['resources/hook/statusline.sh', ...(cmd ? [cmd] : [])], { input, env, encoding: 'utf8' })
  it("statusline.sh runs the user's command with the same input and exit code, and alone prints nothing", () => {
    expect(sh({}, '{"a":"$x"}\n', 'cat; exit 3')).toMatchObject({ stdout: '{"a":"$x"}\n', status: 3 })
    expect(sh({ AGENT_CONTROL_USER_STATUSLINE: 'echo env' }, '{}')).toMatchObject({ stdout: '', status: 0 }) // env is not a way in
    expect(sh({ AGENT_CONTROL_CHAT_ID: 'x', AGENT_CONTROL_SOCKET: '/no/such.sock' }, '{}', 'echo hi')).toMatchObject({ stdout: 'hi\n', status: 0 })
  })
})

describe('usage page text', () => {
  it('model names, token counts, reset and updated lines', () => {
    expect(['claude-opus-5-6', 'claude-haiku-4-5-20251001', 'claude-fable-5-1[1m]', 'claude-opus-5', 'gpt-x'].map(modelName)).toEqual(['Opus 5.6', 'Haiku 4.5', 'Fable 5.1', 'Opus 5', 'gpt-x'])
    expect([1.55e9, 352e6, 94.3e6, 812e3, 940].map(tokenText)).toEqual(['1.55B', '352M', '94.3M', '812K', '940'])
    expect(resetText(NOW / 1000 + 108 * 60, NOW)).toBe('Resets in 1 h 48 min')
    expect(resetText(NOW / 1000 + 3 * 86400, NOW)).toMatch(/^Resets \w+day \d{1,2}:\d\d$/)
    expect([30_000, 12 * 60_000, 3 * 3600_000, 2 * 86_400_000].map((ago) => updatedText(NOW - ago, NOW))).toEqual([null, 'Updated 12 min ago', 'Updated 3 h ago', 'Updated 2 days ago'])
  })
  it('ids with one name are added up; no tokens, no rows', () => {
    expect(modelRows([{ date: '2026-03-01', tokens: { 'claude-opus-5-6': 1, 'claude-opus-5-6[1m]': 2, z: 0 } }])).toMatchObject([{ name: 'Opus 5.6', days: [3] }])
    expect(modelRows([])).toEqual([])
  })
})

describe('statusline.sh with a socket that is no help', () => {
  const input = '{"a":"q\\"uote % %s \\\\n",\n "b":"$(x) `y`"}\n\n'
  const run = (sock: string, cmd: string) => spawnSync('/bin/sh', ['resources/hook/statusline.sh', cmd], { input, env: { AGENT_CONTROL_CHAT_ID: 'x', AGENT_CONTROL_SOCKET: sock }, encoding: 'utf8', timeout: 4000 })
  it('passes stdin through byte for byte, and a silent or failing command stays so, without waiting for the app', async () => {
    const sock = join(tmp(), 's')
    const server = createServer(() => {}) // accepts, never reads or closes
    await new Promise<void>((r) => server.listen(sock, r))
    try {
      expect(run(sock, 'cat')).toMatchObject({ stdout: input, status: 0 })
      expect(run(sock, 'false')).toMatchObject({ stdout: '', status: 1 })
      expect(run(sock, 'true')).toMatchObject({ stdout: '', status: 0 })
      expect(run(sock, 'no-such-command-here').status).toBe(127)
    } finally { server.close() }
  })
})
