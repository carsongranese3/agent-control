import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { areaGrants, discoverProjects, resolveArea, resolveRepo, validRepoName, writeFile } from '../../src/main/repos'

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
    expect(discoverProjects('default', root).map((p) => p.name)).toEqual(['alpha', 'Beta', 'gamma', 'wt'])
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

describe('resolveArea', () => {
  const hq = realpathSync(mkdtempSync(join(tmpdir(), 'ac-area-')))
  mkdirSync(join(hq, 'writing', 'drafts'), { recursive: true })
  mkdirSync(join(hq, '.claude'))
  mkdirSync(join(hq, 'node_modules'))
  writeFileSync(join(hq, 'CLAUDE.md'), 'x')
  symlinkSync(realpathSync(tmpdir()), join(hq, 'out'))
  symlinkSync(join(hq, 'writing'), join(hq, 'alias'))
  it('takes only a real, non-hidden folder directly in HQ', () => {
    expect(resolveArea(hq, 'writing')).toEqual({ ok: true, path: join(hq, 'writing') })
    expect(resolveArea(hq, 'nope')).toEqual({ ok: false, code: 'REPO_GONE' })
    for (const n of ['', '..', 'writing/drafts', '.claude', 'node_modules', 'CLAUDE.md', 'out', 'alias', hq, 5]) expect(resolveArea(hq, n)).toEqual({ ok: false, code: 'INVALID_REPO' })
  })
})

import { chmodSync } from 'node:fs'
import { basename } from 'node:path'
import { isHidden, listDir, readFile } from '../../src/main/repos'

describe('one-project root', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'ac-one-')))
  const root = join(base, '.dotrepo')
  mkdirSync(join(root, '.git'), { recursive: true })
  mkdirSync(join(root, 'child', '.git'), { recursive: true })
  it('yields exactly one project, named by basename, even with a leading dot', () => {
    const p = discoverProjects('r1', root)
    expect(p.map((x) => [x.root, x.name])).toEqual([['r1', basename(root)]])
    expect(resolveRepo(root, '.dotrepo')).toEqual({ ok: true, path: root })
    expect(resolveRepo(root, 'child')).toEqual({ ok: false, code: 'INVALID_REPO' })
  })
})

describe('hidden list', () => {
  it.each(['.git', 'NODE_MODULES', '.netrc', '.npmrc', '.env', '.env.local', '.envrc', 'id_rsa', 'id_ed25519.pub', 'ID_ECDSA', 'a.pem', 'x.KEY', 'a.p12', 'a.pfx', 'a.jks', 'a.keystore', 'a.ppk', '.ssh', '.AWS', '.gnupg', '.docker', '.pypirc', '.git-credentials', 'credentials', 'Credentials.json', 'secrets.yml', 'a.p8', 'b.KDBX', '.mcp.json', '.claude.json', 'shell-snapshots', 'session-env', 'paste-cache'])('hides %s', (n) => expect(isHidden(n)).toBe(true))
  it.each(['.github', '.gitignore', 'README.md', 'id_rsa_notes', 'keyboard.ts', 'environment.ts', 'secrets', 'my-credentials.txt', 'ssh.md'])('shows %s', (n) => expect(isHidden(n)).toBe(false))
})

