import { describe, expect, it } from 'vitest'
import { matchLocal, normaliseGitHubUrl, originFromConfig, validateLists, validateRepos } from '../../src/main/github'

describe('normaliseGitHubUrl (GH-AC15)', () => {
  it('maps the four forms, with/without .git and trailing slash, any case', () => {
    for (const u of ['https://github.com/Me/Alpha', 'https://github.com/Me/Alpha.git', 'https://github.com/Me/Alpha/', 'https://user@github.com/ME/alpha.git',
      'git@github.com:Me/Alpha.git', 'git@github.com:me/alpha', 'ssh://git@github.com/me/Alpha.git', 'ssh://git@github.com/me/alpha/', 'HTTPS://GitHub.com/me/alpha']) {
      expect(normaliseGitHubUrl(u), u).toBe('me/alpha')
    }
  })
  it('keeps dots in names', () => expect(normaliseGitHubUrl('git@github.com:me/a.b.git')).toBe('me/a.b'))
  it('returns null for other hosts, paths and junk', () => {
    for (const u of ['https://gitlab.com/me/alpha', 'git@gitlab.com:me/alpha.git', '/Users/me/alpha', '../alpha', '', 'junk', 'https://github.com/me', 'https://github.com.evil.com/me/a', null, 5]) {
      expect(normaliseGitHubUrl(u), String(u)).toBeNull()
    }
  })
  it('reads the origin url from a config', () => {
    expect(originFromConfig('[core]\n\turl = https://github.com/x/y\n[remote "upstream"]\n\turl = https://github.com/a/b\n[remote "origin"]\n\turl = git@github.com:Me/Alpha.git\n')).toBe('me/alpha')
    expect(originFromConfig('[remote "origin"]\n\tfetch = x\n[branch "m"]\n\turl = https://github.com/a/b\n')).toBeNull()
  })
})

describe('matchLocal (GH-AC16)', () => {
  const ok = { rootOk: true, exists: (n: string) => ['alpha', 'beta2', 'gamma', 'delta', 'notes', 'Omega'].includes(n) }
  const projects = [
    { name: 'alpha', origin: 'me/alpha' }, { name: 'beta2', origin: 'me/beta' }, { name: 'gamma', origin: null }, { name: 'delta', origin: 'someone/delta' }
  ]
  const r = (name: string) => ({ nameWithOwner: `me/${name}`, name })
  it('rule 2: origin match, folder name may differ', () => {
    expect(matchLocal(r('alpha'), projects, ok)).toEqual({ local: 'alpha', blocked: null })
    expect(matchLocal(r('Alpha'), projects, ok).local).toBe('alpha')
    expect(matchLocal(r('beta'), projects, ok).local).toBe('beta2')
  })
  it('rule 2: several matches prefer the same folder name, else first by name', () => {
    const ps = [{ name: 'a-copy', origin: 'me/a' }, { name: 'A', origin: 'me/a' }, { name: 'z', origin: 'me/a' }]
    expect(matchLocal(r('a'), ps, ok).local).toBe('A')
    expect(matchLocal(r('a'), ps.filter((p) => p.name !== 'A'), ok).local).toBe('a-copy')
  })
  it('rule 3: same folder name and no GitHub origin', () => {
    expect(matchLocal(r('gamma'), projects, ok)).toEqual({ local: 'gamma', blocked: null })
  })
  it('rule 4: not local; folder_exists for another origin or a plain folder (case-insensitive fs via exists)', () => {
    expect(matchLocal(r('delta'), projects, ok)).toEqual({ local: null, blocked: 'folder_exists' })
    expect(matchLocal(r('notes'), projects, ok)).toEqual({ local: null, blocked: 'folder_exists' })
    expect(matchLocal(r('omega'), projects, { ...ok, exists: () => false })).toEqual({ local: null, blocked: null })
  })
  it('hidden_name and root_unavailable', () => {
    expect(matchLocal(r('.github'), projects, ok)).toEqual({ local: null, blocked: 'hidden_name' })
    expect(matchLocal(r('omega'), [], { rootOk: false, exists: () => false })).toEqual({ local: null, blocked: 'root_unavailable' })
  })
})

describe('validateRepos (GH-AC17)', () => {
  const good = { name: 'a', nameWithOwner: 'me/a', description: 'hi', isPrivate: false, isFork: false, isArchived: false, pushedAt: '2026-01-02T03:04:05Z' }
  it('keeps good items, converts pushedAt, null for never pushed', () => {
    const [x, y] = validateRepos([good, { ...good, name: 'b', nameWithOwner: 'me/b', description: null, pushedAt: null }])!
    expect(x.pushedAt).toBe(Date.parse('2026-01-02T03:04:05Z'))
    expect(y).toMatchObject({ description: null, pushedAt: null })
    expect(validateRepos([{ ...good, pushedAt: '0001-01-01T00:00:00Z' }])![0].pushedAt).toBeNull()
  })
  it('drops bad nameWithOwner, name mismatch and non-string fields', () => {
    const bad = [{ ...good, nameWithOwner: 'me/../x' }, { ...good, nameWithOwner: 'a/b/c' }, { ...good, nameWithOwner: 'me/b' }, { ...good, name: 5 },
      { ...good, description: 5 }, { ...good, isPrivate: 'no' }, { ...good, pushedAt: 7 }, null, 'x', { ...good, nameWithOwner: 'me/a b', name: 'a b' }]
    expect(validateRepos([...bad, good])).toHaveLength(1)
  })
  it('strips control characters and cuts descriptions to 300', () => {
    expect(validateRepos([{ ...good, description: 'a\u001b[31mb\u0000\n\u007fc' }])![0].description).toBe('a[31mbc')
    expect(validateRepos([{ ...good, description: 'x'.repeat(400) }])![0].description).toHaveLength(300)
  })
  it('null when not an array', () => expect(validateRepos({})).toBeNull())
})

describe('validateLists', () => {
  const repos = [{ nameWithOwner: 'me/Beta' }, { nameWithOwner: 'me/alpha' }, { nameWithOwner: 'me/gamma' }]
  const raw = (nodes: unknown) => ({ data: { viewer: { lists: { nodes } } } })
  const item = (n: string) => ({ nameWithOwner: n })
  it('keeps known repos in repos order, case-insensitive, deduped; keeps empty lists and list order', () => {
    const r = validateLists(raw([
      { name: ' Fav\u0007 ', items: { nodes: [item('ME/ALPHA'), item('me/Beta'), item('me/alpha'), item('x/unknown'), {}] } },
      { name: 'Empty', items: { nodes: [] } },
    ]), repos)
    expect(r).toEqual([{ name: 'Fav', repos: ['me/Beta', 'me/alpha'] }, { name: 'Empty', repos: [] }])
  })
  it('drops empty names and cuts to 100 chars', () => {
    const r = validateLists(raw([{ name: ' \n', items: { nodes: [] } }, { name: 'x'.repeat(150), items: { nodes: [] } }, { name: 5 }]), repos)
    expect(r).toHaveLength(1)
    expect(r[0].name).toHaveLength(100)
  })
  it('never throws on bad shapes', () => {
    for (const v of [null, undefined, 3, 'x', {}, raw(null), raw([null, 4, { name: 'a', items: 7 }])]) expect(() => validateLists(v, repos)).not.toThrow()
    expect(validateLists(null, repos)).toEqual([])
    expect(validateLists(raw([{ name: 'a', items: 7 }]), repos)).toEqual([{ name: 'a', repos: [] }])
  })
})
