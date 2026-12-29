import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { copyName, createEntry, entryPath, moveEntries, nameError, renameEntry, trashEntries } from '../../src/main/fileOps'

// A throwaway repo, with a folder outside it that a link points to.
let repo: string, out: string
beforeEach(() => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'ac-ops-')))
  repo = join(base, 'repo'); out = join(base, 'out')
  mkdirSync(join(repo, 'src', 'deep'), { recursive: true }); mkdirSync(out)
  writeFileSync(join(repo, 'a.txt'), 'A'); writeFileSync(join(repo, 'src', 'm.ts'), 'M'); writeFileSync(join(repo, '.env'), 'SECRET')
  writeFileSync(join(out, 'secret.txt'), 'S')
  symlinkSync(out, join(repo, 'outlink')); symlinkSync(join(repo, 'a.txt'), join(repo, 'alink'))
})
const ok = (paths: string[]) => ({ ok: true, paths })
const bad = (r: unknown) => expect(r).toMatchObject({ ok: false })

describe('nameError', () => {
  it('refuses blank, dots, separators, long and hidden names', () => {
    for (const n of ['', '  ', '.', '..', 'a/b', 'a\\b', 'a:b', 'a\0', 'x'.repeat(256), '.env', '.ENV.local', '.git', 'node_modules', 'id_rsa', 'k.pem', 5, null]) expect(nameError(n), String(n)).not.toBeNull()
    for (const n of ['a.txt', '.gitignore', 'constructor', 'é', 'x'.repeat(255)]) expect(nameError(n), n).toBeNull()
    // letters that APFS folds onto a hidden name
    for (const n of ['.ſſh', '.ßh', 'credentialſ', 'node_moduleſ', 'id_rſa', '.awſ', 'secretſ.json']) expect(nameError(n), n).not.toBeNull()
    // control characters: never in a new name, allowed for one that already exists
    expect(nameError('a\nb', true)).not.toBeNull(); expect(nameError('a\nb')).toBeNull()
  })
})

describe('createEntry', () => {
  it('makes a file, a folder and nested folders, never over an existing entry', () => {
    expect(createEntry(repo, '', 'new.txt', 'file')).toEqual(ok(['new.txt']))
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('')
    expect(createEntry(repo, 'src', 'x/y/z.ts', 'file')).toEqual(ok(['src/x/y/z.ts']))
    expect(createEntry(repo, 'src', 'made/', 'dir')).toEqual(ok(['src/made']))
    expect(lstatSync(join(repo, 'src', 'made')).isDirectory()).toBe(true)
    bad(createEntry(repo, '', 'a.txt', 'file'))
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('A')
    bad(createEntry(repo, '', 'src', 'dir'))
    bad(createEntry(repo, '', 'a.txt/in.txt', 'file')) // a.txt is not a folder
  })
  it('stays inside the repo and off hidden names', () => {
    for (const [dir, name] of [['', '../x'], ['', '/abs'], ['..', 'x'], ['', '.env.local'], ['', 'sub/.git/config'], ['', 'node_modules/x'], ['.git', 'x'], ['outlink', 'x'], ['', 'outlink/x'], ['', 'alink/x'], ['nope', 'x'], ['', ''], ['', 5]] as [unknown, unknown][]) bad(createEntry(repo, dir, name, 'file'))
    bad(createEntry(repo, '', 'x', 'link'))
    expect(existsSync(join(out, 'x'))).toBe(false)
    expect(existsSync(join(repo, '..', 'x'))).toBe(false)
  })
})

describe('renameEntry', () => {
  it('renames in place, case-only too, and never onto a taken name', () => {
    expect(renameEntry(repo, 'src/m.ts', 'n.ts')).toEqual(ok(['src/n.ts']))
    expect(renameEntry(repo, 'a.txt', 'A.txt')).toEqual(ok(['A.txt']))
    expect(renameEntry(repo, 'A.txt', 'A.txt')).toEqual(ok(['A.txt']))
    bad(renameEntry(repo, 'A.txt', 'src'))
    expect(lstatSync(join(repo, 'src')).isDirectory()).toBe(true)
  })
  it('refuses hidden names, paths and missing entries; a link is renamed as the link', () => {
    for (const [p, n] of [['a.txt', '.env'], ['a.txt', 'b/c'], ['a.txt', '..'], ['.env', 'env.txt'], ['nope', 'x'], ['', 'x'], ['../out/secret.txt', 'x'], ['outlink/secret.txt', 'x'], [5, 'x']] as [unknown, unknown][]) bad(renameEntry(repo, p, n))
    expect(readFileSync(join(repo, '.env'), 'utf8')).toBe('SECRET')
    expect(renameEntry(repo, 'outlink', 'lnk')).toEqual(ok(['lnk']))
    expect(lstatSync(join(repo, 'lnk')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(out, 'secret.txt'))).toBe(true)
  })
})

