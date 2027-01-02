// Source control like VS Code's (specs/source-control-vscode.md, api.md §14): the new git calls, against real git.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGit } from '../../src/main/git'

const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x', HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = createGit({ ready: Promise.resolve(), env: () => env })
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env, encoding: 'utf8' })
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'ac-gitv-')))
const put = (d: string, f: string, text: string) => { mkdirSync(join(d, f, '..'), { recursive: true }); writeFileSync(join(d, f), text) }
/** A repo with one commit holding a.txt and b.txt. */
const repo = () => { const d = tmp(); sh(d, 'init', '-q', '-b', 'main'); put(d, 'a.txt', 'one\n'); put(d, 'b.txt', 'b\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'c1'); return d }
const ok = async (d: string) => { const s = await git.status(d); if (s.state !== 'ok') throw new Error(s.state); return s }
const rows = async (d: string) => (await ok(d)).changes.map((c) => `${c.staged ? 'S' : 'W'} ${c.status} ${c.path}`).sort()
const STALE = { ok: false, message: 'Those changes are no longer listed. Refresh and try again.' }

describe('stage and unstage', () => {
  it('stage only listed unstaged rows; unstage only listed staged rows; the files on disk stay', async () => {
    const d = repo()
    put(d, 'a.txt', 'two\n'); put(d, 'new.txt', 'n\n'); put(d, '.env', 'S=1\n')
    expect(await git.stage(d, ['a.txt', 'new.txt'])).toEqual({ ok: true })
    expect(await rows(d)).toEqual(['S A new.txt', 'S M a.txt'])
    expect(sh(d, 'status', '--porcelain')).toContain('?? .env') // the hidden file is not staged
    for (const bad of [['.env'], ['b.txt'], ['a.txt'], ['../x'], [], 'a.txt', [7], null, ['b.txt', , ], Object.assign(['new.txt'], { length: 2 })]) expect(await git.stage(d, bad), JSON.stringify(bad)).toEqual(STALE)
    expect(await git.unstage(d, ['b.txt'])).toEqual(STALE)
    expect(await git.unstage(d, ['a.txt', 'new.txt'])).toEqual({ ok: true })
    expect(await rows(d)).toEqual(['W M a.txt', 'W U new.txt'])
    expect(readFileSync(join(d, 'a.txt'), 'utf8')).toBe('two\n')
  })
  it('unstaging a rename brings the old name back into the index; in a repo with no commit it only leaves the index', async () => {
    const d = repo()
    sh(d, 'mv', 'a.txt', 'moved.txt')
    expect(await rows(d)).toEqual(['S R moved.txt'])
    expect(await git.unstage(d, ['moved.txt'])).toEqual({ ok: true })
    expect(await rows(d)).toEqual(['W D a.txt', 'W U moved.txt'])
    const e = tmp(); sh(e, 'init', '-q', '-b', 'main'); put(e, 'x.txt', 'x\n'); sh(e, 'add', 'x.txt')
    expect(await git.unstage(e, ['x.txt'])).toEqual({ ok: true })
    expect(await rows(e)).toEqual(['W U x.txt'])
    expect(existsSync(join(e, 'x.txt'))).toBe(true)
  })
  it('a conflict is one ! row, and staging it resolves it', async () => {
    const d = repo()
    sh(d, 'checkout', '-qb', 'other'); put(d, 'a.txt', 'other\n'); sh(d, 'commit', '-qam', 'o')
    sh(d, 'checkout', '-q', 'main'); put(d, 'a.txt', 'main\n'); sh(d, 'commit', '-qam', 'm')
    try { sh(d, 'merge', 'other') } catch { /* the conflict */ }
    expect(await rows(d)).toEqual(['W ! a.txt'])
    put(d, 'a.txt', 'both\n')
    expect(await git.stage(d, ['a.txt'])).toEqual({ ok: true })
    expect(await rows(d)).toEqual(['S M a.txt'])
  })
})

describe('a file replaced by a folder with a hidden file in it', () => {
  it('Stage and Commit-all stage the deletion and the listed rows, never the hidden file; the one-file diff of a commit never shows it', async () => {
    const swap = (x: string) => { rmSync(join(x, 'a.txt')); put(x, 'a.txt/credentials.json', 'SECRET\n'); put(x, 'a.txt/plain.txt', 'p\n') }
    const make = () => { const x = repo(); swap(x); return x }
    const d = make()
    expect(await rows(d)).toEqual(['W D a.txt', 'W U a.txt/plain.txt'])
    expect(await git.stage(d, ['a.txt'])).toEqual({ ok: true })
    expect(sh(d, 'diff', '--cached', '--name-only').trim().split('\n')).toEqual(['a.txt'])
    expect(await git.stage(d, ['a.txt/plain.txt'])).toEqual({ ok: true })
    const e = make()
    expect(await git.stage(e, ['a.txt', 'a.txt/plain.txt'])).toEqual({ ok: true }) // both rows at once
    expect(sh(e, 'diff', '--cached', '--name-only').trim().split('\n')).toEqual(['a.txt', 'a.txt/plain.txt'])
    const f = make()
    expect(await git.commit(f, 'swap', { all: true })).toEqual({ ok: true })
    expect(sh(f, 'show', '--name-only', '--format=').trim().split('\n')).toEqual(['a.txt', 'a.txt/plain.txt'])
    // a commit made in a terminal that holds the hidden file: asking for the folder's name shows the old file only
    sh(d, 'add', '-Af'); sh(d, 'commit', '-qm', 'all of it')
    const head = sh(d, 'rev-parse', 'HEAD').trim()
    for (const only of ['a.txt', 'a.txt/']) {
      const r = await git.show(d, head, only)
      expect(JSON.stringify(r), only).not.toContain('SECRET')
      expect(JSON.stringify(r), only).not.toContain('plain.txt')
    }
    const one = await git.show(d, head, 'a.txt')
    expect(one.state === 'ok' && one.lines.filter((l) => l.kind === '-').map((l) => l.text)).toEqual(['one'])
  })
  it('a folder replaced by a file: Stage All and Commit-all still work; a folder that is not a repo is never pushed, pulled or fetched from', async () => {
    const make = () => { const x = repo(); put(x, 'dir/in.txt', 'i\n'); sh(x, 'add', '-A'); sh(x, 'commit', '-qm', 'dir'); rmSync(join(x, 'dir'), { recursive: true }); put(x, 'dir', 'now a file\n'); return x }
    const d = make()
    expect(await rows(d)).toEqual(['W D dir/in.txt', 'W U dir'])
    expect(await git.stage(d, ['dir/in.txt', 'dir'])).toEqual({ ok: true })
    expect(sh(d, 'status', '--porcelain').trim().split('\n').sort()).toEqual(['A  dir', 'D  dir/in.txt'])
    const e = make()
    expect(await git.commit(e, 'swap', { all: true })).toEqual({ ok: true })
    expect(await rows(e)).toEqual([])
    mkdirSync(join(e, 'inner'))
    for (const f of [git.push, git.pull, git.sync, git.fetch]) expect(await f(join(e, 'inner'))).toEqual({ ok: false, message: 'Not a git repository.' })
  })
  it('a hidden file renamed to a plain name is refused by Commit; a folder inside another repo is not committed to', async () => {
    const d = repo(); put(d, 'keys/credentials.json', 'SECRET\n'); sh(d, 'add', '-f', 'keys'); sh(d, 'commit', '-qm', 'k')
    sh(d, 'mv', 'keys/credentials.json', 'plain.txt')
    expect(await git.commit(d, 'moved')).toEqual({ ok: false, message: 'A hidden file (like .env) is staged. Unstage it in a terminal first.' })
    mkdirSync(join(d, 'inner'))
    expect(await git.commit(join(d, 'inner'), '', { amend: true })).toEqual({ ok: false, message: 'Not a git repository.' })
    expect(await git.log(join(d, 'inner'), 0)).toEqual([])
    expect(sh(d, 'log', '-1', '--format=%s').trim()).toBe('k')
  })
})

describe('discard and merge, as the two groups imply', () => {
  it('Discard on a file staged and changed again drops only the unstaged edit; a staged new file too', async () => {
    const d = repo(), never = async () => { throw new Error('nothing goes to the Trash') }
    put(d, 'a.txt', 'staged\n'); sh(d, 'add', 'a.txt'); put(d, 'a.txt', 'loose\n')
    put(d, 'new.txt', 'staged new\n'); sh(d, 'add', 'new.txt'); put(d, 'new.txt', 'loose new\n')
    expect(await git.discard(d, 'a.txt', never)).toEqual({ ok: true })
    expect(await git.discard(d, 'new.txt', never)).toEqual({ ok: true })
    expect([readFileSync(join(d, 'a.txt'), 'utf8'), readFileSync(join(d, 'new.txt'), 'utf8')]).toEqual(['staged\n', 'staged new\n'])
    expect(await rows(d)).toEqual(['S A new.txt', 'S M a.txt'])
  })
  it('a merge resolved to our side has nothing staged, is marked merging, and Commit concludes it; the message body is listed', async () => {
    const d = repo()
    sh(d, 'checkout', '-qb', 'other'); put(d, 'a.txt', 'other\n'); sh(d, 'commit', '-qam', 'o')
    sh(d, 'checkout', '-q', 'main'); put(d, 'a.txt', 'main\n'); sh(d, 'commit', '-qam', 'm')
    try { sh(d, 'merge', 'other') } catch { /* the conflict */ }
    put(d, 'a.txt', 'main\n')
    expect(await git.stage(d, ['a.txt'])).toEqual({ ok: true })
    expect(await ok(d)).toMatchObject({ merging: true, changes: [] })
    expect(await git.commit(d, 'Merge other\n\nkept ours')).toEqual({ ok: true })
    const s = await ok(d)
    expect(s.merging).toBe(false)
    expect(s.commits[0]).toMatchObject({ subject: 'Merge other', body: 'kept ours' })
    expect(s.commits[0].parents).toHaveLength(2)
    expect(s.commits[1].body).toBeUndefined()
    expect(await git.stage(d, Array.from({ length: 5001 }, (_, i) => `f${i}`))).toMatchObject({ ok: false, message: expect.stringContaining('more than 5,000 files') })
  })
})

describe('discard: the staged version and the only copies stay', () => {
  const trashed = () => { const got: string[] = []; return { got, trash: async (rel: string) => { got.push(rel); return { ok: true as const } } } }
  it('a staged rename edited again, and a staged edit deleted on disk, come back from the index', async () => {
    const d = repo(), t = trashed()
    sh(d, 'mv', 'a.txt', 'moved.txt'); put(d, 'moved.txt', 'one\nmore\n')
    put(d, 'b.txt', 'staged\n'); sh(d, 'add', 'b.txt'); rmSync(join(d, 'b.txt'))
    expect(await git.discard(d, 'moved.txt', t.trash)).toEqual({ ok: true })
    expect(await git.discard(d, 'b.txt', t.trash)).toEqual({ ok: true })
    expect([readFileSync(join(d, 'moved.txt'), 'utf8'), readFileSync(join(d, 'b.txt'), 'utf8'), t.got]).toEqual(['one\n', 'staged\n', []])
    expect(await rows(d)).toEqual(['S M b.txt', 'S R moved.txt'])
  })
  it('a file staged as emptied, then written again: the staged (empty) version stays staged', async () => {
    const d = repo(), t = trashed()
    put(d, 'a.txt', ''); sh(d, 'add', 'a.txt'); put(d, 'a.txt', 'loose\n')
    expect(await git.discard(d, 'a.txt', t.trash)).toEqual({ ok: true })
    expect(readFileSync(join(d, 'a.txt'), 'utf8')).toBe('')
    expect(await rows(d)).toEqual(['S M a.txt'])
  })
})

describe('commit', () => {
  it('commits what is staged, refuses with nothing staged unless `all`, and amends', async () => {
    const d = repo()
    put(d, 'a.txt', 'two\n'); put(d, 'b.txt', 'bee\n')
    expect(await git.commit(d, 'x')).toEqual({ ok: false, message: 'There are no staged changes to commit.' })
    expect(await git.stage(d, ['a.txt'])).toEqual({ ok: true })
    expect(await git.commit(d, 'only a')).toEqual({ ok: true })
    expect(await rows(d)).toEqual(['W M b.txt'])
    expect(await git.commit(d, 'the rest', { all: true })).toEqual({ ok: true })
    expect(await git.commit(d, 'again', { all: true })).toEqual({ ok: false, message: 'Nothing to commit.' })
    const before = sh(d, 'rev-list', '--count', 'HEAD').trim()
    expect(await git.commit(d, '', { amend: true })).toEqual({ ok: true }) // keeps the message
    expect(sh(d, 'log', '-1', '--format=%s').trim()).toBe('the rest')
    put(d, 'a.txt', 'three\n')
    expect(await git.commit(d, 'reworded', { amend: true, all: true })).toEqual({ ok: true })
    expect(sh(d, 'log', '-1', '--format=%s').trim()).toBe('reworded')
    expect(sh(d, 'rev-list', '--count', 'HEAD').trim()).toBe(before)
    expect(await rows(d)).toEqual([])
    expect(await git.commit(d, '')).toEqual({ ok: false, message: 'Enter a commit message.' })
  })
})

describe('ignore', () => {
  it('appends the listed paths to .gitignore, each line naming that one path, after a line break when the file has none', async () => {
    const d = repo()
    put(d, '.gitignore', 'dist')
    put(d, 'out/[x]*.log', 'l\n'); put(d, '#note', 'n\n'); put(d, 'other.txt', 'o\n')
    expect(await git.ignore(d, ['out/[x]*.log', '#note'])).toEqual({ ok: true })
    expect(readFileSync(join(d, '.gitignore'), 'utf8')).toBe('dist\n/out/\\[x]\\*.log\n/#note\n')
    expect(await rows(d)).toEqual(['W U .gitignore', 'W U other.txt']) // the two ignored files are no longer listed
    expect(await git.ignore(d, ['b.txt'])).toEqual(STALE) // not a listed change
  })
  it('creates .gitignore when there is none, and never writes through a link', async () => {
    const d = repo(); put(d, 'junk.txt', 'j\n')
    expect(await git.ignore(d, ['junk.txt'])).toEqual({ ok: true })
    expect(readFileSync(join(d, '.gitignore'), 'utf8')).toBe('/junk.txt\n')
    put(d, 'sub/junk.txt', 'deeper\n')
    expect(await rows(d)).toEqual(['W U .gitignore', 'W U sub/junk.txt']) // only the named file is ignored, not a same-named one deeper down
    const e = repo(), outside = join(tmp(), 'target'); writeFileSync(outside, 'keep\n')
    symlinkSync(outside, join(e, '.gitignore')); put(e, 'junk.txt', 'j\n')
    expect(await git.ignore(e, ['junk.txt'])).toMatchObject({ ok: false })
    expect(readFileSync(outside, 'utf8')).toBe('keep\n')
  })
})

describe('the Graph', () => {
  it('status carries parents, head, upstreamHead and mergeBase, and lists commits not pulled yet; log pages on', async () => {
    const bare = tmp(); sh(bare, 'init', '-q', '--bare', '-b', 'main')
    const d = repo(); sh(d, 'remote', 'add', 'origin', bare); sh(d, 'push', '-qu', 'origin', 'main')
    const other = tmp(); sh(other, 'clone', '-q', bare, '.'); put(other, 'a.txt', 'theirs\n'); sh(other, 'commit', '-qam', 'theirs'); sh(other, 'push', '-q')
    put(d, 'b.txt', 'mine\n'); sh(d, 'commit', '-qam', 'mine'); sh(d, 'fetch', '-q')
    const s = await ok(d)
    const [mine, c1] = sh(d, 'log', '--format=%H').trim().split('\n'), theirs = sh(d, 'rev-parse', 'origin/main').trim()
    expect(s).toMatchObject({ head: mine, upstreamHead: theirs, mergeBase: c1, ahead: 1, behind: 1 })
    expect(s.commits.map((c) => c.subject).sort()).toEqual(['c1', 'mine', 'theirs'])
    expect(s.commits.find((c) => c.hash === mine)!.parents).toEqual([c1])
    expect(s.commits.at(-1)).toMatchObject({ hash: c1, parents: [] })
    expect((await git.show(d, theirs)).state).toBe('ok') // reachable from the upstream
    for (let i = 0; i < 55; i++) sh(d, 'commit', '-q', '--allow-empty', '-m', `e${i}`)
    expect((await ok(d)).commits).toHaveLength(50)
    expect(await git.log(d, 50)).toHaveLength(8)
    for (const bad of [-1, 1.5, '0', null, 2_000_000]) expect(await git.log(d, bad)).toEqual([])
  })
  it('commitFiles lists what a commit changed, a rename under its new name, hidden files left out', async () => {
    const d = repo()
    sh(d, 'mv', 'a.txt', 'moved.txt'); put(d, 'b.txt', 'b\nmore\n'); put(d, 'new.txt', 'n\n'); put(d, '.env', 'S=1\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'c2')
    const [c2, c1] = sh(d, 'log', '--format=%H').trim().split('\n')
    expect(await git.commitFiles(d, c2)).toEqual({ state: 'ok', files: [{ path: 'b.txt', status: 'M' }, { path: 'moved.txt', status: 'R' }, { path: 'new.txt', status: 'A' }], added: 2, removed: 0 })
    expect(await git.commitFiles(d, c1)).toMatchObject({ state: 'ok', files: [{ path: 'a.txt', status: 'A' }, { path: 'b.txt', status: 'A' }], added: 2 })
    expect(await git.commitFiles(d, 'zzzzzzz')).toEqual({ state: 'invalid' })
    const one = await git.show(d, c2, 'new.txt')
    expect(one.state === 'ok' && one.lines.filter((l) => l.kind === '+').map((l) => l.text)).toEqual(['n'])
    for (const bad of ['.env', '', 7, 'a\0b']) expect(await git.show(d, c2, bad)).toEqual({ state: 'invalid' })
  })
  it('diffAll: only what is staged, or only what is not', async () => {
    const d = repo()
    put(d, 'a.txt', 'staged\n'); sh(d, 'add', 'a.txt'); put(d, 'b.txt', 'loose\n'); put(d, 'new.txt', 'fresh\n')
    const added = async (staged?: unknown) => { const r = await git.diffAll(d, staged); return r.state === 'ok' ? r.lines.filter((l) => l.kind === '+').map((l) => l.text) : r.state }
    expect(await added(true)).toEqual(['staged'])
    expect(await added(false)).toEqual(['loose', 'fresh'])
    expect(await added()).toEqual(['staged', 'loose', 'fresh'])
    expect(await added('yes')).toBe('invalid')
  })
})

describe('sync and fetch', () => {
  it('fetch changes nothing in the working tree; sync pulls then pushes; a diverged sync pushes nothing', async () => {
    const bare = tmp(); sh(bare, 'init', '-q', '--bare', '-b', 'main')
    const d = repo(); sh(d, 'remote', 'add', 'origin', bare); sh(d, 'push', '-qu', 'origin', 'main')
    const other = tmp(); sh(other, 'clone', '-q', bare, '.'); put(other, 'a.txt', 'theirs\n'); sh(other, 'commit', '-qam', 'theirs'); sh(other, 'push', '-q')
    expect(await git.fetch(d)).toEqual({ ok: true })
    expect(await ok(d)).toMatchObject({ behind: 1 })
    expect(readFileSync(join(d, 'a.txt'), 'utf8')).toBe('one\n')
    expect(await git.sync(d)).toEqual({ ok: true })
    expect(readFileSync(join(d, 'a.txt'), 'utf8')).toBe('theirs\n')
    put(d, 'b.txt', 'mine\n'); sh(d, 'commit', '-qam', 'mine')
    expect(await git.sync(d)).toEqual({ ok: true })
    expect(sh(bare, 'log', '-1', '--format=%s', 'main').trim()).toBe('mine')
    put(other, 'a.txt', 'theirs 2\n'); sh(other, 'commit', '-qam', 'theirs 2'); sh(other, 'push', '-qf') // the remote moves on without `mine`
    put(d, 'b.txt', 'mine 2\n'); sh(d, 'commit', '-qam', 'mine 2')
    expect(await git.sync(d)).toMatchObject({ ok: false })
    expect(sh(bare, 'log', '-1', '--format=%s', 'main').trim()).toBe('theirs 2')
  })
})
