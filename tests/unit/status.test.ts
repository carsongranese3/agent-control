import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Chat, ChatCommand } from '../../src/shared/types'
import { applyStatus, applyTool, runningOf, type Hook, mapHook, parseWire, readTranscriptTitle, titleFromTranscript } from '../../src/main/status'

const ID = '123e4567-e89b-42d3-a456-426614174000'
const chat = (o: Partial<Chat> = {}): Chat => ({ id: ID, root: 'default', repo: 'a', title: 't', status: 'working', statusSince: 1, startedAt: 1, ...o })
const wire = (id: string, body: unknown) => Buffer.from(`${id}\n${typeof body === 'string' ? body : JSON.stringify(body)}`)

describe('parseWire', () => {
  it('accepts a valid message', () => {
    const m = parseWire(wire(ID, { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'hi', extra: 1 }))
    expect(m).toEqual({ chatId: ID, hook: { event: 'Notification', notificationType: 'idle_prompt', message: 'hi', toolName: undefined } })
  })
  it('carries the url of the open shim message', () => {
    expect(parseWire(wire(ID, { hook_event_name: 'AgentControlOpenUrl', url: 'http://localhost:5173' }))?.hook)
      .toMatchObject({ event: 'AgentControlOpenUrl', url: 'http://localhost:5173' })
  })
  it.each([
    ['bad id', wire('nope', { hook_event_name: 'Stop' })],
    ['bad json', wire(ID, '{x')],
    ['array json', wire(ID, '[]')],
    ['event not allowed', wire(ID, { hook_event_name: 'SessionEnd' })],
    ['no newline', Buffer.from(ID)]
  ])('drops %s', (_, b) => expect(parseWire(b)).toBeNull())
})

describe('mapHook', () => {
  it('maps events per spec §3', () => {
    expect(mapHook({ event: 'UserPromptSubmit' })).toEqual({ status: 'working' })
    expect(mapHook({ event: 'PostToolUse' })).toEqual({ status: 'working' })
    expect(mapHook({ event: 'Stop' })).toEqual({ status: 'needs_you', reason: 'finished' })
    expect(mapHook({ event: 'PermissionRequest', toolName: 'Bash' })).toMatchObject({ reason: 'permission', message: 'Claude needs your permission to use Bash' })
    expect(mapHook({ event: 'Notification', notificationType: 'permission_prompt', message: 'm' })).toMatchObject({ reason: 'permission', message: 'm' })
    expect(mapHook({ event: 'Notification', notificationType: 'elicitation_dialog' })).toMatchObject({ reason: 'input' })
    expect(mapHook({ event: 'Notification', notificationType: 'auth_success' })).toBeNull()
    expect(mapHook({ event: 'Notification' })).toBeNull()
  })
})

describe('applyStatus', () => {
  it('notifies on entering Needs you and resets the clock', () => {
    const c = chat()
    expect(applyStatus(c, mapHook({ event: 'Stop' }), 50)).toEqual({ changed: true, entered: true })
    expect(c).toMatchObject({ status: 'needs_you', needsReason: 'finished', statusSince: 50 })
  })
  it('keeps statusSince and does not re-notify on the same status (Stop then idle_prompt resets reason, but stays in lane)', () => {
    const c = chat({ status: 'needs_you', needsReason: 'finished', statusSince: 50 })
    expect(applyStatus(c, mapHook({ event: 'Stop' }), 90)).toEqual({ changed: false, entered: false })
    expect(c.statusSince).toBe(50)
    const r = applyStatus(c, mapHook({ event: 'Notification', notificationType: 'idle_prompt' }), 99)
    expect(r).toEqual({ changed: false, entered: false })
    expect(c).toMatchObject({ needsReason: 'finished', statusSince: 50 })
  })
  it('input never replaces permission; permission replaces finished/input without resetting the clock', () => {
    const p = chat({ status: 'needs_you', needsReason: 'permission', statusSince: 50 })
    applyStatus(p, mapHook({ event: 'Notification', notificationType: 'idle_prompt' }), 99)
    expect(p).toMatchObject({ needsReason: 'permission', statusSince: 50 })
    for (const needsReason of ['finished', 'input'] as const) {
      const c = chat({ status: 'needs_you', needsReason, statusSince: 50 })
      expect(applyStatus(c, mapHook({ event: 'PermissionRequest', toolName: 'Bash' }), 99)).toMatchObject({ changed: true, entered: false })
      expect(c).toMatchObject({ needsReason: 'permission', statusSince: 50 })
    }
  })
  it('clears needs_you fields when going back to working', () => {
    const c = chat({ status: 'needs_you', needsReason: 'permission', message: 'm' })
    applyStatus(c, { status: 'working' }, 7)
    expect(c.needsReason).toBeUndefined()
    expect(c.message).toBeUndefined()
    expect(c.statusSince).toBe(7)
  })
  it('ignores hooks for exited chats and null mappings', () => {
    const c = chat({ status: 'exited', exitCode: 3 })
    expect(applyStatus(c, { status: 'working' }, 5).changed).toBe(false)
    expect(applyStatus(chat(), null, 5).changed).toBe(false)
  })
  it('notifies from unknown (Working lane) too, not from exited', () => {
    expect(applyStatus(chat({ status: 'unknown' }), mapHook({ event: 'Stop' }), 5).entered).toBe(true)
  })
})

