import { expect, test, vi } from 'vitest'
import type { Chat, Result } from '../../src/shared/types'
import { EndedChats } from '../../src/main/undo'

const rec = { id: 'a', root: 'default', repo: 'alpha', title: 'T', auto: false, sessionId: 's', closedAt: 1 }
const ok: Result<Chat> = { ok: true, value: { id: 'new' } as Chat }

test('waits for the old process, then starts once', async () => {
  const e = new EndedChats(1000)
  let exit!: () => void
  e.add(rec, new Promise((r) => (exit = r)))
  const start = vi.fn(async () => ok)
  const p = e.undo('a', start)
  await new Promise((r) => setTimeout(r, 30))
  expect(start).not.toHaveBeenCalled()
  exit()
  expect(await p).toBe(ok)
  expect(start).toHaveBeenCalledWith(rec)
  expect((await e.undo('a', start)).ok).toBe(false)
  expect(start).toHaveBeenCalledTimes(1)
})

test('a process that never exits, and a failed start, keep the record; time drops it', async () => {
  const e = new EndedChats(20, 200)
  const start = vi.fn(async () => ok)
  e.add(rec, new Promise(() => {}))
  expect(await e.undo('a', start)).toMatchObject({ ok: false, error: { message: expect.stringContaining('still closing') } })
  expect(start).not.toHaveBeenCalled()
  e.add({ ...rec, id: 'b' }, Promise.resolve())
  expect((await e.undo('b', async () => ({ ok: false, error: { code: 'REPO_GONE', message: 'gone' } }))).ok).toBe(false)
  expect((await e.undo('b', start)).ok).toBe(true)
  e.add({ ...rec, id: 'c' }, Promise.resolve())
  await new Promise((r) => setTimeout(r, 250))
  expect((await e.undo('c', start)).ok).toBe(false)
})