describe('moveEntries', () => {
  it('moves into a folder, skips what is already there, and never replaces', () => {
    expect(moveEntries(repo, ['a.txt'], 'src', false)).toEqual(ok(['src/a.txt']))
    expect(moveEntries(repo, ['src/a.txt'], 'src', false)).toEqual(ok([]))
    writeFileSync(join(repo, 'm.ts'), 'TOP')
    expect(moveEntries(repo, ['m.ts'], 'src', false)).toMatchObject({ ok: false })
    expect(readFileSync(join(repo, 'src', 'm.ts'), 'utf8')).toBe('M')
    expect(moveEntries(repo, ['src/deep', 'src/a.txt'], '', false)).toEqual(ok(['deep', 'a.txt']))
  })
  it('copies with VS Code names, and a folder with what is in it', () => {
    expect(moveEntries(repo, ['a.txt'], '', true)).toEqual(ok(['a copy.txt']))
    expect(moveEntries(repo, ['a.txt'], '', true)).toEqual(ok(['a copy 2.txt']))
    expect(moveEntries(repo, ['a copy.txt'], '', true)).toEqual(ok(['a copy 3.txt']))
    expect(moveEntries(repo, ['src'], '', true)).toEqual(ok(['src copy']))
    expect(readFileSync(join(repo, 'src copy', 'm.ts'), 'utf8')).toBe('M')
    expect(moveEntries(repo, ['a.txt'], 'src', true)).toEqual(ok(['src/a.txt']))
    expect(copyName('.gitignore', false, 1)).toBe('.gitignore copy')
    expect(copyName('a.tar.gz', false, 2)).toBe('a.tar copy 2.gz')
  })
  it('refuses a folder into itself, the outside, hidden names and bad input; a link is copied as a link', () => {
    for (const [p, d] of [[['src'], 'src'], [['src'], 'src/deep'], [['a.txt'], 'outlink'], [['a.txt'], '..'], [['a.txt'], '.git'], [['.env'], 'src'], [['../out/secret.txt'], ''], [['outlink/secret.txt'], ''], [[], ''], ['a.txt', ''], [[5], '']] as [unknown, unknown][]) {
      bad(moveEntries(repo, p, d, false)); bad(moveEntries(repo, p, d, true))
    }
    bad(moveEntries(repo, ['a.txt'], 'src', 'yes'))
    bad(moveEntries(repo, Array(501).fill('a.txt'), 'src', true))
    expect(moveEntries(repo, ['outlink'], 'src', true)).toEqual(ok(['src/outlink']))
    expect(lstatSync(join(repo, 'src', 'outlink')).isSymbolicLink()).toBe(true)
    expect(moveEntries(repo, ['a.txt', 'nope', 'src/m.ts'], 'src/deep', false)).toMatchObject({ ok: false, paths: ['src/deep/a.txt'] })
    expect(existsSync(join(repo, 'src', 'm.ts'))).toBe(true)
  })
})

describe('links and case (security review)', () => {
  it('a linked folder inside the project is view-only too', () => {
    symlinkSync(join(repo, 'src'), join(repo, 'inlink'))
    bad(createEntry(repo, 'inlink', 'x.txt', 'file'))
    bad(renameEntry(repo, 'inlink/m.ts', 'n.ts'))
    bad(moveEntries(repo, ['a.txt'], 'inlink', false))
    bad(moveEntries(repo, ['inlink/m.ts'], '', true))
    expect(existsSync(join(repo, 'src', 'x.txt'))).toBe(false)
  })
  it('a folder is not copied or moved into itself under another spelling', () => {
    if (!existsSync(join(repo, 'SRC'))) return // case-sensitive disk: nothing to fold
    bad(moveEntries(repo, ['src'], 'SRC/deep', true))
    bad(moveEntries(repo, ['src'], 'SRC/deep', false))
    bad(moveEntries(repo, ['src'], 'SRC', true))
    expect(existsSync(join(repo, 'src', 'deep', 'src'))).toBe(false)
  })
})

describe('trashEntries and entryPath', () => {
  it('hands each top-most entry to the trash, as itself, and only confined ones', async () => {
    const bin: string[] = []
    const trash = async (abs: string) => { bin.push(abs); renameSync(abs, abs + '.gone') }
    expect(await trashEntries(repo, ['src', 'src/m.ts', 'outlink'], trash)).toEqual(ok(['src', 'outlink']))
    expect(bin).toEqual([join(repo, 'src'), join(repo, 'outlink')])
    expect(existsSync(join(out, 'secret.txt'))).toBe(true)
    for (const p of [['.env'], ['../out'], ['nope'], [''], [], 'a.txt', [5]] as unknown[]) bad(await trashEntries(repo, p, trash))
    expect(await trashEntries(repo, ['a.txt'], async () => { throw new Error('no') })).toMatchObject({ ok: false })
    expect(bin.length).toBe(2)
  })
  it('entryPath gives the real path, the repo for the top, and null for what is off limits', () => {
    expect(entryPath(repo, '')).toBe(repo)
    expect(entryPath(repo, 'src/m.ts')).toBe(join(repo, 'src', 'm.ts'))
    for (const p of ['.env', '../out', 'outlink/secret.txt', 'nope', 5]) expect(entryPath(repo, p)).toBeNull()
  })
})
