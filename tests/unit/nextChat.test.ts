import { expect, it } from 'vitest'
import { nextChat, nextNeedsYou } from '../../src/renderer/util'
import type { Chat } from '../../src/shared/types'

const chat = (id: string, repo: string, status: Chat['status'], statusSince = 0, more: Partial<Chat> = {}): Chat =>
  ({ id, root: 'default', repo, browserId: id, title: id, status, statusSince, startedAt: 0, ...more })
const ended = chat('ended', 'a', 'needs_you', 0, { needsReason: 'input' })
/** The ids in the order End chat would visit them. */
const order = (chats: Chat[]) => {
  const out: string[] = []
  for (let l = chats, c = nextChat(l, ended); c; l = l.filter((x) => x !== c), c = nextChat(l, ended)) out.push(c.id)
  return out
}

it('same project only; needs an answer, finished, working, not started; oldest first', () => {
  expect(order([
    ended,
    chat('far-finished', 'b', 'needs_you', 1, { needsReason: 'finished' }),
    chat('far-perm', 'b', 'needs_you', 9, { needsReason: 'permission' }),
    chat('far-exited', 'b', 'exited', 8),
    chat('new', 'a', 'needs_you', 0, { needsReason: 'new' }),
    chat('working', 'a', 'working', 1),
    chat('finished', 'a', 'needs_you', 1, { needsReason: 'finished' }),
    chat('input', 'a', 'needs_you', 5, { needsReason: 'input' }),
    chat('exited', 'a', 'exited', 4)
  ])).toEqual(['exited', 'input', 'finished', 'working', 'new'])
})

it('never a chat of another project, including the same repo name in another root', () => {
  expect(order([ended, chat('w', 'b', 'working'), chat('n', 'b', 'needs_you'), chat('r', 'a', 'needs_you', 0, { root: 'other' })])).toEqual([])
})

it('unknown counts as Working', () => {
  expect(order([chat('u', 'a', 'unknown', 1), chat('w', 'a', 'working', 2), chat('f', 'a', 'needs_you', 3, { needsReason: 'finished' })])).toEqual(['f', 'u', 'w'])
})

it('none left', () => {
  expect(nextChat([ended], ended)).toBeUndefined()
  expect(nextChat([], ended)).toBeUndefined()
})

it('⌘J: needs an answer, then finished, longest wait first, across projects; never the one on screen, working or not started', () => {
  const all = [
    chat('fin-new', 'a', 'needs_you', 9, { needsReason: 'finished', unseen: true }), chat('fin-old', 'b', 'needs_you', 1, { needsReason: 'finished', unseen: true }), // round five F3: only Finished chats not read yet
    chat('perm', 'b', 'needs_you', 7, { needsReason: 'permission' }), chat('crashed', 'c', 'exited', 5),
    chat('working', 'a', 'working', 0), chat('new', 'a', 'needs_you', 0, { needsReason: 'new' }), chat('off', 'a', 'unknown', 0)
  ]
  const out: string[] = []
  for (let l = all, c = nextNeedsYou(l); c; l = l.filter((x) => x !== c), c = nextNeedsYou(l)) out.push(c.id)
  expect(out).toEqual(['crashed', 'perm', 'fin-old', 'fin-new'])
  expect(nextNeedsYou(all, 'crashed')?.id).toBe('perm')
  expect(nextNeedsYou(all, 'perm')?.id).toBe('fin-old')
  expect(nextNeedsYou(all, 'fin-new')?.id).toBe('crashed') // round again
  expect(nextNeedsYou(all, 'working')?.id).toBe('crashed')
  expect(nextNeedsYou([all[0]], 'fin-new')).toBeUndefined()
  // opening a Finished chat reads it: from there ⌘J carries on with the next unread one, not from the top
  const read = all.map((c) => (c.id === 'fin-old' ? { ...c, unseen: undefined } : c))
  expect(nextNeedsYou(read, 'fin-old')?.id).toBe('fin-new')
  expect(nextNeedsYou(read.map((c) => (c.id === 'fin-new' ? { ...c, unseen: undefined } : c)), 'fin-new')?.id).toBe('crashed')
  expect(nextNeedsYou([], 'fin-new')).toBeUndefined()
})
