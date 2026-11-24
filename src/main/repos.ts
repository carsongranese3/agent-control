import { existsSync, readdirSync, realpathSync, statSync, type Dirent } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import type { DirEntry, DirListing, FileContent, Project } from '../shared/types'
import { readBytes, readProjectDocs } from './docs'

export function validRepoName(n: unknown): n is string {
  return typeof n === 'string' && n.length >= 1 && n.length <= 255 && !/[/\\\0]/.test(n) && !n.startsWith('.')
}

export type Resolved = { ok: true; path: string } | { ok: false; code: 'INVALID_REPO' | 'REPO_GONE' }

/** Direct child of the real root, containing .git; or the root itself when the root is a repo. Never trusts a path from the renderer. */
export function resolveRepo(root: string, name: unknown): Resolved {
  if (typeof name !== 'string') return { ok: false, code: 'INVALID_REPO' }
  let realRoot: string
  try { realRoot = realpathSync(root) } catch { return { ok: false, code: 'REPO_GONE' } }
  if (existsSync(join(realRoot, '.git'))) return name === basename(realRoot) ? { ok: true, path: realRoot } : { ok: false, code: 'INVALID_REPO' }
  if (!validRepoName(name)) return { ok: false, code: 'INVALID_REPO' }
  let real: string
  try { real = realpathSync(join(realRoot, name)) } catch { return { ok: false, code: 'REPO_GONE' } }
  if (dirname(real) !== realRoot) return { ok: false, code: 'INVALID_REPO' }
  return existsSync(join(real, '.git')) ? { ok: true, path: real } : { ok: false, code: 'REPO_GONE' }
}

export function discoverProjects(rootId: string, root: string): Project[] {
  let realRoot: string, names: string[]
  try { realRoot = realpathSync(root) } catch { return [] }
  if (existsSync(join(realRoot, '.git'))) return [{ root: rootId, name: basename(realRoot), docs: readProjectDocs(realRoot) }]
  try { names = readdirSync(realRoot) } catch { return [] }
  return names
    .map((name) => ({ name, r: resolveRepo(realRoot, name) }))
    .filter((x): x is { name: string; r: { ok: true; path: string } } => x.r.ok)
    .map(({ name, r }) => ({ root: rootId, name, docs: readProjectDocs(r.path) }))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
}

export const displayPath = (p: string) => (p === homedir() || p.startsWith(homedir() + '/') ? '~' + p.slice(homedir().length) : p)

// ---- files (api.md §2 Files, §5)
export const isHidden = (name: string) => {
  const n = name.toLowerCase()
  return n === '.git' || n === 'node_modules' || n === '.netrc' || n === '.npmrc' || n.startsWith('.env') ||
    ['.ssh', '.aws', '.gnupg', '.docker', '.pypirc', '.git-credentials', '.mcp.json', '.claude.json', 'shell-snapshots', 'session-env', 'paste-cache'].includes(n) || n.startsWith('credentials') || n.startsWith('.credentials') || n.startsWith('secrets.') ||
    /^id_(rsa|dsa|ecdsa|ed25519)(\..*)?$/.test(n) || /\.(pem|key|p12|pfx|jks|keystore|ppk|p8|kdbx)$/.test(n)
}

type Confined = { ok: true; real: string } | { ok: false; state: 'gone' | 'unreadable' | 'outside' | 'invalid' }

/** `repoPath` must already be a real path (from resolveRepo). */
export function confine(repoPath: string, rel: unknown, allowEmpty: boolean): Confined {
  if (typeof rel !== 'string' || rel.length > 4096 || /[\\\0]/.test(rel)) return { ok: false, state: 'invalid' }
  if (rel === '' ? !allowEmpty : rel.split('/').some((s) => !s || s === '.' || s === '..' || isHidden(s))) return { ok: false, state: 'invalid' }
  let real: string
  try { real = realpathSync(join(repoPath, rel)) } catch (e) {
    const c = (e as NodeJS.ErrnoException).code
    return { ok: false, state: c === 'ENOENT' || c === 'ENOTDIR' ? 'gone' : 'unreadable' }
  }
  const r = relative(repoPath, real)
  if (r === '..' || r.startsWith('../') || isAbsolute(r)) return { ok: false, state: 'outside' }
  if (r && r.split('/').some(isHidden)) return { ok: false, state: 'invalid' } // e.g. a symlink to .env
  return { ok: true, real }
}

const MAX_ENTRIES = 1000
const MAX_FILE = 256 * 1024

export function listDir(repoPath: string, rel: unknown): DirListing {
  const c = confine(repoPath, rel, true)
  if (!c.ok) return { state: c.state }
  let ents: Dirent[]
  try {
    if (!statSync(c.real).isDirectory()) return { state: 'gone' }
    ents = readdirSync(c.real, { withFileTypes: true })
  } catch { return { state: 'unreadable' } }
  const all: DirEntry[] = ents.filter((d) => !isHidden(d.name)).map((d) => {
    const isSymlink = d.isSymbolicLink()
    let dir = d.isDirectory()
    if (isSymlink) try { dir = statSync(join(c.real, d.name)).isDirectory() } catch { dir = false }
    return { name: d.name, kind: (dir ? 'dir' : 'file') as DirEntry['kind'], isSymlink }
  }).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'dir' ? -1 : 1) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  return { state: 'ok', entries: all.slice(0, MAX_ENTRIES), truncated: Math.max(0, all.length - MAX_ENTRIES) }
}

export function readFile(repoPath: string, rel: unknown): FileContent {
  const c = confine(repoPath, rel, false)
  if (!c.ok) return { state: c.state }
  try { if (!statSync(c.real).isFile()) return { state: 'unreadable' } } catch { return { state: 'unreadable' } }
  const r = readBytes(c.real, 'start', MAX_FILE)
  if (!r) return { state: 'unreadable' }
  if (r.buf.subarray(0, 8192).includes(0)) return { state: 'binary' }
  return { state: 'text', text: r.text, truncated: r.truncated }
}
