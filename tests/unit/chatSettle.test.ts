import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let exitCb: (e: { exitCode: number }) => void = () => {}
vi.mock('node-pty', () => ({
  spawn: () => ({ pid: 42, onData: () => {}, onExit: (cb: typeof exitCb) => { exitCb = cb }, write: () => {}, resize: () => {}, kill: () => {} }),
}))
import { ChatManager } from '../../src/main/chats'
import { INTERRUPT_QUIET_MS, RECHECK_MS, SETTLE_MS } from '../../src/main/status'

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

describe("Claude's own list of background work (Stop background_tasks)", () => {
  const shell = { type: 'shell', text: 'npm run build' }
  const stop = (tasks: object[]) => mgr.hook('c1', { event: 'Stop', tasks, lastMessage: 'Building.' } as never)
  it('the idle reminder does not pull a waiting chat out of Working', async () => {
    shells = [7]; stop([shell]); await flush()
    mgr.hook('c1', { event: 'Notification', notificationType: 'idle_prompt' }); await flush()
    expect(st().status).toBe('working'); expect(needs).toBe(0)
    shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS + SETTLE_MS); expect(st().needsReason).toBe('finished')
  })
  it('a notification that means nothing here does not stop the check', async () => {
    shells = [7]; stop([shell]); await flush()
    mgr.hook('c1', { event: 'Notification', notificationType: 'auth_success' })
    shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS * 2 + SETTLE_MS); expect(st().needsReason).toBe('finished')
  })
  it('waits as long as it takes, and says on what', async () => {
    shells = [7, 8]; stop([shell, shell]); await flush()
    expect(st().waitingOn).toMatchObject({ count: 2 }); expect(st().waitingOn?.text).toBeUndefined()
    await vi.advanceTimersByTimeAsync(5 * 3600_000); expect(st().status).toBe('working')
    mgr.hook('c1', { event: 'UserPromptSubmit' }); expect(st().waitingOn).toBeUndefined()
    shells = [8]; stop([shell]); await flush()
    expect(st().waitingOn).toMatchObject({ count: 1, text: 'npm run build' })
    mgr.hook('c1', { event: 'UserPromptSubmit' }); stop([]); await flush()
    expect(st()).toMatchObject({ status: 'needs_you', needsReason: 'finished', lastMessage: 'Building.' }); expect(st().waitingOn).toBeUndefined()
  })
  it('an empty list finishes at once, whatever shells are left; a listed dev server is not waited on', async () => {
    shells = [7]; stop([]); await flush(); expect(st().needsReason).toBe('finished')
    mgr.hook('c1', { event: 'UserPromptSubmit' })
    shells = []; stop([shell]); await flush(); expect(st().needsReason).toBe('finished') // the probe leaves out shells with a listening port
  })
  it('other listed work (a workflow) is waited on without a shell', async () => {
    stop([{ type: 'workflow', text: 'review' }]); await flush()
    expect(st()).toMatchObject({ status: 'working', waitingOn: { count: 1, text: 'review' } })
  })
  const sub = (event: string, toolName = 'Read') => mgr.hook('c1', { event, toolName, agentId: 'a' } as never)
  it("a background subagent's own calls don't end the wait", async () => {
    shells = [7]; mgr.hook('c1', { event: 'SubagentStart', agentId: 'a' }); stop([shell]); await flush()
    sub('PreToolUse'); sub('PostToolUse')
    mgr.hook('c1', { event: 'Notification', notificationType: 'idle_prompt' }); await flush()
    expect(st()).toMatchObject({ status: 'working', waitingOn: { count: 1 } })
    sub('SubagentStop'); shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS * 2 + SETTLE_MS); expect(st().needsReason).toBe('finished'); expect(needs).toBe(1)
  })
  it("a background subagent's permission request interrupts the wait, which goes on once answered", async () => {
    shells = [7]; mgr.hook('c1', { event: 'SubagentStart', agentId: 'a' }); stop([shell]); await flush()
    sub('PermissionRequest', 'Bash'); expect(st().needsReason).toBe('permission')
    sub('PostToolUse', 'Bash'); await flush()
    expect(st()).toMatchObject({ status: 'working', waitingOn: { count: 1 } })
    sub('SubagentStop'); shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS * 2 + SETTLE_MS); expect(st().needsReason).toBe('finished')
  })
  it('a background subagent Claude stopped (no SubagentStop) and no longer lists does not hold the chat; a listed one does', async () => {
    const launch = (id: string) => { mgr.hook('c1', { event: 'SubagentStart', agentId: id }); mgr.hook('c1', { event: 'PostToolUse', agentTool: { id: 't' + id, type: 'x', agentId: id, async: true } }) }
    const end = (agents?: string[]) => mgr.hook('c1', { event: 'Stop', tasks: [], agents })
    launch('killed'); launch('alive')
    mgr.hook('c1', { event: 'PreToolUse', agentId: 'killed', bash: { id: 'b', command: 'ls', background: false } })
    end(); await flush(); expect(st().subagents?.running).toBe(2) // no list: nothing is known
    mgr.hook('c1', { event: 'SubagentStart', agentId: 'nested' }) // a subagent's own foreground one, which Claude may not list
    end(['alive']); await flush()
    expect(mgr.subagents('c1').map((a) => a.state)).toEqual(['stopped', 'running', 'running'])
    expect(st().status).toBe('working'); expect(st().running).toBeUndefined()
    mgr.hook('c1', { event: 'SubagentStop', agentId: 'nested' })
    end([]); await flush(); expect(st()).toMatchObject({ status: 'needs_you', needsReason: 'finished' })
    mgr.hook('c1', { event: 'SubagentStop', agentId: 'alive', report: 'late' }) // it was only just ending
    expect(mgr.subagents('c1')[1]).toMatchObject({ state: 'done', report: 'late' })
  })
  it('a late subagent hook does not wake a finished chat', async () => {
    stop([]); await flush(); sub('PostToolUse'); await flush()
    expect(st().needsReason).toBe('finished'); expect(needs).toBe(1)
  })
  it('gives Claude the settle delay to wake up after its command ends', async () => {
    shells = [7]; stop([shell]); await flush()
    await vi.advanceTimersByTimeAsync(RECHECK_MS * 10 - 1); shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS); expect(st().status).toBe('working')
    await vi.advanceTimersByTimeAsync(RECHECK_MS + SETTLE_MS); expect(st().needsReason).toBe('finished')
  })
  it('the last message goes when a new turn starts', async () => {
    stop([]); await flush(); expect(st().lastMessage).toBe('Building.')
    mgr.hook('c1', { event: 'UserPromptSubmit' }); expect(st().lastMessage).toBeUndefined()
  })
})

