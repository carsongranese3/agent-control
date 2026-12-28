import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const written: string[] = []
let exitCb: (e: { exitCode: number }) => void = () => {}
vi.mock('node-pty', () => ({
  spawn: () => { const cbs: (typeof exitCb)[] = []; exitCb = (e) => cbs.forEach((f) => f(e)); return { pid: 42, onData: () => {}, onExit: (cb: typeof exitCb) => { cbs.push(cb) }, write: (d: string) => written.push(d), resize: () => {}, kill: () => {} } },
}))
import { ALLOW_REPLY, answersPrompt, DENY_REPLY, detailOf, DETAIL_LINES, DETAIL_MAX, editOf, parseAsk, QUESTION_MAX, questionsOf, startAsks, validPicks, visible, type AskTarget, type Held } from '../../src/main/asks'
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

const Q1 = { question: 'Which "db"?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres, new', description: 'big' }, { label: "It's $(SQLite)", description: '' }] }
const Q2 = { question: 'Which é parts?', header: 'Parts', multiSelect: true, options: [{ label: 'API', description: 'a' }, { label: 'UI', description: 'b' }, { label: 'Docs', description: 'c' }] }
const QS = { tool_name: 'AskUserQuestion', tool_input: { questions: [Q1, Q2] } }

describe('questions', () => {
  const ok = (...questions: unknown[]) => questionsOf({ questions }) !== null
  const opt = (label: unknown, description: unknown = '') => ({ label, description })
  it('holds them with display text, and answers with the original strings', () => {
    const m = parseAsk(wire(QS))!
    expect(m.ask).toMatchObject({ tool: 'AskUserQuestion', detail: Q1.question, clipped: false, questions: [Q1, Q2] })
    const odd = { ...Q1, question: 'a\u202eb', multiSelect: undefined }
    const q = questionsOf({ questions: [odd] })!
    expect(q.questions[0]).toMatchObject({ question: 'a\\u{202e}b', multiSelect: false })
    expect(JSON.parse(q.reply([[0]])).hookSpecificOutput.decision.updatedInput.answers).toEqual({ 'a\u202eb': 'Postgres, new' })
  })
  it('never holds a subagent question', () => expect(parseAsk(wire({ ...QS, agent_id: 'a' }))).toBeNull())
  it('never holds anything odd', () => {
    expect(ok(Q1, Q2)).toBe(true)
    expect(ok()).toBe(false)
    expect(ok(...[1, 2, 3, 4, 5].map((i) => ({ ...Q1, question: `q${i}` })))).toBe(false)
    expect(ok(Q1, Q1)).toBe(false)
    expect(questionsOf({ questions: [Q1], answers: {} })).toBeNull()
    const bad = [null, 'q', { ...Q1, extra: 1 }, { ...Q1, question: ' ' }, { ...Q1, question: 'x'.repeat(501) }, { ...Q1, question: 'x\n'.repeat(10) }, { ...Q1, question: '\ud800' },
      { ...Q1, header: undefined }, { ...Q1, multiSelect: 'yes' }, { ...Q1, options: [opt('a')] }, { ...Q1, options: ['a', 'b', 'c', 'd', 'e'].map((l) => opt(l)) },
      { ...Q1, options: [opt('a'), opt('a')] }, { ...Q1, options: [opt('a'), { ...opt('b'), preview: 'p' }] }, { ...Q1, options: [opt('a'), opt('b\nc')] },
      { ...Q1, options: [opt('a'), opt('x'.repeat(121))] }, { ...Q1, options: [opt('a'), opt('b', 5)] }, { ...Q2, options: [opt('a'), opt('b, c')] }]
    for (const q of bad) expect(ok(q), JSON.stringify(q)).toBe(false)
    const long = (i: number) => ({ ...Q1, question: `q${i}`, options: ['a', 'b', 'c'].map((l) => opt(l, 'x'.repeat(450))) })
    expect(3 * 3 * 450).toBeGreaterThan(QUESTION_MAX)
    expect(ok(long(1), long(2))).toBe(true)
    expect(ok(long(1), long(2), long(3))).toBe(false)
  })
  it('checks picks', () => {
    const qs = questionsOf(QS.tool_input)!.questions
    expect(validPicks(qs, [[1], [0, 2]])).toBe(true)
    for (const p of [null, [], [[1]], [[1], []], [[0, 1], [0]], [[2], [0]], [[-1], [0]], [[0.5], [0]], [['0'], [0]], [[0], [1, 1]], [[0], [0], [0]], [0, 0], [[0], { length: 1, 0: 0 }]]) expect(validPicks(qs, p), JSON.stringify(p)).toBe(false)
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
  it('a question gets its answer, as one line', async () => {
    await start()
    const a = hook(QS)
    await until(() => held.length === 1)
    expect(held[0].send([[1], [2, 0]])).toBe(true)
    const { code, out } = await a.done
    expect(code).toBe(0)
    expect(out.trimEnd().split('\n')).toHaveLength(1)
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow',
      updatedInput: { questions: [Q1, Q2], answers: { [Q1.question]: "It's $(SQLite)", [Q2.question]: 'API, Docs' } } } } })
  })
  it('prints an updatedInput only if it answers that very request', async () => {
    const good = (o: object = {}, d: object = {}, top: object = {}) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow',
      updatedInput: { questions: [Q1, Q2], answers: { [Q1.question]: 'Postgres, new', [Q2.question]: 'UI' }, ...o }, ...d } }, ...top })
    let say = ''
    server = createServer({ allowHalfOpen: true }, (c) => { c.on('error', () => {}); c.once('data', () => c.end(say)) })
    await new Promise<void>((r) => server!.listen(join(dir, 'ak.sock'), r))
    const printed = async (text: string, req: object = QS) => { say = text; return (await hook(req).done).out }
    expect(JSON.parse(await printed(good()))).toEqual(JSON.parse(good()))
    const a = (one: unknown, two: unknown) => ({ answers: { [Q1.question]: one, [Q2.question]: two } })
    const bad: [string, object?][] = [
      [good(), { tool_input: { command: 'rm x' } }], [good(), { ...QS, tool_name: 'Bash' }], [good(), { ...QS, agent_id: 'a' }], [good(), { ...QS, agent_id: null }],
      [good(), { ...QS, hook_event_name: 'PreToolUse' }], [good(), { ...QS, tool_input: { questions: [Q1] } }],
      [good({}, { updatedPermissions: [] })], [good({}, { interrupt: true })], [good({}, {}, { continue: false })], [good({ command: 'rm' })],
      [good({ questions: [Q1] })], [good({ questions: [Q2, Q1] })], [good({ answers: {} })], [good({ answers: { [Q1.question]: 'Postgres, new' } })], [good({ answers: undefined })], [good({ answers: [] })],
      [good(a('MySQL', 'UI'))], [good(a('Postgres, new', ''))], [good(a('Postgres, new', 'UI, UI'))], [good(a('Postgres, new', 'UI, rm'))], [good(a('Postgres, new', ['UI']))], [good(a("Postgres, new, It's $(SQLite)", 'UI'))],
      [good() + good()], [good() + 'x'], [good().slice(0, -1)]
    ]
    for (const [i, [text, req]] of bad.entries()) expect(await printed(text, req), String(i)).toBe('')
  }, 20_000) // 26 hooks, one after another
  it.each(['yes', '{"behavior":"allow"}', ALLOW_REPLY.slice(0, -1), ALLOW_REPLY + 'x', ALLOW_REPLY + '\n{', ALLOW_REPLY.replace('}}}', '},"x":1}}')])(
    'prints nothing for a malformed reply: %s', async (junk) => {
      server = createServer((c) => { c.on('error', () => {}); c.once('data', () => c.end(junk)) })
      await new Promise<void>((r) => server!.listen(join(dir, 'ak.sock'), r))
      expect(await hook().done).toEqual(nothing)
    })
})

