import { closeSync, constants, cpSync, lstatSync, mkdirSync, openSync, renameSync, statSync, type Stats } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { FileOpResult } from '../shared/types'
import { openable } from '../shared/openable'
import { confine, isHidden } from './repos'

// The Files tree's operations (specs/file-explorer.md pass 2, api.md §2 Files, §5). `repoPath` is a real path from
// resolveRepo. Every path is confined to it, a hidden name is never touched or made, a link is never followed,
// and nothing here replaces an existing file or deletes one for good.

const MAX_PATHS = 500
const fail = (message: string, paths?: string[]): FileOpResult => ({ ok: false, message, ...(paths?.length ? { paths } : {}) })
const stat = (p: string): Stats | null => { try { return lstatSync(p) } catch { return null } }
const exists = (p: string) => !!stat(p)
const same = (a: Stats, b: Stats | null) => !!b && a.dev === b.dev && a.ino === b.ino // one file under two spellings (case)
const rel = (...parts: string[]) => parts.filter(Boolean).join('/')

function why(e: unknown): string {
  const c = (e as NodeJS.ErrnoException).code
  return c === 'EACCES' || c === 'EPERM' ? "You don't have permission to change this." : c === 'ENOENT' ? 'That file or folder no longer exists.'
    : c === 'EXDEV' ? "Can't move between disks." : c === 'ENOTEMPTY' || c === 'EEXIST' ? 'A file or folder with that name already exists there.' : `That didn't work (${c ?? 'unknown error'}).`
}

/** Why one name (no slashes) can't be used; null = fine. The first two messages are VS Code's. */
export function nameError(n: unknown, fresh = false): string | null {
  if (typeof n !== 'string' || !n.trim()) return 'A file or folder name must be provided.'
  // a new name has no control characters (a newline would ride along in Copy Path); an existing odd one can still be renamed or trashed
  if (n === '.' || n === '..' || /[/\\\0:]/.test(n) || Buffer.byteLength(n) > 255 || (fresh && /[\x00-\x1f\x7f]/.test(n))) return `The name ${n.slice(0, 255)} is not valid as a file or folder name. Please choose a different name.`
  return isHidden(n) ? `${n} is one of the names this app leaves alone (like .env and .git).` : null
}

const dirError = (state: string) => state === 'outside' ? 'Linked folders are view-only.' : state === 'gone' ? 'That folder no longer exists.' : "Can't use that folder."

/** A folder to work in: confined, and reached through no link at all (one inside the project included). */
function folder(repoPath: string, relDir: unknown): { ok: true; real: string } | { ok: false; message: string } {
  const c = confine(repoPath, relDir, true)
  if (!c.ok) return { ok: false, message: dirError(c.state) }
  return c.real === join(repoPath, relDir as string) ? c : { ok: false, message: dirError('outside') }
}

type Entry = { ok: true; abs: string; dir: boolean; st: Stats } | { ok: false; message: string }
/** An existing entry by its repo-relative path. Its folder is confined; the entry itself is not followed if it is a link. */
function entryAt(repoPath: string, path: unknown): Entry {
  if (typeof path !== 'string' || !path || path.length > 4096 || path.includes('\0')) return { ok: false, message: "Can't use that path." }
  const up = dirname(path)
  const c = folder(repoPath, up === '.' ? '' : up)
  if (!c.ok) return c
  const bad = nameError(basename(path))
  if (bad) return { ok: false, message: bad }
  const abs = join(c.real, basename(path))
  try { const st = lstatSync(abs); return { ok: true, abs, dir: st.isDirectory(), st } } catch (e) { return { ok: false, message: why(e) } }
}

/** New File / New Folder in `relDir`. `name` may be `a/b/c.txt`: missing folders are made, existing ones must be real folders. */
export function createEntry(repoPath: string, relDir: unknown, name: unknown, kind: unknown): FileOpResult {
  if (typeof name !== 'string' || name.length > 4096 || (kind !== 'file' && kind !== 'dir')) return fail("Can't create that.")
  if (/^[/\\]/.test(name)) return fail('A file or folder name cannot start with a slash.')
  const c = folder(repoPath, relDir)
  if (!c.ok) return fail(c.message)
  const segs = name.replace(/\/+$/, '').split('/')
  const bad = segs.map((s) => nameError(s, true)).find((m) => m)
  if (bad) return fail(bad)
  let cur = c.real
  for (const seg of segs.slice(0, -1)) {
    cur = join(cur, seg)
    let isDir: boolean
    try { isDir = lstatSync(cur).isDirectory() } catch { // lstat: a link on the way is refused, never followed
      try { mkdirSync(cur) } catch (e) { return fail(why(e)) }
      continue
    }
    if (!isDir) return fail(`${seg} is not a folder.`)
  }
  const last = segs[segs.length - 1], target = join(cur, last)
  try {
    if (kind === 'dir') mkdirSync(target)
    else closeSync(openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)) // O_EXCL: never an existing file
  } catch (e) {
    return fail((e as NodeJS.ErrnoException).code === 'EEXIST' ? `A file or folder ${last} already exists at this location. Please choose a different name.` : why(e))
  }
  return { ok: true, paths: [rel(relDir as string, ...segs)] }
}

