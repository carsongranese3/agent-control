// Round four, builder D (specs/round-four.md 5, 10): pause rules and record, the idle memory sum, the context meter.
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('node-pty', () => ({ spawn: () => ({ pid: 42, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} }) }))
import { ChatManager } from '../../src/main/chats'
import { idleChats, treeMb, untilIdle } from '../../src/main/idle'
import { loadOpenChats, OpenChats } from '../../src/main/resume'
import { contextFromTranscript, parseWire, readTranscript } from '../../src/main/status'
import { canPause } from '../../src/shared/status'
import type { Chat } from '../../src/shared/types'

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, C, S1, S2] = [U(1), U(2), U(3), U(11), U(12)]

describe('Pause', () => {
  const c = (o: Partial<Chat>) => ({ status: 'needs_you', needsReason: 'finished', ...o }) as Chat
  it('only a chat whose turn is over, with nothing a keypress would answer', () => {
    expect(canPause(c({}))).toBe(true)
    expect(canPause(c({ needsReason: 'asked' }))).toBe(true)
    expect(canPause(c({ needsReason: 'new' }))).toBe(false) // no conversation to resume
    expect(canPause(c({ needsReason: 'permission' }))).toBe(false)
    expect(canPause(c({ needsReason: 'input' }))).toBe(false)
    expect(canPause(c({ status: 'working', needsReason: undefined }))).toBe(false)
    expect(canPause(c({ status: 'exited' }))).toBe(false)
    expect(canPause(c({ status: 'unknown' }))).toBe(false)
    expect(canPause(c({ noTyping: true }))).toBe(false)
    expect(canPause(c({ asks: [{ id: 'a', tool: 'Bash', detail: 'x', clipped: false }] }))).toBe(false)
    expect(canPause(c({ handingOff: true }))).toBe(false)
  })

  const file = () => join(mkdtempSync(join(tmpdir(), 'ac-pause-')), 'open-chats.json')
  const meta = (sessionId: string, copy?: string) => ({ root: 'default', repo: 'alpha', title: 'T', auto: false, sessionId, ...(copy && { copy }) })
  it('keeps the record, marked, through the end of the chat and a restart; listed first; resume clears the mark', () => {
    const f = file(), changed = vi.fn()
    const o = new OpenChats(f, changed, () => 7)
    o.started(A, meta(S1)); o.hook(A, { event: 'UserPromptSubmit', sessionId: S1 }) // an open chat, never paused
    o.started(B, meta(S2, C)); o.hook(B, { event: 'UserPromptSubmit', sessionId: S2 })
    o.close()
    const p = new OpenChats(f, changed, () => 9) // after a restart: A and B are both offered
    p.started(U(4), meta(S2, C), B)
    expect(p.pause(U(4))).toBe(true)
    p.ended(U(4)) // the pty going away must not drop it
    p.hook(U(4), { event: 'SessionStart', source: 'clear', sessionId: U(13) }) // nor a late hook change its session
    expect(p.resumable()).toEqual([
      { id: U(4), root: 'default', repo: 'alpha', title: 'T', closedAt: 9, paused: true },
      { id: A, root: 'default', repo: 'alpha', title: 'T', closedAt: 7 }])
    expect(changed).toHaveBeenCalled()
    expect(p.usesCopy(C)).toBe(true) // its copy is kept
    expect(loadOpenChats(f).find((r) => r.id === U(4))).toMatchObject({ sessionId: S2, copy: C, paused: true })
    const q = new OpenChats(f)
    expect(q.resumable()[0]).toMatchObject({ id: U(4), paused: true })
    q.started(U(5), meta(S2, C), U(4)) // Resume
    expect(loadOpenChats(f).find((r) => r.sessionId === S2)).toEqual({ id: U(5), root: 'default', repo: 'alpha', title: 'T', auto: false, sessionId: S2, copy: C, closedAt: expect.any(Number) })
  })
  it('refuses a chat with no conversation, an unknown chat, and after close; a bad paused value drops the record', () => {
    const f = file()
    const o = new OpenChats(f)
    o.started(A, meta(S1))
    expect(o.pause(A)).toBe(false) // nothing typed yet
    expect(o.pause(B)).toBe(false)
    o.hook(A, { event: 'UserPromptSubmit', sessionId: S1 })
    o.close()
    expect(o.pause(A)).toBe(false)
    const good = loadOpenChats(f)[0]
    writeFileSync(f, JSON.stringify({ chats: [{ ...good, paused: 'yes' }] }))
    expect(loadOpenChats(f)).toEqual([])
  })
})

