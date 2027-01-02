// A chat's own copy of a repo (specs/top-ten.md 9): git worktrees the app made, one record each in <userData>/worktrees.json.
// Rule for everything here: when in doubt, keep the copy. Only recorded copies are ever touched, and only after `look` has checked them.
import { randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { Chat, Copy, GitDiff, GitResult, MergeResult } from '../shared/types'
import { laneOf } from '../shared/status'
import type { createGit } from './git'
import { visible } from './asks'
import { isHidden, readFile } from './repos'
import { isUuid } from './status'

const FOLDER = '.claude/worktrees'
const SLOW_MS = 300_000 // a big checkout, or the user's own hooks
export interface CopyRecord { id: string; root: string; repo: string; name: string; branch: string; base: string; title: string; links: string[]; setUp?: true }   // links: repo-relative secrets files linked into it (specs/round-four.md 11)
const MAX_LINKS = 50
export interface CopyDeps {
  file: string                                      // worktrees.json
  git: ReturnType<typeof createGit>
  repo(root: string, repo: string): string | null   // the project's real path; null = gone
  chats(): Chat[]
  kept(id: string): boolean                         // a chat that can still be resumed or undone uses it
  onChange(): void
  gone?(id: string): void                           // a copy was removed: its shells go
}
interface Place { repo: string; dir: string; there: boolean; listed: boolean; on: boolean; head: string }

const text = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && s.length <= max && !s.includes('\0')
const exists = (p: string) => { try { lstatSync(p); return true } catch { return false } } // a broken symlink exists too
const nfc = (s: string) => s.normalize('NFC') // git on macOS composes the names it stores

/** A secrets file the app may link into a copy: a clean repo-relative path to `.env` or `.env.*`, outside node_modules and .claude. */
export const isLink = (p: unknown): p is string => text(p, 4096) && !p.startsWith('/') && !p.includes('\\') &&
  p.split('/').every((s) => s && s !== '.' && s !== '..' && s !== '.git' && s !== 'node_modules' && s !== '.claude') && /^\.env(\..+)?$/.test(basename(p))

/** Run this repo's twin for Set up: the brief's `- Install: \`…\`` line, else npm install with a package.json. null = can't tell. */
export function installCommand(claudeMd: string | null, hasPackageJson: boolean): string | null {
  const brief = claudeMd?.match(/^[ \t]*[-*][ \t]*Install:[ \t]*`([^`\n]+)`/m)?.[1].trim()
  // printable ASCII only, as runCommand: what is typed into the shell has no control or look-alike characters
  if (brief && brief.length <= 500 && /^[\x20-\x7E]+$/.test(brief) && !/^<.*>$/.test(brief)) return brief
  return hasPackageJson ? 'npm install' : null
}

const FIX_FILES = 5
const shown = (s: string) => visible(s).replace(/\s+/g, ' ').replace(/(?<!\w)@(?=\S)/g, '@ ').slice(0, 200) // one line; @path would attach that file
/** What Ask Claude to fix it types into the copy's chat (specs/round-four.md 6). */
export const fixRequest = (branch: string, files: string[]) =>
  // names in quotes: a file called like an instruction must read as a name
  `Merge ${shown(branch)} into this branch and resolve the conflicts in these files (names only): ${files.slice(0, FIX_FILES).map((f) => `"${shown(f).replaceAll('"', "'")}"`).join(', ')}${files.length > FIX_FILES ? ` and ${files.length - FIX_FILES} more` : ''}. Do not push.`

/** Every field is checked: the name becomes a path, branch and base git arguments, links paths. */
function valid(r: any): r is CopyRecord {
  return !!r && isUuid(r.id) && text(r.root, 64) && text(r.repo, 255) && basename(r.repo) === r.repo && r.repo !== '.' && r.repo !== '..' &&
    typeof r.name === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(r.name) && r.branch === `chat/${r.name}` &&
    typeof r.base === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(r.base) && text(r.title, 100) &&
    (r.links === undefined || (Array.isArray(r.links) && r.links.length <= MAX_LINKS && r.links.every(isLink))) && (r.setUp === undefined || r.setUp === true)
}
export function loadCopies(file: string): CopyRecord[] {
  let raw: string
  try { raw = readFileSync(file, 'utf8') } catch { return [] } // missing = none
  try {
    const j = JSON.parse(raw)
    if (!Array.isArray(j?.copies)) throw new Error('no copies array')
    const seen = new Set<string>()
    return j.copies.filter(valid).filter((r: CopyRecord) => !seen.has(r.id) && !!seen.add(r.id))
      .map(({ id, root, repo, name, branch, base, title, links, setUp }: CopyRecord) => ({ id, root, repo, name, branch, base, title, links: links ?? [], ...(setUp && { setUp }) }))
  } catch (e) {
    console.error('[copies] corrupt worktrees.json, ignoring it:', (e as Error).message)
    return []
  }
}

export const slug = (title: string) => title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/^-+|-+$/g, '') || 'chat'

/** `git status --porcelain -z --ignored` -> every changed path, hidden ones too, and ignored ones outside node_modules. */
export function parseDirty(out: string): { changed: string[]; ignored: string[] } {
  const changed = new Set<string>(), ignored: string[] = []
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].length < 4) continue
    const xy = parts[i].slice(0, 2), path = parts[i].slice(3)
    if (xy === '!!') { if (!path.split('/').includes('node_modules')) ignored.push(path); continue }
    changed.add(path)
    if (/[RC]/.test(xy)) i++ // the old name follows
  }
  return { changed: [...changed], ignored }
}

export function createCopies(d: CopyDeps) {
  const { git } = d
  let records = loadCopies(d.file)
  const seen = new Map<string, { at: number; dir: string }>() // dirOf's last good answer per copy
  const conflicts = new Map<string, string[]>() // copy id -> the files its last Merge clashed on (memory only)
  const holds = new Map<string, number>() // copies a chat is being started in
  const leaving = new Set<string>()       // their chat just ended; checked for removal once it can't be undone

  /** Throws if it can't be written (nothing applied). */
  function save(next: CopyRecord[]) {
    const tmp = join(dirname(d.file), `.worktrees.${process.pid}.tmp`)
    writeFileSync(tmp, JSON.stringify({ copies: next }, null, 2), { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, d.file)
    records = next
  }
  function forget(id: string) {
    seen.delete(id)
    conflicts.delete(id)
    d.gone?.(id)
    const next = records.filter((r) => r.id !== id)
    try { save(next) } catch (e) { console.error('[copies] worktrees.json not saved:', (e as Error).message); records = next } // git is done; the next launch drops it
    d.onChange()
  }

  const tails = new Map<string, Promise<unknown>>()
  /** One operation per repo at a time. */
  function alone<T>(repo: string, fn: () => Promise<T>): Promise<T> {
    const p = (tails.get(repo) ?? Promise.resolve()).then(fn)
    const tail = p.catch(() => {}).then(() => { if (tails.get(repo) === tail) tails.delete(repo) })
    tails.set(repo, tail)
    return p
  }

  const chatsIn = (id: string) => d.chats().filter((c) => c.copy?.id === id)
  const known = (id: string) => records.some((r) => r.id === id) // by id: a new title makes a new record
  const open = (id: string) => holds.has(id) || chatsIn(id).length > 0
  const hold = (id: string) => { holds.set(id, (holds.get(id) ?? 0) + 1) }
  function release(id: string) { const n = (holds.get(id) ?? 1) - 1; if (n > 0) holds.set(id, n); else holds.delete(id) }

  /** Where a copy is, checked before anything is run in it or on it. A string says why it can't be used. */
  async function look(r: CopyRecord): Promise<Place | string> {
    const repo = d.repo(r.root, r.repo)
    if (!repo) return 'That repo is gone.'
    if (await git.notRepo(repo)) return "Git can't read this repo."
    const dir = join(repo, FOLDER, r.name)
    const there = exists(dir)
    try { if (there && realpathSync(dir) !== dir) return "This copy's folder leads somewhere else." } catch { return "This copy's folder can't be read." }
    const list = await git.run(repo, ['worktree', 'list', '--porcelain', '-z'])
    if (list.code !== 0) return git.fail(list).message
    const entry = list.stdout.split('\0\0').map((e) => e.split('\0')).find((e) => nfc(e[0]) === nfc(`worktree ${dir}`))
    if (there && (!entry || await git.notRepo(dir))) return 'Git no longer knows this copy.'
    return { repo, dir, there, listed: !!entry, on: !!entry?.includes(`branch refs/heads/${r.branch}`), head: entry?.find((l) => l.startsWith('HEAD '))?.slice(5) ?? '' }
  }
  const moved = (r: CopyRecord) => `This copy is on another branch now. Switch it back to ${r.branch} first.`
  const ref = (r: CopyRecord) => `refs/heads/${r.branch}`

  /** The copy's recorded links that are still our symlink to the repo's file; anything else there is the copy's own. */
  function intact(r: CopyRecord, p: Place): string[] {
    // the folder it is in must be the copy's own too: one swapped for a link would lead into another copy
    return r.links.filter((l) => { try { const at = join(p.dir, l); return realpathSync(dirname(at)) === dirname(at) && lstatSync(at).isSymbolicLink() && readlinkSync(at) === join(p.repo, l) } catch { return false } })
  }
  /** Before the copy's folder goes: git would call an untracked link a change. */
  function unlink(r: CopyRecord, p: Place) {
    for (const l of intact(r, p)) try { unlinkSync(join(p.dir, l)) } catch { /* then git decides */ }
  }
  /** What the copy holds, its intact links aside. */
  async function dirty(r: CopyRecord, p: Place) {
    const s = await git.run(p.dir, ['status', '--porcelain=v1', '-z', '-uall', '--ignored=matching', '--ignore-submodules=none'])
    if (s.code !== 0) return null
    const ours = new Set(intact(r, p)), all = parseDirty(s.stdout)
    if (!ours.size) return all
    // a folder git ignores as a whole is one entry: it is ours only if nothing but our links is in it
    const onlyOurs = (rel: string): boolean => {
      try { return readdirSync(join(p.dir, rel), { withFileTypes: true }).every((e) => ours.has(rel + e.name) || (e.isDirectory() && onlyOurs(`${rel}${e.name}/`))) } catch { return false }
    }
    return { changed: all.changed.filter((f) => !ours.has(f)), ignored: all.ignored.filter((f) => !ours.has(f) && !(f.endsWith('/') && onlyOurs(f))) }
  }

  /** The repo's git-ignored `.env` / `.env.*` files that can be linked into the new copy at `dir` (specs/round-four.md 11). When in doubt, none. */
  async function secrets(repo: string, dir: string): Promise<string[]> {
    const r = await git.run(repo, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', ':(glob)**/.env', ':(glob)**/.env.*'], 30_000, 100 * 1024 * 1024)
    if (r.code !== 0) return []
    return r.stdout.split('\0').filter(isLink).slice(0, MAX_LINKS).filter((l) => {
      try {
        const target = join(repo, l)
        if (!lstatSync(target).isFile() || realpathSync(target) !== target || exists(join(dir, l))) return false // a real file of the repo, reached through no link; nothing replaced
        let at = dirname(join(dir, l))
        while (!exists(at)) at = dirname(at)
        return realpathSync(at) === at // its folders are made inside the copy only
      } catch { return false }
    })
  }
  function link(repo: string, dir: string, links: string[]) {
    for (const l of links) try {
      mkdirSync(dirname(join(dir, l)), { recursive: true })
      symlinkSync(join(repo, l), join(dir, l)) // fails if something is there by now
    } catch (e) { console.error('[copies] not linked:', (e as Error).message) }
  }
  /** True when no file is marked so that git status would not report its changes. */
  async function honest(dir: string) {
    const r = await git.run(dir, ['ls-files', '-v', '-z'], 30_000, 100 * 1024 * 1024)
    return r.code === 0 && r.stdout.split('\0').filter(Boolean).every((l) => l[0] === 'S' ? !exists(join(dir, l.slice(2))) : l[0] === l[0].toUpperCase())
  }
  /** Commits of `at` outside `not`; null if git can't say. */
  async function count(repo: string, at: string, ...not: string[]) {
    const r = await git.run(repo, ['rev-list', '--count', at, ...not.map((n) => `^${n}`), '--'])
    return r.code === 0 && /^\d+$/.test(r.stdout.trim()) ? Number(r.stdout) : null
  }
  async function hasBranch(repo: string, r: CopyRecord) {
    const { code } = await git.run(repo, ['show-ref', '--verify', '--quiet', ref(r)])
    return code === 0 ? true : code === 1 ? false : null
  }

  /** Removes a copy only if nothing in it would be lost. Never forces. Call it inside `alone`. */
  async function tidyNow(r: CopyRecord) {
    const used = () => open(r.id) || d.kept(r.id) || !known(r.id)
    if (used()) return
    const p = await look(r)
    if (typeof p === 'string' || (p.listed && !p.on)) return
    if (p.there) {
      const s = await dirty(r, p)
      if (!s || s.changed.length || s.ignored.length || !(await honest(p.dir))) return
    }
    const branch = await hasBranch(p.repo, r)
    if (branch === null || (branch && (await count(p.repo, ref(r), r.base, 'HEAD')) !== 0)) return
    if (used()) return
    if (p.there) unlink(r, p)
    if (p.listed && (await git.run(p.repo, ['worktree', 'remove', p.dir], SLOW_MS)).code !== 0) return
    if (branch) await git.run(p.repo, ['branch', '-d', r.branch]) // git may refuse (the repo is on an older branch): the empty branch stays
    forget(r.id)
  }
  /** Later or at once; the copy stays whenever something speaks against it. */
  async function tidy(id: string) {
    leaving.delete(id)
    const r = records.find((x) => x.id === id)
    const repo = r && d.repo(r.root, r.repo)
    if (r && repo) await alone(repo, () => tidyNow(r)).catch((e) => console.error('[copies] kept:', (e as Error).message))
    d.onChange()
  }

  /** Our folder stays out of the repo's git status, or Commit all would add the copies. */
  async function exclude(repo: string) {
    const r = await git.run(repo, ['rev-parse', '--git-path', 'info/exclude'])
    if (r.code !== 0) throw new Error(git.fail(r).message)
    const file = resolve(repo, r.stdout.replace(/\n$/, ''))
    const line = `/${FOLDER}/`
    const was = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (was.split(/\r?\n/).includes(line)) return
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${was && !was.endsWith('\n') ? '\n' : ''}${line}\n`)
  }

  /** A new copy at the repo's current commit, held for the chat about to start: `release` it. A string says why not. */
  async function create(root: string, name: string, title: string): Promise<{ record: CopyRecord; dir: string } | string> {
    const repo = d.repo(root, name)
    if (!repo) return 'That repo is gone'
    return alone(repo, async () => {
      if (await git.notRepo(repo)) return 'An own copy needs a git repo.'
      const head = await git.run(repo, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
      const base = head.stdout.trim()
      if (head.code !== 0) return 'An own copy needs a repo with at least one commit.'
      for (const p of ['.claude', FOLDER]) if (exists(join(repo, p)) && !lstatSync(join(repo, p)).isDirectory()) return `${p} in this repo is not a plain folder.`
      const id = randomUUID()
      const dirName = `${slug(title)}-${id.slice(0, 8)}`
      let record: CopyRecord = { id, root, repo: name, name: dirName, branch: `chat/${dirName}`, base, title: title.slice(0, 100) || 'New chat', links: [] }
      if (!valid(record)) return "Couldn't make a copy of this repo."
      try {
        await exclude(repo)
        save([...records, record]) // before git: a copy is never without its record
      } catch (e) { return `Couldn't make a copy: ${(e as Error).message}` }
      const dir = join(repo, FOLDER, dirName)
      const r = await git.run(repo, ['worktree', 'add', '-b', record.branch, dir, base], SLOW_MS)
      const p = r.code === 0 ? await look(record) : git.fail(r).message
      if (typeof p === 'string' || !p.there || !p.on) { await tidyNow(record); return `Couldn't make a copy: ${typeof p === 'string' ? p : 'git did not create it.'}` }
      hold(id)
      // Recorded before they are made: a link without its record would count as the copy's own file and keep it for good.
      const links = await secrets(repo, dir)
      if (links.length) try {
        const linked = { ...record, links }
        save(records.map((x) => (x.id === id ? linked : x)))
        record = linked
        link(repo, dir, links)
      } catch (e) { console.error('[copies] secrets files not linked:', (e as Error).message) }
      d.onChange()
      return { record, dir }
    })
  }

  /** The folder of a recorded copy of this repo, for the calls that act in it (api.md §11 copy); null = none to use. `fresh`: looked at now, for anything that writes or starts a process. */
  async function dirOf(id: unknown, root: unknown, name: unknown, fresh = false): Promise<string | null> {
    const r = records.find((x) => x.id === id && x.root === root && x.repo === name)
    if (!r) return null
    const hit = seen.get(r.id)
    if (!fresh && hit && Date.now() - hit.at < 2000) return hit.dir // the file tree asks once per open folder
    const p = await look(r).catch(() => null)
    const dir = p && typeof p !== 'string' && p.there && known(r.id) ? p.dir : null
    if (dir) seen.set(r.id, { at: Date.now(), dir }); else seen.delete(r.id)
    return dir
  }

  /** An existing copy, for a chat about to start in it; also held. */
  async function enter(id: string, root: string, name: string): Promise<{ record: CopyRecord; dir: string } | string> {
    const gone = "This chat's own copy of the repo is gone"
    const record = records.find((x) => x.id === id && x.root === root && x.repo === name)
    const repo = record && d.repo(root, name)
    if (!record || !repo) return gone
    hold(id)
    const p = await alone(repo, () => look(record)).catch((e) => (e as Error).message)
    if (typeof p !== 'string' && p.there && known(id)) return { record, dir: p.dir }
    release(id)
    return typeof p === 'string' ? p : gone
  }

  async function list(root: unknown, name: unknown): Promise<Copy[]> {
    const all = await Promise.all(records.filter((r) => r.root === root && r.repo === name).map(async (r): Promise<Copy | null> => {
      const p = await look(r)
      const s = typeof p !== 'string' && p.there ? await dirty(r, p) : null
      const commits = typeof p === 'string' ? 0 : await count(p.repo, p.there ? p.head : ref(r), 'HEAD') ?? 0
      // the command Set up would type (setUpCopy in index.ts reads the same two files)
      const md = !r.setUp && typeof p !== 'string' && p.there ? readFile(p.repo, 'CLAUDE.md') : null
      const install = md && typeof p !== 'string' ? installCommand(md.state === 'text' ? md.text : null, readFile(p.dir, 'package.json').state === 'text') : null
      const c: Copy = { id: r.id, root: r.root, repo: r.repo, branch: r.branch, chatId: chatsIn(r.id)[0]?.id ?? null, title: r.title, changed: s?.changed.length ?? 0, commits, ignored: s?.ignored.length ?? 0, links: typeof p !== 'string' && p.there ? intact(r, p).length : 0, ...(r.setUp && { setUp: true as const }), ...(install && { install }) }
      return !known(r.id) || (leaving.has(r.id) && !c.chatId && s && !c.changed && !c.commits && !c.ignored) ? null : c // about to go by itself: not offered
    }))
    return all.filter((c) => c !== null)
  }

  async function diff(id: unknown): Promise<GitDiff> {
    const r = records.find((x) => x.id === id)
    if (!r) return { state: isUuid(id) ? 'gone' : 'invalid' }
    const p = await look(r)
    if (typeof p === 'string') return { state: 'unavailable' }
    if (!p.there) return { state: 'gone' }
    const main = await git.run(p.repo, ['rev-parse', 'HEAD'])
    const from = await git.run(p.dir, ['merge-base', 'HEAD', main.stdout.trim() || r.base])
    return git.diffFrom(p.dir, from.stdout.trim() || r.base)
  }

  /** Untracked or ignored files of the repo that the branch would write over: git replaces ignored ones without a word. */
  async function inTheWay(repo: string, rev: string): Promise<string[] | null> {
    const [names, tracked] = await Promise.all([
      git.run(repo, ['diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', `HEAD...${rev}`, '--']),
      git.run(repo, ['ls-files', '-z'], 30_000, 100 * 1024 * 1024)
    ])
    if (names.code !== 0 || tracked.code !== 0) return null
    const known = new Set(tracked.stdout.split('\0'))
    return names.stdout.split('\0').filter(Boolean).filter((n) => {
      for (let at = n; at !== '.'; at = dirname(at)) {
        let isDir: boolean
        try { isDir = lstatSync(join(repo, at)).isDirectory() } catch { continue }
        if (!known.has(at) && (at === n || !isDir)) return true
      }
      return false
    })
  }

  async function merge(id: unknown, message: unknown): Promise<MergeResult> {
    const no = (message: string, reason: 'needs_message' | 'conflict' | 'repo_dirty' | 'failed' = 'failed', files?: string[]): MergeResult => ({ ok: false, reason, message, ...(files && { files }) })
    const r = records.find((x) => x.id === id)
    const repo = r && d.repo(r.root, r.repo)
    if (!r || !repo) return no('That copy is gone.')
    if (message !== undefined && typeof message !== 'string') return no('Enter a commit message.')
    const busy = () => {
      const c = chatsIn(r.id).find((c) => c.status !== 'exited' && (c.status === 'working' || c.status === 'unknown' || laneOf(c) === 'answer' || c.asks?.length))
      return !c ? null : c.status === 'unknown' ? 'End the chat in this copy first.' : c.status === 'working' ? 'The chat in this copy is still working.' : 'The chat in this copy is waiting for an answer.'
    }
    return alone(repo, async (): Promise<MergeResult> => {
      const p = await look(r)
      if (typeof p === 'string') return no(p)
      if (p.listed && !p.on) return no(moved(r))
      if (busy()) return no(busy()!)
      const state = await git.run(repo, ['rev-parse', ...['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'].flatMap((f) => ['--git-path', f])])
      const files = state.stdout.split('\n').filter(Boolean).map((f) => resolve(repo, f))
      if (state.code !== 0 || files.length !== 6) return no("Git can't read this repo.")
      if (files.some(exists)) return no('The repo is in the middle of a merge or rebase. Finish that first.')
      if ((await git.run(repo, ['symbolic-ref', '-q', 'HEAD'])).code !== 0) return no("The repo isn't on a branch.")
      const s = p.there ? await dirty(r, p) : { changed: [] }
      if (!s) return no("Git can't read this copy.")
      // Changes never shows hidden files, so one committed in the copy must not slip into the repo unseen.
      // Every commit is looked at, not only the end result: one added and later deleted would still be in the history.
      const unseen = async (rev: string) => {
        const all = [await git.run(repo, ['diff', '--name-only', '--no-renames', '-z', `HEAD...${rev}`, '--']),
          await git.run(repo, ['-c', 'log.showRoot=true', 'log', '--format=', '--name-only', '--no-renames', '-c', '-z', `HEAD..${rev}`, '--'])] // -c: of a merge, only what it changed itself
        if (all.some((x) => x.code !== 0)) return "Git can't compare the copy with the repo."
        const secret = all.flatMap((x) => x.stdout.split('\0')).map((f) => f.replace(/^\n/, '')).find((f) => f.split('/').some(isHidden))
        return secret && `The copy's commits change ${secret}, a hidden file that Changes doesn't show. Check it and merge ${r.branch} in a terminal.`
      }
      const early = await unseen(ref(r))
      if (early) return no(early)
      // The repo's own uncommitted tracked files that the merge would change (round five A1): named before anything is committed or merged.
      // A hidden one is not named, and an uncommitted rename's old name in the copy is not looked at: git then refuses in its own words, as before.
      const [mine, theirs] = await Promise.all([
        git.run(repo, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--']),
        git.run(repo, ['diff', '--name-only', '--no-renames', '-z', `HEAD...${ref(r)}`, '--'])
      ])
      if (mine.code !== 0 || theirs.code !== 0) return no("Git can't compare the copy with the repo.")
      const touched = new Set([...theirs.stdout.split('\0'), ...s.changed])
      const overlap = mine.stdout.split('\0').filter((f) => f && touched.has(f) && !f.split('/').some(isHidden))
      if (overlap.length) return no(`Merge would overwrite uncommitted changes in ${r.repo}:`, 'repo_dirty', overlap.slice(0, 50).map((f) => visible(f).slice(0, 200)))
      if (s.changed.length) {
        const hidden = s.changed.find((f) => f.split('/').some(isHidden))
        if (hidden) return no(`${hidden} is a hidden file, so it isn't committed from here. Commit or remove it in the copy first.`)
        if (!message?.trim()) return no(`Message for ${s.changed.length} uncommitted file${s.changed.length === 1 ? '' : 's'}`, 'needs_message')
        if (busy()) return no(busy()!)
        const c = await git.commit(p.dir, message, { all: true })
        if (!c.ok) return no(c.message)
      }
      // From here on one commit id: what is checked is what is merged, even if the branch moves or a tag has its name.
      const tip = (await git.run(repo, ['rev-parse', '--verify', '--quiet', `${ref(r)}^{commit}`])).stdout.trim()
      const late = tip ? await unseen(tip) : "Git can't read this copy."
      if (late) return no(late)
      const blocked = await inTheWay(repo, tip)
      if (!blocked) return no("Git can't compare the copy with the repo.")
      if (blocked.length) return no(`The merge would overwrite ${blocked[0]}${blocked.length > 1 ? ` and ${blocked.length - 1} more` : ''}, which git doesn't track in the repo.`)
      // shortcut: quitting the app right as a merge conflicts leaves the repo mid-merge, make quit wait for a running merge if it ever happens
      const m = await git.run(repo, ['merge', '--no-edit', '--commit', '--no-squash', '--no-autostash', '-m', `Merge branch '${r.branch}'`, tip], SLOW_MS)
      if (m.code !== 0) {
        const why = git.fail(m).message
        if (!exists(files[0])) return no(why) // git refused before it started
        const clash = (await git.run(repo, ['diff', '--name-only', '--diff-filter=U', '-z'])).stdout.split('\0').filter(Boolean)
        const a = await git.run(repo, ['merge', '--abort'], SLOW_MS)
        if (a.code !== 0) return no(`The merge stopped and couldn't be undone (${git.fail(a).message}). Run "git merge --abort" in the repo.`)
        if (!clash.length) return no(why)
        conflicts.set(r.id, clash)
        return no("It conflicts with the repo's own changes. Nothing was merged.", 'conflict', clash.map((f) => visible(f).slice(0, 200)))
      }
      conflicts.delete(r.id)
      await tidyNow(r) // stays while a chat uses it
      d.onChange()
      return { ok: true }
    }).catch((e) => no((e as Error).message))
  }

  /** Forces: only ever called after the user was told what goes. */
  async function discard(id: unknown): Promise<GitResult> {
    const no = (message: string): GitResult => ({ ok: false, message })
    const r = records.find((x) => x.id === id)
    const repo = r && d.repo(r.root, r.repo)
    if (!r || !repo) return no('That copy is gone.')
    return alone(repo, async (): Promise<GitResult> => {
      const used = () => (open(r.id) ? 'A chat is open in this copy. End it first.' : null)
      const p = await look(r)
      if (typeof p === 'string') return no(p)
      if (p.listed && !p.on) return no(moved(r))
      if (p.there && !(await dirty(r, p))) return no("Git can't read this copy.") // so the question couldn't say what goes
      const branch = await hasBranch(repo, r)
      if (used()) return no(used()!)
      if (p.there) unlink(r, p)
      if (p.listed) {
        const w = await git.run(repo, ['worktree', 'remove', '--force', p.dir], SLOW_MS)
        if (w.code !== 0) return git.fail(w)
      }
      if (branch !== false) {
        const b = await git.run(repo, ['branch', '-D', r.branch])
        if (b.code !== 0) { d.onChange(); return git.fail(b) }
      }
      forget(r.id)
      return { ok: true }
    }).catch((e) => no((e as Error).message))
  }

  /** The request for the chat in a copy whose last Merge conflicted; null = nothing to fix, or the repo is on no branch. */
  async function fixText(id: unknown): Promise<string | null> {
    const r = records.find((x) => x.id === id)
    const files = r && conflicts.get(r.id)
    const repo = r && d.repo(r.root, r.repo)
    if (!files || !repo) return null
    const b = await git.run(repo, ['symbolic-ref', '--short', '-q', 'HEAD'])
    return b.code === 0 && b.stdout.trim() ? fixRequest(b.stdout.trim(), files) : null
  }

  return {
    create, enter, release, list, diff, merge, discard, tidy, dirOf, fixText,
    /** A recorded copy's project, for the calls that take only its id. */
    where(id: unknown) { const r = records.find((x) => x.id === id); return r && { root: r.root, repo: r.repo } },
    /** Set up was pressed for it. */
    setUp(id: string) {
      const next = records.map((r) => (r.id === id && !r.setUp ? { ...r, setUp: true as const } : r))
      if (next.every((r, i) => r === records[i])) return
      try { save(next) } catch (e) { console.error('[copies] worktrees.json not saved:', (e as Error).message); records = next } // the button comes back after a restart
      d.onChange()
    },
    /** Its chat has ended: kept out of the list for now if there is nothing in it. */
    left(id: string) { leaving.add(id); d.onChange() },
    /** At launch: copies left over from a crash or a quit. */
    async sweep() { for (const r of [...records]) await tidy(r.id) },
    /** A copy keeps the name of the chat in it. */
    titles(chats: Chat[]) {
      const next = records.map((r) => { const t = chats.find((c) => c.copy?.id === r.id)?.title; return t && t !== r.title && text(t, 100) ? { ...r, title: t } : r })
      if (next.some((r, i) => r !== records[i])) try { save(next) } catch (e) { console.error('[copies] worktrees.json not saved:', (e as Error).message) }
    }
  }
}
