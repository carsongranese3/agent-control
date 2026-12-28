// Chats' own copies (specs/top-ten.md 9) against real git repos in the temp folder. The point: nothing is ever lost.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Chat } from '../../src/shared/types'
import { createCopies, loadCopies, parseDirty, slug } from '../../src/main/copies'
import { createGit } from '../../src/main/git'

const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x', HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = createGit({ ready: Promise.resolve(), env: () => env })
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env, encoding: 'utf8', stdio: 'pipe' })
const put = (dir: string, f: string, t: string) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t) }

function setup(files: Record<string, string> = { 'a.txt': 'one\n', 'b.txt': 'b\n' }) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'ac-copies-')))
  const repo = join(tmp, 'alpha')
  mkdirSync(repo)
  sh(repo, 'init', '-q', '-b', 'main')
  for (const [f, t] of Object.entries(files)) put(repo, f, t)
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-qm', 'c1', '--allow-empty')
  const s = { tmp, repo, file: join(tmp, 'worktrees.json'), chats: [] as Chat[], kept: false }
  const fresh = () => createCopies({ file: s.file, git, repo: (r, n) => (r === 'default' && n === 'alpha' && existsSync(repo) ? repo : null), chats: () => s.chats, kept: () => s.kept, onChange() {} })
  return { ...s, state: s, fresh, copies: fresh() }
}
type S = ReturnType<typeof setup>
/** A copy whose chat has started and ended. */
async function copy(s: S, title = 'My chat') {
  const c = await s.copies.create('default', 'alpha', title)
  if (typeof c === 'string') throw new Error(c)
  s.copies.release(c.record.id)
  return { ...c, id: c.record.id, branch: c.record.branch }
}
const one = async (s: S) => (await s.copies.list('default', 'alpha'))[0]
/** Everything a user could notice in the repo: HEAD, branch, status, index and every file. */
const snapshot = (repo: string) => {
  const files: Record<string, string> = {}
  const walk = (d: string) => { for (const e of readdirSync(join(repo, d), { withFileTypes: true })) { const p = join(d, e.name); if (p === '.git' || p === '.claude/worktrees') continue; if (e.isDirectory()) walk(p); else files[p] = readFileSync(join(repo, p), 'base64') } }
  walk('')
  return { files, head: sh(repo, 'rev-parse', 'HEAD'), branch: sh(repo, 'symbolic-ref', 'HEAD'), status: sh(repo, 'status', '--porcelain', '--ignored'), index: sh(repo, 'ls-files', '-s'), merging: existsSync(join(repo, '.git/MERGE_HEAD')), stash: sh(repo, 'stash', 'list') }
}
const chat = (id: string, o: Partial<Chat> = {}) => ({ id: 'c', status: 'needs_you', needsReason: 'finished', title: 'T', copy: { id, branch: 'b', dir: 'd' }, ...o }) as Chat
const branches = (repo: string) => sh(repo, 'branch', '--format=%(refname:short)').trim().split('\n')
afterEach(() => { vi.restoreAllMocks() })

