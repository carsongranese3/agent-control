import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGit, parseStatus } from '../../src/main/git'

const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x', HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null' }
const git = createGit({ ready: Promise.resolve(), env: () => env })
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env, encoding: 'utf8' })
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'ac-git-')))
const repo = () => { const d = tmp(); sh(d, 'init', '-q', '-b', 'main'); return d }
const ok = async (d: string) => { const s = await git.status(d); if (s.state !== 'ok') throw new Error(s.state); return s }

describe('parseStatus', () => {
  it('parses branch, ahead/behind, renames and drops hidden paths', () => {
    const r = parseStatus('## main...origin/main [ahead 2, behind 1]\0R  new.txt\0old.txt\0?? .env\0 M a/b.ts\0')
    expect(r).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1 })
    expect(r.changes).toEqual([{ path: 'new.txt', status: 'R', staged: true }, { path: 'a/b.ts', status: 'M', staged: false }])
  })
  it('detached head has null branch', () => expect(parseStatus('## HEAD (no branch)\0').branch).toBeNull())
})

describe('git', () => {
  it('empty .git dir is not-git', async () => {
    const d = tmp(); mkdirSync(join(d, '.git'))
    expect((await git.status(d)).state).toBe('not-git')
  })
  it('status letters, hidden dropped, commit with `all` stages all, commits list', async () => {
    const d = repo()
    writeFileSync(join(d, 'keep.txt'), '1'); writeFileSync(join(d, 'gone.txt'), '1'); writeFileSync(join(d, 'mod.txt'), '1')
    expect((await ok(d))).toMatchObject({ commits: [], branch: 'main', hasRemote: false })
    expect(await git.commit(d, '   ')).toEqual({ ok: false, message: 'Enter a commit message.' })
    expect(await git.commit(d, 'first', { all: true })).toEqual({ ok: true })
    expect(await git.commit(d, 'again', { all: true })).toEqual({ ok: false, message: 'Nothing to commit.' })
    writeFileSync(join(d, 'mod.txt'), '2'); unlinkSync(join(d, 'gone.txt'))
    writeFileSync(join(d, 'new.txt'), 'n'); writeFileSync(join(d, '.env'), 's')
    writeFileSync(join(d, 'added.txt'), 'a'); sh(d, 'add', 'added.txt')
    const s = await ok(d)
    expect(s.changes).toEqual(expect.arrayContaining([
      { path: 'mod.txt', status: 'M', staged: false }, { path: 'gone.txt', status: 'D', staged: false },
      { path: 'new.txt', status: 'U', staged: false }, { path: 'added.txt', status: 'A', staged: true }]))
    expect(s.changes.some((c) => c.path === '.env')).toBe(false)
    expect(s.commits).toHaveLength(1)
    expect(s.commits[0]).toMatchObject({ subject: 'first', author: 'T', refs: ['HEAD -> main'] })
    expect(Date.parse(s.commits[0].date)).toBeGreaterThan(0)
    expect(await git.commit(d, 'second')).toEqual({ ok: true }) // staged exists -> commits only added.txt
    expect((await ok(d)).changes.map((c) => c.path).sort()).toEqual(['gone.txt', 'mod.txt', 'new.txt'])
  })
  it('push: no remote, publish -u, then plain push', async () => {
    const d = repo(); const bare = tmp(); sh(bare, 'init', '-q', '--bare')
    writeFileSync(join(d, 'a'), '1'); await git.commit(d, 'c1', { all: true })
    expect(await git.push(d)).toEqual({ ok: false, message: 'No remote to push to.' })
    sh(d, 'remote', 'add', 'origin', bare)
    const s0 = await ok(d); expect(s0).toMatchObject({ hasRemote: true, upstream: null })
    expect(await git.push(d)).toEqual({ ok: true })
    expect(await ok(d)).toMatchObject({ upstream: 'origin/main', ahead: 0 })
    writeFileSync(join(d, 'a'), '2'); await git.commit(d, 'c2', { all: true })
    expect(await ok(d)).toMatchObject({ ahead: 1 })
    expect(await git.push(d)).toEqual({ ok: true })
    expect(sh(bare, 'log', '--format=%s', 'main').trim().split('\n')).toEqual(['c2', 'c1'])
  })
})
