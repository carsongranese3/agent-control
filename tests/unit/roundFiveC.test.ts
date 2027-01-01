// Round five, builder C (specs/round-five.md C1-C4): the live context number, Compacting, a subagent's `doing` line, Files edited.
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node-pty', () => ({ spawn: () => ({ pid: 42, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} }) }))
import { ChatManager } from '../../src/main/chats'
import { knowsInterrupt, newerHooks } from '../../src/main/env'
import { parseWire, type Hook } from '../../src/main/status'
import { canGoQuiet, STUCK_MS } from '../../src/main/stuck'
import { applyDoing, applyFile, doingText } from '../../src/main/toolUse'
import { contextOf } from '../../src/main/usage'
import { statusLabel } from '../../src/shared/status'
import type { ChatFile, ChatSubagent } from '../../src/shared/types'

const ID = '00000000-0000-4000-8000-000000000001'
const wire = (o: Record<string, unknown>) => parseWire(Buffer.from(`${ID}\n${JSON.stringify(o)}`))!.hook

describe('C1 the context number in a status line report', () => {
  it.each([[42.6, 43], [0, 0], [100, 100], [99.4, 99]])('%s -> %s', (n, want) => expect(contextOf({ context_window: { used_percentage: n } })).toBe(want))
  it.each([[null], ['42'], [-1], [100.1], [NaN], [Infinity], [{}], [[50]]])('%s is ignored', (n) => expect(contextOf({ context_window: { used_percentage: n } })).toBeUndefined())
  it('no such field, or not an object', () => {
    for (const d of [undefined, null, 'x', 7, [], {}, { context_window: null }, { context_window: 50 }]) expect(contextOf(d)).toBeUndefined()
  })
})

describe('C2 Compacting', () => {
  it('the hook names are registered only for a claude that knows them', () => {
    expect(newerHooks('2.1.358 (Claude Code)\n')).toEqual(['PreCompact', 'PostCompact', 'Interrupt'])
    expect(newerHooks('2.1.334')).toEqual(['PreCompact', 'PostCompact'])
    expect(newerHooks('2.1.76')).toEqual(['PreCompact', 'PostCompact'])
    expect(newerHooks('2.1.75')).toEqual(['PreCompact'])
    expect(newerHooks('1.0.48')).toEqual(['PreCompact'])
    expect(newerHooks('1.0.47')).toEqual([])
    expect(newerHooks('')).toEqual([])
    expect(newerHooks('oops')).toEqual([])
    expect(knowsInterrupt('2.1.335')).toBe(true)
  })
  it('the wire accepts both events', () => {
    expect(wire({ hook_event_name: 'PreCompact', trigger: 'auto', custom_instructions: null }).event).toBe('PreCompact')
    expect(wire({ hook_event_name: 'PostCompact', trigger: 'auto', compact_summary: 's' }).event).toBe('PostCompact')
  })
  it('the label, only while Working', () => {
    expect(statusLabel({ status: 'working', compacting: true })).toBe('Compacting')
    expect(statusLabel({ status: 'working' })).toBe('Working')
    expect(statusLabel({ status: 'needs_you', needsReason: 'finished', compacting: true })).toBe('Finished')
  })
  it('a compacting chat cannot go quiet', () => {
    expect(canGoQuiet({ status: 'working' }, false)).toBe(true)
    expect(canGoQuiet({ status: 'working', compacting: true }, false)).toBe(false)
  })

  describe('in the chat manager', () => {
    let mgr: ChatManager, stuck: number
    const st = () => mgr.list()[0]
    beforeEach(() => {
      vi.useFakeTimers(); stuck = 0
      mgr = new ChatManager({ onChange() {}, onData() {}, onRemoved() {}, onNeedsYou() {}, onStuck: () => { stuck++ } } as never, async () => [])
      mgr.start({ chat: { id: 'c1', repo: 'r', status: 'working', statusSince: 0, startedAt: 0 }, file: 'x', args: [], cwd: '/', env: {} } as never)
      mgr.hook('c1', { event: 'UserPromptSubmit' })
    })
    afterEach(() => vi.useRealTimers())

    it('PreCompact turns it on, PostCompact off', () => {
      mgr.hook('c1', { event: 'PreCompact' })
      expect(st()).toMatchObject({ status: 'working', compacting: true })
      mgr.hook('c1', { event: 'PostCompact' })
      expect(st().status).toBe('working'); expect('compacting' in st()).toBe(false)
    })
    it.each(['SessionStart', 'Stop', 'UserPromptSubmit', 'Interrupt', 'StopFailure'])('%s ends it too', async (event) => {
      mgr.hook('c1', { event: 'PreCompact' })
      mgr.hook('c1', { event }); await vi.advanceTimersByTimeAsync(0)
      expect('compacting' in st()).toBe(false)
    })
    it("a subagent's own compaction is not the chat's", () => {
      mgr.hook('c1', { event: 'PreCompact', agentId: 'a' })
      expect('compacting' in st()).toBe(false)
      mgr.hook('c1', { event: 'PreCompact' })
      mgr.hook('c1', { event: 'PostCompact', agentId: 'a' })
      expect(st().compacting).toBe(true)
    })
    it('it is not marked stuck for being quiet, and the clock starts again after', async () => {
      mgr.hook('c1', { event: 'PreCompact' })
      await vi.advanceTimersByTimeAsync(STUCK_MS * 2)
      expect(st().stuck).toBeUndefined(); expect(stuck).toBe(0)
      mgr.hook('c1', { event: 'PostCompact' })
      await vi.advanceTimersByTimeAsync(STUCK_MS + 1000)
      expect(st().stuck?.kind).toBe('quiet')
    })
  })
})