describe('idle memory', () => {
  const PS = ['  100     1  20480', '  101   100  10240', '  102   101   1024', '  200     1   4096', '  201   999  99999', 'junk'].join('\n')
  it('sums a process tree in whole MB; an unlisted pid has no value', () => {
    const m = treeMb(PS, [100, 200, 555])
    expect([...m]).toEqual([[100, 31], [200, 4]]) // (20480 + 10240 + 1024) KiB = 31 MB
    expect(treeMb('', [100]).size).toBe(0)
    expect(treeMb('1 1 1024\n', [1]).get(1)).toBe(1) // a pid that is its own parent doesn't loop
  })
  const chat = (o: Partial<Chat>) => ({ id: 'x', status: 'needs_you', needsReason: 'finished', statusSince: 0, ...o }) as Chat
  it('only chats Finished for over the threshold; no timer without a Finished chat', () => {
    const list = [chat({ id: 'old' }), chat({ id: 'young', statusSince: 900 }), chat({ id: 'w', status: 'working', needsReason: undefined }), chat({ id: 'q', needsReason: 'asked' })]
    expect(idleChats(list, 1000, 500).map((c) => c.id)).toEqual(['old'])
    expect(untilIdle(list, 1000, 500)).toBe(0)
    expect(untilIdle([list[1]], 1000, 500)).toBe(400)
    expect(untilIdle([list[2], list[3]], 1000, 500)).toBeNull()
    expect(untilIdle([], 1000)).toBeNull()
  })
  it('memMb and context are set on a chat, and memMb goes when it works again', () => {
    const mgr = new ChatManager({ onChange() {}, onData() {}, onRemoved() {}, onNeedsYou() {} } as never, async () => [])
    mgr.start({ chat: { id: 'c1', repo: 'r', status: 'needs_you', needsReason: 'finished', statusSince: 0, startedAt: 0 } as never, file: 'x', args: [], cwd: '/', env: {} })
    mgr.meter('c1', 'memMb', 340); mgr.meter('c1', 'context', 63); mgr.meter('nope', 'memMb', 1)
    expect(mgr.list()[0]).toMatchObject({ memMb: 340, context: 63 })
    mgr.hook('c1', { event: 'UserPromptSubmit' })
    expect(mgr.list()[0].status).toBe('working')
    expect(mgr.list()[0].memMb).toBeUndefined()
    expect(mgr.list()[0].context).toBe(63)
    mgr.meter('c1', 'context')
    expect('context' in mgr.list()[0]).toBe(false)
  })
})

describe('context meter', () => {
  const asst = (usage: unknown, o: Record<string, unknown> = {}) => JSON.stringify({ type: 'assistant', isSidechain: false, ...o, message: { model: 'claude-x', role: 'assistant', usage, ...(o.message as object) } })
  const use = (i: number, r: number, c: number) => ({ input_tokens: i, cache_read_input_tokens: r, cache_creation_input_tokens: c, output_tokens: 999 })
  it('the last main-agent assistant entry: input + cache read + cache creation over the window', () => {
    const t = [asst(use(1, 1, 1)), JSON.stringify({ type: 'user', message: { role: 'user' } }), asst(use(2, 120_000, 6_000)),
      asst(use(5, 199_000, 0), { isSidechain: true }), asst(use(0, 0, 0), { message: { model: '<synthetic>' } }), '{"type":"ai-title","aiTitle":"an assistant"}', 'junk "assistant"'].join('\n')
    expect(contextFromTranscript(t)).toBe(63) // 126,002 / 200,000
    expect(contextFromTranscript(t, 1_000_000)).toBe(13) // the hook's window
    expect(contextFromTranscript(asst(use(0, 500_000, 0), { message: { model: 'claude-x[1m]' } }))).toBe(50)
    expect(contextFromTranscript(asst({ input_tokens: 50_000 }))).toBe(25) // no cache fields
  })
  it('capped at 100; absent with no usage, no assistant entry, or junk numbers', () => {
    expect(contextFromTranscript(asst(use(10, 250_000, 10_000)))).toBe(100)
    expect(contextFromTranscript(asst(undefined))).toBeUndefined()
    expect(contextFromTranscript(asst({ input_tokens: 'many' }))).toBeUndefined()
    expect(contextFromTranscript(asst({ input_tokens: -1 }))).toBeUndefined()
    expect(contextFromTranscript('{"type":"user"}\n')).toBeUndefined()
    expect(contextFromTranscript('')).toBeUndefined()
    expect(contextFromTranscript([asst(use(1, 100_000, 0)), asst(undefined)].join('\n'))).toBeUndefined() // the last entry decides, not an older one
  })
  it('the Stop hook names the window: its size, else 1M for a [1m] model; nothing otherwise or on other events', () => {
    const wire = (p: object) => parseWire(Buffer.from(`${A}\n${JSON.stringify(p)}`))?.hook.window
    expect(wire({ hook_event_name: 'Stop', context_window: { context_window_size: 1_000_000 }, model: 'claude-x' })).toBe(1_000_000)
    expect(wire({ hook_event_name: 'Stop', model: 'claude-x[1m]' })).toBe(1_000_000)
    expect(wire({ hook_event_name: 'Stop', model: 'claude-x' })).toBeUndefined()
    for (const bad of [0, -5, 1.5, '200000', 1e12, null, {}]) expect(wire({ hook_event_name: 'Stop', context_window: { context_window_size: bad } })).toBeUndefined()
    expect(wire({ hook_event_name: 'Stop', context_window: 'big' })).toBeUndefined()
    expect(wire({ hook_event_name: 'PreToolUse', context_window: { context_window_size: 200_000 } })).toBeUndefined()
  })
  it('reads a fixture transcript under the same confinement as the title', () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), 'ctx-')))
    const proj = join(d, 'projects'); mkdirSync(proj)
    const ok = join(proj, 's.jsonl'); writeFileSync(ok, asst(use(2, 120_000, 6_000)) + '\n')
    expect(contextFromTranscript(readTranscript(ok, proj)!)).toBe(63)
    const out = join(d, 'out.jsonl'); writeFileSync(out, asst(use(2, 120_000, 6_000)) + '\n')
    expect(readTranscript(out, proj)).toBeUndefined()
    symlinkSync(out, join(proj, 'link.jsonl'))
    expect(readTranscript(join(proj, 'link.jsonl'), proj)).toBeUndefined()
    writeFileSync(join(proj, 's.txt'), 'x')
    expect(readTranscript(join(proj, 's.txt'), proj)).toBeUndefined()
    const big = join(proj, 'big.jsonl'); writeFileSync(big, asst(use(1, 1, 1)) + '\n' + 'x'.repeat(1100 * 1024) + '\n' + asst(use(0, 170_000, 0)) + '\n')
    expect(contextFromTranscript(readTranscript(big, proj)!)).toBe(85) // the tail only
  })
})
