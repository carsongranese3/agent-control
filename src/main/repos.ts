import { closeSync, constants, existsSync, fstatSync, ftruncateSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync, writeSync, type Dirent } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path'
import type { DirEntry, DirListing, EntryItem, FileContent, Project, TerminalLink, WriteResult } from '../shared/types'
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

/** An HQ area as its own project (api.md §2): a real, non-hidden folder directly in the HQ folder (`hq` is a real path). */
export function resolveArea(hq: string, name: unknown): Resolved {
  if (!validRepoName(name)) return { ok: false, code: 'INVALID_REPO' }
  const c = confine(hq, name, false)
  if (!c.ok) return { ok: false, code: c.state === 'gone' ? 'REPO_GONE' : 'INVALID_REPO' }
  return c.real === join(hq, name) && statSync(c.real).isDirectory() ? { ok: true, path: c.real } : { ok: false, code: 'INVALID_REPO' }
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
  const n = name.toLowerCase().toUpperCase().toLowerCase() // full case fold: on APFS `.ſſh` opens `.ssh`
  return n === '.git' || n === 'node_modules' || n === '.netrc' || n === '.npmrc' || n.startsWith('.env') ||
    ['.ssh', '.aws', '.gnupg', '.docker', '.pypirc', '.git-credentials', '.mcp.json', '.claude.json', 'shell-snapshots', 'session-env', 'paste-cache'].includes(n) || n.startsWith('credentials') || n.startsWith('.credentials') || n.startsWith('secrets.') ||
    /^id_(rsa|dsa|ecdsa|ed25519)(\..*)?$/.test(n) || /\.(pem|key|p12|pfx|jks|keystore|ppk|p8|kdbx)$/.test(n)
}

type Confined = { ok: true; real: string } | { ok: false; state: 'gone' | 'unreadable' | 'outside' | 'invalid' }

const inside = (dir: string, real: string) => { const r = relative(dir, real); return r === '' ? '' : r === '..' || r.startsWith('../') || isAbsolute(r) ? null : r }

/** `repoPath` must already be a real path (from resolveRepo). `granted`: real folders a link may lead into (HQ areas, api.md §5), read-only callers only. */
export function confine(repoPath: string, rel: unknown, allowEmpty: boolean, granted: readonly string[] = []): Confined {
  if (typeof rel !== 'string' || rel.length > 4096 || /[\\\0]/.test(rel)) return { ok: false, state: 'invalid' }
  if (rel === '' ? !allowEmpty : rel.split('/').some((s) => !s || s === '.' || s === '..' || isHidden(s))) return { ok: false, state: 'invalid' }
  let real: string
  try { real = realpathSync(join(repoPath, rel)) } catch (e) {
    const c = (e as NodeJS.ErrnoException).code
    return { ok: false, state: c === 'ENOENT' || c === 'ENOTDIR' ? 'gone' : 'unreadable' }
  }
  const r = inside(repoPath, real) ?? granted.map((g) => inside(g, real)).find((x) => x !== null)
  if (r === null || r === undefined) return { ok: false, state: 'outside' }
  if (r && r.split('/').some(isHidden)) return { ok: false, state: 'invalid' } // e.g. a symlink to .env
  return { ok: true, real }
}

/** HQ (api.md §5): the real folders `<hq>/<area>/.claude/settings.json` grants in `permissions.additionalDirectories`, for paths in that area. */
export function areaGrants(hqPath: string, rel: unknown): string[] {
  const area = typeof rel === 'string' ? rel.split('/')[0] : ''
  if (!area) return []
  const c = confine(hqPath, `${area}/.claude/settings.json`, false)
  if (!c.ok) return []
  try {
    const st = statSync(c.real)
    if (!st.isFile() || st.size > 65536) return [] // a fifo or a huge file would block main
    const dirs = JSON.parse(readFileSync(c.real, 'utf8'))?.permissions?.additionalDirectories
    if (!Array.isArray(dirs)) return []
    // shortcut: only absolute paths; `~/` or relative grants are skipped, expand them if an area uses one.
    return dirs.slice(0, 20).filter((d): d is string => typeof d === 'string' && isAbsolute(d)).flatMap((d) => {
      // never a folder that holds home or HQ itself (`/`, `/Users`, `~`)
      try { const p = realpathSync(d); return ![realpathSync(homedir()), hqPath].some((x) => inside(p, x) !== null) && !p.split('/').some(isHidden) && statSync(p).isDirectory() ? [p] : [] } catch { return [] }
    })
  } catch { return [] }
}