describe('titleFromTranscript / readTranscriptTitle', () => {
  const ai = (t: string) => JSON.stringify({ type: 'ai-title', aiTitle: t })
  const cu = (t: string) => JSON.stringify({ type: 'custom-title', customTitle: t })
  it('ai-title only, last wins', () => expect(titleFromTranscript([ai('a'), '{"x":1}', ai('b')].join('\n'))).toBe('b'))
  it('custom-title beats a later ai-title; last custom wins', () => {
    expect(titleFromTranscript([cu('c1'), ai('a'), cu('c2'), ai('b')].join('\n'))).toBe('c2')
  })
  it('ignores junk and invalid JSON; none -> undefined', () => {
    expect(titleFromTranscript('nope\n{"ai-title": broken "ai-title"\n{"type":"user"}')).toBeUndefined()
    expect(titleFromTranscript('')).toBeUndefined()
  })
  it('confines the path and reads the tail', () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), 'tt-')))
    const proj = join(d, 'projects'); mkdirSync(proj)
    const ok = join(proj, 's.jsonl'); writeFileSync(ok, ai('Fix login') + '\n')
    expect(readTranscriptTitle(ok, proj)).toBe('Fix login')
    const txt = join(proj, 's.txt'); writeFileSync(txt, ai('x') + '\n')
    expect(readTranscriptTitle(txt, proj)).toBeUndefined()
    const out = join(d, 'out.jsonl'); writeFileSync(out, ai('x') + '\n')
    expect(readTranscriptTitle(out, proj)).toBeUndefined()
    symlinkSync(out, join(proj, 'link.jsonl'))
    expect(readTranscriptTitle(join(proj, 'link.jsonl'), proj)).toBeUndefined()
    const big = join(proj, 'big.jsonl'); writeFileSync(big, ai('old') + '\n' + 'x'.repeat(1100 * 1024) + '\n' + ai('new') + '\n')
    expect(readTranscriptTitle(big, proj)).toBe('new')
  })
})

import { CAP_MS, parsePs, SETTLE_MS, settleStep, shellTrees } from '../../src/main/status'
import { ChatManager } from '../../src/main/chats'

describe('subagent hooks and settle rule', () => {
  it('parses agent_id and accepts Subagent events', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const r = parseWire(Buffer.from(`${id}\n{"hook_event_name":"SubagentStart","agent_id":"a1"}`))
    expect(r?.hook).toMatchObject({ event: 'SubagentStart', agentId: 'a1' })
    expect(mapHook(r!.hook)).toBeNull()
  })
  it('settleStep', () => {
    const q = { busy: false, waiting: false, waitedMs: 0, quietMs: 0 }
    expect(settleStep(q)).toBe('finish')
    expect(settleStep({ ...q, busy: true })).toBe('wait')
    expect(settleStep({ ...q, waiting: true, quietMs: SETTLE_MS - 1 })).toBe('wait')
    expect(settleStep({ ...q, waiting: true, quietMs: SETTLE_MS })).toBe('finish')
    expect(settleStep({ ...q, busy: true, waiting: true, waitedMs: CAP_MS })).toBe('finish')
  })
  it('shellTrees finds background shells only, minus baseline and hook.sh', () => {
    const rows = parsePs([
      '10 1 claude', '11 10 /bin/zsh -c sleep 99', '12 11 sleep 99', '13 10 node mcp.js', '14 13 -bash',
      '15 10 /bin/sh /app/resources/hook/hook.sh', '16 10 /bin/zsh -c npm run dev', '17 16 node server.js', '99 1 /bin/zsh'
    ].join('\n'))
    expect(shellTrees(rows, 10, new Set([14])).map((c) => c.pid)).toEqual([11, 16])
    expect(shellTrees(rows, 10, new Set()).find((c) => c.pid === 16)?.tree).toEqual([16, 17])
  })
})

