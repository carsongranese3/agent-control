import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import type { Project } from '../shared/types'
import { readProjectDocs } from './docs'

export function validRepoName(n: unknown): n is string {
  return typeof n === 'string' && n.length >= 1 && n.length <= 255 && !/[/\\\0]/.test(n) && !n.startsWith('.')
}

export type Resolved = { ok: true; path: string } | { ok: false; code: 'INVALID_REPO' | 'REPO_GONE' }

/** Direct child of the real root, containing .git. Never trusts a path from the renderer. */
export function resolveRepo(root: string, name: unknown): Resolved {
  if (!validRepoName(name)) return { ok: false, code: 'INVALID_REPO' }
  let realRoot: string, real: string
  try { realRoot = realpathSync(root); real = realpathSync(join(realRoot, name)) } catch { return { ok: false, code: 'REPO_GONE' } }
  if (dirname(real) !== realRoot) return { ok: false, code: 'INVALID_REPO' }
  return existsSync(join(real, '.git')) ? { ok: true, path: real } : { ok: false, code: 'REPO_GONE' }
}

export function discoverProjects(root: string): Project[] {
  let names: string[]
  try { names = readdirSync(root) } catch { return [] }
  return names
    .map((name) => ({ name, r: resolveRepo(root, name) }))
    .filter((x): x is { name: string; r: { ok: true; path: string } } => x.r.ok)
    .map(({ name, r }) => ({ name, docs: readProjectDocs(r.path) }))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
}

export const displayPath = (p: string) => (p === homedir() || p.startsWith(homedir() + '/') ? '~' + p.slice(homedir().length) : p)