describe('C3 what a subagent is doing', () => {
  const pre = (tool_name: string, tool_input: unknown, extra = {}) => wire({ hook_event_name: 'PreToolUse', tool_name, tool_input, agent_id: 'a', agent_type: 'qa', ...extra })
  it.each([
    ['Read', { file_path: '/repo/src/x.ts' }, 'Read src/x.ts'],
    ['Edit', { file_path: '/repo/src/y.tsx', old_string: 'a', new_string: 'b' }, 'Edit src/y.tsx'],
    ['Write', { file_path: '/elsewhere/z.md' }, 'Write /elsewhere/z.md'], // outside the folder: as given
    ['NotebookEdit', { notebook_path: '/repo/n.ipynb' }, 'NotebookEdit n.ipynb'],
    ['Grep', { pattern: 'foo', path: '/repo' }, 'Grep "foo"'],
    ['Glob', { pattern: '**/*.ts' }, 'Glob "**/*.ts"'],
    ['WebFetch', { url: 'https://example.com/a/b?c=1', prompt: 'p' }, 'WebFetch example.com'],
    ['WebFetch', { url: 'not a url' }, 'WebFetch'],
    ['WebSearch', { query: 'react hooks' }, 'WebSearch "react hooks"'],
    ['mcp__x__y', { anything: 1 }, 'mcp__x__y'],
    ['Read', { file_path: 7 }, 'Read'],
    ['Read', null, 'Read'],
    ['Read', { file_path: '/repo/.env' }, 'Read'], // a hidden name is never shown
    ['Read', { file_path: '/home/.ssh/id_rsa' }, 'Read']
  ])('%s %j -> %s', (tool, input, want) => expect(doingText(pre(tool, input), '/repo')).toBe(want))
  it('at most 120 characters, control and bidi characters written out, one line', () => {
    expect(doingText(pre('Grep', { pattern: 'x'.repeat(500) }), '/repo')).toHaveLength(120)
    expect(doingText(pre('Grep', { pattern: 'a\u202eb\x1b[31m\nc' }), '/repo')).toBe('Grep "a\\u{202e}b\\u{1b}[31m c"')
    expect(doingText(pre('R\u202e'.repeat(100), {}), '/repo').length).toBeLessThanOrEqual(120)
  })

  const sub = (o: Partial<ChatSubagent> = {}): ChatSubagent => ({ id: 'a', type: 'qa', background: false, state: 'running', startedAt: 0, ...o })
  it('a Read shows, a Bash command clears it (the command shows instead)', () => {
    const list = [sub()]
    expect(applyDoing(list, pre('Read', { file_path: '/repo/a.ts' }), '/repo', 5)).toBe(true)
    expect(list[0].doing).toEqual({ text: 'Read a.ts', since: 5 })
    expect(applyDoing(list, pre('Bash', { command: 'ls' }, { tool_use_id: 't' }), '/repo', 6)).toBe(true)
    expect(list[0].doing).toBeUndefined()
    expect(applyDoing(list, pre('Bash', { command: 'ls' }, { tool_use_id: 'u' }), '/repo', 7)).toBe(false)
  })
  it("not for the main agent's calls, another event, an unknown or ended subagent", () => {
    const list = [sub(), sub({ id: 'b', state: 'done' })]
    expect(applyDoing(list, wire({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/repo/a' } }), '/repo', 1)).toBe(false)
    expect(applyDoing(list, wire({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/repo/a' }, agent_id: 'a' }), '/repo', 1)).toBe(false)
    expect(applyDoing(list, pre('Read', { file_path: '/repo/a' }, { agent_id: 'zz' }), '/repo', 1)).toBe(false)
    expect(applyDoing(list, pre('Read', { file_path: '/repo/a' }, { agent_id: 'b' }), '/repo', 1)).toBe(false)
    expect(list.every((a) => !a.doing)).toBe(true)
  })
  it('the chat manager: Read, then gone when the subagent ends or is stopped', () => {
    const changed: string[] = []
    const mgr = new ChatManager({ onChange() {}, onData() {}, onRemoved() {}, onNeedsYou() {}, onSubagentsChanged: (id: string) => changed.push(id) } as never, async () => [])
    mgr.start({ chat: { id: 'c1', repo: 'r', status: 'working', statusSince: 0, startedAt: 0 }, file: 'x', args: [], cwd: '/repo', env: {} } as never)
    mgr.hook('c1', { event: 'SubagentStart', agentId: 'a', agentType: 'qa' })
    mgr.hook('c1', { event: 'SubagentStart', agentId: 'b', agentType: 'qa' })
    const n = changed.length
    mgr.hook('c1', pre('Read', { file_path: '/repo/src/x.ts' }))
    mgr.hook('c1', pre('Grep', { pattern: 'q' }, { agent_id: 'b' }))
    expect(changed.length).toBe(n + 2)
    expect(mgr.subagents('c1').map((a) => a.doing?.text)).toEqual(['Read src/x.ts', 'Grep "q"'])
    mgr.hook('c1', { event: 'SubagentStop', agentId: 'a' })
    mgr.hook('c1', { event: 'Interrupt' }) // stops b: no SubagentStop will come
    expect(mgr.subagents('c1').map((a) => [a.state, a.doing])).toEqual([['done', undefined], ['stopped', undefined]])
  })
})

describe('C4 files this chat edited', () => {
  let dir: string, out: string
  beforeEach(() => {
    const t = realpathSync(mkdtempSync(join(tmpdir(), 'r5c-')))
    dir = join(t, 'repo'); out = join(t, 'out')
    mkdirSync(join(dir, 'src'), { recursive: true }); mkdirSync(join(dir, '.git')); mkdirSync(out)
    for (const f of ['a.ts', 'src/b.ts', '.env', '.git/config', 'cert.pem', 'n.ipynb']) writeFileSync(join(dir, f), 'x')
    writeFileSync(join(out, 'secret.txt'), 'x')
    symlinkSync(out, join(dir, 'link')); symlinkSync(join(dir, '.env'), join(dir, 'env-link')); symlinkSync(join(dir, 'src'), join(dir, 'alias'))
  })
  const post = (file: string, extra: Record<string, unknown> = {}) => wire({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file }, tool_response: { filePath: file }, ...extra })
  const paths = (l: ChatFile[]) => l.map((f) => f.path)

  it('two edits to one file: one row, count 2, on top', () => {
    const l: ChatFile[] = []
    expect(applyFile(l, post(join(dir, 'a.ts')), dir, 1)).toBe(true)
    expect(applyFile(l, post(join(dir, 'src/b.ts')), dir, 2)).toBe(true)
    expect(applyFile(l, post(join(dir, 'a.ts')), dir, 3)).toBe(true)
    expect(l).toEqual([{ path: 'a.ts', at: 3, count: 2 }, { path: 'src/b.ts', at: 2, count: 1 }])
  })
  it('Write, MultiEdit and NotebookEdit count; Read and Bash do not', () => {
    const l: ChatFile[] = []
    applyFile(l, post(join(dir, 'a.ts'), { tool_name: 'Write' }), dir, 1)
    applyFile(l, post(join(dir, 'a.ts'), { tool_name: 'MultiEdit' }), dir, 2)
    applyFile(l, wire({ hook_event_name: 'PostToolUse', tool_name: 'NotebookEdit', tool_input: { notebook_path: join(dir, 'n.ipynb') } }), dir, 3)
    expect(applyFile(l, post(join(dir, 'src/b.ts'), { tool_name: 'Read' }), dir, 4)).toBe(false)
    expect(applyFile(l, wire({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't', tool_input: { command: 'x', file_path: join(dir, 'src/b.ts') } }), dir, 5)).toBe(false)
    expect(l).toEqual([{ path: 'n.ipynb', at: 3, count: 1 }, { path: 'a.ts', at: 2, count: 2 }])
  })
  it("a subagent's edit carries its type; the main agent's next one drops it", () => {
    const l: ChatFile[] = []
    applyFile(l, post(join(dir, 'a.ts'), { agent_id: 'a', agent_type: 'frontend-agent' }), dir, 1)
    expect(l[0]).toEqual({ path: 'a.ts', at: 1, count: 1, agent: 'frontend-agent' })
    applyFile(l, post(join(dir, 'a.ts')), dir, 2)
    expect(l[0]).toEqual({ path: 'a.ts', at: 2, count: 2 })
  })
  it('a failed edit is not counted', () => {
    const l: ChatFile[] = []
    expect(applyFile(l, post(join(dir, 'a.ts'), { hook_event_name: 'PostToolUseFailure', error: 'no' }), dir, 1)).toBe(false)
    expect(applyFile(l, post(join(dir, 'a.ts'), { tool_response: 'String to replace not found' }), dir, 1)).toBe(false)
    expect(applyFile(l, post(join(dir, 'a.ts'), { hook_event_name: 'PreToolUse' }), dir, 1)).toBe(false)
    expect(l).toEqual([])
  })
  it('outside the folder, hidden names, a way out through a link, a missing file: not listed', () => {
    const l: ChatFile[] = []
    for (const f of [join(out, 'secret.txt'), join(dir, '..', 'out', 'secret.txt'), join(dir, '.env'), join(dir, '.git/config'), join(dir, 'cert.pem'),
      join(dir, 'link/secret.txt'), join(dir, 'env-link'), join(dir, 'gone.ts'), dir, '', '/etc/hosts']) expect(applyFile(l, post(f), dir, 1), f).toBe(false)
    expect(applyFile(l, wire({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: 7 } }), dir, 1)).toBe(false)
    expect(applyFile(l, wire({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: join(dir, 'x'.repeat(5000)) } }), dir, 1)).toBe(false)
    expect(l).toEqual([])
  })
  it('a link that stays inside lists the real path once', () => {
    const l: ChatFile[] = []
    applyFile(l, post(join(dir, 'alias/b.ts')), dir, 1)
    applyFile(l, post(join(dir, 'src/b.ts')), dir, 2)
    expect(l).toEqual([{ path: 'src/b.ts', at: 2, count: 2 }])
  })
  it('a name with control or bidi characters is left out', () => {
    writeFileSync(join(dir, 'a\u202etxt.exe'), 'x')
    expect(applyFile([], post(join(dir, 'a\u202etxt.exe')), dir, 1)).toBe(false)
  })
  it('at most 200, the oldest dropped', () => {
    const l: ChatFile[] = []
    for (let i = 0; i < 205; i++) { writeFileSync(join(dir, `f${i}.ts`), 'x'); applyFile(l, post(join(dir, `f${i}.ts`)), dir, i) }
    expect(l).toHaveLength(200)
    expect(paths(l)[0]).toBe('f204.ts'); expect(paths(l)[199]).toBe('f5.ts')
  })
  it('the chat manager: files(), the change event, a copy; unknown chat []', () => {
    const changed: string[] = []
    const mgr = new ChatManager({ onChange() {}, onData() {}, onRemoved() {}, onNeedsYou() {}, onFilesChanged: (id: string) => changed.push(id) } as never, async () => [])
    mgr.start({ chat: { id: 'c1', repo: 'r', status: 'working', statusSince: 0, startedAt: 0 }, file: 'x', args: [], cwd: dir, env: {} } as never)
    mgr.hook('c1', post(join(dir, 'a.ts')) as Hook)
    mgr.hook('c1', post(join(dir, '.env')) as Hook)
    expect(changed).toEqual(['c1'])
    const got = mgr.files('c1')
    expect(got).toMatchObject([{ path: 'a.ts', count: 1 }])
    got[0].count = 99
    expect(mgr.files('c1')[0].count).toBe(1)
    expect(mgr.files('nope')).toEqual([])
  })
})