describe('ChatManager Interrupt', () => {
  const esc = { event: 'Interrupt', source: 'user' }
  it("the user's own interrupt finishes the chat with no notification; another session's notifies", async () => {
    mgr.hook('c1', { event: 'UserPromptSubmit' }); await flush()
    mgr.hook('c1', esc); await flush()
    expect(st()).toMatchObject({ status: 'needs_you', needsReason: 'finished' }); expect(needs).toBe(0)
    mgr.hook('c1', { event: 'UserPromptSubmit' })
    mgr.hook('c1', { event: 'Interrupt', source: 'session' }); await flush()
    expect(needs).toBe(1)
  })
  it('stops the turn\'s own subagent, but waits for a background one, whose end notifies', async () => {
    mgr.hook('c1', { event: 'SubagentStart', agentId: 'fg' })
    mgr.hook('c1', { event: 'PreToolUse', agentId: 'fg', bash: { id: 'b', command: 'ls', background: false } })
    mgr.hook('c1', { event: 'SubagentStart', agentId: 'bg' })
    mgr.hook('c1', { event: 'PostToolUse', agentTool: { id: 't', type: 'x', agentId: 'bg', async: true } })
    mgr.hook('c1', esc); await flush()
    expect(mgr.subagents('c1').map((a) => a.state)).toEqual(['stopped', 'running'])
    expect(st()).toMatchObject({ status: 'working', subagents: { running: 1 } }); expect(st().running).toBeUndefined()
    await vi.advanceTimersByTimeAsync(INTERRUPT_QUIET_MS)
    mgr.hook('c1', { event: 'SubagentStop', agentId: 'bg' })
    await vi.advanceTimersByTimeAsync(RECHECK_MS + SETTLE_MS); expect(st().status).toBe('needs_you'); expect(needs).toBe(1)
    mgr.hook('c1', { event: 'SubagentStop', agentId: 'fg', report: 'late' })
    expect(mgr.subagents('c1')[0]).toMatchObject({ state: 'done', report: 'late' })
  })
  it('a command still dying when the user interrupts does not turn into a notification', async () => {
    mgr.hook('c1', { event: 'UserPromptSubmit' }); await flush()
    shells = [7]
    mgr.hook('c1', esc); await flush(); expect(st().status).toBe('working')
    shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS + SETTLE_MS); expect(st().status).toBe('needs_you'); expect(needs).toBe(0)
  })
  it('Esc at a permission prompt with a background shell left goes back to Working', async () => {
    mgr.hook('c1', { event: 'UserPromptSubmit' }); await flush()
    mgr.hook('c1', { event: 'PermissionRequest', toolName: 'Bash' })
    shells = [7]
    mgr.hook('c1', esc); await flush(); expect(st().status).toBe('working')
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

describe('ChatManager wait, awkward hook orders (QA)', () => {
  const shell = { type: 'shell', text: 'build' }
  const stop = () => mgr.hook('c1', { event: 'Stop', tasks: [shell] } as never)
  const sub = (event: string, toolName = 'Read') => mgr.hook('c1', { event, toolName, agentId: 'a' } as never)
  const note = (notificationType: string) => mgr.hook('c1', { event: 'Notification', notificationType } as never)

  it("a subagent hook during the Stop's process check leaves no second loop to finish the next turn", async () => {
    shells = [7]; mgr.hook('c1', { event: 'SubagentStart', agentId: 'a' })
    stop(); sub('PostToolUse') // before the probe has answered
    await flush()
    sub('SubagentStop'); shells = []
    mgr.hook('c1', { event: 'UserPromptSubmit' })
    await vi.advanceTimersByTimeAsync(RECHECK_MS * 3 + SETTLE_MS)
    expect(st().status).toBe('working'); expect(needs).toBe(0)
  })
  it.each(['permission_prompt', 'idle_prompt'])("the %s notification during a subagent's permission request doesn't lose the wait", async (type) => {
    shells = [7]; mgr.hook('c1', { event: 'SubagentStart', agentId: 'a' }); stop(); await flush()
    sub('PermissionRequest', 'Bash'); note(type)
    sub('PostToolUse', 'Bash'); await flush()
    expect(st()).toMatchObject({ status: 'working', waitingOn: { count: 1 } })
  })
  it("a denied subagent prompt doesn't leave the chat stuck once the work is over", async () => {
    shells = [7]; mgr.hook('c1', { event: 'SubagentStart', agentId: 'a' }); stop(); await flush()
    sub('PermissionRequest', 'Bash') // denied in the terminal: no Post event
    sub('SubagentStop'); shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS * 3 + SETTLE_MS)
    expect(st()).toMatchObject({ status: 'needs_you', needsReason: 'finished' })
  })
})

// specs/round-four.md 1
describe('a turn that ends on a question', () => {
  const stop = (asked: boolean, tasks: object[] = []) => mgr.hook('c1', { event: 'Stop', tasks, asked, lastMessage: 'Want me to commit this?' } as never)
  it('needs an answer, notifies once, and the next prompt clears it', async () => {
    stop(true); await flush()
    expect(st()).toMatchObject({ status: 'needs_you', needsReason: 'asked', lastMessage: 'Want me to commit this?' }); expect(needs).toBe(1)
    mgr.hook('c1', { event: 'Notification', notificationType: 'idle_prompt' }); await flush(); expect(st().needsReason).toBe('asked') // the 60 s reminder says nothing new
    mgr.hook('c1', { event: 'UserPromptSubmit' }); expect(st().status).toBe('working'); expect(st().needsReason).toBeUndefined()
    stop(false); await flush(); expect(st().needsReason).toBe('finished')
  })
  it('stays Working while background work runs, then the same rule', async () => {
    shells = [7]; stop(true, [{ type: 'shell', text: 'npm run build' }]); await flush()
    expect(st().status).toBe('working'); expect(needs).toBe(0)
    shells = []
    await vi.advanceTimersByTimeAsync(RECHECK_MS + SETTLE_MS); expect(st()).toMatchObject({ status: 'needs_you', needsReason: 'asked' }); expect(needs).toBe(1)
  })
  it("a late hook of a finished background subagent doesn't pull it back to Working", async () => {
    stop(true); await flush()
    mgr.hook('c1', { event: 'PostToolUse', toolName: 'Read', agentId: 'a' } as never); await flush()
    expect(st().needsReason).toBe('asked')
  })
  it('an interrupt or a failed turn is never a question', async () => {
    stop(true); await flush(); mgr.hook('c1', { event: 'UserPromptSubmit' })
    mgr.hook('c1', { event: 'Interrupt', source: 'user' } as never); await flush(); expect(st().needsReason).toBe('finished')
  })
})
