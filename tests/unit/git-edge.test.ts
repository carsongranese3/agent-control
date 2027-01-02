import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGit } from '../../src/main/git'

const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x', HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null' }
const git = createGit({ ready: Promise.resolve(), env: () => env })
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const repo = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'ac-gite-'))); sh(d, 'init', '-q', '-b', 'main'); return d }
const ok = async (d: string) => { const s = await git.status(d); if (s.state !== 'ok') throw new Error(s.state); return s }

describe('git edge states', () => {
  it('empty repo (no commits): branch known, no commits, untracked listed, Publish not offered without remote', async () => {
    const d = repo(); writeFileSync(join(d, 'a'), '1')
    expect(await ok(d)).toMatchObject({ branch: 'main', commits: [], upstream: null, hasRemote: false, changes: [{ path: 'a', status: 'U' }] })
  })
  it('detached HEAD: null branch, push refused', async () => {
    const d = repo(); writeFileSync(join(d, 'a'), '1'); await git.commit(d, 'c1', { all: true })
    sh(d, 'checkout', '-q', '--detach')
    const s = await ok(d)
    expect(s.branch).toBeNull()
    expect(await git.push(d)).toEqual({ ok: false, message: 'Not on a branch.' })
  })
  it('merge conflict: file listed once as ! (unstaged); Commit refuses until it is resolved', async () => {
    const d = repo(); writeFileSync(join(d, 'a'), '1\n'); await git.commit(d, 'base', { all: true })
    sh(d, 'checkout', '-q', '-b', 'other'); writeFileSync(join(d, 'a'), 'other\n'); await git.commit(d, 'o', { all: true })
    sh(d, 'checkout', '-q', 'main'); writeFileSync(join(d, 'a'), 'main\n'); await git.commit(d, 'm', { all: true })
    try { sh(d, 'merge', 'other') } catch { /* conflict expected */ }
    const s = await ok(d)
    expect(s.changes.filter((c) => c.path === 'a')).toEqual([{ path: 'a', status: '!', staged: false }])
    const r = await git.commit(d, 'merged')
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.message).toMatch(/conflict/i)
  })
  it('staged + modified file appears twice with the same path (UI keys must not use path alone)', async () => {
    const d = repo(); writeFileSync(join(d, 'a'), '1'); await git.commit(d, 'c1', { all: true })
    writeFileSync(join(d, 'a'), '2'); sh(d, 'add', 'a'); writeFileSync(join(d, 'a'), '3')
    const s = await ok(d)
    expect(s.changes.filter((c) => c.path === 'a')).toHaveLength(2)
  })
  it('filenames with spaces / unicode survive -z parsing', async () => {
    const d = repo(); writeFileSync(join(d, 'my file é.txt'), '1')
    expect((await ok(d)).changes[0].path).toBe('my file é.txt')
  })
})