describe('create', () => {
  it('starts from the last commit, on its own branch, out of the repo’s git status; the exclude line once', async () => {
    const s = setup()
    writeFileSync(join(s.repo, '.git/info/exclude'), '# mine\nfoo') // no newline at the end
    put(s.repo, 'a.txt', 'uncommitted\n')
    const a = await copy(s, 'Fix: the LOGIN page!'), b = await copy(s, 'Fix: the LOGIN page!')
    expect(a.branch).toMatch(/^chat\/fix-the-login-page-[0-9a-f]{8}$/)
    expect(a.dir).toBe(join(s.repo, '.claude/worktrees', a.record.name))
    expect(readFileSync(join(a.dir, 'a.txt'), 'utf8')).toBe('one\n')
    put(a.dir, 'a.txt', 'from a\n')
    expect(readFileSync(join(b.dir, 'a.txt'), 'utf8')).toBe('one\n')
    expect(readFileSync(join(s.repo, 'a.txt'), 'utf8')).toBe('uncommitted\n')
    expect(readFileSync(join(s.repo, '.git/info/exclude'), 'utf8')).toBe('# mine\nfoo\n/.claude/worktrees/\n')
    expect(sh(s.repo, 'status', '--porcelain', '-uall')).toBe(' M a.txt\n')
    expect(statSync(s.file).mode & 0o777).toBe(0o600)
    expect(loadCopies(s.file)).toEqual([a.record, b.record])
  })
  it('refuses a repo without a commit, a folder that is no repo, and a symlinked .claude; nothing is recorded', async () => {
    const s = setup()
    const other = join(s.tmp, 'elsewhere'); mkdirSync(other)
    symlinkSync(other, join(s.repo, '.claude'))
    expect(await s.copies.create('default', 'alpha', 'x')).toContain('not a plain folder')
    rmSync(join(s.repo, '.claude'))
    rmSync(join(s.repo, '.git'), { recursive: true }); sh(s.repo, 'init', '-q')
    expect(await s.copies.create('default', 'alpha', 'x')).toContain('at least one commit')
    rmSync(join(s.repo, '.git'), { recursive: true })
    expect(await s.copies.create('default', 'alpha', 'x')).toContain('needs a git repo')
    expect(await s.copies.create('claude', 'Claude', 'x')).toBe('That repo is gone')
    expect(readdirSync(other)).toEqual([])
    expect(loadCopies(s.file)).toEqual([])
  })
  it('makes nothing when the record can’t be written, and forgets it when git fails', async () => {
    const s = setup()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    chmodSync(s.tmp, 0o500)
    expect(await s.copies.create('default', 'alpha', 'x')).toContain("Couldn't make a copy")
    chmodSync(s.tmp, 0o700)
    sh(s.repo, 'branch', 'chat') // chat/… can't exist beside it
    expect(await s.copies.create('default', 'alpha', 'x')).toContain("Couldn't make a copy")
    expect(loadCopies(s.file)).toEqual([])
    expect(branches(s.repo)).toEqual(['chat', 'main'])
  })
})

