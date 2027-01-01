import { randomUUID } from 'node:crypto'
import { accessSync, chmodSync, constants, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { ErrorCode, Root, Settings } from '../shared/types'
import { isAgentId, isModel, type AgentId } from './env'
import { displayPath } from './repos'
import { isUuid } from './status'

interface Stored { id: string; path: string }
/** Rail entries whose folder the user can choose (docs/api.md §2). */
export const ENTRY_IDS = ['hq', 'claude', 'skills', 'agents', 'plugins'] as const
export type EntryId = typeof ENTRY_IDS[number]
type Entries = Partial<Record<EntryId, string>>

export function rootState(p: string): Root['state'] {
  try {
    if (!statSync(p).isDirectory()) return 'missing'
    accessSync(p, constants.R_OK | constants.X_OK)
    return 'ok'
  } catch (e) {
    const c = (e as NodeJS.ErrnoException).code
    return c === 'ENOENT' || c === 'ENOTDIR' ? 'missing' : 'unreadable'
  }
}

/** Checks for a freshly chosen, already-realpath'd folder. */
export function checkNewRoot(real: string, home: string): ErrorCode | null {
  if (real === '/' || real === home) return 'ROOT_FORBIDDEN'
  return rootState(real) === 'ok' ? null : 'ROOT_UNREADABLE'
}

/** Chosen entry folders; anything invalid is dropped (falls back to the default). */
export function loadEntries(file: string): Entries {
  try {
    const e = JSON.parse(readFileSync(file, 'utf8'))?.entries
    return Object.fromEntries(ENTRY_IDS.filter((id) => typeof e?.[id] === 'string' && isAbsolute(e[id])).map((id) => [id, e[id]]))
  } catch { return {} }
}

export function loadRoots(file: string): Stored[] {
  let raw: string
  try { raw = readFileSync(file, 'utf8') } catch { return [] } // missing = none
  try {
    const j = JSON.parse(raw)
    if (!Array.isArray(j?.roots)) throw new Error('no roots array')
    const seen = new Set<string>()
    return j.roots
      .filter((r: Stored) => r && isUuid(r.id) && typeof r.path === 'string' && isAbsolute(r.path))
      .map((r: Stored): Stored => { let p = r.path; try { p = realpathSync(p) } catch { /* missing folder still loads, UI shows it */ } return { id: r.id, path: p } })
      .filter((r: Stored) => r.path !== '/' && r.path !== homedir() && !seen.has(r.id) && !seen.has(r.path) && !!seen.add(r.id).add(r.path))
  } catch (e) {
    console.error('[roots] corrupt roots.json, treating as empty:', (e as Error).message)
    return []
  }
}

/** The Settings flags in roots.json: `"chrome": true` = Chats use Chrome, `"showBrowser": true` = Show browsers Claude opens, `"noNewSubagent": true` = New subagent box off. Anything but `true` is off.
 *  `"agent"` = Coding agent (absent or unknown: claude), `"model"` = Claude model (absent or invalid: '', Claude Code's own default).
 *  The rest are `Settings` as saved (specs/usage-settings.md 3): an on-by-default one as its `no…` flag, a wrong value = the default. */
export type Flags = { chrome: boolean; showBrowser: boolean; noNewSubagent: boolean; agent: AgentId; model: string
  ownCopy: boolean; noFinishNotice: boolean; noAnswerNotice: boolean; noCrashNotice: boolean; noStuckNotice: boolean; noHeavyNotice: boolean; noLimitNotice: boolean; noSound: boolean; stuckMinutes: Settings['stuckMinutes']; noKeepAwake: boolean; termFontSize: Settings['termFontSize']; startTab: Settings['startTab'] }
const STUCK_MINUTES = [0, 10, 20, 30] as const, FONT_SIZES = [12, 13, 14, 15, 16] as const, START_TABS = ['chats', 'projects'] as const
const oneOf = <T>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v)
export function settingsOf(f: Flags): Settings {
  return { ownCopy: f.ownCopy, finishNotice: !f.noFinishNotice, answerNotice: !f.noAnswerNotice, crashNotice: !f.noCrashNotice, stuckNotice: !f.noStuckNotice, heavyNotice: !f.noHeavyNotice, limitNotice: !f.noLimitNotice, sound: !f.noSound, stuckMinutes: f.stuckMinutes, keepAwake: !f.noKeepAwake, termFontSize: f.termFontSize, startTab: f.startTab }
}
/** What `setSetting(key, value)` changes in the flags; null = unknown key or wrong value. */
export function flagsFor(key: unknown, v: unknown): Partial<Flags> | null {
  const bool = typeof v === 'boolean'
  switch (key) {
    case 'ownCopy': return bool ? { ownCopy: v } : null
    case 'finishNotice': return bool ? { noFinishNotice: !v } : null
    case 'answerNotice': return bool ? { noAnswerNotice: !v } : null
    case 'crashNotice': return bool ? { noCrashNotice: !v } : null
    case 'stuckNotice': return bool ? { noStuckNotice: !v } : null
    case 'heavyNotice': return bool ? { noHeavyNotice: !v } : null
    case 'limitNotice': return bool ? { noLimitNotice: !v } : null
    case 'sound': return bool ? { noSound: !v } : null
    case 'keepAwake': return bool ? { noKeepAwake: !v } : null
    case 'stuckMinutes': return oneOf(STUCK_MINUTES, v) ? { stuckMinutes: v } : null
    case 'termFontSize': return oneOf(FONT_SIZES, v) ? { termFontSize: v } : null
    case 'startTab': return oneOf(START_TABS, v) ? { startTab: v } : null
    default: return null
  }
}
export function loadFlags(file: string): Flags {
  let j: any
  try { j = JSON.parse(readFileSync(file, 'utf8')) } catch { /* defaults */ }
  return { chrome: j?.chrome === true, showBrowser: j?.showBrowser === true, noNewSubagent: j?.noNewSubagent === true, agent: isAgentId(j?.agent) ? j.agent : 'claude', model: isModel(j?.model) ? j.model : '',
    ownCopy: j?.ownCopy === true, noFinishNotice: j?.noFinishNotice === true, noAnswerNotice: j?.noAnswerNotice === true, noCrashNotice: j?.noCrashNotice === true, noStuckNotice: j?.noStuckNotice === true, noHeavyNotice: j?.noHeavyNotice === true, noLimitNotice: j?.noLimitNotice === true, noSound: j?.noSound === true, noKeepAwake: j?.noKeepAwake === true,
    stuckMinutes: oneOf(STUCK_MINUTES, j?.stuckMinutes) ? j.stuckMinutes : 10, termFontSize: oneOf(FONT_SIZES, j?.termFontSize) ? j.termFontSize : 13, startTab: oneOf(START_TABS, j?.startTab) ? j.startTab : 'chats' }
}