/** Rename in place: `newName` is one name, and never one that is taken. */
export function renameEntry(repoPath: string, path: unknown, newName: unknown): FileOpResult {
  const e = entryAt(repoPath, path)
  if (!e.ok) return fail(e.message)
  const bad = nameError(newName, true)
  if (bad) return fail(bad)
  const name = newName as string, to = join(dirname(e.abs), name), up = dirname(path as string)
  const done: FileOpResult = { ok: true, paths: [rel(up === '.' ? '' : up, name)] }
  if (to === e.abs) return done
  // A taken name is fine only when it is this same file (a change of case on a case-insensitive disk).
  const there = stat(to)
  if (there && !same(e.st, there)) return fail(`A file or folder ${name} already exists at this location. Please choose a different name.`)
  // shortcut: the check and the rename are two steps (Node has no rename-without-replace), so a file made in between would be replaced; use renamex_np(RENAME_EXCL) if that ever matters.
  try { renameSync(e.abs, to) } catch (err) { return fail(why(err)) }
  return done
}

/** `file.txt` -> `file copy.txt`, then `file copy 2.txt` (VS Code's "simple" naming). */
export function copyName(name: string, dir: boolean, n: number): string {
  const ext = dir ? '' : extname(name)
  const stem = name.slice(0, name.length - ext.length).replace(/ copy( \d+)?$/, '')
  return `${stem} copy${n > 1 ? ` ${n}` : ''}${ext}`
}

/** Move (or copy) entries into the folder `destDir`. Stops at the first one that fails; `paths` holds what was done. */
export function moveEntries(repoPath: string, paths: unknown, destDir: unknown, asCopy: unknown): FileOpResult {
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_PATHS || typeof asCopy !== 'boolean') return fail("Can't move that.")
  const dest = folder(repoPath, destDir)
  if (!dest.ok) return fail(dest.message)
  const done: string[] = []
  for (const p of paths) {
    const e = entryAt(repoPath, p)
    if (!e.ok) return fail(e.message, done)
    const name = basename(e.abs)
    // by file identity, not spelling: `DIR/sub` is inside `dir` on a case-insensitive disk
    let into = false
    for (let d = dest.real; e.dir && !into; d = dirname(d)) { into = same(e.st, stat(d)); if (d === repoPath || d === dirname(d)) break }
    if (into) return fail(`Can't ${asCopy ? 'copy' : 'move'} ${name} into itself.`, done)
    let to = join(dest.real, name)
    if (!asCopy && to === e.abs) continue // already there
    if (asCopy) for (let n = 1; exists(to); n++) to = join(dest.real, copyName(name, e.dir, n))
    else if (exists(to)) return fail(`A file or folder with the name '${name}' already exists in the destination folder.`, done)
    try {
      if (asCopy) cpSync(e.abs, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true }) // links are copied as links
      else renameSync(e.abs, to) // shortcut: same two-step check as renameEntry
    } catch (err) { return fail(why(err), done) }
    done.push(rel(destDir as string, basename(to)))
  }
  return { ok: true, paths: done }
}

/** Move entries to the Trash with `trash` (Electron's shell.trashItem). An entry inside another listed one goes with it. */
export async function trashEntries(repoPath: string, paths: unknown, trash: (abs: string) => Promise<void>): Promise<FileOpResult> {
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_PATHS || paths.some((p) => typeof p !== 'string')) return fail("Can't delete that.")
  const tops = (paths as string[]).filter((p) => !(paths as string[]).some((o) => o !== p && p.startsWith(o + '/')))
  const done: string[] = []
  for (const p of tops) {
    const e = entryAt(repoPath, p)
    if (!e.ok) return fail(e.message, done)
    try { await trash(e.abs) } catch { return fail(`Couldn't move ${basename(e.abs)} to the Trash.`, done) }
    done.push(p)
  }
  return { ok: true, paths: done }
}

/** The real path of an entry (`''` = the project folder), for Reveal in Finder and Copy Path; null if it can't be used. */
export function entryPath(repoPath: string, path: unknown): string | null {
  if (path === '') return repoPath
  const e = entryAt(repoPath, path)
  return e.ok ? e.abs : null
}

/** Open in default app (api.md §13 D): the real path of a confined regular file whose own extension is on the allow-list, else null.
 *  A link is followed, so it is the target that must be inside the folder, not hidden, a file and of an allowed kind. */
export function openablePath(repoPath: string, path: unknown): string | null {
  const c = confine(repoPath, path, false)
  if (!c.ok || !openable(basename(c.real))) return null
  try { return statSync(c.real).isFile() ? c.real : null } catch { return null }
}