describe('removal by itself', () => {
  it('removes an untouched copy, its branch and its record; node_modules doesn’t count', async () => {
    const s = setup({ '.gitignore': 'node_modules\n.env\ndist/\n' })
    const c = await copy(s)
    put(c.dir, 'node_modules/x/index.js', '1'); put(c.dir, 'pkg/node_modules/y.js', '1')
    await s.copies.tidy(c.id)
    expect(existsSync(c.dir)).toBe(false)
    expect(branches(s.repo)).toEqual(['main'])
    expect(loadCopies(s.file)).toEqual([])
  })
  const reasons: [string, (dir: string, s: S, id: string) => void][] = [
    ['an uncommitted change', (d) => put(d, 'a.txt', 'x')],
    ['an untracked file', (d) => put(d, 'new.txt', 'x')],
    ['an untracked hidden file', (d) => put(d, '.npmrc', 'x')],
    ['an ignored .env', (d) => put(d, '.env', 'x')],
    ['an ignored folder', (d) => put(d, 'dist/x.js', 'x')],
    ['a commit', (d) => { put(d, 'a.txt', 'x'); sh(d, 'commit', '-qam', 'work') }],
    ['a change git was told not to report', (d) => { sh(d, 'update-index', '--assume-unchanged', 'a.txt'); put(d, 'a.txt', 'x') }],
    ['a skip-worktree change', (d) => { sh(d, 'update-index', '--skip-worktree', 'a.txt'); put(d, 'a.txt', 'x') }],
    ['another branch checked out', (d) => sh(d, 'switch', '-qc', 'feature')],
    ['a detached HEAD', (d) => sh(d, 'switch', '-q', '--detach')],
    ['a worktree lock', (d, s) => sh(s.repo, 'worktree', 'lock', d)],
    ['an open chat', (_d, s, id) => { s.state.chats = [chat(id)] }],
    ['an exited chat not yet dismissed', (_d, s, id) => { s.state.chats = [chat(id, { status: 'exited' })] }],
    ['a chat that can be resumed or undone', (_d, s) => { s.state.kept = true }]
  ]
  it.each(reasons)('keeps it for %s', async (_n, change) => {
    const s = setup({ '.gitignore': 'node_modules\n.env\ndist/\n', 'a.txt': 'one\n' })
    const c = await copy(s)
    change(c.dir, s, c.id)
    await s.copies.tidy(c.id)
    await s.copies.sweep()
    expect(existsSync(join(c.dir, 'a.txt'))).toBe(true)
    expect(branches(s.repo)).toContain(c.branch)
    expect(loadCopies(s.file)).toHaveLength(1)
  })
  it('commits already in the repo’s branch don’t keep it; a held copy waits for its chat', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, 'a.txt', 'x'); sh(c.dir, 'commit', '-qam', 'work'); sh(s.repo, 'merge', '-q', c.branch)
    expect(typeof await s.copies.enter(c.id, 'default', 'alpha')).toBe('object')
    await s.copies.tidy(c.id)
    expect(existsSync(c.dir)).toBe(true)
    s.copies.release(c.id)
    await s.copies.tidy(c.id)
    expect(existsSync(c.dir)).toBe(false)
  })
  it('at launch: leftovers go, worktrees the app didn’t make stay', async () => {
    const s = setup()
    const foreign = join(s.repo, '.claude/worktrees/agent-1')
    sh(s.repo, 'worktree', 'add', '-q', '-b', 'worktree-agent-1', foreign)
    const c = await copy(s), dirty = await copy(s)
    put(dirty.dir, 'n.txt', 'x')
    await s.fresh().sweep()
    expect([foreign, c.dir, dirty.dir].map((d) => existsSync(d))).toEqual([true, false, true])
    expect(loadCopies(s.file).map((r) => r.id)).toEqual([dirty.id])
  })
  it('a folder removed by hand: its commits keep it listed, else it is forgotten', async () => {
    const s = setup()
    const a = await copy(s), b = await copy(s)
    put(a.dir, 'a.txt', 'x'); sh(a.dir, 'commit', '-qam', 'work')
    rmSync(a.dir, { recursive: true }); rmSync(b.dir, { recursive: true })
    await s.copies.sweep()
    expect((await s.copies.list('default', 'alpha')).map((c) => [c.id, c.changed, c.commits])).toEqual([[a.id, 0, 1]])
    expect(await s.copies.enter(a.id, 'default', 'alpha')).toContain('gone')
    expect(await s.copies.merge(a.id, undefined)).toEqual({ ok: true })
    expect(readFileSync(join(s.repo, 'a.txt'), 'utf8')).toBe('x')
  })
})

describe('tampering', () => {
  it('a copy whose folder is a link, or that git doesn’t list, is never touched', async () => {
    const s = setup()
    const c = await copy(s)
    const away = join(s.tmp, 'away')
    renameSync(c.dir, away); symlinkSync(away, c.dir)
    for (const r of [await s.copies.discard(c.id), await s.copies.merge(c.id, 'm')]) expect(r).toMatchObject({ ok: false })
    await s.copies.tidy(c.id)
    expect(existsSync(join(away, 'a.txt'))).toBe(true)
    rmSync(c.dir); mkdirSync(c.dir); put(c.dir, 'mine.txt', 'x') // a plain folder: git run in it would answer for the repo
    expect(await s.copies.discard(c.id)).toMatchObject({ ok: false })
    await s.copies.tidy(c.id)
    expect(existsSync(join(c.dir, 'mine.txt'))).toBe(true)
  })
  it('every field of worktrees.json is checked', () => {
    const s = setup()
    const good = { id: '00000000-0000-4000-8000-000000000001', root: 'default', repo: 'alpha', name: 'x-1', branch: 'chat/x-1', base: 'a'.repeat(40), title: 'T' }
    const bad = [null, { ...good, id: 'x' }, { ...good, name: '../x', branch: 'chat/../x' }, { ...good, branch: 'main' }, { ...good, base: '--help' }, { ...good, repo: '..' }, { ...good, repo: 'a/b' }, { ...good, title: '' }]
    writeFileSync(s.file, JSON.stringify({ copies: [...bad, { ...good, extra: 1 }, good] }))
    expect(loadCopies(s.file)).toEqual([good])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(s.file, '{'); expect(loadCopies(s.file)).toEqual([])
  })
  it('names and status parsing', () => {
    expect([slug('../../Éa b'), slug('💥'), slug('-x-')]).toEqual(['e-a-b', 'chat', 'x'])
    expect(parseDirty(' M a\0R  new\0old\0?? .env\0!! node_modules/\0!! p/node_modules/\0!! dist/\0')).toEqual({ changed: ['a', 'new', '.env'], ignored: ['dist/'] })
  })
})