/** A path printed in a terminal (`a/b.ts`, `./x:12:3`, `/abs/y.md(4,2)`) -> an existing, confined, non-hidden file of the repo (api.md §2 Terminal). */
export function resolveLink(repoPath: string, text: unknown, cwd: unknown): TerminalLink | null {
  if (typeof text !== 'string' || !text || text.length > 1024) return null
  const m = /^(.+?)(?::(\d+)(?::\d+)?|\((\d+)(?:,\s*\d+)?\))?$/.exec(text)!
  const line = Number(m[2] ?? m[3]) || undefined
  const bases = isAbsolute(m[1]) ? [''] : [...(typeof cwd === 'string' && isAbsolute(cwd) && cwd.length <= 4096 ? [cwd] : []), repoPath]
  for (const b of bases) {
    const rel = relative(repoPath, join(b || '/', m[1])) // join normalises ./ and ../; confine re-checks the real path
    if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) continue
    const c = confine(repoPath, rel, false)
    try { if (c.ok && statSync(c.real).isFile()) return line ? { path: rel, line } : { path: rel } } catch { /* gone between calls */ }
  }
  return null
}

const MAX_ENTRIES = 1000
const dirsFirst = (a: DirEntry, b: DirEntry) => (a.kind === b.kind ? 0 : a.kind === 'dir' ? -1 : 1) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || a.name.length - b.name.length // VS Code's order: a2 before a10
const MAX_FILE = 256 * 1024
const MAX_IMAGE = 10 * 1024 * 1024
export const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' }

export function listDir(repoPath: string, rel: unknown, granted: readonly string[] = []): DirListing {
  const c = confine(repoPath, rel, true, granted)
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
  }).sort(dirsFirst)
  return { state: 'ok', entries: all.slice(0, MAX_ENTRIES), truncated: Math.max(0, all.length - MAX_ENTRIES) }
}

/** HQ (api.md §5): an area links only the subfolders of its real folder, so its top level also lists the files at the top of the folders it grants. The area's own names win. */
export function withGrantFiles(l: DirListing, granted: readonly string[]): DirListing {
  if (l.state !== 'ok') return l
  const have = new Set(l.entries.map((e) => e.name))
  const extra = granted.flatMap((g) => { const x = listDir(g, ''); return x.state === 'ok' ? x.entries : [] })
    .filter((e) => e.kind === 'file' && !have.has(e.name) && have.add(e.name)).map((e) => ({ ...e, isSymlink: true }))
  return { ...l, entries: [...l.entries, ...extra].sort(dirsFirst) }
}

export function readFile(repoPath: string, rel: unknown, granted: readonly string[] = []): FileContent {
  const c = confine(repoPath, rel, false, granted)
  if (!c.ok) return { state: c.state }
  let size: number
  try { const st = statSync(c.real); if (!st.isFile()) return { state: 'unreadable' }; size = st.size } catch { return { state: 'unreadable' } }
  const mime = IMAGE_MIME[extname(c.real).slice(1).toLowerCase()]
  if (mime) {
    if (size > MAX_IMAGE) return { state: 'binary' }
    try { return { state: 'image', mime, data: readFileSync(c.real).toString('base64') } } catch { return { state: 'unreadable' } }
  }
  const r = readBytes(c.real, 'start', MAX_FILE)
  if (!r) return { state: 'unreadable' }
  if (r.buf.subarray(0, 8192).includes(0)) return { state: 'binary' }
  return { state: 'text', text: r.text, truncated: r.truncated }
}

const MAX_WRITE = 1_048_576

