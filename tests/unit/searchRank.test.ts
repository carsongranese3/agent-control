import { describe, expect, it } from 'vitest'
import { CAP, rank, type SearchItem } from '../../src/renderer/searchRank'

const items: SearchItem[] = [
  { group: 'Settings', title: 'Open at login' },
  { group: 'Projects', title: 'agent-control' },
  { group: 'Projects', title: 'my-agent' },
  { group: 'Chats', title: 'Fix the login bug', also: 'agent-control' },
  { group: 'Skills', title: 'login-helper' },
  { group: 'Pages', title: 'Agents' }
]
const names = (q: string, list = items) => rank(list, q).map((g) => [g.group, g.items.map((i) => i.title)])

describe('rank', () => {
  it('shows open chats then projects for an empty box', () => {
    expect(names('  ')).toEqual([['Chats', ['Fix the login bug']], ['Projects', ['agent-control', 'my-agent']]])
  })
  it('needs every word, in any case, across title and repo', () => {
    expect(names('LOGIN agent')).toEqual([['Chats', ['Fix the login bug']]])
    expect(names('login zzz')).toEqual([])
  })
  it('groups with chats first', () => {
    expect(names('log').map(([g]) => g)).toEqual(['Chats', 'Skills', 'Settings'])
  })
  it('puts names that start with the first word first', () => {
    expect(names('agent', [{ group: 'Projects', title: 'my-agent' }, { group: 'Projects', title: 'Agent-control' }]))
      .toEqual([['Projects', ['Agent-control', 'my-agent']]])
  })
  it('caps each group after ordering', () => {
    const many: SearchItem[] = [...Array.from({ length: CAP + 3 }, (_, i) => ({ group: 'Projects' as const, title: `x-a${i}` })), { group: 'Projects', title: 'a-first' }]
    const [g] = rank(many, 'a')
    expect(g.items).toHaveLength(CAP)
    expect(g.items[0].title).toBe('a-first')
  })
})
