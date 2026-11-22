import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { discoverProjects, resolveRepo, validRepoName } from '../../src/main/repos'

describe('validRepoName', () => {
  it.each(['', '.', '..', '.hidden', 'a/b', '../x', '/etc', 'a\\b', 'a\0b', 'x'.repeat(256), 5, null])('rejects %j', (n) => expect(validRepoName(n)).toBe(false))
  it.each(['alpha', 'Beta', 'my repo', 'a.b'])('accepts %j', (n) => expect(validRepoName(n)).toBe(true))
})

describe('resolveRepo / discoverProjects', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ac-repos-')))
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'ac-out-')))
  mkdirSync(join(outside, '.git'))
  for (const n of ['alpha', 'Beta', 'gamma']) mkdirSync(join(root, n, '.git'), { recursive: true })
  mkdirSync(join(root, 'notes'))
  mkdirSync(join(root, '.hidden', '.git'), { recursive: true })
  mkdirSync(join(root, 'wt'))
  writeFileSync(join(root, 'wt', '.git'), 'gitdir: x') // worktree-style .git file
  symlinkSync(outside, join(root, 'escape'))

  it('lists repos sorted case-insensitively, skipping non-repos and hidden', () => {
    expect(discoverProjects(root).map((p) => p.name)).toEqual(['alpha', 'Beta', 'gamma', 'wt'])
  })
  it('resolves a valid repo and a .git file', () => {
    expect(resolveRepo(root, 'alpha')).toEqual({ ok: true, path: join(root, 'alpha') })
    expect(resolveRepo(root, 'wt').ok).toBe(true)
  })
  it('rejects traversal, absolute paths and escaping symlinks', () => {
    for (const n of ['../x', outside, '..']) expect(resolveRepo(root, n)).toEqual({ ok: false, code: 'INVALID_REPO' })
    expect(resolveRepo(root, 'escape')).toEqual({ ok: false, code: 'INVALID_REPO' })
  })
  it('REPO_GONE for missing folder or missing .git', () => {
    expect(resolveRepo(root, 'nope')).toEqual({ ok: false, code: 'REPO_GONE' })
    expect(resolveRepo(root, 'notes')).toEqual({ ok: false, code: 'REPO_GONE' })
  })
})
