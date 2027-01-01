import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGit, parseDiff, parseStatus } from '../../src/main/git'

const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x', HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null' }
const git = createGit({ ready: Promise.resolve(), env: () => env })
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env, encoding: 'utf8', stdio: 'pipe' })
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'ac-diff-')))
/** A repo with `files` committed. */
function repo(files: Record<string, string> = { 'a.txt': 'one\ntwo\nthree\n' }) {
  const d = tmp()
  sh(d, 'init', '-q', '-b', 'main')
  for (const [f, t] of Object.entries(files)) writeFileSync(join(d, f), t)
  sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'c1', '--allow-empty')
  return d
}
const lines = async (d: string, path: string, staged = false) => {
  const r = await git.diff(d, path, staged)
  if (r.state !== 'ok') throw new Error(r.state)
  return r.lines
}
const flat = (l: { kind: string; text: string }[]) => l.filter((x) => x.kind !== '@').map((x) => x.kind + x.text)

describe('parseDiff', () => {
  it('numbers hunks, keeps lines that look like headers, and names each file', () => {
    const r = parseDiff([
      'diff --git a/a b.sql b/a b.sql', 'index 1..2 100644', '--- a/a b.sql\t', '+++ b/a b.sql\t',
      '@@ -10,3 +10,3 @@ fn()', ' keep', '--- old comment', '-@@ -1 +1 @@', '+++ plus', '+diff --git a/x b/x',
      '@@ -40 +40 @@', '-x', '\\ No newline at end of file', '+y',
      'diff --git a/n b/n', 'new file mode 100644', '--- /dev/null', '+++ b/n', '@@ -0,0 +1 @@', '+n', ''].join('\n'))
    expect(r).toEqual([
      { kind: '@', text: 'a b.sql' },
      { kind: '@', text: '@@ -10,3 +10,3 @@ fn()' },
      { kind: ' ', old: 10, new: 10, text: 'keep' },
      { kind: '-', old: 11, text: '-- old comment' }, { kind: '-', old: 12, text: '@@ -1 +1 @@' },
      { kind: '+', new: 11, text: '++ plus' }, { kind: '+', new: 12, text: 'diff --git a/x b/x' },
      { kind: '@', text: '@@ -40 +40 @@' },
      { kind: '-', old: 40, text: 'x' }, { kind: ' ', text: '\\ No newline at end of file' }, { kind: '+', new: 40, text: 'y' },
      { kind: '@', text: 'n' }, { kind: '@', text: '@@ -0,0 +1 @@' }, { kind: '+', new: 1, text: 'n' }
    ])
  })
  it('renames, modes, binary files and blank context lines', () => {
    expect(parseDiff('diff --git a/old b/newer\nsimilarity index 100%\nrename from old\nrename to newer\ndiff --git a/s b/s\nold mode 100644\nnew mode 100755\ndiff --git a/p b/p\nBinary files a/p and b/p differ\n').map((l) => l.text))
      .toEqual(['old → newer', 's', 'mode 100644 → 100755', 'p', 'Binary file, not shown'])
    expect(parseDiff('@@ -1,2 +1,2 @@\n\n-a\n+b\n')[1]).toEqual({ kind: ' ', old: 1, new: 1, text: '' })
  })
  it('makes control characters visible, copes with a cut and with nothing', () => {
    const t = parseDiff('@@ -1,9 +1,9 @@\n+a\u001b[31m\r\n+ta\tb\n+cut he')
    expect(t[1].text).not.toMatch(/[\u001b\r]/)
    expect(t[1].text).toContain('[31m')
    expect(t[2].text).toBe('ta\tb')
    expect(t[3]).toEqual({ kind: '+', new: 3, text: 'cut he' })
    expect(parseDiff('')).toEqual([])
  })
})

it('parseStatus gives a rename its old path', () =>
  expect([...parseStatus('## main\0R  new.txt\0old.txt\0C  c2\0c1\0').from]).toEqual([['new.txt', 'old.txt']]))

