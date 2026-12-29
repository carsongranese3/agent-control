import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node-pty', () => ({ spawn: () => ({ pid: 42, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} }) }))
import { ChatManager } from '../../src/main/chats'
import { applyFails, quietSince, repeating, STUCK_MS, type Fails } from '../../src/main/stuck'
import type { Hook } from '../../src/main/status'
import { stuckText } from '../../src/shared/status'

let n = 0
const bash = (event: string, command: string, agentId?: string, id = `t${n++}`): Hook => ({ event, toolName: 'Bash', agentId, bash: { id, command, background: false } })
const MIN = 60_000

describe('repeating', () => {
  const run = (...hs: Hook[]) => { const f: Fails = new Map(); hs.forEach((h) => applyFails(f, h)); return repeating(f) }
  const fail = (c: string, a?: string) => [bash('PreToolUse', c, a), bash('PostToolUseFailure', c, a)]
  it('is the same command failing 3 times in a row for one agent', () => {
    expect(run(...fail('x'), ...fail('x'))).toBe(false)
    expect(run(...fail('x'), ...fail('x'), ...fail('x'))).toBe(true)
    expect(run(...fail('x'), ...fail('x'), ...fail('x', 'a'))).toBe(false)
    expect(run(...fail('x', 'a'), ...fail('y'), ...fail('x', 'a'), ...fail('x', 'a'))).toBe(true)
  })
  it('is broken by another command, a success, or the end of the turn', () => {
    const three = [...fail('x'), ...fail('x'), ...fail('x')]
    expect(run(...three, bash('PreToolUse', 'x'))).toBe(true) // a fourth try
    expect(run(...three, bash('PreToolUse', 'y'))).toBe(false)
    expect(run(...three, bash('PostToolUse', 'x'))).toBe(false)
    expect(run(...three, { event: 'Stop' })).toBe(false)
    expect(run(...fail('x', 'a'), ...fail('x', 'a'), ...fail('x', 'a'), { event: 'Stop' })).toBe(true)
    expect(run(...fail('x', 'a'), ...fail('x', 'a'), ...fail('x', 'a'), { event: 'SubagentStop', agentId: 'a' })).toBe(false)
  })
  it('never counts a command the hook parser cut', () => {
    const c = 'x'.repeat(500)
    expect(run(...fail(c), ...fail(c), ...fail(c))).toBe(false)
  })
})

it('a timer that fires far late starts again', () => {
  expect(quietSince(1000, 1000 + STUCK_MS + 500, STUCK_MS)).toBe(1000)
  expect(quietSince(1000, 1000 + STUCK_MS + 61_000, STUCK_MS)).toBeUndefined()
})
it('says what is wrong', () => {
  expect(stuckText({ kind: 'quiet', since: 0 }, 12.5 * MIN)).toBe('No activity for 12 min')
  expect(stuckText({ kind: 'repeating', since: 0 }, 0)).toBe('Same command failed 3 times')
})