/** Saves text over an existing regular text file (api.md §2 writeFile). `base`: the text the edit started from; if the file no longer holds it, nothing is written (`conflict`). Never creates; never throws. */
export function writeFile(repoPath: string, rel: unknown, text: unknown, base?: unknown): WriteResult {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_WRITE) return { ok: false, message: "Can't save: the text is too large (1 MiB limit)." }
  if (base !== undefined && typeof base !== 'string') return { ok: false, message: "Can't save: invalid text." }
  const c = confine(repoPath, rel, false)
  if (!c.ok) return { ok: false, message: c.state === 'gone' ? "Can't save: this file no longer exists." : c.state === 'outside' ? "Can't save: linked folders are view-only." : "Can't save: invalid path." }
  if (IMAGE_MIME[extname(c.real).slice(1).toLowerCase()]) return { ok: false, message: "Can't save: images can't be edited." }
  let fd: number | undefined
  try {
    // No O_CREAT/O_TRUNC: a file deleted after confine isn't recreated; O_NOFOLLOW refuses a symlink swapped in after confine.
    fd = openSync(c.real, constants.O_RDWR | constants.O_NOFOLLOW)
    if (!fstatSync(fd).isFile()) return { ok: false, message: "Can't save: not a regular file." }
    const head = Buffer.alloc(8192)
    if (head.subarray(0, readSync(fd, head, 0, 8192, 0)).includes(0)) return { ok: false, message: "Can't save: binary files can't be edited." }
    if (base !== undefined) {
      const { size } = fstatSync(fd)
      const now = Buffer.alloc(Math.min(size, MAX_WRITE)) // no saved or editable text is bigger, so a bigger file has changed
      readSync(fd, now, 0, now.length, 0)
      if (size > MAX_WRITE || now.toString('utf8') !== base) return { ok: false, conflict: true, message: "Can't save: the file changed on disk." }
    }
    const buf = Buffer.from(text, 'utf8')
    ftruncateSync(fd, 0)
    writeSync(fd, buf, 0, buf.length, 0)
    return { ok: true }
  } catch (e) {
    return { ok: false, message: (e as NodeJS.ErrnoException).code === 'ENOENT' ? "Can't save: this file no longer exists." : "Can't save: the file isn't writable." }
  } finally {
    if (fd !== undefined) try { closeSync(fd) } catch { /* already closed */ }
  }
}

// --- Skills / Agents / Plugins cards (api.md §2 listEntryItems) ---
const MAX_ITEMS = 500
const MAX_CANDIDATES = 2000
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) || null

/** `name:` and `description:` from YAML frontmatter; handles quotes and |/> block scalars (shortcut: no other YAML, upgrade if cards need it). */
export function parseFrontmatter(text: string): { name: string | null; description: string | null } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  const out: Record<string, string> = {}
  if (m) {
    const lines = m[1].split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const k = /^(name|description):\s*(.*)$/.exec(lines[i])
      if (!k) continue
      let v = k[2].trim()
      if (/^[|>][+-]?$/.test(v)) {
        const parts: string[] = []
        while (i + 1 < lines.length && /^\s/.test(lines[i + 1])) parts.push(lines[++i].trim())
        v = parts.join(' ')
      } else if (/^(["']).*\1$/.test(v) && v.length >= 2) v = v.slice(1, -1)
      out[k[1]] = v
    }
  }
  return { name: out.name ? clean(out.name) : null, description: out.description ? clean(out.description) : null }
}

const head = (file: string) => readBytes(file, 'start', 64 * 1024)?.text ?? ''
const byName = (a: { name: string }, b: { name: string }) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())

/** An HQ area's `Purpose:` header line (api.md §2 listEntryItems hq). */
const areaPurpose = (text: string) => clean(/^Purpose:[ \t]*(.*)$/mi.exec(text)?.[1] ?? '')

function hqItems(folder: string): EntryItem[] {
  const out: EntryItem[] = []
  for (const n of readdirSync(folder).filter((x) => !x.startsWith('.') && !isHidden(x)).slice(0, MAX_CANDIDATES)) {
    const d = confine(folder, n, false)
    if (!d.ok || !statSync(d.real).isDirectory()) continue // files and folders symlinked out of HQ are not areas
    const c = confine(folder, `${n}/CLAUDE.md`, false)
    const ok = c.ok && statSync(c.real).isFile()
    out.push({ name: clean(n) ?? n, file: ok ? `${n}/CLAUDE.md` : null, description: ok ? areaPurpose(head(c.real)) : null, group: null })
  }
  return out.sort(byName).slice(0, MAX_ITEMS)
}

