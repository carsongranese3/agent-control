import { expect, it } from 'vitest'
import { nextChat } from '../../src/renderer/util'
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

it('same project first; needs you, finished, working; oldest first', () => {
  expect(order([
    ended,
    chat('far-finished', 'b', 'needs_you', 1, { needsReason: 'finished' }),
    chat('far-perm', 'b', 'needs_you', 9, { needsReason: 'permission' }),
    chat('far-exited', 'b', 'exited', 8),
    chat('working', 'a', 'working', 1),
    chat('finished', 'a', 'needs_you', 1, { needsReason: 'finished' }),
    chat('input', 'a', 'needs_you', 5, { needsReason: 'input' }),
    chat('exited', 'a', 'exited', 4)
  ])).toEqual(['exited', 'input', 'finished', 'working', 'far-exited', 'far-perm', 'far-finished'])
})

it('never a Working or unknown chat of another project, including the same repo name in another root', () => {
  expect(order([ended, chat('w', 'b', 'working'), chat('u', 'b', 'unknown'), chat('r', 'a', 'working', 0, { root: 'other' })])).toEqual([])
})

it('unknown counts as Working', () => {
  expect(order([chat('u', 'a', 'unknown', 1), chat('w', 'a', 'working', 2), chat('f', 'a', 'needs_you', 3, { needsReason: 'finished' })])).toEqual(['f', 'u', 'w'])
})

it('none left', () => {
  expect(nextChat([ended], ended)).toBeUndefined()
  expect(nextChat([], ended)).toBeUndefined()
})