describe('git.diff', () => {
  it('staged and unstaged differ, deleted, and nothing changed any more', async () => {
    const d = repo({ 'a.txt': '1\n', 'gone.txt': 'g\n' })
    writeFileSync(join(d, 'a.txt'), '2\n'); sh(d, 'add', 'a.txt'); writeFileSync(join(d, 'a.txt'), '3\n')
    unlinkSync(join(d, 'gone.txt'))
    expect(flat(await lines(d, 'a.txt', true))).toEqual(['-1', '+2'])
    expect(flat(await lines(d, 'a.txt'))).toEqual(['-2', '+3'])
    expect((await lines(d, 'a.txt'))[0].text).toMatch(/^@@ /) // no file name line: the view shows it
    expect(flat(await lines(d, 'gone.txt'))).toEqual(['-g'])
    expect(await git.diff(d, 'gone.txt', true)).toEqual({ state: 'none' })
  })
  it('untracked: all added, odd names, empty, binary, a nested repo', async () => {
    const d = repo()
    writeFileSync(join(d, '-'), 'dash\n'); writeFileSync(join(d, ':(glob)* é.txt'), 'x\ny'); writeFileSync(join(d, 'empty'), ''); writeFileSync(join(d, 'bin'), Buffer.from([1, 0, 2]))
    mkdirSync(join(d, 'nest')); sh(join(d, 'nest'), 'init', '-q'); writeFileSync(join(d, 'nest', 'null'), 'n')
    expect(flat(await lines(d, '-'))).toEqual(['+dash'])
    expect(flat(await lines(d, ':(glob)* é.txt'))).toEqual(['+x', '+y', ' \\ No newline at end of file'])
    expect(await lines(d, 'empty')).toEqual([])
    expect(await git.diff(d, 'bin', false)).toEqual({ state: 'binary' })
    expect(await lines(d, 'nest/')).toEqual([])
  })
  it('an untracked symlink shows where it points, never what is there', async () => {
    const d = repo(), out = tmp()
    writeFileSync(join(out, 'null'), 'SECRET'); writeFileSync(join(out, 'f'), 'SECRET')
    symlinkSync(out, join(d, 'dirlink')); symlinkSync(join(out, 'f'), join(d, 'filelink'))
    expect(flat(await lines(d, 'dirlink'))).toEqual([`+${out}`])
    expect(flat(await lines(d, 'filelink'))).toEqual([`+${join(out, 'f')}`])
  })
  it('renames: pure, with an edit, and from a hidden file', async () => {
    const d = repo({ 'old.txt': 'a\nb\nc\nd\n', 'o2.txt': '1\n2\n3\n4\n5\n6\n' })
    renameSync(join(d, 'old.txt'), join(d, 'new.txt')); renameSync(join(d, 'o2.txt'), join(d, 'n2.txt')); writeFileSync(join(d, 'n2.txt'), '1\n2\n3\n4\n5\nsix\n')
    sh(d, 'add', '-A')
    expect(await lines(d, 'new.txt', true)).toEqual([{ kind: '@', text: 'old.txt → new.txt' }])
    const l = await lines(d, 'n2.txt', true)
    expect(l[0].text).toBe('o2.txt → n2.txt')
    expect(flat(l).filter((x) => x[0] !== ' ')).toEqual(['-6', '+six'])
    const e = repo({ '.env.x': 'k\nl\nm\nn\no\nsecret\n' })
    renameSync(join(e, '.env.x'), join(e, 'plain')); writeFileSync(join(e, 'plain'), 'k\nl\nm\nn\no\n'); sh(e, 'add', '-A')
    expect(JSON.stringify(await lines(e, 'plain', true))).not.toMatch(/secret|\.env/)
  })
  it('mode, type change and binary', async () => {
    const d = repo({ 's.sh': 'x\n', 't': 'text\n', 'b': 'a\0b' })
    chmodSync(join(d, 's.sh'), 0o755); rmSync(join(d, 't')); symlinkSync('s.sh', join(d, 't')); writeFileSync(join(d, 'b'), 'a\0c')
    expect(await lines(d, 's.sh')).toEqual([{ kind: '@', text: 'mode 100644 → 100755' }])
    expect(flat(await lines(d, 't'))).toEqual(['-text', '+s.sh', ' \\ No newline at end of file'])
    expect(await git.diff(d, 'b', false)).toEqual({ state: 'binary' })
  })
  it('merge conflicts: both changed, and one side deleted', async () => {
    const d = repo({ f: 'base\n', del: 'q\n' })
    sh(d, 'checkout', '-qb', 'o'); writeFileSync(join(d, 'f'), 'theirs\n'); writeFileSync(join(d, 'del'), 'theirs\n'); sh(d, 'commit', '-qam', 'o')
    sh(d, 'checkout', '-q', 'main'); writeFileSync(join(d, 'f'), 'ours\n'); sh(d, 'rm', '-q', 'del'); sh(d, 'commit', '-qam', 'm')
    expect(() => sh(d, 'merge', 'o')).toThrow()
    const l = await lines(d, 'f')
    expect(l[0]).toEqual({ kind: '@', text: 'Merge conflict' })
    expect(flat(l)).toEqual(expect.arrayContaining(['+<<<<<<< HEAD', ' ours', '+theirs']))
    expect(await lines(d, 'del')).toEqual([{ kind: '@', text: 'Merge conflict' }])
  })
  it('cuts at 256 KB', async () => {
    const d = repo()
    writeFileSync(join(d, 'big'), 'line of text\n'.repeat(60_000))
    const r = await git.diff(d, 'big', false)
    expect(r).toMatchObject({ state: 'ok', truncated: true })
    if (r.state === 'ok') { expect(r.lines.length).toBeGreaterThan(10_000); expect(r.lines.length).toBeLessThan(20_000) }
  })
  it('ignores config that would change the format or run a program', async () => {
    const d = repo()
    sh(d, 'config', 'diff.external', 'touch pwned'); sh(d, 'config', 'diff.noprefix', 'true'); sh(d, 'config', 'color.ui', 'always')
    writeFileSync(join(d, '.gitattributes'), '*.txt diff=evil\n'); sh(d, 'config', 'diff.evil.textconv', 'echo converted')
    writeFileSync(join(d, 'a.txt'), 'one\ntwo\n')
    const l = await lines(d, 'a.txt')
    expect(l[0].text).toMatch(/^@@ /)
    expect(flat(l)).toEqual([' one', ' two', '-three'])
  })
  it('refuses bad, hidden and unlisted paths, and a folder that is not a repo', async () => {
    const d = repo()
    writeFileSync(join(d, '.env'), 's')
    for (const p of ['.env', '', null, 5, 'a\0b', 'x'.repeat(5000)]) expect(await git.diff(d, p, false)).toEqual({ state: 'invalid' })
    expect(await git.diff(d, 'a.txt', 'yes')).toEqual({ state: 'invalid' })
    for (const p of ['a.txt', '../x', '/etc/hosts', '--output=x']) expect(await git.diff(d, p, false)).toEqual({ state: 'none' })
    const n = tmp(); mkdirSync(join(n, '.git'))
    expect(await git.diff(n, 'a', false)).toEqual({ state: 'unavailable' })
  })
})