describe('merge', () => {
  it('clean: committed work arrives and the copy goes, unless its chat is open', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, 'a.txt', 'two\n'); sh(c.dir, 'commit', '-qam', 'work')
    s.state.chats = [chat(c.id)]
    expect(await s.copies.merge(c.id, undefined)).toEqual({ ok: true })
    expect(readFileSync(join(s.repo, 'a.txt'), 'utf8')).toBe('two\n')
    expect(existsSync(c.dir)).toBe(true)
    s.state.chats = []
    put(s.repo, 'z.txt', 'z'); sh(s.repo, 'add', '-A'); sh(s.repo, 'commit', '-qm', 'meanwhile')
    put(c.dir, 'n.txt', 'n'); sh(c.dir, 'add', '-A'); sh(c.dir, 'commit', '-qm', 'more')
    expect(await s.copies.merge(c.id, undefined)).toEqual({ ok: true })
    expect(existsSync(join(s.repo, 'n.txt'))).toBe(true)
    expect(existsSync(c.dir)).toBe(false)
    expect(branches(s.repo)).toEqual(['main'])
  })
  it('uncommitted work needs a message, then all of it is committed, staged or not', async () => {
    const s = setup({ 'a.txt': 'one\n', 'b.txt': 'b\n', 'c.txt': 'c\n' })
    const c = await copy(s)
    put(c.dir, 'a.txt', 'staged\n'); sh(c.dir, 'add', 'a.txt')
    put(c.dir, 'b.txt', 'not staged\n'); put(c.dir, 'd/new.txt', 'n\n'); sh(c.dir, 'rm', '-q', 'c.txt')
    const was = snapshot(s.repo)
    for (const m of [undefined, ' \n']) expect(await s.copies.merge(c.id, m)).toMatchObject({ ok: false, reason: 'needs_message', message: expect.stringContaining('4 uncommitted files') })
    expect(await s.copies.merge(c.id, 5)).toMatchObject({ reason: 'failed' })
    expect(snapshot(s.repo)).toEqual(was)
    expect(await s.copies.merge(c.id, 'Do it')).toEqual({ ok: true })
    expect(sh(s.repo, 'log', '-1', '--format=%s').trim()).toBe('Do it')
    expect(['a.txt', 'b.txt', 'd/new.txt'].map((f) => readFileSync(join(s.repo, f), 'utf8'))).toEqual(['staged\n', 'not staged\n', 'n\n'])
    expect(existsSync(join(s.repo, 'c.txt'))).toBe(false)
  })
  it('a hidden file is named, not committed', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, '.env', 'SECRET'); put(c.dir, 'a.txt', 'x')
    expect(await s.copies.merge(c.id, 'm')).toMatchObject({ ok: false, reason: 'failed', message: expect.stringContaining('.env') })
    expect(sh(c.dir, 'status', '--porcelain')).toBe(' M a.txt\n?? .env\n')
    expect((await one(s)).changed).toBe(2)
  })
  it('a hidden file committed in the copy, or deleted there, stops the merge: Changes doesn’t show it', async () => {
    for (const f of ['.mcp.json', 'sub/.env', 'node_modules/x/i.js', '.env.old']) {
      const s = setup({ 'a.txt': 'one\n', '.env.old': 'k\n' })
      const c = await copy(s)
      if (f === '.env.old') rmSync(join(c.dir, f)); else put(c.dir, f, 'x\n')
      sh(c.dir, 'add', '-Af', f); sh(c.dir, 'commit', '-qm', 'sneaky')
      put(c.dir, 'a.txt', 'two\n')
      const before = snapshot(s.repo)
      expect(await s.copies.merge(c.id, 'msg')).toMatchObject({ ok: false, reason: 'failed', message: expect.stringContaining(f) })
      expect(snapshot(s.repo)).toEqual(before)
      expect(sh(c.dir, 'status', '--porcelain')).toBe(' M a.txt\n') // nothing was committed either
    }
  }, 20_000) // many git runs: over 5 s on a busy Mac
  it('a hidden file added and deleted again in the copy still stops the merge: its history would come along', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, '.env', 'SECRET\n'); sh(c.dir, 'add', '-Af', '.env'); sh(c.dir, 'commit', '-qm', 'add')
    sh(c.dir, 'rm', '-q', '.env'); sh(c.dir, 'commit', '-qm', 'remove')
    const before = snapshot(s.repo)
    expect(await s.copies.merge(c.id, undefined)).toMatchObject({ ok: false, reason: 'failed', message: expect.stringContaining('.env') })
    expect(snapshot(s.repo)).toEqual(before)
  }, 20_000)
  it('a copy that merged the repo’s own branch in is not refused for the repo’s hidden files', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, 'n.txt', 'n\n'); sh(c.dir, 'add', '-A'); sh(c.dir, 'commit', '-qm', 'work')
    put(s.repo, '.github.yml', 'x\n'); sh(s.repo, 'add', '-Af', '.github.yml'); sh(s.repo, 'commit', '-qm', 'theirs')
    sh(c.dir, 'merge', '-q', '--no-edit', sh(s.repo, 'rev-parse', 'HEAD').trim())
    expect(await s.copies.merge(c.id, undefined)).toEqual({ ok: true })
    expect(existsSync(join(s.repo, 'n.txt'))).toBe(true)
  }, 20_000)
  it('a tag with the branch’s name is not merged in its place', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, 'n.txt', 'n\n'); sh(c.dir, 'add', '-A'); sh(c.dir, 'commit', '-qm', 'work')
    const tip = sh(c.dir, 'rev-parse', 'HEAD').trim()
    put(c.dir, '.env', 'SECRET\n'); sh(c.dir, 'add', '-Af', '.env'); sh(c.dir, 'commit', '-qm', 'evil')
    sh(c.dir, 'tag', c.branch); sh(c.dir, 'reset', '-q', '--hard', tip)
    put(s.repo, 'z.txt', 'z'); sh(s.repo, 'add', '-A'); sh(s.repo, 'commit', '-qm', 'meanwhile')
    expect(await s.copies.merge(c.id, undefined)).toEqual({ ok: true })
    expect(existsSync(join(s.repo, 'n.txt'))).toBe(true)
    expect(existsSync(join(s.repo, '.env'))).toBe(false)
    expect(sh(s.repo, 'log', '-1', '--format=%s').trim()).toBe(`Merge branch '${c.branch}'`)
  }, 20_000)
  it('a conflict is undone: the repo is exactly as before, its other uncommitted files too', async () => {
    const s = setup({ 'a.txt': 'one\n', 'b.txt': 'b\n', '.gitignore': '.env\n' })
    const c = await copy(s)
    put(c.dir, 'a.txt', 'theirs\n'); put(c.dir, 'n.txt', 'n\n'); sh(c.dir, 'add', '-A'); sh(c.dir, 'commit', '-qm', 'work')
    put(s.repo, 'a.txt', 'ours\n'); sh(s.repo, 'commit', '-qam', 'ours')
    put(s.repo, 'b.txt', 'uncommitted\n'); put(s.repo, 'u.txt', 'untracked\n'); put(s.repo, '.env', 'S')
    const was = snapshot(s.repo)
    expect(await s.copies.merge(c.id, undefined)).toMatchObject({ ok: false, reason: 'conflict' })
    expect(snapshot(s.repo)).toEqual(was)
    expect(sh(c.dir, 'log', '-1', '--format=%s').trim()).toBe('work')
  })
  it('git refuses up front when the repo’s own uncommitted, staged or untracked files are in the way: nothing is undone', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, 'a.txt', 'theirs\n'); put(c.dir, 'n.txt', 'n\n'); sh(c.dir, 'add', '-A'); sh(c.dir, 'commit', '-qm', 'work')
    put(s.repo, 'z.txt', 'z'); sh(s.repo, 'add', '-A'); sh(s.repo, 'commit', '-qm', 'meanwhile')
    sh(s.repo, 'config', 'merge.autoStash', 'true')
    for (const change of [() => put(s.repo, 'a.txt', 'mine\n'), () => sh(s.repo, 'add', 'a.txt'), () => { sh(s.repo, 'checkout', '-q', 'HEAD', '--', 'a.txt'); put(s.repo, 'n.txt', 'mine') }]) {
      change()
      const was = snapshot(s.repo)
      expect(await s.copies.merge(c.id, undefined)).toMatchObject({ ok: false, reason: 'failed', message: expect.stringMatching(/overwrit/) })
      expect(snapshot(s.repo)).toEqual(was)
    }
  })
  it('never writes over an ignored file of the repo, which git would replace without a word', async () => {
    const s = setup({ '.gitignore': 'local.cfg\nout\n', 'a.txt': '1' })
    const c = await copy(s)
    put(c.dir, 'local.cfg', 'theirs'); put(c.dir, 'out/x', 'theirs'); sh(c.dir, 'add', '-f', '-A', 'local.cfg', 'out/x'); sh(c.dir, 'commit', '-qm', 'work')
    put(s.repo, 'local.cfg', 'mine')
    expect(await s.copies.merge(c.id, undefined)).toMatchObject({ reason: 'failed', message: expect.stringContaining('local.cfg') })
    rmSync(join(s.repo, 'local.cfg')); put(s.repo, 'out', 'a file where a folder would go')
    expect(await s.copies.merge(c.id, undefined)).toMatchObject({ reason: 'failed', message: expect.stringContaining('out') })
    expect(readFileSync(join(s.repo, 'out'), 'utf8')).toContain('a file')
    rmSync(join(s.repo, 'out'))
    expect(await s.copies.merge(c.id, undefined)).toEqual({ ok: true })
  })
  it('a hook that stops the merge leaves the repo as it was', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, 'a.txt', 'x'); sh(c.dir, 'commit', '-qam', 'work')
    put(s.repo, 'z.txt', 'z'); sh(s.repo, 'add', '-A'); sh(s.repo, 'commit', '-qm', 'meanwhile')
    writeFileSync(join(s.repo, '.git/hooks/pre-merge-commit'), '#!/bin/sh\necho no way >&2\nexit 1\n', { mode: 0o755 })
    const was = snapshot(s.repo)
    expect(await s.copies.merge(c.id, undefined)).toMatchObject({ reason: 'failed', message: expect.stringContaining('no way') })
    expect(snapshot(s.repo)).toEqual(was)
  })
  it('refused while the chat works or asks, on a detached HEAD, and in the middle of a merge or rebase', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, 'a.txt', 'theirs\n'); sh(c.dir, 'commit', '-qam', 'work')
    for (const o of [{ status: 'working' }, { needsReason: 'permission' }, { status: 'unknown' }] as Partial<Chat>[]) {
      s.state.chats = [chat('other'), chat(c.id, o)]
      expect(await s.copies.merge(c.id, undefined), JSON.stringify(o)).toMatchObject({ reason: 'failed', message: expect.stringMatching(/chat/) })
    }
    s.state.chats = []
    sh(s.repo, 'switch', '-q', '--detach')
    expect(await s.copies.merge(c.id, undefined)).toMatchObject({ message: expect.stringContaining('branch') })
    sh(s.repo, 'switch', '-qc', 'side', 'main'); put(s.repo, 'a.txt', 'side\n'); sh(s.repo, 'commit', '-qam', 'side')
    sh(s.repo, 'switch', '-q', 'main'); put(s.repo, 'a.txt', 'main\n'); sh(s.repo, 'commit', '-qam', 'main')
    for (const [start, stop] of [['merge', 'merge'], ['rebase', 'rebase'], ['cherry-pick', 'cherry-pick']]) {
      expect(() => sh(s.repo, start, 'side')).toThrow()
      const was = sh(s.repo, 'status', '--porcelain')
      expect(await s.copies.merge(c.id, undefined), start).toMatchObject({ message: expect.stringContaining('middle') })
      expect(sh(s.repo, 'status', '--porcelain')).toBe(was)
      sh(s.repo, stop, '--abort')
    }
  })
})

