import { expect, test } from 'vitest'
import { repoPath } from '../../src/renderer/util'

test('repoPath resolves like GitHub and refuses escapes and URLs', () => {
  expect(repoPath('', 'docs/a.png')).toBe('docs/a.png')
  expect(repoPath('', './docs/a%20b.png?raw=1')).toBe('docs/a b.png')
  expect(repoPath('docs', '../img/x.svg')).toBe('img/x.svg')
  expect(repoPath('docs/sub', '/top.png')).toBe('top.png')
  expect(repoPath('', '../x.png')).toBeNull()
  expect(repoPath('', 'https://x.io/a.png')).toBeNull()
  expect(repoPath('', '//x.io/a.png')).toBeNull()
  expect(repoPath('', '#usage')).toBeNull()
})