describe('ChatManager Stop with work in flight', () => {
  it('stays working while a subagent runs, then finishes after the settle delay', async () => {
    vi.useFakeTimers()
    const needs: unknown[] = []
    const m = new ChatManager({ onChange() {}, onData() {}, onNeedsYou: (c) => needs.push(c), onRemoved() {} }, async () => [])
    // bypass pty: register an entry directly
    const chat = { id: 'c', status: 'working', statusSince: 0 } as never
    ;(m as never as { entries: Map<string, unknown> }).entries.set('c', { chat, proc: { pid: 1 }, cmds: [], subs: new Set(), seq: 0, lastHook: 0 })
    m.hook('c', { event: 'SubagentStart', agentId: 'a' })
    m.hook('c', { event: 'Stop' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(m.get('c')?.status).toBe('working')
    m.hook('c', { event: 'SubagentStop', agentId: 'a' })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(m.get('c')?.status).toBe('working')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(m.get('c')?.status).toBe('needs_you')
    expect(needs).toHaveLength(1)
    m.hook('c', { event: 'Stop' })
    await vi.advanceTimersByTimeAsync(0)
    expect(needs).toHaveLength(1)
    vi.useRealTimers()
  })
  it('a resumed turn cancels the pending finish', async () => {
    vi.useFakeTimers()
    const m = new ChatManager({ onChange() {}, onData() {}, onNeedsYou() {}, onRemoved() {} }, async () => [5])
    const chat = { id: 'c', status: 'working', statusSince: 0 } as never
    ;(m as never as { entries: Map<string, unknown> }).entries.set('c', { chat, proc: { pid: 1 }, cmds: [], subs: new Set(), seq: 0, lastHook: 0 })
    m.hook('c', { event: 'Stop' })
    await vi.advanceTimersByTimeAsync(4_000)
    m.hook('c', { event: 'PreToolUse' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(m.get('c')?.status).toBe('working')
    vi.useRealTimers()
  })
})

describe('Bash command tracking', () => {
  const bash = (ev: string, o: Record<string, unknown> = {}) => parseWire(wire(ID, { hook_event_name: ev, tool_name: 'Bash', tool_use_id: 'u1', tool_input: { command: 'ls', description: 'list' }, ...o }))!.hook
  it('parseWire keeps and clips Bash fields', () => {
    expect(bash('PreToolUse').bash).toEqual({ id: 'u1', command: 'ls', description: 'list', background: false, output: undefined })
    const b = bash('PostToolUse', { tool_input: { command: 'x'.repeat(600), description: 'd'.repeat(300), run_in_background: true }, tool_response: { stdout: 'o'.repeat(5000) + 'END', stderr: 'bad' } }).bash!
    expect([b.command.length, b.description!.length, b.background]).toEqual([500, 200, true])
    expect(b.output!.length).toBe(4096); expect(b.output!.endsWith('\nbad')).toBe(true)
    expect(bash('PostToolUse', { tool_response: 'plain' }).bash!.output).toBe('plain')
    expect(bash('PostToolUse', { tool_response: 7 }).bash!.output).toBeUndefined()
  })
  it('parseWire ignores bad shapes and other tools', () => {
    expect(bash('PreToolUse', { tool_use_id: 'x'.repeat(129) }).bash).toBeUndefined()
    expect(bash('PreToolUse', { tool_use_id: 5 }).bash).toBeUndefined()
    expect(bash('PreToolUse', { tool_input: { command: 5 } }).bash).toBeUndefined()
    expect(bash('PreToolUse', { tool_input: null }).bash).toBeUndefined()
    expect(bash('PreToolUse', { tool_name: 'Read' }).bash).toBeUndefined()
  })
  const h = (event: string, id = 'u1', extra: object = {}): Hook => ({ event, bash: { id, command: 'c' + id, background: false, ...extra } })
  it('applyTool: Pre/Post, failure, Post without Pre, background', () => {
    const c: ChatCommand[] = []
    expect(applyTool(c, h('PostToolUse'), 1)).toBe(false)
    applyTool(c, h('PreToolUse'), 1); expect(runningOf(c)).toEqual({ text: 'cu1', since: 1 })
    applyTool(c, h('PostToolUse', 'u1', { output: 'o' }), 2)
    expect(c[0]).toMatchObject({ endedAt: 2, ok: true, output: 'o' }); expect(runningOf(c)).toBeUndefined()
    applyTool(c, h('PreToolUse', 'u2'), 3); applyTool(c, h('PostToolUseFailure', 'u2'), 4); expect(c[1].ok).toBe(false)
    applyTool(c, h('PreToolUse', 'u3', { background: true }), 5); expect(runningOf(c)).toBeUndefined()
    applyTool(c, h('PostToolUse', 'u3', { background: true }), 6); expect(c[2]).toMatchObject({ ok: true, background: true })
  })
  it('applyTool caps and clears running', () => {
    const c: ChatCommand[] = []
    for (let i = 0; i < 40; i++) applyTool(c, h('PreToolUse', 'r' + i), i)
    expect(c.length).toBe(32)
    expect(applyTool(c, { event: 'Stop' }, 99)).toBe(true); expect(c.length).toBe(0)
    for (let i = 0; i < 105; i++) { applyTool(c, h('PreToolUse', 'd' + i), i); applyTool(c, h('PostToolUse', 'd' + i), i) }
    expect(c.length).toBe(100); expect(c[0].id).toBe('d5')
    applyTool(c, h('PreToolUse', 'x'), 1); applyTool(c, { event: 'UserPromptSubmit' }, 2); expect(c.length).toBe(100)
  })
})