describe('listDir / readFile', () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'ac-files-')))
  const out = realpathSync(mkdtempSync(join(tmpdir(), 'ac-filesout-')))
  mkdirSync(join(repo, '.git'))
  mkdirSync(join(repo, 'src'))
  mkdirSync(join(repo, 'Zed'))
  mkdirSync(join(repo, 'node_modules'))
  writeFileSync(join(repo, 'b.txt'), 'hello')
  writeFileSync(join(repo, 'A.txt'), 'a')
  writeFileSync(join(repo, '.env'), 'SECRET=1')
  writeFileSync(join(repo, '.gitignore'), 'x')
  writeFileSync(join(repo, 'bin.dat'), Buffer.from([1, 2, 0, 3]))
  writeFileSync(join(repo, 'big.txt'), 'x'.repeat(262144 + 10))
  writeFileSync(join(repo, 'exact.txt'), 'x'.repeat(262144))
  writeFileSync(join(repo, 'src', 'm.ts'), 'ok')
  writeFileSync(join(out, 'secret.txt'), 'nope')
  symlinkSync(out, join(repo, 'outdir'))
  symlinkSync(join(out, 'secret.txt'), join(repo, 'outfile'))
  symlinkSync(join(repo, '.env'), join(repo, 'envlink'))
  symlinkSync(join(repo, 'src'), join(repo, 'srclink'))
  symlinkSync(join(repo, 'nothing'), join(repo, 'broken'))

  it('lists dirs first then files, case-insensitive, hidden removed, symlink kinds', () => {
    const l = listDir(repo, '')
    expect(l.state).toBe('ok')
    if (l.state !== 'ok') return
    expect(l.entries.map((e) => e.name)).not.toContain('.env')
    expect(l.entries.map((e) => e.name)).not.toContain('node_modules')
    expect(l.entries.map((e) => e.name)).not.toContain('.git')
    const by = Object.fromEntries(l.entries.map((e) => [e.name, e]))
    expect(by.srclink).toEqual({ name: 'srclink', kind: 'dir', isSymlink: true })
    expect(by.broken).toEqual({ name: 'broken', kind: 'file', isSymlink: true })
    expect(by['.gitignore'].kind).toBe('file')
    const kinds = l.entries.map((e) => e.kind)
    expect(kinds.join(',')).toMatch(/^(dir,)+(file,)*file$/)
    const dirs = l.entries.filter((e) => e.kind === 'dir').map((e) => e.name)
    expect(dirs).toEqual(['outdir', 'src', 'srclink', 'Zed'])
  })
  it('sorts numbers inside names in number order', () => {
    const d = join(repo, 'nums')
    mkdirSync(d)
    for (const n of ['a10.txt', 'a2.txt', 'A1.txt']) writeFileSync(join(d, n), '')
    const l = listDir(repo, 'nums')
    expect(l.state === 'ok' && l.entries.map((e) => e.name)).toEqual(['A1.txt', 'a2.txt', 'a10.txt'])
  })
  it('caps at 1,000 entries and reports truncated', () => {
    const d = join(repo, 'many')
    mkdirSync(d)
    for (let i = 0; i < 1005; i++) writeFileSync(join(d, `f${i}`), '')
    const l = listDir(repo, 'many')
    expect(l.state === 'ok' && l.entries.length === 1000 && l.truncated === 5).toBe(true)
  })
  it('rejects bad paths as invalid', () => {
    for (const p of ['..', '../x', 'src/../..', '/etc', '/', 'a//b', 'a\\b', 'a\0b', './src', 'src/', '.git', 'src/.env', 'NODE_MODULES', 5, null, 'x'.repeat(4097)])
      expect(listDir(repo, p), String(p)).toEqual({ state: 'invalid' })
    for (const p of ['', '..', '/etc/passwd', 'a\0', '.env', 'src/../b.txt', 'envlink', 5]) expect(readFile(repo, p), String(p)).toEqual({ state: 'invalid' })
  })
  it('symlink escape is outside; link to a hidden file is invalid', () => {
    expect(listDir(repo, 'outdir')).toEqual({ state: 'outside' })
    expect(readFile(repo, 'outfile')).toEqual({ state: 'outside' })
    expect(readFile(repo, 'outdir/secret.txt')).toEqual({ state: 'outside' })
  })
  it('gone / not a directory / not a regular file', () => {
    expect(listDir(repo, 'nope')).toEqual({ state: 'gone' })
    expect(listDir(repo, 'b.txt')).toEqual({ state: 'gone' })
    expect(readFile(repo, 'nope.txt')).toEqual({ state: 'gone' })
    expect(readFile(repo, 'src')).toEqual({ state: 'unreadable' })
  })
  it('unreadable on EACCES', () => {
    const f = join(repo, 'locked.txt')
    writeFileSync(f, 'x')
    chmodSync(f, 0)
    if (process.getuid?.() !== 0) expect(readFile(repo, 'locked.txt')).toEqual({ state: 'unreadable' })
  })
  it('reads text, sniffs binary, truncates at 256 KiB', () => {
    expect(readFile(repo, 'b.txt')).toEqual({ state: 'text', text: 'hello', truncated: false })
    expect(readFile(repo, 'src/m.ts')).toEqual({ state: 'text', text: 'ok', truncated: false })
    expect(readFile(repo, 'bin.dat')).toEqual({ state: 'binary' })
    const big = readFile(repo, 'big.txt')
    expect(big.state === 'text' && big.text.length === 262144 && big.truncated).toBe(true)
    const exact = readFile(repo, 'exact.txt')
    expect(exact.state === 'text' && exact.truncated).toBe(false)
  })
})

