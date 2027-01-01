// Round five D (specs/round-five.md): Go to file's list and ranking, the preview's find and line helpers, Open in default app's rules.
// Everything on disk is a throwaway folder in the temp dir.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openablePath } from '../../src/main/fileOps'
import { createGit } from '../../src/main/git'
import { matchOffsets, splitLines } from '../../src/renderer/findText'
import { FILE_CAP, rankFiles } from '../../src/renderer/searchRank'
import { openable } from '../../src/shared/openable'

const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x', HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null' }
const git = createGit({ ready: Promise.resolve(), env: () => env })
const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env, encoding: 'utf8', stdio: 'pipe' })
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'ac-r5d-')))
const put = (d: string, f: string, t = 'x') => { mkdirSync(join(d, f, '..'), { recursive: true }); writeFileSync(join(d, f), t) }

describe('listFiles', () => {
  it('lists tracked and untracked files, never ignored or hidden ones', async () => {
    const d = tmp()
    sh(d, 'init', '-q', '-b', 'main')
    for (const f of ['src/renderer/Board.tsx', 'README.md', '.gitignore', '.env', 'keys/id_rsa', 'secrets.json']) put(d, f, f === '.gitignore' ? 'node_modules\ndist/\n' : 'x')
    sh(d, 'add', '-A', '-f'); sh(d, 'commit', '-qm', 'c1')
    for (const f of ['new.txt', 'odd\nname.txt', 'node_modules/x/index.js', 'dist/out.js', '.env.local', 'src/.ssh/config']) put(d, f)
    expect((await git.listFiles(d)).sort()).toEqual(['.gitignore', 'README.md', 'new.txt', 'odd\nname.txt', 'src/renderer/Board.tsx'])
  })
  it('lists a tracked file once while it has a merge conflict', async () => {
    const d = tmp()
    sh(d, 'init', '-q', '-b', 'main')
    put(d, 'a.txt', 'one\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'c1')
    sh(d, 'checkout', '-q', '-b', 'side'); put(d, 'a.txt', 'side\n'); sh(d, 'commit', '-qam', 'side')
    sh(d, 'checkout', '-q', 'main'); put(d, 'a.txt', 'main\n'); sh(d, 'commit', '-qam', 'main')
    try { sh(d, 'merge', 'side') } catch { /* the conflict is the point */ }
    expect(await git.listFiles(d)).toEqual(['a.txt'])
  })
  it('gives nothing for a folder that is not a git repo, or is only inside one', async () => {
    const d = tmp()
    put(d, 'a.txt')
    expect(await git.listFiles(d)).toEqual([])
    sh(d, 'init', '-q', '-b', 'main')
    put(d, 'sub/b.txt')
    expect(await git.listFiles(join(d, 'sub'))).toEqual([])
    expect(await git.listFiles(join(d, 'gone'))).toEqual([])
  })
})

describe('rankFiles', () => {
  const paths = ['docs/board-notes/readme.md', 'src/renderer/Board.tsx', 'src/renderer/Keyboard.tsx', 'src/main/index.ts', 'tests/board.test.ts']
  it('finds part of a name in any case, names that start with it first, then shorter paths', () => {
    expect(rankFiles(paths, 'boa')).toEqual(['tests/board.test.ts', 'src/renderer/Board.tsx', 'src/renderer/Keyboard.tsx', 'docs/board-notes/readme.md'])
    expect(rankFiles(paths, 'RENDERER/BOARD')).toEqual(['src/renderer/Board.tsx'])
  })
  it('needs every word, anywhere in the path', () => {
    expect(rankFiles(paths, 'index main')).toEqual(['src/main/index.ts'])
    expect(rankFiles(paths, 'index zzz')).toEqual([])
  })
  it('shows at most 50, the first ones for an empty box', () => {
    const many = Array.from({ length: 80 }, (_, i) => `f${i}.ts`)
    expect(rankFiles(many, ' ')).toEqual(many.slice(0, FILE_CAP))
    expect(rankFiles(many, 'f')).toHaveLength(50)
  })
})

describe('openablePath', () => {
  const d = tmp(), out = tmp()
  for (const f of ['a.pdf', 'Deck.PPTX', 'sub/song.mp3', 'run.command', 'tool.sh', 'zip.zip', 'noext', 'secrets.pdf', '.env.csv', 'talk.key']) put(d, f)
  mkdirSync(join(d, 'Thing.app')); mkdirSync(join(d, 'folder.pdf'))
  put(out, 'far.pdf')
  symlinkSync(join(out, 'far.pdf'), join(d, 'out.pdf'))
  symlinkSync(join(d, 'run.command'), join(d, 'sneaky.pdf'))
  symlinkSync(join(d, 'a.pdf'), join(d, 'link.pdf'))
  it('gives the real path of a document or media file, whatever the case of its extension', () => {
    expect(openablePath(d, 'a.pdf')).toBe(join(d, 'a.pdf'))
    expect(openablePath(d, 'Deck.PPTX')).toBe(join(d, 'Deck.PPTX'))
    expect(openablePath(d, 'sub/song.mp3')).toBe(join(d, 'sub/song.mp3'))
    expect(openablePath(d, 'link.pdf')).toBe(join(d, 'a.pdf'))
  })
  it('refuses scripts, apps, archives, folders and files without an extension', () => {
    for (const f of ['run.command', 'tool.sh', 'zip.zip', 'noext', 'Thing.app', 'folder.pdf', 'gone.pdf']) expect(openablePath(d, f), f).toBeNull()
  })
  it('refuses hidden names, paths that leave the folder and links that lead out or to another kind', () => {
    for (const f of ['secrets.pdf', '.env.csv', 'talk.key', '../a.pdf', `${d}/a.pdf`, 'sub/../a.pdf', '', 'out.pdf', 'sneaky.pdf', 7, null]) expect(openablePath(d, f), String(f)).toBeNull()
  })
  it('the list itself goes by the last extension only', () => {
    expect(['x.pdf', 'a/b.MOV', 'a.tar.csv'].every(openable)).toBe(true)
    expect(['x.pdf.command', 'pdf', '.pdf', 'a.pdf/b', 'x.app', 'x.pdfx'].some(openable)).toBe(false)
  })
})

describe('preview helpers', () => {
  it('splitLines closes and reopens the spans a line break cuts through', () => {
    expect(splitLines('<span class="a">x</span> y')).toEqual(['<span class="a">x</span> y'])
    expect(splitLines('<span class="c">/* a\n<span class="d">b</span>\nc */</span>\nz')).toEqual([
      '<span class="c">/* a</span>', '<span class="c"><span class="d">b</span></span>', '<span class="c">c */</span>', 'z'
    ])
  })
  it('matchOffsets finds every occurrence in any case, without overlap', () => {
    expect(matchOffsets('Foo foo\nFOO', 'foo')).toEqual([0, 4, 8])
    expect(matchOffsets('aaaa', 'aa')).toEqual([0, 2])
    expect(matchOffsets('abc', '')).toEqual([])
    expect(matchOffsets('abc', 'zz')).toEqual([])
  })
})
