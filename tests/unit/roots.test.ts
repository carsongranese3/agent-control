import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkNewRoot, flagsFor, loadFlags, loadEntries, loadRoots, RootStore } from '../../src/main/roots'

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'ac-roots-')))
const U1 = '11111111-1111-4111-8111-111111111111'

describe('roots.json', () => {
  it('missing file is none', () => expect(loadRoots(join(tmp(), 'roots.json'))).toEqual([]))
  it('corrupt JSON or wrong shape is none', () => {
    const f = join(tmp(), 'roots.json')
    for (const c of ['{nope', '[]', '{"roots":5}']) { writeFileSync(f, c); expect(loadRoots(f)).toEqual([]) }
  })
  it('drops entries with a non-UUID id or relative path', () => {
    const f = join(tmp(), 'roots.json')
    writeFileSync(f, JSON.stringify({ roots: [{ id: U1, path: '/a' }, { id: 'x', path: '/b' }, { id: U1, path: 'rel' }, null] }))
    expect(loadRoots(f)).toEqual([{ id: U1, path: '/a' }])
  })
  it('drops /, home, the default id and duplicates; keeps a missing folder', () => {
    const f = join(tmp(), 'roots.json'), ok = tmp(), gone = join(tmp(), 'gone')
    const U2 = '22222222-2222-4222-8222-222222222222', U3 = '33333333-3333-4333-8333-333333333333', U4 = '44444444-4444-4444-8444-444444444444'
    writeFileSync(f, JSON.stringify({ roots: [{ id: U1, path: '/' }, { id: U2, path: homedir() }, { id: 'default', path: ok }, { id: U3, path: ok }, { id: U4, path: ok }, { id: U2, path: gone }] }))
    expect(loadRoots(f)).toEqual([{ id: U3, path: ok }, { id: U2, path: gone }])
  })
})

describe('checkNewRoot', () => {
  it('forbids / and home, rejects non-directories', () => {
    const d = tmp()
    writeFileSync(join(d, 'file'), '')
    expect(checkNewRoot('/', d)).toBe('ROOT_FORBIDDEN')
    expect(checkNewRoot(d, d)).toBe('ROOT_FORBIDDEN')
    expect(checkNewRoot(join(d, 'file'), '/home')).toBe('ROOT_UNREADABLE')
    expect(checkNewRoot(join(d, 'gone'), '/home')).toBe('ROOT_UNREADABLE')
    expect(checkNewRoot(d, '/home')).toBeNull()
  })
})

describe('RootStore', () => {
  it('adds, dedupes (including the default), persists 0600, removes, orders extras before default', () => {
    const dir = tmp(), def = tmp(), a = tmp(), file = join(dir, 'roots.json')
    const s = new RootStore(file, def)
    expect(s.list().map((r) => r.id)).toEqual(['default'])
    const r1 = s.add(a)
    expect(r1.added).toBe(true)
    expect(s.add(a)).toMatchObject({ added: false, root: { id: r1.root.id } })
    expect(s.add(def)).toMatchObject({ added: false, root: { id: 'default', isDefault: true } })
    expect(s.list().map((r) => r.id)).toEqual([r1.root.id, 'default'])
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ roots: [{ id: r1.root.id, path: a }], entries: {} })
    expect(new RootStore(file, def).list()).toHaveLength(2) // survives restart
    expect(s.remove('default')).toBe(false)
    expect(s.remove('nope')).toBe(false)
    expect(s.remove(r1.root.id)).toBe(true)
    expect(s.list().map((r) => r.id)).toEqual(['default'])
  })
  it('write failure applies nothing', () => {
    const def = tmp(), a = tmp()
    const s = new RootStore(join(def, 'no-such-dir', 'roots.json'), def)
    expect(() => s.add(a)).toThrow()
    expect(s.list()).toHaveLength(1)
  })
  it('reports missing state', () => {
    const def = join(tmp(), 'gone')
    expect(new RootStore(join(tmp(), 'r.json'), def).list()[0].state).toBe('missing')
    mkdirSync(def)
  })
})

describe('entry folders', () => {
  it('set, persist alongside roots, reset; write failure applies nothing', () => {
    const dir = tmp(), def = tmp(), a = tmp(), b = tmp(), file = join(dir, 'roots.json')
    const s = new RootStore(file, def)
    expect(s.entry('skills')).toBeUndefined()
    const r = s.add(a).root
    s.setEntry('skills', b)
    const again = new RootStore(file, def)
    expect(again.entry('skills')).toBe(b)
    expect(again.list().map((x) => x.id)).toEqual([r.id, 'default']) // roots kept
    s.remove(r.id)
    expect(new RootStore(file, def).entry('skills')).toBe(b) // entries kept when roots change
    s.setEntry('skills', null)
    expect(new RootStore(file, def).entry('skills')).toBeUndefined()
    const bad = new RootStore(join(def, 'no-such-dir', 'roots.json'), def)
    expect(() => bad.setEntry('claude', b)).toThrow()
    expect(bad.entry('claude')).toBeUndefined()
  })
  it('drops unknown ids, relative and non-string paths', () => {
    const f = join(tmp(), 'roots.json')
    writeFileSync(f, JSON.stringify({ roots: [], entries: { claude: '/c', skills: 'rel', agents: 5, evil: '/x', __proto__: '/p' } }))
    expect(loadEntries(f)).toEqual({ claude: '/c' })
    expect(loadEntries(join(tmp(), 'none.json'))).toEqual({})
  })
})

