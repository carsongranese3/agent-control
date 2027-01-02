// Round five A2-A4 (specs/round-five.md): Pull, Discard changes and a commit's diff, against real git repos in the temp folder.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGit } from '../../src/main/git'

const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x', HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null' }
const git = createGit({ ready: Promise.resolve(), env: () => env })
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env, encoding: 'utf8', stdio: 'pipe' })
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'ac-r5-')))
const put = (d: string, f: string, t: string) => writeFileSync(join(d, f), t)
const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8')
function repo(files: Record<string, string> = { 'a.txt': 'one\n', 'b.txt': 'b\n' }) {
  const d = tmp()
  sh(d, 'init', '-q', '-b', 'main')
  for (const [f, t] of Object.entries(files)) put(d, f, t)
  sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'c1', '--allow-empty')
  return d
}
/** Stands in for the Files tree's Trash: the file is moved aside, never deleted. */
function bin(d: string) {
  const to = tmp(), trashed: string[] = []
  const trash = async (rel: string) => { renameSync(join(d, rel), join(to, rel.replaceAll('/', '_'))); trashed.push(rel); return { ok: true as const } }
  return { to, trashed, trash }
}
const status = (d: string) => sh(d, 'status', '--porcelain', '-uall')

describe('discard', () => {
  it('a modified file goes back to its committed state; one staged and edited again goes back to its staged state (api.md §14); nothing reaches the Trash', async () => {
    const d = repo(), b = bin(d)
    put(d, 'a.txt', 'edited\n')
    expect(await git.discard(d, 'a.txt', b.trash)).toEqual({ ok: true })
    put(d, 'b.txt', 'staged\n'); sh(d, 'add', 'b.txt'); put(d, 'b.txt', 'staged and edited\n')
    expect(await git.discard(d, 'b.txt', b.trash)).toEqual({ ok: true })
    expect([read(d, 'a.txt'), read(d, 'b.txt'), status(d), b.trashed]).toEqual(['one\n', 'staged\n', 'M  b.txt\n', []])
  })
  it('a deleted file comes back, and a rename is undone under both names', async () => {
    const d = repo(), b = bin(d)
    sh(d, 'rm', '-q', 'a.txt'); sh(d, 'mv', 'b.txt', 'c.txt')
    expect(await git.discard(d, 'a.txt', b.trash)).toEqual({ ok: true })
    expect(await git.discard(d, 'c.txt', b.trash)).toEqual({ ok: true })
    expect([read(d, 'a.txt'), read(d, 'b.txt'), existsSync(join(d, 'c.txt')), status(d)]).toEqual(['one\n', 'b\n', false, ''])
  })
  it('an untracked file and a newly added one go to the Trash, not deleted; the added one is unstaged; one added and edited again keeps its staged version', async () => {
    const d = repo(), b = bin(d)
    mkdirSync(join(d, 'sub')); put(d, 'sub/new.txt', 'new\n'); put(d, 'added.txt', 'added\n'); sh(d, 'add', 'added.txt')
    put(d, 'twice.txt', 'staged\n'); sh(d, 'add', 'twice.txt'); put(d, 'twice.txt', 'staged, edited\n')
    expect(await git.discard(d, 'twice.txt', b.trash)).toEqual({ ok: true })
    expect([read(d, 'twice.txt'), status(d)]).toEqual(['staged\n', 'A  added.txt\nA  twice.txt\n?? sub/new.txt\n'])
    sh(d, 'rm', '-qf', '--cached', 'twice.txt'); rmSync(join(d, 'twice.txt'))
    expect(await git.discard(d, 'sub/new.txt', b.trash)).toEqual({ ok: true })
    expect(await git.discard(d, 'added.txt', b.trash)).toEqual({ ok: true })
    expect([status(d), b.trashed]).toEqual(['', ['sub/new.txt', 'added.txt']])
    expect([read(b.to, 'sub_new.txt'), read(b.to, 'added.txt')]).toEqual(['new\n', 'added\n'])
  })
  it('works in a repo with no commit yet, and keeps the file staged when the Trash fails', async () => {
    const d = tmp(), b = bin(d)
    sh(d, 'init', '-q', '-b', 'main'); put(d, 'a.txt', 'a\n'); put(d, 'b.txt', 'b\n'); sh(d, 'add', 'a.txt')
    expect(await git.discard(d, 'a.txt', b.trash)).toEqual({ ok: true })
    expect(await git.discard(d, 'b.txt', async () => ({ ok: false, message: 'No Trash.' }))).toEqual({ ok: false, message: 'No Trash.' })
    expect([status(d), b.trashed, read(d, 'b.txt')]).toEqual(['?? b.txt\n', ['a.txt'], 'b\n'])
  })
  it('refuses a path git status does not list, a hidden name and a folder: nothing is run', async () => {
    const d = repo({ 'a.txt': 'one\n', '.env': 'S=1\n' }), b = bin(d)
    put(d, '.env', 'S=2\n'); put(d, 'a.txt', 'edited\n')
    mkdirSync(join(d, 'inner')); sh(join(d, 'inner'), 'init', '-q'); put(join(d, 'inner'), 'f', 'f') // git lists a repo inside as the folder `inner/`
    const was = status(d)
    for (const p of ['b.txt', 'missing/none.txt', '../a.txt', '.env', 'inner/', '', 'a.txt\0', 7, null, ['a.txt']]) {
      expect(await git.discard(d, p, b.trash), String(p)).toMatchObject({ ok: false })
    }
    expect([status(d), read(d, '.env'), read(d, 'a.txt'), b.trashed]).toEqual([was, 'S=2\n', 'edited\n', []])
  })
  it('refuses a file behind a linked folder and an unresolved conflict', async () => {
    const d = repo({ 'a.txt': 'one\n' }), out = tmp(), b = bin(d)
    // a tracked folder replaced by a link out of the repo: git still lists its file as deleted
    mkdirSync(join(d, 'dir')); put(d, 'dir/x.txt', 'x\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'dir')
    renameSync(join(d, 'dir'), join(out, 'dir')); symlinkSync(join(out, 'dir'), join(d, 'dir'))
    expect(await git.discard(d, 'dir/x.txt', b.trash)).toEqual({ ok: false, message: "Can't discard a file behind a link." })
    expect(read(out, 'dir/x.txt')).toBe('x\n')
    const c = repo({ 'a.txt': 'one\n' })
    sh(c, 'checkout', '-qb', 'other'); put(c, 'a.txt', 'theirs\n'); sh(c, 'commit', '-qam', 'theirs')
    sh(c, 'checkout', '-q', 'main'); put(c, 'a.txt', 'ours\n'); sh(c, 'commit', '-qam', 'ours')
    try { sh(c, 'merge', 'other') } catch { /* conflicts */ }
    const mid = read(c, 'a.txt')
    expect(await git.discard(c, 'a.txt', b.trash)).toEqual({ ok: false, message: 'Resolve the merge conflict first.' })
    expect(read(c, 'a.txt')).toBe(mid)
  })
})

describe('discard never deletes a file that has no committed version (security review, round five H1)', () => {
  it('a tracked file replaced by a folder is refused, and the folder keeps its files', async () => {
    const d = repo()
    execFileSync('rm', [join(d, 'a.txt')]); mkdirSync(join(d, 'a.txt')); put(d, 'a.txt/keep', 'mine')
    const { trash, trashed } = bin(d)
    expect((await git.discard(d, 'a.txt', trash)).ok).toBe(false)
    expect(read(d, 'a.txt/keep')).toBe('mine')
    expect(trashed).toEqual([])
  })
  it('a file standing where a deleted file\'s folder was is refused', async () => {
    const d = repo({ 'a.txt': 'one\n' })
    mkdirSync(join(d, 'dir')); put(d, 'dir/x.txt', 'x\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'c2')
    execFileSync('rm', ['-r', join(d, 'dir')]); put(d, 'dir', 'now a file')
    const { trash } = bin(d)
    expect((await git.discard(d, 'dir/x.txt', trash)).ok).toBe(false)
    expect(read(d, 'dir')).toBe('now a file')
  })
  it('a file added with add -N goes to the Trash, not deleted', async () => {
    const d = repo()
    put(d, 'new.txt', 'only copy'); sh(d, 'add', '-N', 'new.txt')
    const { trash, trashed, to } = bin(d)
    expect(await git.discard(d, 'new.txt', trash)).toEqual({ ok: true })
    expect(trashed).toEqual(['new.txt'])
    expect(read(to, 'new.txt')).toBe('only copy')
    expect(status(d)).toBe('')
  })
  it('a file git no longer tracks (rm --cached) goes to the Trash before HEAD\'s version comes back', async () => {
    const d = repo()
    put(d, 'a.txt', 'my edits'); sh(d, 'rm', '--cached', '-q', 'a.txt')
    const { trash, trashed, to } = bin(d)
    expect(await git.discard(d, 'a.txt', trash)).toEqual({ ok: true })
    expect(trashed).toEqual(['a.txt'])
    expect(read(to, 'a.txt')).toBe('my edits')
    expect(read(d, 'a.txt')).toBe('one\n')
    expect(status(d)).toBe('')
  })
  it('a file standing where a committed folder was goes to the Trash, not deleted', async () => {
    const d = repo()
    mkdirSync(join(d, 'dir')); put(d, 'dir/x.txt', 'x\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'c2')
    execFileSync('rm', ['-r', join(d, 'dir')]); put(d, 'dir', 'now a file')
    const { trash, trashed, to } = bin(d)
    expect(await git.discard(d, 'dir', trash)).toEqual({ ok: true })
    expect(trashed).toEqual(['dir'])
    expect(read(to, 'dir')).toBe('now a file')
    expect(await git.discard(d, 'dir/x.txt', trash)).toEqual({ ok: true }) // then its files come back one by one
    expect(read(d, 'dir/x.txt')).toBe('x\n')
  })
  it('a rename that only changes the case is undone', async () => {
    const d = repo()
    sh(d, 'mv', 'a.txt', 'A.txt')
    const { trash } = bin(d)
    expect(await git.discard(d, 'A.txt', trash)).toEqual({ ok: true })
    expect(status(d)).toBe('')
    expect(read(d, 'a.txt')).toBe('one\n')
  })
  it('a rename whose old name was taken by a new file is refused: that file is not overwritten', async () => {
    const d = repo()
    sh(d, 'mv', 'a.txt', 'moved.txt'); put(d, 'a.txt', 'a new file here')
    const { trash, trashed } = bin(d)
    expect((await git.discard(d, 'moved.txt', trash)).ok).toBe(false)
    expect(read(d, 'a.txt')).toBe('a new file here')
    expect(existsSync(join(d, 'moved.txt'))).toBe(true)
    expect(trashed).toEqual([])
  })
})

describe('show', () => {
  it('a commit that changed two files gives both under their headers, hidden files left out; the first commit too', async () => {
    const d = repo()
    put(d, 'a.txt', 'two\n'); put(d, 'b.txt', 'bee\n'); put(d, '.env', 'S=1\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'c2')
    const [c2, c1] = sh(d, 'log', '--format=%H').trim().split('\n')
    const r = await git.show(d, c2.slice(0, 7))
    if (r.state !== 'ok') throw new Error(r.state)
    expect(r.lines.filter((l) => l.kind === '@' && !l.text.startsWith('@@')).map((l) => l.text)).toEqual(['a.txt', 'b.txt'])
    expect(r.lines.filter((l) => l.kind === '+' || l.kind === '-').map((l) => l.kind + l.text)).toEqual(['-one', '+two', '-b', '+bee'])
    expect(JSON.stringify(r)).not.toContain('S=1')
    expect(await git.show(d, c2.toUpperCase())).toEqual(r)
    const first = await git.show(d, c1)
    expect(first.state === 'ok' && first.lines.filter((l) => l.kind === '+').map((l) => l.text)).toEqual(['one', 'b'])
  })
  it('a hash that is not hex, too short, too long or not a listed commit is invalid', async () => {
    const d = repo()
    const blob = sh(d, 'rev-parse', 'HEAD:a.txt').trim(), head = sh(d, 'rev-parse', 'HEAD').trim()
    sh(d, 'checkout', '-qb', 'side'); put(d, 'a.txt', 'side\n'); sh(d, 'commit', '-qam', 'side')
    const side = sh(d, 'rev-parse', 'HEAD').trim()
    sh(d, 'checkout', '-q', 'main') // `side` exists but the Graph doesn't list it
    for (const h of [head.slice(0, 6), head + '0', 'HEAD', 'main', '--all', `${head.slice(0, 7)} --`, 'zzzzzzz', blob, side, '', 7, null, [head]]) {
      expect(await git.show(d, h), String(h)).toEqual({ state: 'invalid' })
    }
    expect((await git.show(d, head)).state).toBe('ok')
  })
})

describe('pull', () => {
  /** `mine` behind its origin by two commits. */
  function pair() {
    const origin = repo(), mine = tmp()
    sh(mine, 'clone', '-q', origin, '.')
    put(origin, 'a.txt', 'two\n'); sh(origin, 'commit', '-qam', 'c2'); put(origin, 'a.txt', 'three\n'); sh(origin, 'commit', '-qam', 'c3')
    return { origin, mine }
  }
  it('fast-forwards: behind 2 becomes 0 and the new commits are listed', async () => {
    const { mine } = pair()
    sh(mine, 'fetch', '-q')
    expect(await git.status(mine)).toMatchObject({ behind: 2 })
    expect(await git.pull(mine)).toEqual({ ok: true })
    const s = await git.status(mine)
    expect(s).toMatchObject({ behind: 0 })
    expect(s.state === 'ok' && s.commits.map((c) => c.subject)).toEqual(['c3', 'c2', 'c1'])
  })
  it('diverged: an error (git’s last line), no merge commit and no rebase, even when the repo is set to rebase', async () => {
    const { mine } = pair()
    put(mine, 'b.txt', 'mine\n'); sh(mine, 'commit', '-qam', 'mine'); sh(mine, 'config', 'pull.rebase', 'true')
    const head = sh(mine, 'rev-parse', 'HEAD')
    const r = await git.pull(mine)
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/fast-forward/i) })
    expect(r.ok === false && r.message).not.toContain('\n')
    expect([sh(mine, 'rev-parse', 'HEAD'), status(mine)]).toEqual([head, ''])
  })
  it('no upstream: an error, nothing changes', async () => {
    const d = repo(), head = sh(d, 'rev-parse', 'HEAD')
    expect(await git.pull(d)).toMatchObject({ ok: false, message: expect.any(String) })
    expect(sh(d, 'rev-parse', 'HEAD')).toBe(head)
  })
})
