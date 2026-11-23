import { randomUUID } from 'node:crypto'
import { accessSync, chmodSync, constants, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { ErrorCode, Root } from '../shared/types'
import { displayPath } from './repos'
import { isUuid } from './status'

interface Stored { id: string; path: string }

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

function saveRoots(file: string, roots: Stored[]) {
  const tmp = join(dirname(file), `.roots.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify({ roots }, null, 2), { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

export class RootStore {
  private extras: Stored[]
  constructor(private file: string, private defaultPath: string) { this.extras = loadRoots(file) }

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
    saveRoots(this.file, next)
    this.extras = next
    return { root: this.toRoot(next[next.length - 1], false), added: true }
  }
  /** Returns whether anything changed. Throws on write failure. */
  remove(id: unknown): boolean {
    if (!this.extras.some((r) => r.id === id)) return false
    const next = this.extras.filter((r) => r.id !== id)
    saveRoots(this.file, next)
    this.extras = next
    return true
  }
}
