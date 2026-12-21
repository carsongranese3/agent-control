import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listEntryItems } from '../../src/main/repos'

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'ac-items-')))
const put = (f: string, text: string) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text) }

describe('listEntryItems skills', () => {
  const d = tmp()
  put(join(d, 'plain/SKILL.md'), '# no frontmatter')
  put(join(d, 'fm/SKILL.md'), '---\nname: "Fancy"\ndescription: \'Does it\'\n---\nbody')
  put(join(d, 'block/SKILL.md'), '---\ndescription: >\n  line one\n  line two\nname: blk\n---\n')
  put(join(d, 'long/SKILL.md'), `---\ndescription: ${'x'.repeat(400)}\n---\n`)
  put(join(d, '.env/SKILL.md'), '---\nname: secret\n---\n')
  mkdirSync(join(d, 'empty'))
  const items = listEntryItems('skills', d)
  it('lists skills sorted, skipping hidden and folders without SKILL.md', () => {
    expect(items.map((i) => i.name)).toEqual(['blk', 'Fancy', 'long', 'plain'])
  })
  it('reads frontmatter', () => {
    expect(items.find((i) => i.name === 'Fancy')).toEqual({ name: 'Fancy', description: 'Does it', file: 'fm/SKILL.md', group: null })
    expect(items.find((i) => i.name === 'blk')?.description).toBe('line one line two')
    expect(items.find((i) => i.name === 'plain')).toEqual({ name: 'plain', description: null, file: 'plain/SKILL.md', group: null })
  })
  it('cuts descriptions to 300 chars', () => expect(items.find((i) => i.name === 'long')?.description).toHaveLength(300))
  it('rejects other kinds and missing folders', () => {
    expect(listEntryItems('claude', d)).toEqual([])
    expect(listEntryItems('skills', join(d, 'nope'))).toEqual([])
  })
})

describe('listEntryItems agents', () => {
  const d = tmp()
  put(join(d, 'top.md'), '---\nname: Top\ndescription: t\n---\n')
  put(join(d, 'shared/qa.md'), '# qa')
  put(join(d, 'shared/README.md'), '# skip')
  put(join(d, 'README.md'), '# skip')
  put(join(d, 'shared/notes.txt'), 'x')
  it('skips a symlinked subfolder that points outside', () => {
    const o = tmp()
    put(join(o, 'evil.md'), '# x')
    symlinkSync(o, join(d, 'linked'))
    expect(listEntryItems('agents', d).map((i) => i.name)).not.toContain('evil')
  })
  it('keeps the group for an agent symlinked outside', () => {
    const o = tmp()
    const d = tmp()
    put(join(o, 'x.md'), '# x')
    mkdirSync(join(d, 'team'))
    symlinkSync(join(o, 'x.md'), join(d, 'team/x.md'))
    expect(listEntryItems('agents', d).find((i) => i.name === 'x')).toEqual({ name: 'x', description: null, file: null, group: 'team' })
  })
  it('lists top-level and one level down, skips README', () => {
    expect(listEntryItems('agents', d)).toEqual([
      { name: 'qa', description: null, file: 'shared/qa.md', group: 'shared' },
      { name: 'Top', description: 't', file: 'top.md', group: null },
    ])
  })
})

describe('listEntryItems plugins', () => {
  const d = tmp()
  const out = tmp()
  put(join(d, 'cache/a/1/.claude-plugin/plugin.json'), '{"description":"Plugin A"}')
  put(join(d, 'cache/a/2/.claude-plugin/plugin.json'), '{"description":"Project A"}')
  put(join(out, '.claude-plugin/plugin.json'), '{"description":"elsewhere"}')
  mkdirSync(join(d, 'cache/gone'), { recursive: true })
  symlinkSync(out, join(d, 'cache/link'))
  const reg = (plugins: object) => put(join(d, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }))
  it('prefers user scope, nulls file outside the folder or missing', () => {
    reg({
      'a@m': [{ scope: 'project', installPath: join(d, 'cache/a/2') }, { scope: 'user', installPath: join(d, 'cache/a/1') }],
      'out@m': [{ scope: 'user', installPath: out }],
      'link@m': [{ scope: 'user', installPath: join(d, 'cache/link') }],
      'gone@m': [{ scope: 'user', installPath: join(d, 'cache/gone') }],
    })
    expect(listEntryItems('plugins', d)).toEqual([
      { name: 'a', description: 'Plugin A', file: 'cache/a/1/.claude-plugin/plugin.json', group: null },
      { name: 'gone', description: null, file: null, group: null },
      { name: 'link', description: null, file: null, group: null },
      { name: 'out', description: null, file: null, group: null },
    ])
  })
  it('gives file null for relative or non-string installPath, and cleans the name', () => {
    reg({ 'rel@m': [{ scope: 'user', installPath: 'cache/a/1' }], 'num@m': [{ installPath: 5 }], 'a\nb@m': [{ scope: 'user' }] })
    expect(listEntryItems('plugins', d)).toEqual([
      { name: 'a b', description: null, file: null, group: null },
      { name: 'num', description: null, file: null, group: null },
      { name: 'rel', description: null, file: null, group: null },
    ])
  })
  it('drops only the last @marketplace; a key with no name before it stays whole', () => {
    reg({ plain: [{ scope: 'user' }], '@scope/p@m': [{ scope: 'user' }], '@m': [{ scope: 'user' }] })
    expect(listEntryItems('plugins', d).map((i) => i.name)).toEqual(['@m', '@scope/p', 'plain'])
  })
  it('returns [] for corrupt or missing json', () => {
    put(join(d, 'installed_plugins.json'), '{nope')
    expect(listEntryItems('plugins', d)).toEqual([])
    expect(listEntryItems('plugins', tmp())).toEqual([])
  })
})

describe('listEntryItems hq', () => {
  const d = tmp()
  put(join(d, 'CLAUDE.md'), '# HQ')
  put(join(d, 'school/CLAUDE.md'), '# School\nPath: /x\nPurpose:  Schoolwork  and records.\nCheckup tasks: none\nLast reviewed: never\n')
  put(join(d, 'writing/CLAUDE.md'), '# Writing\nPurpose: Posts.\nLast reviewed: 2026-12-18\n')
  put(join(d, 'odd/CLAUDE.md'), '# Odd\nLast reviewed: soon\n')
  mkdirSync(join(d, 'bare'))
  mkdirSync(join(d, '.claude'))
  const out = tmp()
  symlinkSync(out, join(d, 'linked-out'))
  const items = listEntryItems('hq', d)
  it('lists area folders only, sorted, skipping dot folders, files and folders linked out', () => {
    expect(items.map((i) => i.name)).toEqual(['bare', 'odd', 'school', 'writing'])
  })
  it('reads Purpose and Last reviewed', () => {
    expect(items.find((i) => i.name === 'school')).toEqual({ name: 'school', description: 'Schoolwork and records.', file: 'school/CLAUDE.md', group: null, reviewed: 'never' })
    expect(items.find((i) => i.name === 'writing')?.reviewed).toBe('2026-12-18')
    expect(items.find((i) => i.name === 'odd')).toMatchObject({ description: null, reviewed: null })
    expect(items.find((i) => i.name === 'bare')).toEqual({ name: 'bare', description: null, file: null, group: null, reviewed: null })
  })
})