describe('readFile images', () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'ac-img-')))
  writeFileSync(join(d, 'a.PNG'), Buffer.from([1, 2, 3]))
  writeFileSync(join(d, 'b.svg'), '<svg/>')
  writeFileSync(join(d, 'big.png'), Buffer.alloc(10 * 1024 * 1024 + 1))
  it('returns base64 with a mime', () => {
    expect(readFile(d, 'a.PNG')).toEqual({ state: 'image', mime: 'image/png', data: 'AQID' })
    expect(readFile(d, 'b.svg')).toEqual({ state: 'image', mime: 'image/svg+xml', data: Buffer.from('<svg/>').toString('base64') })
  })
  it('over 10 MB stays binary', () => expect(readFile(d, 'big.png')).toEqual({ state: 'binary' }))
})

describe('writeFile', () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'ac-write-')))
  const out = realpathSync(mkdtempSync(join(tmpdir(), 'ac-wout-')))
  writeFileSync(join(d, 'a.md'), 'old')
  writeFileSync(join(d, '.env'), 'S=1')
  writeFileSync(join(d, 'p.png'), 'x')
  writeFileSync(join(d, 'bin.dat'), Buffer.from([65, 0, 66]))
  writeFileSync(join(out, 'x.txt'), 'outside')
  symlinkSync(join(out, 'x.txt'), join(d, 'esc.txt'))
  const bad = (rel: unknown, text: unknown = 'new') => expect(writeFile(d, rel, text).ok).toBe(false)
  it('writes text over an existing file', () => {
    expect(writeFile(d, 'a.md', 'new')).toEqual({ ok: true })
    expect(readFileSync(join(d, 'a.md'), 'utf8')).toBe('new')
  })
  it('refuses hidden, traversal, escaping symlink, missing, image, binary', () => {
    for (const r of ['.env', '../x', 'esc.txt', 'nope.txt', 'p.png', 'bin.dat']) bad(r)
    expect(readFileSync(join(out, 'x.txt'), 'utf8')).toBe('outside')
    expect(existsSync(join(d, 'nope.txt'))).toBe(false)
  })
  it('refuses non-string and over 1 MiB text', () => {
    bad('a.md', 5)
    bad('a.md', 'x'.repeat(1_048_577))
    expect(writeFile(d, 'a.md', 'x'.repeat(1_048_576)).ok).toBe(true)
  })
  it('with a base: saves only over the text the edit started from; without one it overwrites', () => {
    const now = () => readFileSync(join(d, 'c.md'), 'utf8')
    writeFileSync(join(d, 'c.md'), 'one é')
    expect(writeFile(d, 'c.md', 'two', 'one é')).toEqual({ ok: true })
    writeFileSync(join(d, 'c.md'), 'theirs')
    expect(writeFile(d, 'c.md', 'mine', 'two')).toMatchObject({ ok: false, conflict: true })
    expect(writeFile(d, 'c.md', 'mine', 5).ok).toBe(false)
    expect(now()).toBe('theirs')
    expect(writeFile(d, 'c.md', 'mine')).toEqual({ ok: true })
    expect(now()).toBe('mine')
    const big = 'x'.repeat(400_000) // past the 256 KB preview limit: still saves again and again
    expect(writeFile(d, 'c.md', big, 'mine').ok).toBe(true)
    expect(writeFile(d, 'c.md', big + 'y', big).ok).toBe(true)
  })
})

