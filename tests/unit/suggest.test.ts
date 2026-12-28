import { expect, test } from 'vitest'
import { Suggestions } from '../../src/main/suggest'

const by = (id = 'c1', repo = 'alpha') => ({ id, root: 'default', repo, title: 'From' })
const a = (prompt = 'do it') => ({ title: 'T', reason: 'why', prompt })

test('adds, lists oldest first, removes, and reports each change', () => {
  const seen: number[] = []
  const s = new Suggestions((l) => seen.push(l.length))
  expect(s.add(by(), a('one'))).toBeNull()
  expect(s.add(by(), a('two'))).toBeNull()
  expect(s.list().map((x) => x.prompt)).toEqual(['one', 'two'])
  expect(s.list()[0]).toMatchObject({ root: 'default', repo: 'alpha', title: 'T', reason: 'why', from: 'From' })
  s.remove(s.list()[0].id)
  s.remove('nope')
  expect(s.list().map((x) => x.prompt)).toEqual(['two'])
  expect(seen).toEqual([1, 2, 1])
})

test('5 per chat, 30 in all; an exact duplicate is accepted without a second card, even when full', () => {
  const s = new Suggestions()
  for (let c = 0; c < 6; c++) for (let i = 0; i < 5; i++) expect(s.add(by(`c${c}`), a(`${c}-${i}`))).toBeNull()
  expect(s.add(by('c0'), a('more'))).toMatch(/This chat already has 5/)
  expect(s.add(by('new'), a('more'))).toMatch(/^30 suggestions/)
  expect(s.add(by('new'), a('0-0'))).toBeNull()
  expect(s.list()).toHaveLength(30)
  s.remove(s.list()[0].id)
  expect(s.add(by('new', 'Beta'), a('0-1'))).toBeNull() // same prompt, another project
  expect(s.list()).toHaveLength(30)
})

test('what is stored is what is shown and sent: hidden characters written out, no flags, no blanks', () => {
  const s = new Suggestions()
  expect(s.add(by(), { title: ' a\n b ', reason: 'x\u202ey', prompt: '  /do\r\n\tthis\u200b\u001b[2J  ' })).toBeNull()
  expect(s.list()[0]).toMatchObject({ title: 'a b', reason: 'x\\u{202e}y', prompt: '/do\n\tthis\\u{200b}\\u{1b}[2J' })
  expect(s.add(by(), a('  --dangerously-skip-permissions'))).toMatch(/must not start with/)
  expect(s.add(by(), a(' \n '))).toMatch(/prompt is empty/)
  expect(s.add(by(), { ...a(), title: ' ' })).toMatch(/title is empty/)
  expect(s.add(by(), a('\u200b'.repeat(600)))).toMatch(/over 4000/)
  expect(s.list()).toHaveLength(1)
})