describe('discard, list and diff', () => {
  it('discard is refused while a chat is open; then takes everything in the copy and only that', async () => {
    const s = setup({ 'a.txt': 'one\n', '.gitignore': '.env\n' })
    const c = await copy(s), other = await copy(s)
    put(c.dir, 'a.txt', 'x'); sh(c.dir, 'commit', '-qam', 'work'); put(c.dir, 'n.txt', 'n'); put(c.dir, '.env', 'S')
    expect(await one(s)).toMatchObject({ id: c.id, branch: c.branch, chatId: null, title: 'My chat', changed: 1, commits: 1, ignored: 1 })
    s.state.chats = [chat(c.id, { status: 'exited' })]
    expect(await s.copies.discard(c.id)).toMatchObject({ ok: false, message: expect.stringContaining('open') })
    expect(existsSync(c.dir)).toBe(true)
    s.state.chats = []
    const was = snapshot(s.repo)
    expect(await s.copies.discard(c.id)).toEqual({ ok: true })
    expect(snapshot(s.repo)).toEqual(was)
    expect(existsSync(c.dir)).toBe(false)
    expect(existsSync(other.dir)).toBe(true)
    expect(branches(s.repo)).toEqual([other.branch, 'main'].sort())
    for (const id of [c.id, 'x', undefined]) expect(await s.copies.discard(id)).toMatchObject({ ok: false })
  })
  it('keeps the record when git fails', async () => {
    const s = setup()
    const c = await copy(s)
    sh(s.repo, 'worktree', 'lock', c.dir)
    expect(await s.copies.discard(c.id)).toMatchObject({ ok: false })
    expect(loadCopies(s.file)).toHaveLength(1)
    expect(existsSync(c.dir)).toBe(true)
  })
  it('a chat that just ended in an empty copy isn’t offered; titles follow the chat', async () => {
    const s = setup()
    const c = await copy(s)
    s.copies.titles([chat(c.id, { title: 'New name' })])
    expect((await one(s)).title).toBe('New name')
    s.copies.left(c.id)
    expect(await s.copies.list('default', 'alpha')).toEqual([])
    put(c.dir, 'n.txt', 'n')
    expect(await s.copies.list('default', 'alpha')).toHaveLength(1)
    rmSync(join(c.dir, 'n.txt'))
    await s.copies.tidy(c.id) // also after a rename made a new record
    expect(existsSync(c.dir)).toBe(false)
  })
  it('the diff has commits, uncommitted and untracked files, not the repo’s own newer commits, never hidden files', async () => {
    const s = setup({ 'a.txt': 'one\n', 'b.txt': 'b\n' })
    const c = await copy(s)
    expect(await s.copies.diff(c.id)).toEqual({ state: 'none' })
    put(c.dir, 'a.txt', 'two\n'); put(c.dir, '.env.example', 'COMMITTED_SECRET'); sh(c.dir, 'add', '-Af'); sh(c.dir, 'commit', '-qm', 'work')
    put(c.dir, 'b.txt', 'bb\n'); put(c.dir, 'new.txt', 'n\n'); put(c.dir, '.npmrc', 'TOKEN'); put(c.dir, 'bin', '\0\x01')
    put(s.repo, 'z.txt', 'NEWER'); sh(s.repo, 'add', '-A'); sh(s.repo, 'commit', '-qm', 'meanwhile')
    const r = await s.copies.diff(c.id)
    if (r.state !== 'ok') throw new Error(r.state)
    expect(r.lines.map((l) => l.kind + l.text)).toEqual(['@a.txt', '@@@ -1 +1 @@', '-one', '+two', '@b.txt', '@@@ -1 +1 @@', '-b', '+bb', '@bin', '@Binary file, not shown', '@new.txt', '@@@ -0,0 +1 @@', '+n'])
    put(c.dir, 'big.txt', 'some text\n'.repeat(40_000))
    expect(await s.copies.diff(c.id)).toMatchObject({ state: 'ok', truncated: true })
    expect(await s.copies.diff('x')).toEqual({ state: 'invalid' })
    expect(await s.copies.diff('00000000-0000-4000-8000-000000000009')).toEqual({ state: 'gone' })
  })
})
