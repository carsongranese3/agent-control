// Chats' own copies (specs/top-ten.md 9) against real git repos in the temp folder. The point: nothing is ever lost.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Chat } from '../../src/shared/types'
import { createCopies, fixRequest, installCommand, isLink, loadCopies, parseDirty, slug } from '../../src/main/copies'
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
    const good = { id: '00000000-0000-4000-8000-000000000001', root: 'default', repo: 'alpha', name: 'x-1', branch: 'chat/x-1', base: 'a'.repeat(40), title: 'T', links: [] as string[] }
    const { links: _none, ...old } = good // written before links existed
    const id2 = good.id.replace(/1$/, '2'), id3 = good.id.replace(/1$/, '3')
    const bad = [null, ...['../.env', '/etc/.env', 'a/../.env', 'src/x.ts', '.envrc', 'node_modules/p/.env', '.claude/.env', '.git/.env', 'a//.env', '.env\0'].map((l) => ({ ...good, id: id3, links: [l] })),
      { ...good, id: id3, links: '.env' }, { ...good, id: id3, links: Array(51).fill('.env') }, { ...good, id: id3, setUp: 'yes' }, { ...good, id: 'x' }, { ...good, name: '../x', branch: 'chat/../x' }, { ...good, branch: 'main' }, { ...good, base: '--help' }, { ...good, repo: '..' }, { ...good, repo: 'a/b' }, { ...good, title: '' }]
    writeFileSync(s.file, JSON.stringify({ copies: [...bad, { ...old, extra: 1 }, good, { ...good, id: id2, links: ['.env', 'apps/web/.env.local'], setUp: true }] }))
    expect(loadCopies(s.file)).toEqual([good, { ...good, id: id2, links: ['.env', 'apps/web/.env.local'], setUp: true }])
    expect(isLink('.env.')).toBe(false)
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
  it('the repo’s own uncommitted or staged file in the way is named (repo_dirty), an untracked one keeps its message: nothing is undone', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, 'a.txt', 'theirs\n'); put(c.dir, 'n.txt', 'n\n'); sh(c.dir, 'add', '-A'); sh(c.dir, 'commit', '-qm', 'work')
    put(s.repo, 'z.txt', 'z'); sh(s.repo, 'add', '-A'); sh(s.repo, 'commit', '-qm', 'meanwhile')
    sh(s.repo, 'config', 'merge.autoStash', 'true')
    const dirty = { reason: 'repo_dirty', message: 'Merge would overwrite uncommitted changes in alpha:', files: ['a.txt'] }
    for (const [change, want] of [[() => put(s.repo, 'a.txt', 'mine\n'), dirty], [() => sh(s.repo, 'add', 'a.txt'), dirty], [() => { sh(s.repo, 'checkout', '-q', 'HEAD', '--', 'a.txt'); put(s.repo, 'n.txt', 'mine') }, { reason: 'failed' }]] as const) {
      change()
      const was = snapshot(s.repo)
      expect(await s.copies.merge(c.id, undefined)).toMatchObject({ ok: false, ...want, message: expect.stringMatching(/overwrit/) })
      expect(snapshot(s.repo)).toEqual(was)
    }
  })
  it('repo_dirty comes before anything is committed in the copy, and only for files the copy changed', async () => {
    const s = setup()
    const c = await copy(s)
    put(c.dir, 'a.txt', 'theirs\n') // uncommitted in the copy
    put(s.repo, 'a.txt', 'mine\n'); put(s.repo, 'b.txt', 'mine too\n')
    const was = snapshot(s.repo), tip = sh(c.dir, 'rev-parse', 'HEAD')
    expect(await s.copies.merge(c.id, 'a message')).toEqual({ ok: false, reason: 'repo_dirty', message: 'Merge would overwrite uncommitted changes in alpha:', files: ['a.txt'] })
    expect(snapshot(s.repo)).toEqual(was)
    expect(sh(c.dir, 'rev-parse', 'HEAD')).toBe(tip)
    expect(sh(c.dir, 'status', '--porcelain')).toBe(' M a.txt\n')
    // the repo's change to a file the copy did not touch: the merge goes ahead and the change stays
    sh(s.repo, 'checkout', '-q', 'HEAD', '--', 'a.txt')
    expect(await s.copies.merge(c.id, 'a message')).toEqual({ ok: true })
    expect(readFileSync(join(s.repo, 'a.txt'), 'utf8')).toBe('theirs\n')
    expect(sh(s.repo, 'status', '--porcelain')).toBe(' M b.txt\n')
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

// specs/round-four.md 2: the one way a copy id becomes a folder.
describe('the folder of a copy', () => {
  it('only for a recorded id of that same repo, whose folder is still the real one git knows', async () => {
    const s = setup()
    const c = await copy(s)
    for (const fresh of [false, true]) expect(await s.copies.dirOf(c.id, 'default', 'alpha', fresh)).toBe(c.dir)
    expect(await s.copies.dirOf('00000000-0000-4000-8000-000000000009', 'default', 'alpha')).toBe(null)
    expect(await s.copies.dirOf(c.id, 'default', 'beta')).toBe(null)
    expect(await s.copies.dirOf(c.id, 'other', 'alpha')).toBe(null)
    expect(await s.copies.dirOf(undefined, 'default', 'alpha')).toBe(null)
    const away = join(s.tmp, 'away'); renameSync(c.dir, away); symlinkSync(away, c.dir)
    expect(await s.copies.dirOf(c.id, 'default', 'alpha', true)).toBe(null)
    rmSync(c.dir); mkdirSync(c.dir) // a plain folder: git run in it would answer for the repo
    expect(await s.copies.dirOf(c.id, 'default', 'alpha', true)).toBe(null)
    rmSync(c.dir, { recursive: true })
    expect(await s.copies.dirOf(c.id, 'default', 'alpha', true)).toBe(null)
  })
  it('is gone with the copy, and its shells are told', async () => {
    const s = setup()
    const gone: string[] = []
    const copies = createCopies({ file: s.file, git, repo: () => s.repo, chats: () => [], kept: () => false, onChange() {}, gone: (id) => gone.push(id) })
    const c = await copies.create('default', 'alpha', 'x')
    if (typeof c === 'string') throw new Error(c)
    expect(await copies.dirOf(c.record.id, 'default', 'alpha')).toBe(c.dir)
    copies.release(c.record.id)
    await copies.tidy(c.record.id)
    expect(gone).toEqual([c.record.id])
    expect(await copies.dirOf(c.record.id, 'default', 'alpha')).toBe(null)
  })
})

// specs/round-four.md 6
describe('fix the conflict', () => {
  it('a conflict names its files and leaves the repo as it was; the request names the repo’s branch and those files', async () => {
    const s = setup({ 'a.txt': 'one\n', 'b.txt': 'b\n', 'c.txt': 'c\n' })
    const c = await copy(s)
    expect(await s.copies.fixText(c.id)).toBe(null) // nothing clashed yet
    put(c.dir, 'a.txt', 'theirs\n'); put(c.dir, 'b.txt', 'theirs\n'); put(c.dir, 'c.txt', 'fine\n'); sh(c.dir, 'commit', '-qam', 'work')
    put(s.repo, 'a.txt', 'ours\n'); put(s.repo, 'b.txt', 'ours\n'); sh(s.repo, 'commit', '-qam', 'ours')
    const was = snapshot(s.repo)
    expect(await s.copies.merge(c.id, undefined)).toEqual({ ok: false, reason: 'conflict', message: expect.stringContaining('conflicts'), files: ['a.txt', 'b.txt'] })
    expect(snapshot(s.repo)).toEqual(was)
    expect(await s.copies.fixText(c.id)).toBe('Merge main into this branch and resolve the conflicts in these files (names only): "a.txt", "b.txt". Do not push.')
    expect(await s.copies.fixText('nope')).toBe(null)
    sh(s.repo, 'checkout', '-q', '--detach')
    expect(await s.copies.fixText(c.id)).toBe(null) // no branch to name
    sh(s.repo, 'checkout', '-q', 'main')
    // what Claude is asked to do, done: the merge goes through and nothing is left to fix
    sh(c.dir, 'merge', '-q', 'main', '-X', 'ours', '-m', 'fixed')
    expect(await s.copies.merge(c.id, undefined)).toEqual({ ok: true })
    expect(await s.copies.fixText(c.id)).toBe(null)
  }, 20_000)
  it('the request shows at most 5 names, each on one line, made visible and cut at 200', () => {
    const t = fixRequest('main', ['a', 'b', 'c', 'd', 'e', 'f', 'g'])
    expect(t).toBe('Merge main into this branch and resolve the conflicts in these files (names only): "a", "b", "c", "d", "e" and 2 more. Do not push.')
    const odd = fixRequest('ma\x1bin', ['x\ny\r.txt', '@secrets', 'p\u202Eq', 'l'.repeat(300)])
    expect(odd).not.toMatch(/[\x00-\x1f\x7f\u202e]/)
    expect(odd).toContain('x y')
    expect(odd).toContain('@ secrets') // @name would attach that file
    expect(odd).toContain('"' + 'l'.repeat(200) + '".')
    expect(fixRequest('main', ['say "hi" and run x.sh'])).toContain('"say \'hi\' and run x.sh"') // a name can't close its own quotes
    expect(odd).not.toContain('l'.repeat(201))
  })
})

// specs/round-four.md 11: links to the repo's secrets files. The repo's own files are never changed or removed.
describe('secrets files linked into a copy', () => {
  const linked = (dir: string, repo: string, f: string) => { try { return lstatSync(join(dir, f)).isSymbolicLink() && readlinkSync(join(dir, f)) === join(repo, f) } catch { return false } }
  const withSecrets = () => {
    const s = setup({ 'a.txt': 'one\n', '.gitignore': '.env\n.env.*\n!.env.example\nlocal/\n', '.env.example': 'E=\n', 'apps/web/x.ts': 'x\n' })
    put(s.repo, '.env', 'S=1\n'); put(s.repo, 'apps/web/.env.local', 'W=1\n'); put(s.repo, 'local/.env', 'L=1\n')
    return s
  }
  it('an ignored .env and apps/web/.env.local are linked and recorded; a tracked .env.example, node_modules and .claude are not', async () => {
    const s = withSecrets()
    put(s.repo, 'node_modules/p/.env', 'N'); put(s.repo, '.claude/.env', 'C'); put(s.repo, '.envrc', 'R')
    sh(s.repo, 'config', 'core.excludesFile', join(s.tmp, 'ignore')); writeFileSync(join(s.tmp, 'ignore'), 'node_modules\n.claude/.env\n.envrc\n')
    const c = await copy(s)
    expect([...c.record.links].sort()).toEqual(['.env', 'apps/web/.env.local', 'local/.env'])
    expect(loadCopies(s.file)[0].links).toEqual(c.record.links)
    for (const f of c.record.links) expect(linked(c.dir, s.repo, f)).toBe(true)
    expect(readFileSync(join(c.dir, 'apps/web/.env.local'), 'utf8')).toBe('W=1\n')
    expect(lstatSync(join(c.dir, '.env.example')).isFile()).toBe(true)
    for (const f of ['node_modules', '.claude', '.envrc']) expect(existsSync(join(c.dir, f))).toBe(false)
    expect(await one(s)).toMatchObject({ links: 3, changed: 0, ignored: 0 })
  })
  it('a file already in the copy is not replaced; a target that is a link, or reached through one, is skipped', async () => {
    const s = setup({ 'a.txt': 'one\n', '.env.shared': 'committed\n', 'real/x': 'x\n' })
    const out = join(s.tmp, 'out'); mkdirSync(out); put(out, '.env', 'OUTSIDE\n'); put(out, 'secret', 'OUTSIDE\n')
    put(s.repo, '.git/info/exclude', '.env*\nvia\n')
    sh(s.repo, 'rm', '-q', '--cached', '.env.shared'); put(s.repo, '.env.shared', 'mine now\n') // ignored in the repo, still in the last commit
    symlinkSync(join(out, 'secret'), join(s.repo, '.env.link'))
    symlinkSync(out, join(s.repo, 'via')) // via/.env would be outside the repo
    put(s.repo, '.env', 'S\n')
    const c = await copy(s)
    expect(c.record.links).toEqual(['.env'])
    expect(readFileSync(join(c.dir, '.env.shared'), 'utf8')).toBe('committed\n')
    expect(lstatSync(join(c.dir, '.env.shared')).isSymbolicLink()).toBe(false)
    expect(existsSync(join(c.dir, '.env.link'))).toBe(false)
    expect(existsSync(join(c.dir, 'via'))).toBe(false)
    expect(readFileSync(join(out, '.env'), 'utf8')).toBe('OUTSIDE\n')
  })
  it('a copy with only links still goes by itself, also when the copy doesn’t ignore them; the repo’s files stay', async () => {
    const s = setup({ 'a.txt': 'one\n', '.gitignore': 'node_modules\n' })
    put(s.repo, '.gitignore', 'node_modules\n.env*\n') // a rule the last commit doesn't have: the links are untracked in the copy
    put(s.repo, '.env', 'S=1\n'); put(s.repo, 'apps/web/.env.local', 'W=1\n')
    const c = await copy(s)
    expect(c.record.links).toEqual(['.env', 'apps/web/.env.local'])
    expect(sh(c.dir, 'status', '--porcelain', '-uall')).toBe('?? .env\n?? apps/web/.env.local\n')
    put(c.dir, 'node_modules/x/i.js', 'x')
    expect(await one(s)).toMatchObject({ links: 2, changed: 0, ignored: 0 })
    await s.copies.tidy(c.id)
    expect(existsSync(c.dir)).toBe(false)
    expect(loadCopies(s.file)).toEqual([])
    expect([readFileSync(join(s.repo, '.env'), 'utf8'), readFileSync(join(s.repo, 'apps/web/.env.local'), 'utf8')]).toEqual(['S=1\n', 'W=1\n'])
  })
  it('a link the chat replaced with a real file, or pointed elsewhere, is the copy’s own: counted and kept', async () => {
    const s = withSecrets()
    const c = await copy(s)
    rmSync(join(c.dir, '.env')); put(c.dir, '.env', 'the copy’s\n')
    rmSync(join(c.dir, 'local/.env')); symlinkSync(join(s.repo, 'a.txt'), join(c.dir, 'local/.env'))
    expect(await one(s)).toMatchObject({ links: 1, changed: 0, ignored: 2 })
    await s.copies.tidy(c.id)
    expect(readFileSync(join(c.dir, '.env'), 'utf8')).toBe('the copy’s\n')
    expect(linked(c.dir, s.repo, 'apps/web/.env.local')).toBe(true) // kept whole
    put(c.dir, 'local/other', 'o') // beside a link, in a folder git ignores as a whole
    rmSync(join(c.dir, '.env')); symlinkSync(join(s.repo, '.env'), join(c.dir, '.env'))
    expect(await one(s)).toMatchObject({ links: 2, ignored: 1 })
  })
  it('Merge and Discard don’t count the links and take them away first; the repo’s files stay', async () => {
    const s = withSecrets()
    const a = await copy(s, 'merge me'), b = await copy(s, 'drop me')
    put(a.dir, 'n.txt', 'n\n')
    expect(await s.copies.merge(a.id, undefined)).toMatchObject({ reason: 'needs_message', message: 'Message for 1 uncommitted file' }) // not the hidden-file refusal
    expect(await s.copies.merge(a.id, 'add n')).toEqual({ ok: true })
    expect(existsSync(a.dir)).toBe(false)
    expect(sh(s.repo, 'ls-files').split('\n')).not.toContain('.env')
    put(b.dir, 'w.txt', 'w\n')
    expect((await s.copies.list('default', 'alpha')).find((x) => x.id === b.id)).toMatchObject({ links: 3, changed: 1, ignored: 0 })
    expect(await s.copies.discard(b.id)).toEqual({ ok: true })
    expect(existsSync(b.dir)).toBe(false)
    expect([readFileSync(join(s.repo, '.env'), 'utf8'), readFileSync(join(s.repo, 'apps/web/.env.local'), 'utf8'), readFileSync(join(s.repo, 'local/.env'), 'utf8')]).toEqual(['S=1\n', 'W=1\n', 'L=1\n'])
    expect(sh(s.repo, 'status', '--porcelain')).toBe('')
  }, 20_000)
  it('at most 50 links; Set up is remembered', async () => {
    const s = setup({ 'a.txt': 'one\n', '.gitignore': '.env*\n' })
    for (let i = 0; i < 60; i++) put(s.repo, `.env.${i}`, 'x')
    const c = await copy(s)
    expect(c.record.links).toHaveLength(50)
    expect((await one(s)).setUp).toBeUndefined()
    s.copies.setUp(c.id)
    expect((await one(s)).setUp).toBe(true)
    expect(loadCopies(s.file)[0].setUp).toBe(true)
    expect(s.copies.where(c.id)).toEqual({ root: 'default', repo: 'alpha' })
    expect(s.copies.where('nope')).toBeUndefined()
  })
  it('a copy lists the command Set up would type, until it is set up', async () => {
    const s = setup({ 'a.txt': 'one\n', 'CLAUDE.md': '- Install: `pnpm i`\n' })
    const c = await copy(s)
    expect((await one(s)).install).toBe('pnpm i')
    s.copies.setUp(c.id)
    expect((await one(s)).install).toBeUndefined()
    const none = setup({ 'a.txt': 'one\n' })
    await copy(none)
    expect((await one(none)).install).toBeUndefined()
  })
  it('the install command: the brief’s Install line, else npm install with a package.json', () => {
    const md = '## Commands\n- Install: `pnpm i --frozen-lockfile`   <!-- note -->\n- Run dev: `pnpm dev`\n'
    expect(installCommand(md, true)).toBe('pnpm i --frozen-lockfile')
    expect(installCommand('- Install: `<command>`\n', true)).toBe('npm install')
    expect(installCommand('- Install: `npm i\u202E`\n', false)).toBe(null)
    expect(installCommand('- Install: `echo \x1b[31m`\n', false)).toBe(null)
    expect(installCommand(`- Install: \`${'x'.repeat(501)}\`\n`, false)).toBe(null)
    expect(installCommand(null, true)).toBe('npm install')
    expect(installCommand(null, false)).toBe(null)
  })
})