function saveRoots(file: string, roots: Stored[], entries: Entries, f: Flags) {
  const tmp = join(dirname(file), `.roots.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify({ roots, entries, ...(f.chrome ? { chrome: true } : {}), ...(f.showBrowser ? { showBrowser: true } : {}), ...(f.noNewSubagent ? { noNewSubagent: true } : {}), ...(f.agent !== 'claude' ? { agent: f.agent } : {}), ...(f.model ? { model: f.model } : {}),
    ...(f.ownCopy ? { ownCopy: true } : {}), ...(f.noFinishNotice ? { noFinishNotice: true } : {}), ...(f.noAnswerNotice ? { noAnswerNotice: true } : {}), ...(f.noCrashNotice ? { noCrashNotice: true } : {}), ...(f.noStuckNotice ? { noStuckNotice: true } : {}), ...(f.noHeavyNotice ? { noHeavyNotice: true } : {}), ...(f.noLimitNotice ? { noLimitNotice: true } : {}), ...(f.noSound ? { noSound: true } : {}), ...(f.noKeepAwake ? { noKeepAwake: true } : {}),
    ...(f.stuckMinutes !== 10 ? { stuckMinutes: f.stuckMinutes } : {}), ...(f.termFontSize !== 13 ? { termFontSize: f.termFontSize } : {}), ...(f.startTab !== 'chats' ? { startTab: f.startTab } : {}) }, null, 2), { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

export class RootStore {
  private extras: Stored[]
  private entries: Entries
  private flags: Flags
  constructor(private file: string, private defaultPath: string) { this.extras = loadRoots(file); this.entries = loadEntries(file); this.flags = loadFlags(file) }

  get chrome() { return this.flags.chrome }
  get showBrowser() { return this.flags.showBrowser }
  get noNewSubagent() { return this.flags.noNewSubagent }
  get agent() { return this.flags.agent }
  get model() { return this.flags.model }
  get settings() { return settingsOf(this.flags) }
  /** Throws if roots.json can't be written (nothing applied). */
  setFlags(change: Partial<Flags>) { const f = { ...this.flags, ...change }; saveRoots(this.file, this.extras, this.entries, f); this.flags = f }
  setFlag<K extends keyof Flags>(k: K, v: Flags[K]) { this.setFlags({ [k]: v }) }

  /** The chosen folder for a rail entry, or undefined for its default. */
  entry(id: EntryId): string | undefined { return this.entries[id] }
  /** null resets to the default. Throws if roots.json can't be written (nothing applied). */
  setEntry(id: EntryId, path: string | null) {
    const next = { ...this.entries }
    if (path === null) delete next[id]; else next[id] = path
    saveRoots(this.file, this.extras, next, this.flags)
    this.entries = next
  }

  private toRoot(r: Stored, isDefault: boolean): Root {
    return { id: r.id, path: r.path, display: displayPath(r.path), isDefault, state: rootState(r.path) }
  }
  /** Extra roots oldest first, then the default root. */
  list(): Root[] { return [...this.extras.map((r) => this.toRoot(r, false)), this.toRoot({ id: 'default', path: this.defaultPath }, true)] }
  path(id: unknown): string | undefined { return typeof id === 'string' ? this.list().find((r) => r.id === id)?.path : undefined }

  /** Throws if roots.json can't be written (nothing applied). */
  add(real: string): { root: Root; added: boolean } {
    const dup = this.list().find((r) => r.path === real)
    if (dup) return { root: dup, added: false }
    const next = [...this.extras, { id: randomUUID(), path: real }]
    saveRoots(this.file, next, this.entries, this.flags)
    this.extras = next
    return { root: this.toRoot(next[next.length - 1], false), added: true }
  }
  /** Returns whether anything changed. Throws on write failure. */
  remove(id: unknown): boolean {
    if (!this.extras.some((r) => r.id === id)) return false
    const next = this.extras.filter((r) => r.id !== id)
    saveRoots(this.file, next, this.entries, this.flags)
    this.extras = next
    return true
  }
}
