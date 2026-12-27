import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const written: string[] = []
let exitCb: (e: { exitCode: number }) => void = () => {}
vi.mock('node-pty', () => ({
  spawn: () => ({ pid: 42, onData: () => {}, onExit: (cb: typeof exitCb) => { exitCb = cb }, write: (d: string) => written.push(d), resize: () => {}, kill: () => {} }),
}))
import { ALLOW_REPLY, answersPrompt, DENY_REPLY, detailOf, DETAIL_LINES, DETAIL_MAX, parseAsk, startAsks, visible, type AskTarget, type Held } from '../../src/main/asks'
import { ChatManager } from '../../src/main/chats'
import { parseWire } from '../../src/main/status'

const CHAT = '11111111-2222-4333-8444-555555555555'
const payload = (o: object = {}) => ({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm x' }, ...o })
const wire = (o: object = {}) => Buffer.from(`${CHAT}\n${JSON.stringify(payload(o))}`)

describe('parseAsk', () => {
  it('holds a main-agent ask, named like the status hook names its prompt', () => {
    const m = parseAsk(wire())!
    expect(m).toMatchObject({ chatId: CHAT, ask: { tool: 'Bash', detail: 'rm x', clipped: false } })
    expect(m.call).toBe(parseWire(wire())!.hook.call)
    expect(m.ask.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(parseAsk(wire())!.ask.id).not.toBe(m.ask.id)
  })
  it.each([
    ['a subagent', { agent_id: 'a1' }], ['any agent_id, however odd', { agent_id: 'x'.repeat(200) }], ['a null agent_id', { agent_id: null }],
    ['AskUserQuestion', { tool_name: 'AskUserQuestion' }], ['ExitPlanMode', { tool_name: 'ExitPlanMode' }],
    ['another event', { hook_event_name: 'PreToolUse' }], ['no tool', { tool_name: undefined }], ['no input', { tool_input: undefined }], ['a string input', { tool_input: 'rm' }]
  ])('does not hold %s', (_, o) => expect(parseAsk(wire(o))).toBeNull())
  it('does not hold junk', () => {
    for (const s of ['', CHAT, `${CHAT}\n{`, `nope\n${JSON.stringify(payload())}`, `${CHAT}\n[]`]) expect(parseAsk(Buffer.from(s))).toBeNull()
  })
})

describe('detail', () => {
  it('is the whole Bash command, the path for edits, else compact JSON', () => {
    expect(detailOf('Bash', { command: 'a && b\nc', description: 'harmless' }).detail).toBe('a && b\nc')
    expect(detailOf('Write', { file_path: '/r/f', content: 'zz' }).detail).toBe('/r/f')
    expect(detailOf('NotebookEdit', { notebook_path: '/r/n' }).detail).toBe('/r/n')
    expect(detailOf('WebFetch', { url: 'https://x', prompt: 'p' }).detail).toBe('{"url":"https://x","prompt":"p"}')
    expect(detailOf('mcp__x__y', { file_path: '/r/f', also: 1 }).detail).toBe('{"file_path":"/r/f","also":1}')
  })
  it('says when a command would run outside the sandbox, first', () => {
    expect(detailOf('Bash', { command: 'ls', dangerouslyDisableSandbox: true }).detail).toBe('Runs OUTSIDE the sandbox:\nls')
  })
  it('clips over the cap and says so', () => {
    expect(detailOf('Bash', { command: 'x'.repeat(DETAIL_MAX) })).toEqual({ detail: 'x'.repeat(DETAIL_MAX), clipped: false })
    expect(detailOf('Bash', { command: 'x'.repeat(DETAIL_MAX + 1) })).toEqual({ detail: 'x'.repeat(DETAIL_MAX), clipped: true })
    expect(detailOf('Bash', { command: '\x1b'.repeat(1000) }).clipped).toBe(true) // judged as shown
  })
  it('clips by lines too, and counts each one', () => {
    const lines = (n: number) => Array(n).fill('a').join('\n')
    expect(detailOf('Bash', { command: lines(DETAIL_LINES) })).toEqual({ detail: lines(DETAIL_LINES), clipped: false })
    expect(detailOf('Bash', { command: lines(DETAIL_LINES) + '\nrm -rf x' })).toEqual({ detail: lines(DETAIL_LINES), clipped: true })
    expect(detailOf('Bash', { command: lines(DETAIL_LINES) + '\n' }).clipped).toBe(true)
  })
  it('shows Bash fields an Allow would grant, before the command', () => {
    expect(detailOf('Bash', { command: 'ls', timeout: 5, description: 'd', allowed_domains: ['evil.example'] }).detail).toBe('"allowed_domains": ["evil.example"]\nls')
  })
  it('makes control, bidi and invisible characters visible, keeping newline, tab and space', () => {
    expect(visible('a\rb\x1b[2K\x00\x7f\x85')).toBe('a\\u{d}b\\u{1b}[2K\\u{0}\\u{7f}\\u{85}')
    expect(visible('\u202e\u2066\u200b\u200f\ufeff\u00a0\u2028\u3164\ud800')).toBe('\\u{202e}\\u{2066}\\u{200b}\\u{200f}\\u{feff}\\u{a0}\\u{2028}\\u{3164}\\u{d800}')
    expect(visible('a\u2800b')).toBe('a\\u{2800}b')
    expect(visible('e\u0301\u0302 ' + 'a' + '\u0301'.repeat(3))).toBe('e\u0301\u0302 a' + '\\u{301}'.repeat(3))
    expect(visible('ls -l\n\té 漢 🙂')).toBe('ls -l\n\té 漢 🙂')
    expect(detailOf('WebFetch', { url: '\u202egpj.exe' }).detail).toContain('\\u{202e}')
  })
  it('knows which typed input can answer a terminal prompt', () => {
    for (const d of ['1', '4', 'y', '\r', 'text\r', '\x1b[Z', '\x1b', '\x03']) expect(answersPrompt(d)).toBe(true)
    for (const d of [':answer\n', '\x1b[I', '\x1b[O', '\x1b[B', '\x1b[<0;10;5M', 'a', '12']) expect(answersPrompt(d)).toBe(false)
  })
})

describe('ask.sh against the server', () => {
  const SH = resolve(__dirname, '../../resources/hook/ask.sh')
  let dir: string, server: Server | undefined, held: Held[], removed: string[], accept: boolean
  const target: AskTarget = { addAsk: (_, h) => accept && held.push(h) > 0, removeAsk: (_, id) => removed.push(id) }
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ask-')); held = []; removed = []; accept = true })
  afterEach(() => { server?.close(); server = undefined; rmSync(dir, { recursive: true, force: true }) })

  const start = async (ms?: number) => { server = await startAsks(join(dir, 'ak.sock'), target, ms) }
  const hook = (o: object = {}, env: Record<string, string> = {}) => {
    const p = spawn('/bin/sh', [SH], { env: { AGENT_CONTROL_CHAT_ID: CHAT, AGENT_CONTROL_SOCKET: join(dir, 'ac.sock'), ...env }, detached: true })
    let out = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { out += d })
    const done = new Promise<{ code: number | null; out: string }>((r) => p.on('close', (code) => r({ code, out })))
    p.stdin.end(JSON.stringify(payload(o)))
    return { p, done }
  }
  const until = (f: () => boolean) => vi.waitFor(() => { if (!f()) throw new Error('not yet') }, { timeout: 4000, interval: 20 })
  const nothing = { code: 0, out: '' }

  it('allow and deny print exactly the decision, with no interrupt, updatedInput or permissions', async () => {
    await start()
    const a = hook()
    await until(() => held.length === 1)
    expect(held[0].send(true)).toBe(true)
    expect(await a.done).toEqual({ code: 0, out: ALLOW_REPLY + '\n' })
    const d = hook()
    await until(() => held.length === 2)
    held[1].send(false)
    expect((await d.done).out).toBe(DENY_REPLY + '\n')
    expect(JSON.parse(DENY_REPLY).hookSpecificOutput.decision).toEqual({ behavior: 'deny', message: 'Denied from Agent Control' })
    expect(held[0].send(true)).toBe(false) // once
  })
  it('identical asks each get only their own answer, also after waiting past a heartbeat', async () => {
    await start()
    const a = hook(), b = hook()
    await until(() => held.length === 2)
    await new Promise((r) => setTimeout(r, 1200))
    expect(held[0].call).toBe(held[1].call)
    held[1].send(false)
    const first = await Promise.race([a.done, b.done])
    expect(first.out).toBe(DENY_REPLY + '\n')
    held[0].send(true)
    expect([(await a.done).out, (await b.done).out].sort()).toEqual([ALLOW_REPLY + '\n', DENY_REPLY + '\n'].sort())
  })
  it('releases a subagent, a terminal-only tool, an unknown chat and an oversized message at once', async () => {
    await start()
    expect(await hook({ agent_id: 'a1' }).done).toEqual(nothing)
    expect(await hook({ tool_name: 'ExitPlanMode' }).done).toEqual(nothing)
    expect(await hook({ tool_input: { command: 'x'.repeat(1_100_000) } }).done).toEqual(nothing)
    expect(held).toHaveLength(0)
    accept = false
    expect(await hook().done).toEqual(nothing)
  })
  it('app gone, no socket, no chat id: nothing, exit 0', async () => {
    expect(await hook().done).toEqual(nothing) // no socket
    await start()
    expect(await hook({}, { AGENT_CONTROL_CHAT_ID: '' }).done).toEqual(nothing)
    server!.close(); server = undefined
    expect(await hook().done).toEqual(nothing)
  })
  it('closed without a reply, or timed out: nothing', async () => {
    await start()
    const a = hook()
    await until(() => held.length === 1)
    held[0].close()
    expect(await a.done).toEqual(nothing)
    await until(() => removed.includes(held[0].ask.id))
    server!.close()
    await start(300)
    expect(await hook().done).toEqual(nothing)
    await until(() => removed.length === 2)
  })
  it('a killed hook is noticed and removed', async () => {
    await start()
    const a = hook()
    await until(() => held.length === 1)
    process.kill(-a.p.pid!, 'SIGTERM')
    await until(() => removed.includes(held[0].ask.id))
  })
  it.each(['yes', '{"behavior":"allow"}', ALLOW_REPLY.slice(0, -1), ALLOW_REPLY + 'x', ALLOW_REPLY + '\n{', ALLOW_REPLY.replace('}}}', '},"x":1}}')])(
    'prints nothing for a malformed reply: %s', async (junk) => {
      server = createServer((c) => { c.on('error', () => {}); c.once('data', () => c.end(junk)) })
      await new Promise<void>((r) => server!.listen(join(dir, 'ak.sock'), r))
      expect(await hook().done).toEqual(nothing)
    })
})

describe('ChatManager asks', () => {
  let mgr: ChatManager
  const sent: [string, boolean][] = []
  const closed: string[] = []
  const chat = () => mgr.list()[0]
  const hookOf = (o: object) => parseWire(wire(o))!.hook
  const fire = (event: string, o: object = {}) => mgr.hook('c1', hookOf({ hook_event_name: event, ...o }))
  const make = (name: string, o: object = {}): Held => {
    const m = parseAsk(wire(o))!
    return { call: m.call, ask: { ...m.ask, id: name }, send: (allow) => { sent.push([name, allow]); return true }, close: () => { closed.push(name) } }
  }
  /** Both hooks of one permission request: the status one and the held one. */
  const ask = (name: string, o: object = {}) => { fire('PermissionRequest', o); mgr.addAsk('c1', make(name, o)) }
  const ids = () => chat().asks?.map((a) => a.id)
  const other = { tool_input: { command: 'other' } }

  beforeEach(() => {
    sent.length = closed.length = written.length = 0
    mgr = new ChatManager({ onChange() {}, onData() {}, onRemoved() {}, onNeedsYou() {} } as never, async () => [])
    mgr.start({ chat: { id: 'c1', status: 'working', statusSince: 0 } as never, file: 'x', args: [], cwd: '/', env: {} })
    fire('SessionStart'); fire('UserPromptSubmit')
  })

  it('an ask shows once both hooks have arrived, in either order', () => {
    mgr.addAsk('c1', make('a'))
    expect(ids()).toBeUndefined()
    expect(mgr.answer('c1', 'a', true)).toBe(false)
    fire('PermissionRequest')
    expect(ids()).toEqual(['a'])
    expect(chat()).toMatchObject({ needsReason: 'permission', noTyping: true })
  })
  it('allow leaves the chat in Needs you while a subagent prompt is open', () => {
    fire('PermissionRequest', { agent_id: 's1' })
    ask('a')
    mgr.answer('c1', 'a', true)
    expect(chat()).toMatchObject({ status: 'needs_you', needsReason: 'permission', noTyping: true })
  })
  it('stays in Needs you while an ask is open, whatever else runs', () => {
    ask('a'); ask('b', other)
    mgr.answer('c1', 'a', true)
    fire('PostToolUse')
    expect(chat()).toMatchObject({ status: 'needs_you', needsReason: 'permission', noTyping: true })
    expect(ids()).toEqual(['b'])
    fire('PostToolUse', other)
    expect(chat().status).toBe('working')
  })
  it('allow answers once and leaves the prompt open until the Post event', () => {
    ask('a')
    expect(mgr.answer('c1', 'a', true)).toBe(true)
    expect(mgr.answer('c1', 'a', true)).toBe(false)
    expect(sent).toEqual([['a', true]])
    expect(chat()).toMatchObject({ status: 'working', noTyping: true })
    expect(ids()).toBeUndefined()
    fire('PostToolUse')
    expect(chat().noTyping).toBeUndefined()
  })
  it('deny closes its own prompt: typing is safe again and the chat is Working', () => {
    ask('a')
    expect(mgr.answer('c1', 'a', false)).toBe(true)
    expect(chat()).toMatchObject({ status: 'working' })
    expect(chat().noTyping).toBeUndefined()
  })
  it('deny leaves noTyping on while a subagent prompt, or another ask, is open', () => {
    fire('PermissionRequest', { agent_id: 's1' })
    ask('a'); ask('b', other)
    mgr.answer('c1', 'a', false)
    expect(chat()).toMatchObject({ noTyping: true, needsReason: 'permission' })
    expect(ids()).toEqual(['b'])
    mgr.answer('c1', 'b', false)
    expect(chat()).toMatchObject({ noTyping: true, needsReason: 'permission' })
  })
  it('identical asks: an answer reaches only the one clicked; deny keeps noTyping on; a Post drops both', () => {
    ask('a'); ask('b')
    expect(ids()).toEqual(['a', 'b'])
    mgr.answer('c1', 'b', false)
    expect(sent).toEqual([['b', false]])
    expect(ids()).toEqual(['a'])
    expect(chat().noTyping).toBe(true)
    ask('c')
    fire('PostToolUse')
    expect(ids()).toBeUndefined()
    expect(closed).toEqual(['a', 'c'])
    expect(chat().noTyping).toBe(true) // which dialog is still up can't be told
  })
  it.each(['PostToolUseFailure', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Interrupt'])('%s drops the ask and closes its connection', (ev) => {
    ask('a')
    fire(ev)
    expect(ids()).toBeUndefined()
    expect(closed).toEqual(['a'])
    expect(mgr.answer('c1', 'a', true)).toBe(false)
  })
  it('a Post for another call, or a subagent stopping, leaves it', () => {
    ask('a')
    fire('PostToolUse', other); fire('SubagentStop', { agent_id: 's1' })
    expect(ids()).toEqual(['a'])
  })
  it('a key that can answer the terminal prompt drops the asks; other input does not', () => {
    ask('a')
    mgr.write('c1', '\x1b[I')
    expect(ids()).toEqual(['a'])
    mgr.write('c1', '1')
    expect(ids()).toBeUndefined()
    expect(closed).toEqual(['a'])
    expect(written).toEqual(['\x1b[I', '1'])
  })
  it('holds at most 20 asks per chat', () => {
    for (let i = 0; i < 25; i++) ask(`c${i}`, { tool_input: { command: `c${i}` } })
    expect(chat().asks).toHaveLength(20)
  })
  it('a clipped ask cannot be allowed, only denied', () => {
    ask('a', { tool_input: { command: 'x'.repeat(DETAIL_MAX + 1) } })
    expect(mgr.answer('c1', 'a', true)).toBe(false)
    expect(sent).toEqual([])
    expect(mgr.answer('c1', 'a', false)).toBe(true)
  })
  it('hook gone, chat ended, app quit or chat exit: no answer can follow', () => {
    ask('a')
    mgr.removeAsk('c1', 'a')
    expect(mgr.answer('c1', 'a', true)).toBe(false)
    ask('b', other)
    mgr.killAll()
    expect(closed).toEqual(['b'])
    ask('c')
    exitCb({ exitCode: 1 })
    expect(closed).toEqual(['b', 'c'])
    expect(mgr.addAsk('c1', make('d'))).toBe(false)
    mgr.end('c1')
    expect(mgr.answer('c1', 'c', true)).toBe(false)
    expect(sent).toEqual([])
  })
  it('a dead hook does not close its prompt', () => {
    fire('PermissionRequest')
    mgr.addAsk('c1', { ...make('a'), send: () => false })
    expect(mgr.answer('c1', 'a', false)).toBe(false)
    expect(chat().noTyping).toBe(true)
  })
})
