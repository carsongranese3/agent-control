import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Chat, ChatCommand } from '../../src/shared/types'
import { laneOf, statusLabel } from '../../src/shared/status'
import { applyPrompts, applyStatus, applySubagent, applyTool, runningOf, stopSubagents, subagentsOf, REPORT_MAX, type Hook, type SubState, mapHook, parseWire, endsInQuestion, readTranscriptTitle, titleFromTranscript } from '../../src/main/status'

const ID = '123e4567-e89b-42d3-a456-426614174000'
const chat = (o: Partial<Chat> = {}): Chat => ({ id: ID, root: 'default', repo: 'a', browserId: 'b', title: 't', status: 'working', statusSince: 1, startedAt: 1, ...o })
const wire = (id: string, body: unknown) => Buffer.from(`${id}\n${typeof body === 'string' ? body : JSON.stringify(body)}`)

describe('parseWire', () => {
  it('accepts a valid message', () => {
    const m = parseWire(wire(ID, { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'hi', extra: 1 }))
    expect(m).toEqual({ chatId: ID, hook: { event: 'Notification', notificationType: 'idle_prompt', message: 'hi', toolName: undefined } })
  })
  it('carries who interrupted', () => {
    expect(parseWire(wire(ID, { hook_event_name: 'Interrupt', source: 'user', reason: 'stop' }))?.hook).toMatchObject({ event: 'Interrupt', source: 'user' })
  })
  it('carries the url of the open shim message', () => {
    expect(parseWire(wire(ID, { hook_event_name: 'AgentControlOpenUrl', url: 'http://localhost:5173' }))?.hook)
      .toMatchObject({ event: 'AgentControlOpenUrl', url: 'http://localhost:5173' })
  })
  it('keeps the status line data', () => {
    expect(parseWire(wire(ID, { hook_event_name: 'AgentControlStatusLine', data: { rate_limits: {} } }))?.hook)
      .toMatchObject({ event: 'AgentControlStatusLine', data: { rate_limits: {} } })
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

import { parsePs, SETTLE_MS, settleStep, shellTrees } from '../../src/main/status'
import { ChatManager } from '../../src/main/chats'

describe('subagent hooks and settle rule', () => {
  it('Stop background_tasks: junk dropped, long-lived kinds left out, text bounded', () => {
    const p = (v: unknown) => parseWire(Buffer.from('11111111-1111-4111-8111-111111111111\n' + JSON.stringify({ hook_event_name: 'Stop', background_tasks: v })))?.hook.tasks
    expect(p(undefined)).toBeUndefined(); expect(p('x')).toBeUndefined(); expect(p([])).toEqual([])
    expect(p([null, 3, {}, { type: 7 }, { type: 'subagent' }, { type: 'teammate' }, { type: 'monitor', command: 'tail -f x' }])).toEqual([])
    expect(p([{ type: 'shell', description: ' ', command: 'y'.repeat(900) }])).toEqual([{ type: 'shell', text: 'y'.repeat(200) }])
    expect(p([{ type: 'workflow', status: 'completed' }, { type: 'shell', status: 'killed' }, { type: 'shell', status: 'running' }])).toEqual([{ type: 'shell' }])
    expect(p(Array(500).fill({ type: 'shell' }))).toHaveLength(100)
  })
  it('Stop background_tasks: the ids still alive, or undefined when that is unknown', () => {
    const p = (v: unknown) => parseWire(Buffer.from('11111111-1111-4111-8111-111111111111\n' + JSON.stringify({ hook_event_name: 'Stop', background_tasks: v })))?.hook.agents
    expect(p(undefined)).toBeUndefined(); expect(p([])).toEqual([])
    expect(p([{ id: 'a', type: 'subagent', status: 'running' }, { id: 'b', type: 'subagent', status: 'killed' }, { id: 'c', type: 'teammate' }, { id: 's', type: 'shell' }, null])).toEqual(['a', 'c'])
    expect(p([{ id: 'a', type: 'subagent' }, { type: 'subagent' }])).toBeUndefined() // one without an id: can't tell which
  })
  it('parses agent_id and accepts Subagent events', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const r = parseWire(Buffer.from(`${id}\n{"hook_event_name":"SubagentStart","agent_id":"a1"}`))
    expect(r?.hook).toMatchObject({ event: 'SubagentStart', agentId: 'a1' })
    expect(mapHook(r!.hook)).toBeNull()
  })
  it('settleStep', () => {
    const q = { busy: false, waiting: false, quietMs: 0 }
    expect(settleStep(q)).toBe('finish')
    expect(settleStep({ ...q, busy: true })).toBe('wait')
    expect(settleStep({ ...q, waiting: true, quietMs: SETTLE_MS - 1 })).toBe('wait')
    expect(settleStep({ ...q, waiting: true, quietMs: SETTLE_MS })).toBe('finish')
    expect(settleStep({ ...q, busy: true, waiting: true, quietMs: 9e9 })).toBe('wait')
  })
  it('shellTrees finds background shells only, minus baseline and hook scripts', () => {
    const rows = parsePs([
      '10 1 claude', '11 10 /bin/zsh -c sleep 99', '12 11 sleep 99', '13 10 node mcp.js', '14 13 -bash',
      '15 10 /bin/sh /app/resources/hook/hook.sh', '18 10 /bin/sh /app/resources/hook/ask.sh', '16 10 /bin/zsh -c npm run dev', '17 16 node server.js', '99 1 /bin/zsh'
    ].join('\n'))
    expect(shellTrees(rows, 10, new Set([14])).map((c) => c.pid)).toEqual([11, 16])
    expect(shellTrees(rows, 10, new Set()).find((c) => c.pid === 16)?.tree).toEqual([16, 17])
  })
  it("shellTrees leaves out Claude Code's own git watcher (a chat with only a dev server stayed Working)", () => {
    const watcher = '/bin/sh -c exec 3<&0; "$@" & watcher=$!; (read -r _ <&3; kill 0) & stopper=$!; wait $watcher; kill $stopper sh /usr/bin/git -c gc.auto=0'
    const rows = parsePs([`20 10 ${watcher}`, '21 20 /usr/bin/git -c gc.auto=0', `22 20 ${watcher}`, '23 10 R -e shiny::runApp()', '24 10 /bin/zsh -c npm run build'].join('\n'))
    expect(shellTrees(rows, 10, new Set()).map((c) => c.pid)).toEqual([24])
  })
})

describe('ChatManager Stop with work in flight', () => {
  it('stays working while a subagent runs, then finishes after the settle delay', async () => {
    vi.useFakeTimers()
    const needs: unknown[] = []
    const m = new ChatManager({ onChange() {}, onData() {}, onNeedsYou: (c) => needs.push(c), onRemoved() {} }, async () => [])
    // bypass pty: register an entry directly
    const chat = { id: 'c', status: 'working', statusSince: 0 } as never
    ;(m as never as { entries: Map<string, unknown> }).entries.set('c', { chat, proc: { pid: 1 }, cmds: [], subs: { list: [], pending: [] }, prompts: [], held: [], fails: new Map(), seq: 0, lastHook: 0 })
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
    ;(m as never as { entries: Map<string, unknown> }).entries.set('c', { chat, proc: { pid: 1 }, cmds: [], subs: { list: [], pending: [] }, prompts: [], held: [], fails: new Map(), seq: 0, lastHook: 0 })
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

describe('subagent tracking', () => {
  const ID = '6f1c1d52-3a3b-4c4d-8e8f-9a0b1c2d3e4f'
  const parse = (body: object) => parseWire(Buffer.from(`${ID}\n${JSON.stringify(body)}`))!.hook
  it('parseWire reads agent_type, the report, and Agent tool fields', () => {
    const stop = parse({ hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: ' qa-agent ', last_assistant_message: 'r'.repeat(REPORT_MAX + 5) })
    expect([stop.agentId, stop.agentType, stop.report!.length]).toEqual(['a1', 'qa-agent', REPORT_MAX])
    expect(parse({ hook_event_name: 'SubagentStop', agent_id: 'a1', last_assistant_message: '  ' }).report).toBeUndefined()
    expect(parse({ hook_event_name: 'Stop', last_assistant_message: 'x' }).report).toBeUndefined()
    const pre = parse({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't1', tool_input: { description: 'Review', subagent_type: 'qa-agent', prompt: 'p' } })
    expect(pre.agentTool).toEqual({ id: 't1', type: 'qa-agent', description: 'Review', agentId: undefined, async: false })
    const post = parse({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 't1', tool_input: {}, tool_response: { agentId: 'a1', status: 'async_launched' } })
    expect(post.agentTool).toMatchObject({ type: 'general-purpose', agentId: 'a1', async: true })
    expect(parse({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 5, tool_input: {} }).agentTool).toBeUndefined()
  })
  const tool = (event: string, id: string, extra: object = {}): Hook => ({ event, agentTool: { id, type: 'qa-agent', async: false, ...extra } })
  it('applySubagent: describe, start, stop with report, summary', () => {
    const st: SubState = { list: [], pending: [] }
    expect(applySubagent(st, tool('PreToolUse', 't1', { description: 'Gate' }), 1)).toBe(false)
    expect(applySubagent(st, { event: 'SubagentStart', agentId: 'a1', agentType: 'qa-agent' }, 2)).toBe(true)
    expect(st.list[0]).toMatchObject({ id: 'a1', type: 'qa-agent', description: 'Gate', state: 'running', background: false, startedAt: 2 })
    expect(st.pending).toEqual([])
    applySubagent(st, { event: 'SubagentStart', agentId: 'a2' }, 3)
    expect(subagentsOf(st.list)).toEqual({ running: 2, type: 'subagent', since: 3 })
    expect(applySubagent(st, tool('PostToolUse', 't9', { agentId: 'a2', async: true, description: 'Late' }), 4)).toBe(true)
    expect(st.list[1]).toMatchObject({ background: true, description: 'Late' })
    expect(applySubagent(st, { event: 'SubagentStop', agentId: 'a1', report: 'GO' }, 5)).toBe(true)
    expect(st.list[0]).toMatchObject({ state: 'done', endedAt: 5, report: 'GO' })
    expect(applySubagent(st, { event: 'SubagentStop', agentId: 'a1' }, 6)).toBe(false) // twice
    expect(applySubagent(st, { event: 'SubagentStop', agentId: 'zz' }, 6)).toBe(false) // unknown
    expect(stopSubagents(st, 7)).toBe(true)
    expect(st.list[1]).toMatchObject({ state: 'stopped', endedAt: 7 }); expect(subagentsOf(st.list)).toBeUndefined()
  })
  it('applySubagent: nested Agent calls are not described; Stop clears pending; caps', () => {
    const st: SubState = { list: [], pending: [] }
    applySubagent(st, { ...tool('PreToolUse', 't1'), agentId: 'inner' }, 1); expect(st.pending).toEqual([])
    applySubagent(st, tool('PreToolUse', 't2'), 1); applySubagent(st, { event: 'Stop' }, 2); expect(st.pending).toEqual([])
    for (let i = 0; i < 60; i++) { applySubagent(st, { event: 'SubagentStart', agentId: 'd' + i }, i); applySubagent(st, { event: 'SubagentStop', agentId: 'd' + i }, i) }
    expect(st.list.length).toBe(50); expect(st.list[0].id).toBe('d10')
  })
  it('applyTool keeps a subagent\'s running command across Stop, drops it on its SubagentStop and on Exit', () => {
    const c: ChatCommand[] = []
    applyTool(c, { event: 'PreToolUse', agentId: 'a1', agentType: 'qa-agent', bash: { id: 's1', command: 'npm test', background: false } }, 1)
    applyTool(c, { event: 'PreToolUse', bash: { id: 'm1', command: 'ls', background: false } }, 1)
    expect(c[0]).toMatchObject({ agentId: 'a1', agent: 'qa-agent' })
    applyTool(c, { event: 'Stop' }, 2); expect(c.map((x) => x.id)).toEqual(['s1'])
    applyTool(c, { event: 'SubagentStop', agentId: 'a1' }, 3); expect(c).toEqual([])
    applyTool(c, { event: 'PreToolUse', agentId: 'a2', bash: { id: 's2', command: 'x', background: false } }, 4)
    applyTool(c, { event: 'Exit' }, 5); expect(c).toEqual([])
  })
})

describe('open permission prompts', () => {
  const id = '0b9c1d5e-1111-4222-8333-444455556666'
  const hk = (o: object) => parseWire(Buffer.from(`${id}\n${JSON.stringify(o)}`))!.hook
  const bash = (event: string, command: string, agent_id?: string) => hk({ hook_event_name: event, tool_name: 'Bash', tool_input: { command }, agent_id })
  it('closes only for its own call, turn or agent', () => {
    const open: string[] = []
    applyPrompts(open, bash('PermissionRequest', 'rm x'))
    applyPrompts(open, bash('PermissionRequest', 'rm y', 'ag'))
    for (const h of [bash('PostToolUse', 'ls'), bash('PostToolUse', 'rm x', 'ag'), bash('PreToolUse', 'rm x'), hk({ hook_event_name: 'SubagentStop', agent_id: 'other' })]) applyPrompts(open, h)
    expect(open).toHaveLength(2)
    applyPrompts(open, bash('PostToolUse', 'rm x'))
    expect(open).toHaveLength(1)
    applyPrompts(open, hk({ hook_event_name: 'Stop' }))
    expect(open).toHaveLength(1) // a background agent's prompt outlives the turn
    applyPrompts(open, hk({ hook_event_name: 'SubagentStop', agent_id: 'ag' }))
    expect(open).toEqual([])
  })
  it('a denied call closes with the turn; an answered question closes although its input changed', () => {
    const open: string[] = []
    applyPrompts(open, bash('PermissionRequest', 'rm x'))
    applyPrompts(open, hk({ hook_event_name: 'Interrupt' }))
    expect(open).toEqual([])
    applyPrompts(open, hk({ hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: { q: 1 } }))
    applyPrompts(open, hk({ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: { q: 1, answers: {} } }))
    expect(open).toEqual([])
  })
})

// specs/round-four.md 1
describe('Asked a question', () => {
  it('judges the last non-empty line, markdown and closing marks aside', () => {
    for (const m of ['Want me to commit this?', 'Done.\n\nWant me to commit this?\n\n', '**Shall I push?**', 'Is it `x`? ', '(or should I wait?)', 'He said "really?"', '- Ship it?\n   ', '_ok?_'])
      expect(endsInQuestion(m), m).toBe(true)
    for (const m of ['', 'Done.', 'Why? Because it failed.', 'Should I?\nI went ahead.', 'See [the docs](https://x.example/?q=1).', '?!.'])
      expect(endsInQuestion(m), m).toBe(false)
  })
  it('reads the whole last message of a Stop, not the 300 characters kept', () => {
    const stop = (o: object) => parseWire(wire(ID, { hook_event_name: 'Stop', ...o }))!.hook
    const long = stop({ last_assistant_message: 'x'.repeat(5000) + '\n\nWant me to commit this?' })
    expect(long.asked).toBe(true); expect(long.lastMessage).toMatch(/^….* Want me to commit this\?$/); expect(long.lastMessage).toHaveLength(300)
    expect(stop({ last_assistant_message: 'Is it? Yes.' }).asked).toBeUndefined()
    expect(stop({}).asked).toBeUndefined(); expect(stop({ last_assistant_message: 7 }).asked).toBeUndefined()
    for (const hook_event_name of ['StopFailure', 'Interrupt', 'SubagentStop']) expect(parseWire(wire(ID, { hook_event_name, last_assistant_message: 'ok?' }))!.hook.asked).toBeUndefined()
  })
  it('is in Needs an answer, labelled Asked a question', () => {
    const c = { status: 'needs_you', needsReason: 'asked' } as const
    expect(laneOf(c)).toBe('answer'); expect(statusLabel(c)).toBe('Asked a question')
    expect(laneOf({ status: 'needs_you', needsReason: 'finished' })).toBe('finished')
  })
})