export function listEntryItems(kind: unknown, folder: string): EntryItem[] {
  try {
    if (kind === 'hq') return hqItems(folder)
    if (kind === 'plugins') return pluginItems(folder)
    if (kind !== 'skills' && kind !== 'agents') return []
    const out: EntryItem[] = []
    const names = (dir: string) => readdirSync(join(folder, dir)).filter((n) => !isHidden(n)).slice(0, MAX_CANDIDATES)
    const add = (rel: string, fallback: string) => {
      const group = kind === 'agents' && rel.includes('/') ? clean(rel.split('/')[0]) : null
      if (out.length >= MAX_CANDIDATES) return // bounds sync reads on main
      const c = confine(folder, rel, false)
      if (c.ok && statSync(c.real).isFile()) {
        const f = parseFrontmatter(head(c.real))
        out.push({ name: f.name ?? fallback, description: f.description, file: rel, group })
      } else if (!c.ok && c.state === 'outside') out.push({ name: fallback, description: null, file: null, group }) // symlinked out: listed, not previewable
    }
    if (kind === 'skills') {
      for (const n of names('')) if (existsSync(join(folder, n, 'SKILL.md'))) add(`${n}/SKILL.md`, n)
    } else {
      const md = (n: string) => n.endsWith('.md') && n.toLowerCase() !== 'readme.md'
      for (const n of names('')) {
        if (md(n)) add(n, n.slice(0, -3))
        else if (confine(folder, n, false).ok) try { for (const m of names(n)) if (md(m)) add(`${n}/${m}`, m.slice(0, -3)) } catch { /* not a directory */ }
      }
    }
    return out.sort(byName).slice(0, MAX_ITEMS)
  } catch { return [] }
}

// Claude Code's agent names: letters, digits, '-', '_', '.', ':' (plugin agents); also safe to type into the TUI.
const AGENT_NAME = /^[A-Za-z0-9][\w.:-]{0,63}$/

/** Subagent types a chat can run from these agents folders (api.md §2 Chats): .md files at the top or one folder down (symlinks
 *  followed, dot and hidden names skipped) whose frontmatter has both `name` and `description`, as Claude Code requires. Sorted, deduped.
 *  shortcut: plugin agents (`plugin:agent`) are not listed; add them from installed_plugins.json if wanted. */
export function agentNames(folders: string[]): string[] {
  const out = new Set<string>()
  let seen = 0
  const file = (p: string) => {
    if (!p.endsWith('.md')) return
    try { if (!statSync(p).isFile()) return } catch { return } // never open a FIFO
    const f = parseFrontmatter(head(p))
    if (f.name && f.description && AGENT_NAME.test(f.name)) out.add(f.name)
  }
  const ls = (d: string) => { try { return readdirSync(d).filter((n) => !n.startsWith('.') && !isHidden(n)).slice(0, MAX_CANDIDATES) } catch { return [] } }
  // One budget for every entry looked at (stat + read), across all folders: a huge folder can't stall main.
  const budget = () => ++seen <= MAX_CANDIDATES
  for (const folder of folders) for (const n of ls(folder)) {
    if (!budget()) break
    const p = join(folder, n)
    let dir = false
    try { dir = statSync(p).isDirectory() } catch { continue }
    if (!dir) { file(p); continue }
    for (const m of ls(p)) { if (!budget()) break; file(join(p, m)) }
  }
  return [...out].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
}

function pluginItems(folder: string): EntryItem[] {
  const j = JSON.parse(head(join(folder, 'installed_plugins.json')))
  const out: EntryItem[] = []
  for (const [name, v] of Object.entries(j.plugins as Record<string, any[]>).slice(0, MAX_CANDIDATES)) {
    const e = Array.isArray(v) ? (v.find((x) => x?.scope === 'user') ?? v[0]) : null
    let file: string | null = null
    let description: string | null = null
    try {
      const ip = e?.installPath
      const rel = typeof ip === 'string' && isAbsolute(ip) ? relative(folder, realpathSync(ip)) : ''
      if (rel && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)) {
        const p = `${rel}/.claude-plugin/plugin.json`
        const c = confine(folder, p, false)
        if (c.ok) { file = p; const d = JSON.parse(head(c.real)).description; description = typeof d === 'string' ? clean(d) : null }
      }
    } catch { /* missing path or bad plugin.json: card without a preview */ }
    const plain = name.replace(/@[^@]*$/, '') || name // the card shows the plugin, not its @marketplace
    out.push({ name: clean(plain) ?? plain.slice(0, 300), description, file, group: null })
  }
  return out.sort(byName).slice(0, MAX_ITEMS)
}