describe('Chats use Chrome', () => {
  it('defaults off, persists with roots and entries, survives other writes; write failure applies nothing', () => {
    const dir = tmp(), def = tmp(), a = tmp(), file = join(dir, 'roots.json')
    const s = new RootStore(file, def)
    expect(s.chrome).toBe(false)
    s.setFlag('chrome', true)
    s.add(a)
    expect(JSON.parse(readFileSync(file, 'utf8')).chrome).toBe(true)
    expect(new RootStore(file, def).chrome).toBe(true)
    expect(new RootStore(file, def).list()).toHaveLength(2)
    s.setFlag('chrome', false)
    expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('chrome')
    writeFileSync(file, '{"chrome":"yes"}')
    expect(loadFlags(file).chrome).toBe(false)
    const bad = new RootStore(join(def, 'no-such-dir', 'roots.json'), def)
    expect(() => bad.setFlag('chrome', true)).toThrow()
    expect(bad.chrome).toBe(false)
  })
})

describe('Show browsers Claude opens', () => {
  it('defaults off, persists beside chrome, only true counts', () => {
    const dir = tmp(), def = tmp(), file = join(dir, 'roots.json')
    const s = new RootStore(file, def)
    expect(s.showBrowser).toBe(false)
    s.setFlag('showBrowser', true)
    s.setFlag('chrome', true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ chrome: true, showBrowser: true })
    expect(new RootStore(file, def).showBrowser).toBe(true)
    s.setFlag('showBrowser', false)
    expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('showBrowser')
    expect(new RootStore(file, def).chrome).toBe(true)
    writeFileSync(file, '{"showBrowser":1}')
    expect(loadFlags(file).showBrowser).toBe(false)
  })
})

describe('New subagent box', () => {
  it('defaults on; off is saved as noNewSubagent: true, only true counts', () => {
    const dir = tmp(), def = tmp(), file = join(dir, 'roots.json')
    const s = new RootStore(file, def)
    expect(s.noNewSubagent).toBe(false)
    s.setFlag('noNewSubagent', true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ noNewSubagent: true })
    expect(new RootStore(file, def).noNewSubagent).toBe(true)
    s.setFlag('noNewSubagent', false)
    expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('noNewSubagent')
    writeFileSync(file, '{"noNewSubagent":"yes"}')
    expect(loadFlags(file).noNewSubagent).toBe(false)
  })
})

describe('Settings', () => {
  const DEFAULTS = { ownCopy: false, finishNotice: true, answerNotice: true, crashNotice: true, stuckNotice: true, heavyNotice: true, limitNotice: true, sound: true, stuckMinutes: 10, keepAwake: true, termFontSize: 13, startTab: 'chats' }
  const CHANGED = { ownCopy: true, finishNotice: false, answerNotice: false, crashNotice: false, stuckNotice: false, heavyNotice: false, limitNotice: false, sound: false, stuckMinutes: 0, keepAwake: false, termFontSize: 16, startTab: 'projects' }
  it('defaults, round trip, only non-default values saved', () => {
    const dir = tmp(), def = tmp(), file = join(dir, 'roots.json')
    const s = new RootStore(file, def)
    expect(s.settings).toEqual(DEFAULTS)
    for (const [k, v] of Object.entries(CHANGED)) s.setFlags(flagsFor(k, v)!)
    expect(new RootStore(file, def).settings).toEqual(CHANGED)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ ownCopy: true, noFinishNotice: true, noAnswerNotice: true, noCrashNotice: true, noStuckNotice: true, noHeavyNotice: true, noLimitNotice: true, noSound: true, stuckMinutes: 0, noKeepAwake: true, termFontSize: 16, startTab: 'projects' })
    for (const [k, v] of Object.entries(DEFAULTS)) s.setFlags(flagsFor(k, v)!)
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')))).toEqual(['roots', 'entries'])
  })
  it('an unknown key or a wrong value changes nothing; a wrong value in the file is the default', () => {
    for (const [k, v] of [['nope', true], ['__proto__', true], ['ownCopy', 1], ['sound', 'no'], ['stuckMinutes', 15], ['stuckMinutes', '10'], ['termFontSize', 17], ['startTab', 'usage']]) expect(flagsFor(k, v)).toBeNull()
    const f = join(tmp(), 'roots.json')
    writeFileSync(f, '{"ownCopy":1,"noFinishNotice":"yes","noAnswerNotice":1,"noHeavyNotice":"true","noSound":0,"stuckMinutes":15,"noKeepAwake":null,"termFontSize":"14","startTab":"usage"}')
    expect(new RootStore(f, tmp()).settings).toEqual(DEFAULTS)
  })
})

describe('Coding agent and Claude model', () => {
  it('default to claude and no model, persist, and drop bad values', () => {
    const dir = tmp(), def = tmp(), file = join(dir, 'roots.json')
    const s = new RootStore(file, def)
    expect([s.agent, s.model]).toEqual(['claude', ''])
    s.setFlag('agent', 'codex')
    s.setFlag('model', 'claude-opus-5-6')
    const again = new RootStore(file, def)
    expect([again.agent, again.model]).toEqual(['codex', 'claude-opus-5-6'])
    s.setFlag('agent', 'claude')
    s.setFlag('model', '')
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')))).toEqual(['roots', 'entries'])
    for (const model of ['--dangerously-skip-permissions', 'a b', 'opus\n', 5]) {
      writeFileSync(file, JSON.stringify({ agent: 'rm', model }))
      expect(loadFlags(file)).toMatchObject({ agent: 'claude', model: '' })
    }
    writeFileSync(file, '{"model":"opus[1m]"}')
    expect(loadFlags(file).model).toBe('opus[1m]')
  })
})