it('counts: distinct paths and commits to push; an unreadable repo is absent; parallel calls share one run', async () => {
  const d = repo({ 'a.txt': '1\n', 'b.txt': '1\n' }), bare = tmp(), clean = repo(), empty = tmp()
  mkdirSync(join(empty, '.git'))
  sh(bare, 'init', '-q', '--bare'); sh(d, 'remote', 'add', 'origin', bare); sh(d, 'push', '-qu', 'origin', 'main')
  sh(d, 'commit', '-q', '--allow-empty', '-m', 'c2')
  writeFileSync(join(d, 'a.txt'), '2\n'); sh(d, 'add', 'a.txt'); writeFileSync(join(d, 'a.txt'), '3\n'); writeFileSync(join(d, 'new'), ''); writeFileSync(join(d, '.env'), '')
  const all = [['d', d], ['clean', clean], ['empty', empty]].map(([name, path]) => ({ root: 'r', name, path }))
  const [one, two] = await Promise.all([git.counts(all), git.counts(all)])
  expect(two).toBe(one)
  expect(one.sort((x, y) => x.name.localeCompare(y.name))).toEqual([{ root: 'r', name: 'clean', changed: 0, ahead: 0, behind: 0 }, { root: 'r', name: 'd', changed: 2, ahead: 1, behind: 0 }])
})

