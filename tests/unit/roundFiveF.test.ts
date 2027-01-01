import { describe, expect, it } from 'vitest'
import { ChatManager } from '../../src/main/chats'
import { markUnseen, turnOver } from '../../src/main/status'
import { endable } from '../../src/shared/status'
import { endedText, nextNeedsYou, partText, skillPrompt } from '../../src/renderer/util'
import type { Chat } from '../../src/shared/types'

const chat = (id: string, status: Chat['status'], statusSince = 0, more: Partial<Chat> = {}): Chat =>
  ({ id, root: 'default', repo: 'a', browserId: id, title: id, status, statusSince, startedAt: 0, ...more })
const fin = (id: string, since = 0, more: Partial<Chat> = {}) => chat(id, 'needs_you', since, { needsReason: 'finished', ...more })

describe('F1 End all', () => {
  it('takes Finished chats only: not Asked, not waiting on background work, not working, new or crashed', () => {
    const all = [fin('a'), fin('b'), chat('asked', 'needs_you', 0, { needsReason: 'asked' }), fin('bg', 0, { waitingOn: { count: 1, since: 0 } }),
      chat('w', 'working'), chat('new', 'needs_you', 0, { needsReason: 'new' }), chat('x', 'exited'), chat('perm', 'needs_you', 0, { needsReason: 'permission' })]
    expect(endable(all).map((c) => c.id)).toEqual(['a', 'b'])
  })
  it('the bar: one chat keeps its words, several are counted', () => {
    expect(endedText([{ wasWorking: false }])).toBe('Chat ended')
    expect(endedText([{ wasWorking: true }])).toBe('Chat ended while working')
    expect(endedText([{ wasWorking: true }, { wasWorking: false }, { wasWorking: false }])).toBe('Ended 3 chats')
  })
  it('a partial Undo says how many came back', () => {
    expect(partText(0, 1, 'Nope.')).toBe('Nope.')
    expect(partText(2, 3, 'Nope.')).toBe('Brought back 2 of 3 chats. Nope.')
    expect(partText(0, 3, 'Nope.')).toBe("Couldn't bring the 3 chats back. Nope.")
  })
})

describe('F2 Run in…', () => {
  it('only names of letters, digits, - _ and :', () => {
    expect(skillPrompt('commit')).toBe('/commit')
    expect(skillPrompt('hookify:writing-rules')).toBe('/hookify:writing-rules')
    expect(skillPrompt('a_B-9')).toBe('/a_B-9')
    for (const bad of ['', 'two words', 'a.b', 'a/b', 'x\n', 'é', 'a;rm', '--help x']) expect(skillPrompt(bad)).toBeNull()
  })
})

describe('F3 unseen', () => {
  it('set on the change into Finished or Asked unless viewed; gone once it is anything else', () => {
    const c = fin('a')
    markUnseen(c, false, true)
    expect(c.unseen).toBeUndefined() // the chat on screen never gets one
    markUnseen(c, false, false)
    expect(c.unseen).toBe(true)
    const seen = chat('b', 'needs_you', 0, { needsReason: 'asked' })
    markUnseen(seen, true, false) // its turn was already over (read, then a late hook): not marked again
    expect(seen.unseen).toBeUndefined()
    for (const next of [chat('w', 'working', 0, { unseen: true }), chat('p', 'needs_you', 0, { needsReason: 'permission', unseen: true }), chat('x', 'exited', 0, { unseen: true })]) {
      markUnseen(next, true, false)
      expect(next.unseen).toBeUndefined()
    }
    expect(turnOver(fin('f'))).toBe(true)
    expect(turnOver(chat('n', 'needs_you', 0, { needsReason: 'new' }))).toBe(false)
  })

  it('ChatManager.seen clears it and tells the renderer once', () => {
    let changes = 0
    const m = new ChatManager({ onChange: () => { changes++ }, onData() {}, onNeedsYou() {}, onRemoved() {} }, async () => [])
    const entries = (m as unknown as { entries: Map<string, { chat: Chat }> }).entries
    entries.set('a', { chat: fin('a', 0, { unseen: true }) })
    m.seen('a')
    m.seen('a')
    m.seen('gone')
    expect(m.list()[0].unseen).toBeUndefined()
    expect(changes).toBe(1)
  })

  it('⌘J: chats that need an answer first, then unseen Finished chats oldest first, then nothing', () => {
    const all = [fin('read', 0), fin('late', 9, { unseen: true }), fin('early', 2, { unseen: true }),
      chat('asked', 'needs_you', 5, { needsReason: 'asked', unseen: true }), chat('w', 'working', 0)]
    expect(nextNeedsYou(all)?.id).toBe('asked')
    const rest = all.filter((c) => c.id !== 'asked')
    expect(nextNeedsYou(rest)?.id).toBe('early')
    // opening it clears the mark (main), so the next press goes on
    const opened = rest.map((c) => (c.id === 'early' ? fin('early', 2) : c))
    expect(nextNeedsYou(opened, 'early')?.id).toBe('late')
    expect(nextNeedsYou([fin('read'), fin('early', 2), fin('late', 9)], 'late')).toBeUndefined() // read Finished chats are never opened
    expect(nextNeedsYou([fin('read')])).toBeUndefined()
  })
})