describe('ChatManager asks', () => {
  let mgr: ChatManager
  const sent: [string, boolean | number[][]][] = []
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
  it('a question takes only valid picks, never Allow; typing is safe again after its Post event', () => {
    ask('a', QS)
    expect(chat()).toMatchObject({ needsTool: 'AskUserQuestion', message: Q1.question, noTyping: true })
    fire('PostToolUse', { agent_id: 's1', ...other }) // another agent's work leaves the question's own text
    expect(chat().message).toBe(Q1.question)
    expect(mgr.answer('c1', 'a', true)).toBe(false)
    expect(mgr.answer('c1', 'a', [[0]])).toBe(false)
    expect(mgr.answer('c1', 'a', [[0], [1, 2]])).toBe(true)
    expect(mgr.answer('c1', 'a', [[0], [1, 2]])).toBe(false)
    expect(sent).toEqual([['a', [[0], [1, 2]]]])
    expect(chat()).toMatchObject({ status: 'working', noTyping: true })
    fire('PostToolUse', { ...QS, tool_input: { ...QS.tool_input, answers: {} } }) // its input has changed
    expect(chat().noTyping).toBeUndefined()
    ask('b')
    expect(mgr.answer('c1', 'b', [[0]])).toBe(false) // picks for a permission request
    ask('c', QS)
    mgr.write('c1', '1')
    expect(ids()).toBeUndefined()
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

// specs/round-four.md 4
describe('the change on an edit card', () => {
  const texts = (e: ReturnType<typeof editOf>) => e!.lines.map((l) => l.kind + l.text)
  it('Edit shows the removed lines, then the added ones', () => {
    const e = editOf('Edit', { file_path: '/r/f', old_string: 'a\nb', new_string: 'c', replace_all: false })
    expect(e).toEqual({ lines: [{ kind: '-', text: 'a' }, { kind: '-', text: 'b' }, { kind: '+', text: 'c' }], more: 0 })
    expect(texts(editOf('Edit', { file_path: '/r/f', old_string: 'gone', new_string: '' }))).toEqual(['-gone'])
  })
  it('MultiEdit shows each edit in order', () => {
    expect(texts(editOf('MultiEdit', { file_path: '/r/f', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd\ne', replace_all: true }] }))).toEqual(['-a', '+b', '-c', '+d', '+e'])
  })
  it('Write and NotebookEdit show added lines only', () => {
    expect(texts(editOf('Write', { file_path: '/r/f', content: 'x\n\ny' }))).toEqual(['+x', '+', '+y'])
    expect(texts(editOf('NotebookEdit', { notebook_path: '/r/n.ipynb', cell_id: 'c1', new_source: 'print(1)', edit_mode: 'replace' }))).toEqual(['+print(1)'])
    expect(editOf('Write', { file_path: '/r/f', content: '' })).toEqual({ lines: [], more: 0 })
  })
  it('shows the first 30 lines of a longer change and counts the rest', () => {
    const e = editOf('Write', { file_path: '/r/f', content: Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n') })!
    expect(e.lines).toHaveLength(DETAIL_LINES); expect(e.more).toBe(70); expect(e.lines[29].text).toBe('line 29')
    const both = editOf('Edit', { file_path: '/r/f', old_string: 'o\n'.repeat(39) + 'o', new_string: 'n' })!
    expect(both.lines.every((l) => l.kind === '-')).toBe(true); expect(both.more).toBe(11)
  })
  it('shows at most 1,500 characters: the line that crosses is cut and counted as not shown', () => {
    const e = editOf('Write', { file_path: '/r/f', content: 'a'.repeat(1000) + '\n' + 'b'.repeat(1000) + '\nc' })!
    expect(e.lines.map((l) => l.text.length)).toEqual([1000, 501]); expect(e.lines[1].text.endsWith('b…')).toBe(true); expect(e.more).toBe(2)
    expect(editOf('Write', { file_path: '/r/f', content: 'a'.repeat(DETAIL_MAX) })).toMatchObject({ more: 0 })
    expect(editOf('Write', { file_path: '/r/f', content: 'a'.repeat(DETAIL_MAX) + '\nb' })).toMatchObject({ lines: [{ text: 'a'.repeat(DETAIL_MAX) }], more: 1 })
    expect(editOf('Write', { file_path: '/r/f', content: '\x1b'.repeat(1000) })!.more).toBe(1) // judged as shown
  })
  it('writes out control and bidi characters', () => {
    expect(texts(editOf('Edit', { file_path: '/r/f', old_string: 'a\u202eb', new_string: 'x\r\n\ty\u200b' }))).toEqual(['-a\\u{202e}b', '+x\\u{d}', '+\ty\\u{200b}'])
  })
  it.each([
    ['an unknown field', 'Edit', { file_path: '/r/f', old_string: 'a', new_string: 'b', sneaky: 1 }],
    ['a wrongly typed string', 'Edit', { file_path: '/r/f', old_string: 'a', new_string: 7 }],
    ['a wrongly typed flag', 'Edit', { file_path: '/r/f', old_string: 'a', new_string: 'b', replace_all: 'yes' }],
    ['no path', 'Write', { content: 'x' }], ['a path that is no string', 'Write', { file_path: ['/r/f'], content: 'x' }],
    ['edits that are no list', 'MultiEdit', { file_path: '/r/f', edits: { old_string: 'a', new_string: 'b' } }],
    ['an empty list', 'MultiEdit', { file_path: '/r/f', edits: [] }],
    ['one bad edit among good ones', 'MultiEdit', { file_path: '/r/f', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c' }] }],
    ['an edit with an unknown field', 'MultiEdit', { file_path: '/r/f', edits: [{ old_string: 'a', new_string: 'b', file_path: '/etc/x' }] }],
    ['a notebook delete', 'NotebookEdit', { notebook_path: '/r/n', new_source: '', edit_mode: 'delete' }],
    ['a notebook edit without a source', 'NotebookEdit', { notebook_path: '/r/n' }],
    ['another tool', 'Bash', { file_path: '/r/f', content: 'x' }], ['an MCP tool with the same fields', 'mcp__x__Write', { file_path: '/r/f', content: 'x' }]
  ])('falls back to the path for %s', (_, tool, input) => expect(editOf(tool, input)).toBeUndefined())
  it('rides on the ask, beside the path, and never changes what Allow offers', () => {
    const ask = (tool_name: string, tool_input: object) => parseAsk(wire({ tool_name, tool_input }))!.ask
    expect(ask('Edit', { file_path: '/r/f', old_string: 'a', new_string: 'b' })).toMatchObject({ tool: 'Edit', detail: '/r/f', clipped: false, edit: { lines: [{ kind: '-', text: 'a' }, { kind: '+', text: 'b' }], more: 0 } })
    const long = ask('Write', { file_path: '/r/f', content: 'x\n'.repeat(500) })
    expect(long).toMatchObject({ detail: '/r/f', clipped: false, edit: { more: 471 } })
    expect('edit' in ask('Edit', { file_path: '/r/f', old_string: 'a', new_string: 7 })).toBe(false)
    expect('edit' in ask('Bash', { command: 'ls' })).toBe(false)
  })
})

describe('replace_all on the card', () => {
  const NOTE = '/r/a.ts\nReplaces every occurrence in the file'
  it('says so under the path, for Edit and for any edit of a MultiEdit, and only then', () => {
    expect(detailOf('Edit', { file_path: '/r/a.ts', old_string: 'a', new_string: 'b', replace_all: true }).detail).toBe(NOTE)
    expect(detailOf('MultiEdit', { file_path: '/r/a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd', replace_all: true }] }).detail).toBe(NOTE)
    expect(detailOf('Edit', { file_path: '/r/a.ts', old_string: 'a', new_string: 'b', replace_all: false }).detail).toBe('/r/a.ts')
  })
  it('10,000 lines: 30 shown, the rest counted', () => {
    const r = editOf('Write', { file_path: '/r/a.ts', content: Array(10_000).fill('x').join('\n') })!
    expect([r.lines.length, r.more]).toEqual([30, 9_970])
  })
})
