import { expect, it } from 'vitest'
import { pasteOf, SEND_MAX } from '../../src/main/sendTo'
import { answersPrompt } from '../../src/main/asks'

const wrap = (s: string) => `\x1b[200~${s}\x1b[201~`

it('wraps the text once, with the file and line range first when known', () => {
  expect(pasteOf('a\n\tb')).toBe(wrap('a\n\tb'))
  expect(pasteOf('x', { path: 'src/a b.ts' })).toBe(wrap('src/a b.ts\nx'))
  expect(pasteOf('x', { path: 'a.ts', line: 3 })).toBe(wrap('a.ts:3\nx'))
  expect(pasteOf('x', { path: 'a.ts', line: 3, endLine: 3 })).toBe(wrap('a.ts:3\nx'))
  expect(pasteOf('x', { path: 'a.ts', line: 3, endLine: 5 })).toBe(wrap('a.ts:3-5\nx'))
})

it('nothing in the text can close the paste, submit it or answer a prompt', () => {
  const out = pasteOf('a\x1b[201~\rrm\r\nb\x9b201~\x00\x7f\x03')!
  expect(out).toBe(wrap('a[201~\nrm\nb201~'))
  expect(answersPrompt(out)).toBe(false)
  expect(answersPrompt(pasteOf('y')!)).toBe(false)
})

it('refuses empty, too long and wrongly typed arguments', () => {
  for (const t of ['', ' \n', '\x1b', 'x'.repeat(SEND_MAX + 1), 5, null, undefined]) expect(pasteOf(t)).toBeNull()
  expect(pasteOf('x'.repeat(SEND_MAX))).not.toBeNull()
  for (const f of [null, 'a.ts', {}, { path: '' }, { path: '/etc/x' }, { path: '../x' }, { path: 'a//b' }, { path: 'a\nb' }, { path: 'a\x1b[201~' }, { path: 'a\u009bb' },
    { path: 'a', line: 0 }, { path: 'a', line: 1.5 }, { path: 'a', line: '1' }, { path: 'a', endLine: 2 }, { path: 'a', line: 3, endLine: 2 }]) expect(pasteOf('x', f)).toBeNull()
})

it('the text can’t turn into a shell line or a command when the user presses Enter', () => {
  expect(pasteOf('!rm -rf x')).toBe(wrap('Selected:\n!rm -rf x'))
  expect(pasteOf('\n /exit')).toBe(wrap('Selected:\n\n /exit'))
  expect(pasteOf('!x', { path: 'a.ts' })).toBe(wrap('a.ts\n!x'))
  expect(pasteOf('x', { path: '!rm x' })).toBe(wrap('./!rm x\nx'))
})
