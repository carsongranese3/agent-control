import { chmodSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { loadOpenChats, OpenChats } from '../../src/main/resume'
import { parseWire } from '../../src/main/status'

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, S1, S2] = [U(1), U(2), U(11), U(12)]
const meta = (sessionId = S1) => ({ root: 'default', repo: 'alpha', title: 'T', auto: false, sessionId })
const file = () => join(mkdtempSync(join(tmpdir(), 'ac-resume-')), 'open-chats.json')
const prompt = (sessionId = S1) => ({ event: 'UserPromptSubmit', sessionId })

test('recorded only once there is a conversation; written 0600 with no temp file left', () => {
  const f = file()
  const o = new OpenChats(f, undefined, () => 5)
  o.started(A, meta())
  o.hook(A, { event: 'SessionStart', source: 'startup', sessionId: S1 })
  expect(loadOpenChats(f)).toEqual([])
  o.hook(A, prompt())
  expect(loadOpenChats(f)).toEqual([{ id: A, root: 'default', repo: 'alpha', title: 'T', auto: false, sessionId: S1, closedAt: 5 }])
  expect(statSync(f).mode & 0o777).toBe(0o600)
  expect(readdirSync(join(f, '..'))).toEqual(['open-chats.json'])
  expect(o.resumable()).toEqual([]) // open now
  expect(new OpenChats(f).resumable()).toEqual([{ id: A, root: 'default', repo: 'alpha', title: 'T', closedAt: 5 }]) // after a crash
})

test('session changes: /clear drops it until the next prompt, /resume follows, subagent events are ignored', () => {
  const f = file()
  const o = new OpenChats(f)
  const ids = () => loadOpenChats(f).map((r) => r.sessionId)
  o.started(A, meta())
  o.hook(A, prompt())
  o.hook(A, { event: 'PreToolUse', sessionId: S2, agentId: 'ag' })
  o.hook(A, { event: 'PreToolUse' }) // no session id (or not a UUID: parseWire leaves it out)
  expect(ids()).toEqual([S1])
  o.hook(A, { event: 'SessionStart', source: 'clear', sessionId: S2 })
  expect(ids()).toEqual([])
  o.hook(A, prompt(S2))
  expect(ids()).toEqual([S2])
  o.hook(A, { event: 'SessionStart', source: 'resume', sessionId: S1 })
  expect(ids()).toEqual([S1])
  o.titles([{ id: A, title: 'New name' } as never])
  expect(loadOpenChats(f)[0].title).toBe('New name')
})

test('end removes; quit keeps, whatever the killed processes report; dismiss only unopened records', () => {
  const f = file()
  const o = new OpenChats(f)
  o.started(A, meta()); o.hook(A, prompt())
  o.started(B, meta(S2)); o.hook(B, prompt(S2))
  o.dismiss(A) // open: not dismissable
  o.ended(A)
  expect(loadOpenChats(f).map((r) => r.id)).toEqual([B])
  o.close()
  o.ended(B)
  expect(loadOpenChats(f).map((r) => r.id)).toEqual([B])
  const next = new OpenChats(f)
  next.dismiss(B)
  expect(loadOpenChats(f)).toEqual([])
})

test('resume moves the record to the new chat at once; a missing session drops it, another failure keeps it', () => {
  const f = file()
  const first = new OpenChats(f)
  first.started(A, meta()); first.hook(A, prompt()); first.close()
  const changed = vi.fn()
  const o = new OpenChats(f, changed)
  o.started(B, meta(), A) // no hook needed: status may be off
  expect(loadOpenChats(f).map((r) => r.id)).toEqual([B])
  expect(o.resumable()).toEqual([])
  expect(changed).toHaveBeenCalledTimes(1)
  o.failed(B, 'API error')
  expect(loadOpenChats(f)).toHaveLength(1)
  o.failed(B, `No conversation found with session ID: ${S1}\r\n`)
  expect(loadOpenChats(f)).toEqual([])
})

test('a malformed file is ignored; every field is validated; duplicates dropped', () => {
  const f = file()
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const bad of ['{', '[]', '{"chats":1}', 'null']) { writeFileSync(f, bad); expect(loadOpenChats(f)).toEqual([]) }
  quiet.mockRestore()
  const good = { id: A, root: 'default', repo: 'alpha', title: 'T', auto: true, sessionId: S1, closedAt: 1 }
  const bad = [null, 'x', { ...good, id: 'x' }, { ...good, sessionId: '--help' }, { ...good, repo: '../x' }, { ...good, repo: '..' },
    { ...good, repo: 'a\0' }, { ...good, root: 3 }, { ...good, title: 'x'.repeat(101) }, { ...good, auto: 'yes' }, { ...good, closedAt: 'now' }]
  writeFileSync(f, JSON.stringify({ chats: [...bad, { ...good, extra: 1 }, good, { ...good, id: B }] }))
  expect(loadOpenChats(f)).toEqual([good])
})

test('a chat in its own copy keeps the copy id; a bad one drops the record, so it never resumes in the main folder', () => {
  const f = file()
  const o = new OpenChats(f)
  o.started(A, { ...meta(), copy: B }); o.hook(A, prompt())
  expect(o.usesCopy(B)).toBe(true)
  expect(new OpenChats(f).get(A)?.copy).toBe(B)
  writeFileSync(f, readFileSync(f, 'utf8').replace(B, '../x'))
  expect(loadOpenChats(f)).toEqual([])
  o.ended(A)
  expect(o.usesCopy(B)).toBe(false)
})

test('a failed write leaves the old file whole', () => {
  const f = file()
  const o = new OpenChats(f)
  o.started(A, meta()); o.hook(A, prompt())
  const was = readFileSync(f, 'utf8')
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  chmodSync(join(f, '..'), 0o500)
  o.ended(A)
  chmodSync(join(f, '..'), 0o700)
  quiet.mockRestore()
  expect(readFileSync(f, 'utf8')).toBe(was)
})

test('parseWire passes only a UUID session id, and SessionStart its source', () => {
  const wire = (j: object) => parseWire(Buffer.from(`${A}\n${JSON.stringify(j)}`))!.hook
  expect(wire({ hook_event_name: 'SessionStart', session_id: S1, source: 'clear' })).toMatchObject({ sessionId: S1, source: 'clear' })
  expect(wire({ hook_event_name: 'Stop', session_id: '--dangerously' }).sessionId).toBeUndefined()
})