describe('ChatManager stuck', () => {
  let mgr: ChatManager, told: string[], shells: number[]
  const st = () => mgr.list()[0]
  const fire = (h: Hook) => mgr.hook('c1', h)
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  beforeEach(() => {
    vi.useFakeTimers(); told = []; shells = []
    mgr = new ChatManager({ onChange() {}, onData() {}, onRemoved() {}, onNeedsYou() {}, onStuck: (c: { stuck?: { kind: string } }) => { told.push(c.stuck!.kind) } } as never, async () => shells)
    mgr.start({ chat: { id: 'c1', status: 'working', statusSince: 0 } as never, file: 'x', args: [], cwd: '/', env: {} })
    fire({ event: 'UserPromptSubmit' })
  })
  afterEach(() => vi.useRealTimers())

  it('quiet after 10 minutes without a hook, once, until the next hook; then a new episode', async () => {
    const at = Date.now()
    await wait(STUCK_MS - 1); expect(st().stuck).toBeUndefined()
    await wait(1); expect(st()).toMatchObject({ status: 'working', stuck: { kind: 'quiet', since: at } })
    await wait(STUCK_MS * 2); expect(told).toEqual(['quiet'])
    fire({ event: 'PostToolUse', toolName: 'Read' }); expect(st().stuck).toBeUndefined()
    await wait(STUCK_MS); expect(told).toEqual(['quiet', 'quiet'])
  })
  it('a Bash command gets its own 10 minutes; a subagent hook counts as activity', async () => {
    await wait(9 * MIN); fire(bash('PreToolUse', 'build'))
    await wait(9 * MIN); expect(st().stuck).toBeUndefined()
    fire({ event: 'PostToolUse', toolName: 'Read', agentId: 'a' })
    await wait(9 * MIN); expect(st().stuck).toBeUndefined()
    await wait(MIN); expect(st().stuck?.kind).toBe('quiet')
  })
  it('never while it needs you, has finished, or has gone', async () => {
    fire({ event: 'PermissionRequest', toolName: 'Bash', call: '|Bash|x' })
    await wait(STUCK_MS * 2); expect(st().stuck).toBeUndefined()
    fire({ event: 'Stop' })
    await wait(STUCK_MS * 2); expect(st()).toMatchObject({ needsReason: 'finished' })
    fire({ event: 'UserPromptSubmit' }); mgr.end('c1')
    await wait(STUCK_MS * 2); expect(told).toEqual([])
  })
  it('not while waiting on background work, listed or found; a silent subagent after the turn does count', async () => {
    shells = [7]
    fire({ event: 'Stop', tasks: [{ type: 'shell', text: 'build' }] })
    await wait(STUCK_MS * 2); expect(st()).toMatchObject({ status: 'working', waitingOn: { count: 1 } })
    fire({ event: 'UserPromptSubmit' }); fire({ event: 'Interrupt' })
    await wait(STUCK_MS * 2); expect(st().status).toBe('working'); expect(told).toEqual([])
    shells = []
    fire({ event: 'UserPromptSubmit' }); fire({ event: 'SubagentStart', agentId: 'a' }); fire({ event: 'Stop' })
    await wait(STUCK_MS); expect(told).toEqual(['quiet'])
  })
  it('a changed quiet time applies to the running clock; 0 = never', async () => {
    let ms = STUCK_MS
    ;(mgr as unknown as { stuckMs: () => number }).stuckMs = () => ms
    const set = (v: number) => { ms = v; mgr.rewatch() }
    const at = Date.now()
    await wait(5 * MIN); set(0)
    await wait(STUCK_MS * 3); expect(st().stuck).toBeUndefined()
    set(20 * MIN); expect(st().stuck).toEqual({ kind: 'quiet', since: at })
    set(60 * MIN); expect(st().stuck).toBeUndefined()
    await wait(25 * MIN - 1); expect(st().stuck).toBeUndefined() // 60 after the last hook, not after the change
    await wait(1); expect(st().stuck).toEqual({ kind: 'quiet', since: at })
    set(0); expect(st().stuck).toBeUndefined()
  })
  it('sleep is not quiet time', async () => {
    await wait(5 * MIN)
    vi.setSystemTime(Date.now() + 60 * MIN)
    await wait(5 * MIN); expect(st().stuck).toBeUndefined()
    await wait(STUCK_MS); expect(st().stuck?.kind).toBe('quiet')
  })
  it('repeating notifies once, also across a permission request, and even right after a silence', async () => {
    const fail = () => { fire(bash('PreToolUse', 'x')); fire(bash('PostToolUseFailure', 'x')) }
    fail(); fail(); fire(bash('PreToolUse', 'x'))
    await wait(STUCK_MS); expect(told).toEqual(['quiet'])
    fire(bash('PostToolUseFailure', 'x')); expect(st().stuck?.kind).toBe('repeating')
    const call = { toolName: 'Bash', call: '|Bash|x' }
    fire({ event: 'PermissionRequest', ...call }); expect(st().stuck).toBeUndefined()
    fire({ event: 'PostToolUseFailure', ...call, bash: bash('', 'x').bash }); expect(st().stuck?.kind).toBe('repeating')
    expect(told).toEqual(['quiet', 'repeating'])
    fire(bash('PreToolUse', 'y')); expect(st().stuck).toBeUndefined()
  })
  it('a killed background subagent takes its failures with it', () => {
    fire({ event: 'PreToolUse', agentTool: { id: 'p', type: 'x', async: false } }); fire({ event: 'SubagentStart', agentId: 'a', agentType: 'x' })
    fire({ event: 'PostToolUse', agentTool: { id: 'p', type: 'x', agentId: 'a', async: true } })
    for (let i = 0; i < 3; i++) fire(bash('PostToolUseFailure', 'x', 'a'))
    expect(st().stuck?.kind).toBe('repeating')
    fire({ event: 'Stop', agents: [] }); fire({ event: 'UserPromptSubmit' })
    expect(st().stuck).toBeUndefined()
  })
})
