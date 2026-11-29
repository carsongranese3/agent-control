import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let exitCb: (e: { exitCode: number }) => void = () => {}
vi.mock('node-pty', () => ({
  spawn: () => ({ pid: 42, onData: () => {}, onExit: (cb: typeof exitCb) => { exitCb = cb }, write: () => {}, resize: () => {}, kill: () => {} }),
}))
import { ChatManager } from '../../src/main/chats'
import { RECHECK_MS, SETTLE_MS } from '../../src/main/status'

const chat = () => ({ id: 'c1', repo: 'r', name: 'n', status: 'working', statusSince: 0, startedAt: 0 }) as never
let shells: number[]
let mgr: ChatManager
let needs: number
const probe = async () => shells
const flush = () => vi.advanceTimersByTimeAsync(0)
const st = () => mgr.list()[0]

beforeEach(() => {
  vi.useFakeTimers(); shells = []; needs = 0
  mgr = new ChatManager({ onChange() {}, onData() {}, onRemoved() {}, onNeedsYou: () => { needs++ } } as never, probe)
  mgr.start({ chat: chat(), file: 'x', args: [], cwd: '/', env: {} } as never)
})
afterEach(() => vi.useRealTimers())

describe('ChatManager Stop settle', () => {
  it('plain Stop finishes immediately, notifies once', async () => {
    mgr.hook('c1', { event: 'UserPromptSubmit' }); await flush()
    mgr.hook('c1', { event: 'Stop' }); await flush()
    expect(st()).toMatchObject({ status: 'needs_you', needsReason: 'finished' }); expect(needs).toBe(1)
  })
  it('Stop with a subagent running stays working until SubagentStop + settle delay', async () => {
    mgr.hook('c1', { event: 'UserPromptSubmit' }); await flush()
    mgr.hook('c1', { event: 'SubagentStart', agentId: 'a' })
    mgr.hook('c1', { event: 'Stop' }); await flush()
    expect(st().status).toBe('working')
    await vi.advanceTimersByTimeAsync(RECHECK_MS * 3); expect(st().status).toBe('working')
    mgr.hook('c1', { event: 'SubagentStop', agentId: 'a' })
    await vi.advanceTimersByTimeAsync(RECHECK_MS); expect(st().status).toBe('working') // quiet < SETTLE_MS
    await vi.advanceTimersByTimeAsync(SETTLE_MS); expect(st()).toMatchObject({ status: 'needs_you', needsReason: 'finished' }); expect(needs).toBe(1)
  })
  it('a background shell holds Finished back until it is gone', async () => {
    shells = [7]
    mgr.hook('c1', { event: 'Stop' }); await flush()
    expect(st().status).toBe('working')
    shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS + SETTLE_MS); expect(st().status).toBe('needs_you')
  })
  it('a resumed turn cancels the pending finish', async () => {
    shells = [7]
    mgr.hook('c1', { event: 'Stop' }); await flush()
    shells = []
    mgr.hook('c1', { event: 'UserPromptSubmit' })
    await vi.advanceTimersByTimeAsync(RECHECK_MS * 5); expect(st().status).toBe('working'); expect(needs).toBe(0)
  })
  it('ending the chat mid-wait clears the timer', async () => {
    shells = [7]
    mgr.hook('c1', { event: 'Stop' }); await flush()
    mgr.end('c1'); shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS + SETTLE_MS); expect(needs).toBe(0) // would have finished if the timer lived
  })
  it('a crashed chat stops polling', async () => {
    shells = [7]
    mgr.hook('c1', { event: 'Stop' }); await flush()
    exitCb({ exitCode: 1 }); expect(vi.getTimerCount()).toBe(0); expect(st().status).toBe('exited')
  })
  it('StopFailure follows the same path', async () => {
    mgr.hook('c1', { event: 'StopFailure' }); await flush()
    expect(st().needsReason).toBe('finished')
  })
})

describe('ChatManager Bash running', () => {
  it('fires onChange only when Chat.running changes; commands callback on every change', async () => {
    let changes = 0; const cc: string[] = []
    const m = new ChatManager({ onChange: () => { changes++ }, onCommandsChanged: (id: string) => cc.push(id), onData() {}, onNeedsYou() {}, onRemoved() {} }, async () => [])
    m.start({ chat: chat(), file: 'x', args: [], cwd: '/', env: {} } as never)
    const bash = (id: string, background = false) => ({ id, command: 'ls', description: 'list', background })
    m.hook('c1', { event: 'UserPromptSubmit' }); const base = changes
    m.hook('c1', { event: 'PreToolUse', bash: bash('a') })
    expect(changes).toBe(base + 1); expect(m.list()[0].running).toMatchObject({ text: 'list' })
    m.hook('c1', { event: 'PreToolUse', bash: bash('b', true) }) // background: running unchanged
    expect(changes).toBe(base + 1); expect(cc).toHaveLength(2)
    m.hook('c1', { event: 'PostToolUse', bash: bash('a') })
    expect(changes).toBe(base + 2); expect(m.list()[0].running).toBeUndefined()
    expect(m.commands('c1').map((c) => c.id)).toEqual(['a', 'b'])
    m.hook('c1', { event: 'PreToolUse', bash: bash('c') }); m.hook('c1', { event: 'Stop' }); await vi.advanceTimersByTimeAsync(0)
    expect(m.list()[0].running).toBeUndefined(); expect(m.commands('c1').map((c) => c.id)).toEqual(['a'])
  })
})