describe('HQ area grants', () => {
  const hq = realpathSync(mkdtempSync(join(tmpdir(), 'ac-hq-')))
  const real = realpathSync(mkdtempSync(join(tmpdir(), 'ac-area-')))
  const other = realpathSync(mkdtempSync(join(tmpdir(), 'ac-other-')))
  mkdirSync(join(real, 'Gift Ideas'))
  writeFileSync(join(real, 'Gift Ideas', 'mom.md'), 'scarf')
  mkdirSync(join(real, '.ssh'))
  writeFileSync(join(real, '.ssh', 'id'), 'k')
  writeFileSync(join(other, 'secret.md'), 's')
  mkdirSync(join(hq, 'area', '.claude'), { recursive: true })
  writeFileSync(join(hq, 'area', '.claude', 'settings.json'), JSON.stringify({ permissions: { additionalDirectories: [real, 'relative', '/', 5] } }))
  symlinkSync(join(real, 'Gift Ideas'), join(hq, 'area', 'Gift Ideas'))
  symlinkSync(other, join(hq, 'area', 'Other'))
  symlinkSync(join(real, '.ssh'), join(hq, 'area', 'keys'))

  it('reads only absolute, existing, non-root grants of the path\'s own area', () => {
    expect(areaGrants(hq, 'area/Gift Ideas')).toEqual([real])
    expect(areaGrants(hq, '')).toEqual([])
    expect(areaGrants(hq, 'nope/x')).toEqual([])
  })
  it('drops grants that hold HQ or home, and oversized settings', () => {
    writeFileSync(join(hq, 'area', '.claude', 'settings.json'), JSON.stringify({ permissions: { additionalDirectories: [real, hq, join(hq, '..'), homedir()] } }))
    expect(areaGrants(hq, 'area/x')).toEqual([real])
    writeFileSync(join(hq, 'area', '.claude', 'settings.json'), JSON.stringify({ permissions: { additionalDirectories: [real] }, pad: 'x'.repeat(70000) }))
    expect(areaGrants(hq, 'area/x')).toEqual([])
    writeFileSync(join(hq, 'area', '.claude', 'settings.json'), JSON.stringify({ permissions: { additionalDirectories: [real] } }))
  })
  it('follows a link into a granted folder, view only', () => {
    const g = areaGrants(hq, 'area/Gift Ideas')
    expect(listDir(hq, 'area/Gift Ideas', g)).toMatchObject({ state: 'ok', entries: [{ name: 'mom.md' }] })
    expect(readFile(hq, 'area/Gift Ideas/mom.md', g)).toMatchObject({ state: 'text', text: 'scarf' })
    expect(listDir(hq, 'area/Gift Ideas')).toEqual({ state: 'outside' }) // no grants = the strict rule
    expect(writeFile(hq, 'area/Gift Ideas/mom.md', 'x')).toMatchObject({ ok: false, message: "Can't save: linked folders are view-only." })
  })
  it('refuses links to ungranted folders and hidden folders inside a grant', () => {
    expect(listDir(hq, 'area/Other', areaGrants(hq, 'area/Other'))).toEqual({ state: 'outside' })
    expect(listDir(hq, 'area/keys', areaGrants(hq, 'area/keys'))).toEqual({ state: 'invalid' })
  })
  it('previews images and truncates large files inside a grant; a removed grant closes the link', () => {
    writeFileSync(join(real, 'p.png'), Buffer.from([137, 80, 78, 71, 0, 1]))
    writeFileSync(join(real, 'big.txt'), 'a'.repeat(300000))
    symlinkSync(join(real, 'p.png'), join(hq, 'area', 'p.png'))
    symlinkSync(join(real, 'big.txt'), join(hq, 'area', 'big.txt'))
    expect(readFile(hq, 'area/p.png', areaGrants(hq, 'area/p.png'))).toMatchObject({ state: 'image', mime: 'image/png' })
    expect(readFile(hq, 'area/big.txt', areaGrants(hq, 'area/big.txt'))).toMatchObject({ state: 'text', truncated: true })
    const gone = realpathSync(mkdtempSync(join(tmpdir(), 'ac-gone-')))
    writeFileSync(join(hq, 'area', '.claude', 'settings.json'), JSON.stringify({ permissions: { additionalDirectories: [gone] } }))
    rmSync(gone, { recursive: true })
    expect(areaGrants(hq, 'area/p.png')).toEqual([])
    expect(readFile(hq, 'area/p.png', areaGrants(hq, 'area/p.png'))).toEqual({ state: 'outside' })
  })
})
