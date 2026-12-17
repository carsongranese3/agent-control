import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveLink } from '../../src/main/repos'

describe('resolveLink (terminal file links)', () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'ac-link-')))
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'ac-link-out-')))
  mkdirSync(join(repo, 'src', 'sub'), { recursive: true })
  writeFileSync(join(repo, 'src', 'a.ts'), 'x')
  writeFileSync(join(repo, 'src', 'sub', 'b.md'), 'x')
  writeFileSync(join(repo, '.env'), 'SECRET=1')
  writeFileSync(join(outside, 'o.txt'), 'x')
  symlinkSync(join(outside, 'o.txt'), join(repo, 'leak.txt'))
  symlinkSync(join(repo, '.env'), join(repo, 'env-link'))

  it('resolves relative, ./ and absolute paths with line suffixes', () => {
    expect(resolveLink(repo, 'src/a.ts', undefined)).toEqual({ path: 'src/a.ts' })
    expect(resolveLink(repo, './src/a.ts:12', undefined)).toEqual({ path: 'src/a.ts', line: 12 })
    expect(resolveLink(repo, 'src/a.ts:12:3', undefined)).toEqual({ path: 'src/a.ts', line: 12 })
    expect(resolveLink(repo, 'src/a.ts(7,2)', undefined)).toEqual({ path: 'src/a.ts', line: 7 })
    expect(resolveLink(repo, join(repo, 'src/sub/b.md') + ':4', undefined)).toEqual({ path: 'src/sub/b.md', line: 4 })
  })
  it('tries the shell cwd first, then the repo', () => {
    expect(resolveLink(repo, 'b.md', join(repo, 'src/sub'))).toEqual({ path: 'src/sub/b.md' })
    expect(resolveLink(repo, 'src/a.ts', join(repo, 'src/sub'))).toEqual({ path: 'src/a.ts' })
  })
  it('refuses folders, missing files, hidden files, escapes and bad input', () => {
    for (const t of ['src', 'src/nope.ts', '.env', 'env-link', 'leak.txt', '../x', join(outside, 'o.txt'), '/etc/hosts', '', 'x'.repeat(1025)])
      expect(resolveLink(repo, t, undefined), t).toBeNull()
    expect(resolveLink(repo, 5, undefined)).toBeNull()
    expect(resolveLink(repo, 'o.txt', outside)).toBeNull() // a cwd outside the repo never widens it
  })
})