it('a file replaced by a folder: its diff leaves out what is in the folder', async () => {
  const d = repo({ cfg: 'old\n' })
  unlinkSync(join(d, 'cfg')); mkdirSync(join(d, 'cfg')); writeFileSync(join(d, 'cfg/.env'), 'SECRET=1\n'); writeFileSync(join(d, 'cfg/n.txt'), 'n\n')
  expect(flat(await lines(d, 'cfg'))).toEqual(['-old'])
  sh(d, 'add', '-A')
  expect(flat(await lines(d, 'cfg', true))).toEqual(['-old'])
  expect(flat(await lines(d, 'cfg/n.txt', true))).toEqual(['+n'])
})

it('counting changes runs no fsmonitor command from a repo’s config', async () => {
  const d = repo()
  const hook = join(tmp(), 'h.sh'), ran = hook + '.ran'
  writeFileSync(hook, `#!/bin/sh\ntouch '${ran}'\n`); chmodSync(hook, 0o755)
  sh(d, 'config', 'core.fsmonitor', hook)
  expect(await git.counts([{ root: 'r', name: 'n', path: d }])).toHaveLength(1)
  expect(existsSync(ran)).toBe(false)
})
it('counting changes runs no filter from a repo’s config, its includes or a submodule', async () => {
  const d = repo(), ran = join(tmp(), 'ran'), inc = join(tmp(), 'inc')
  expect(await git.counts([{ root: 'r', name: 'n', path: d }])).toHaveLength(1)
  writeFileSync(join(d, '.gitattributes'), '* filter=x\n'); writeFileSync(join(d, 'f.txt'), 'one\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'f')
  writeFileSync(join(d, 'f.txt'), 'two\n') // same size: git has to read it
  writeFileSync(inc, `[filter "x"]\n\tclean = touch '${ran}'; cat\n`)
  sh(d, 'config', 'include.path', inc)
  expect(await git.counts([{ root: 'r', name: 'n', path: d }])).toEqual([])
  expect(existsSync(ran)).toBe(false)

  const outer = repo()
  sh(outer, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', d, 'sub'); sh(outer, 'commit', '-qm', 'sub')
  sh(join(outer, 'sub'), 'config', 'include.path', inc)
  writeFileSync(join(outer, 'sub', 'f.txt'), 'two\n')
  expect(await git.counts([{ root: 'r', name: 'o', path: outer }])).toHaveLength(1)
  expect(existsSync(ran)).toBe(false)
}, 20_000)

describe('git.diffAll (All changes)', () => {
  it('staged, unstaged and untracked files each under a header; hidden files left out', async () => {
    const d = repo({ 'a.txt': '1\n', 'b.txt': 'x\n', '.env': 'KEY=old\n' })
    writeFileSync(join(d, 'a.txt'), '2\n'); sh(d, 'add', 'a.txt')
    writeFileSync(join(d, 'b.txt'), 'y\n')
    writeFileSync(join(d, 'new.txt'), 'n\n')
    writeFileSync(join(d, '.env'), 'KEY=SECRET\n'); writeFileSync(join(d, '.env.local'), 'SECRET2\n')
    const r = await git.diffAll(d)
    if (r.state !== 'ok') throw new Error(r.state)
    expect(r.lines.filter((l) => l.kind === '@' && !l.text.startsWith('@@')).map((l) => l.text)).toEqual(['a.txt', 'b.txt', 'new.txt'])
    expect(flat(r.lines)).toEqual(['-1', '+2', '-x', '+y', '+n'])
    expect(JSON.stringify(r)).not.toMatch(/SECRET|\.env/)
    expect(r.truncated).toBe(false)
  })
  it('nothing changed, a repo with no commit yet, and not a repo', async () => {
    expect(await git.diffAll(repo())).toEqual({ state: 'none' })
    const d = tmp()
    sh(d, 'init', '-q', '-b', 'main')
    writeFileSync(join(d, 's.txt'), 's\n'); sh(d, 'add', 's.txt'); writeFileSync(join(d, 'u.txt'), 'u\n')
    const r = await git.diffAll(d)
    expect(r.state === 'ok' && flat(r.lines)).toEqual(['+s', '+u'])
    expect(await git.diffAll(tmp())).toEqual({ state: 'unavailable' })
  })
})
