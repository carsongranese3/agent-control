import { execFile } from 'node:child_process'
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, readSync, realpathSync, statSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { GitChange, GitCommit, GitCommitFiles, GitCommitOptions, GitCount, GitDiff, GitDiffLine, GitFileStatus, GitResult, GitState } from '../shared/types'
import { visible } from './asks'
import { isHidden } from './repos'

const MAX_MSG = 10_000
const MAX_DIFF = 256 * 1024
const strip = (s: string) => s.replace(/:\/\/[^\s/@]*@/g, '://').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '').trim().slice(0, 2000)
const STATUS = ['status', '--porcelain=v1', '-z', '-b', '-uall']
const DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/']
const CUT = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904' // git's empty tree: what a repo's first commit is compared with
const MAX_FILES = 20_000 // listFiles (api.md §13 D)
const PAGE = 50 // commits per page of the Graph
const MAX_PATHS = 5000 // paths one stage / unstage / ignore call takes
const LETTER: Record<string, GitFileStatus> = { M: 'M', T: 'M', A: 'A', D: 'D', R: 'R', C: 'R' }

/** `git status --porcelain=v1 -z -b` output -> branch info + changes (hidden paths dropped); `from` = a renamed file's old path, by its new one. Pure, for unit tests. */
export function parseStatus(out: string): { branch: string | null; upstream: string | null; ahead: number; behind: number; changes: GitChange[]; from: Map<string, string> } {
  const parts = out.split('\0')
  const head = (parts.shift() ?? '').replace(/^## /, '')
  let branch: string | null = null, upstream: string | null = null, ahead = 0, behind = 0
  const m = /^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(head)
  if (m && !head.startsWith('HEAD (no branch)')) {
    branch = m[1]
    upstream = m[2] ?? null
    ahead = Number(/ahead (\d+)/.exec(m[3] ?? '')?.[1] ?? 0)
    behind = Number(/behind (\d+)/.exec(m[3] ?? '')?.[1] ?? 0)
  }
  const changes: GitChange[] = []
  const from = new Map<string, string>()
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (e.length < 4) continue
    const x = e[0], y = e[1], path = e.slice(3)
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') { // next entry is the old path
      const old = parts[++i]
      if (old && x !== 'C' && y !== 'C') from.set(path, old)
    }
    if (x === '!' || path.split('/').some(isHidden)) continue
    if (x === '?') { changes.push({ path, status: 'U', staged: false }); continue }
    const conflict = x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')
    if (conflict) { changes.push({ path, status: '!', staged: false }); continue }
    if (LETTER[x]) changes.push({ path, status: LETTER[x], staged: true })
    if (LETTER[y]) changes.push({ path, status: LETTER[y], staged: false })
  }
  return { branch, upstream, ahead, behind, changes, from }
}

/** Unified `git diff` output -> numbered lines, control characters made visible. Each file starts with a '@' line naming it. The hunk header's counts say what is content, so a changed line may itself look like a header. Pure. */
export function parseDiff(text: string): GitDiffLine[] {
  const out: GitDiffLine[] = []
  const rows = text.split('\n')
  if (rows[rows.length - 1] === '') rows.pop()
  let a = 0, b = 0, leftA = 0, leftB = 0, from = '', mode = ''
  const head = (t: string) => { out.push({ kind: '@', text: visible(t) }) }
  for (const r of rows) {
    if (r.startsWith('\\')) { out.push({ kind: ' ', text: visible(r) }); continue } // "\ No newline at end of file"
    if (leftA > 0 || leftB > 0) {
      const t = visible(r.slice(1))
      if (r[0] === '+') { out.push({ kind: '+', new: b++, text: t }); leftB-- }
      else if (r[0] === '-') { out.push({ kind: '-', old: a++, text: t }); leftA-- }
      else { out.push({ kind: ' ', old: a++, new: b++, text: t }); leftA--; leftB-- } // '' too: diff.suppressBlankEmpty
      continue
    }
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(r)
    if (h) { a = Number(h[1]); leftA = Number(h[2] ?? 1); b = Number(h[3]); leftB = Number(h[4] ?? 1); head(r) }
    else if (r.startsWith('diff --git ')) { // "a/<name> b/<name>": the same name twice, unless rename lines follow
      const n = r.slice(11)
      head(n.slice(0, (n.length - 1) / 2).replace(/^("?)a\//, '$1'))
    }
    else if (r.startsWith('rename from ')) from = r.slice(12)
    else if (r.startsWith('rename to ')) { out.pop(); head(`${from} → ${r.slice(10)}`) }
    else if (r.startsWith('old mode ')) mode = r.slice(9)
    else if (r.startsWith('new mode ')) head(`mode ${mode} → ${r.slice(9)}`)
    else if (r.startsWith('Binary files ')) head('Binary file, not shown')
    else if (r.startsWith('* Unmerged path ')) head('Merge conflict')
  }
  return out
}

export interface GitDeps {
  ready: Promise<void>                    // login env captured
  env: () => Record<string, string>       // cached login env
}

interface Run { code: number | string | null; stdout: string; stderr: string }

export function createGit(d: GitDeps) {
  function findGit(): string {
    for (const dir of (d.env().PATH ?? '').split(':')) {
      const f = join(dir, 'git')
      if (!dir.startsWith('/')) continue
      try { if (statSync(f).isFile()) { accessSync(f, constants.X_OK); return f } } catch { /* next */ }
    }
    return '/usr/bin/git'
  }
  const run = (cwd: string, args: string[], timeout = 30_000, maxBuffer = 10 * 1024 * 1024): Promise<Run> => new Promise((resolve) => {
    try {
      const c = execFile(findGit(), ['--no-optional-locks', ...args], { cwd, env: { ...d.env(), GIT_TERMINAL_PROMPT: '0' }, timeout, maxBuffer },
        (e, stdout, stderr) => resolve({ code: e ? ((e as { code?: number | string }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) }))
      c.stdin?.end()
    } catch { resolve({ code: 1, stdout: '', stderr: 'Too many files for one git command.' }) } // past the OS argument limit execFile throws at once
  })
  const fail = (r: Run): { ok: false; message: string } => ({ ok: false, message: strip(r.stderr || r.stdout) || `git exited with code ${r.code}` })

  /** null = `path` is itself a git repo (git would otherwise answer for a parent folder's repo). */
  async function notRepo(path: string, timeout?: number): Promise<'unavailable' | 'not-git' | null> {
    await d.ready
    const top = await run(path, ['rev-parse', '--show-toplevel'], timeout)
    if (top.code === 'ENOENT') return 'unavailable'
    try { if (top.code === 0 && realpathSync(top.stdout.trim()) === path) return null } catch { /* not a repo */ }
    return 'not-git'
  }

  async function status(path: string): Promise<GitState> {
    const no = await notRepo(path)
    if (no) return { state: no }
    const rev = async (name: string) => (await run(path, ['rev-parse', '--verify', '-q', name])).stdout.trim() || null
    const [st, rem, commits, head, upstreamHead, merge] = await Promise.all([run(path, STATUS), run(path, ['remote']), log(path, 0), rev('HEAD'), rev('@{u}'), rev('MERGE_HEAD')])
    if (st.code !== 0) return { state: 'unavailable' }
    const mergeBase = head && upstreamHead ? (await run(path, ['merge-base', head, upstreamHead])).stdout.trim() || null : null
    const { from: _from, ...parsed } = parseStatus(st.stdout)
    return { state: 'ok', ...parsed, hasRemote: rem.stdout.trim() !== '', commits, head, upstreamHead, mergeBase, merging: !!merge }
  }

  /** One page of the Graph (api.md §14): the branch's commits and its upstream's, every commit before its parents (`--topo-order`), after the first `skip`. [] on a repo with no commits. */
  async function log(path: string, skip: unknown): Promise<GitCommit[]> {
    if (typeof skip !== 'number' || !Number.isInteger(skip) || skip < 0 || skip > 1_000_000) return []
    if (await notRepo(path)) return [] // git would answer for a parent folder's repo
    const up = (await run(path, ['rev-parse', '--verify', '-q', '@{u}'])).code === 0
    const r = await run(path, ['log', '-n', String(PAGE), `--skip=${skip}`, '--topo-order', '--decorate=short', '--format=%H%x1f%P%x1f%an%x1f%aI%x1f%D%x1f%s%x1f%b%x1e', 'HEAD', ...(up ? ['@{u}'] : []), '--'])
    if (r.code !== 0) return []
    return r.stdout.split('\x1e').map((x) => x.replace(/^\n/, '')).filter(Boolean).map((x) => {
      const [hash, parents, author, date, refs, subject, body] = x.split('\x1f')
      return { hash, parents: parents ? parents.split(' ') : [], author, date, subject: subject ?? '', ...(body?.trim() ? { body: body.trim().slice(0, 4000) } : {}), refs: refs ? refs.split(', ') : [] }
    })
  }

  /** The full hash, when `hash` names a commit that HEAD or its upstream reaches: the ones the Graph can list. */
  async function reachable(path: string, hash: unknown): Promise<string | null> {
    if (typeof hash !== 'string' || !/^[0-9a-f]{7,40}$/i.test(hash)) return null
    const full = (await run(path, ['rev-parse', '--verify', '-q', `${hash}^{commit}`])).stdout.trim()
    if (!full) return null
    for (const tip of ['HEAD', '@{u}']) if ((await run(path, ['merge-base', '--is-ancestor', full, tip])).code === 0) return full
    return null
  }

  /** The paths of `paths` (stage / unstage / ignore), if every one is a row `git status` lists now on that side. Hidden files are never listed, so never pass. */
  async function listed(path: string, paths: unknown, staged: boolean): Promise<{ paths: string[]; from: Map<string, string> } | null> {
    if (!Array.isArray(paths) || paths.length > MAX_PATHS) return null
    paths = Array.from(paths) // a hole in the array becomes undefined, which `some` and `every` would skip
    if (!Array.isArray(paths) || !paths.length || paths.length > MAX_PATHS || paths.some((p) => typeof p !== 'string')) return null
    if (await notRepo(path)) return null
    const st = await run(path, STATUS)
    if (st.code !== 0) return null
    const s = parseStatus(st.stdout)
    const rows = new Set(s.changes.filter((c) => c.staged === staged).map((c) => c.path))
    return paths.every((p) => rows.has(p)) ? { paths: [...new Set(paths as string[])], from: s.from } : null
  }
  const MANY: GitResult = { ok: false, message: `That is more than ${MAX_PATHS.toLocaleString('en-US')} files at once. Do it a folder at a time (tree view), or in a terminal.` }
  const many = (paths: unknown) => Array.isArray(paths) && paths.length > MAX_PATHS
  const STALE: GitResult = { ok: false, message: 'Those changes are no longer listed. Refresh and try again.' }

  /** `git add -A` of exactly these rows. A file replaced by a folder: its name also matches what is in the folder (maybe a hidden file), so that is left out; the folder's own rows, being under an excluded name, go in a second call. null = done. */
  async function add(path: string, paths: string[]): Promise<Run | null> {
    const all = new Set(paths)
    const under = (p: string) => { for (let i = p.indexOf('/'); i > 0 && i < p.length - 1; i = p.indexOf('/', i + 1)) if (all.has(p.slice(0, i))) return true; return false }
    // shortcut: one add call per set, upgrade to chunking if a change set exceeds the OS arg limit
    // a folder replaced by a file: the first call has already staged the deletions under it, and git refuses a name it can no longer match
    const there = (p: string) => { try { lstatSync(join(path, p)); return true } catch { return false } }
    // a submodule or a repo inside this one is staged as one entry, and an exclude of `p/` would leave it out too
    const whole = (p: string) => p.endsWith('/') || there(join(p, '.git'))
    for (const set of [paths.filter((p) => !under(p)), paths.filter((p) => under(p) && there(p))]) {
      if (!set.length) continue
      const r = await run(path, ['add', '-A', '--', ...set.flatMap((p) => whole(p) ? [`:(top,literal)${p}`] : [`:(top,literal)${p}`, `:(top,literal,exclude)${p}/`])])
      if (r.code !== 0) return r
    }
    return null
  }

  /** Stage Changes (api.md §14): `git add -A` of unstaged rows only. */
  async function stage(path: string, paths: unknown): Promise<GitResult> {
    if (many(paths)) return MANY
    const l = await listed(path, paths, false)
    if (!l) return STALE
    const r = await add(path, l.paths)
    return r ? fail(r) : { ok: true }
  }

  /** Unstage Changes (api.md §14): the index goes back to HEAD for staged rows only; the files on disk are not touched. */
  async function unstage(path: string, paths: unknown): Promise<GitResult> {
    if (many(paths)) return MANY
    const l = await listed(path, paths, true)
    if (!l) return STALE
    if ((await run(path, ['rev-parse', '--verify', '-q', 'HEAD'])).code !== 0) { // no commit yet: nothing to go back to
      const r = await run(path, ['--literal-pathspecs', 'rm', '--cached', '-q', '--', ...l.paths])
      return r.code === 0 ? { ok: true } : fail(r)
    }
    // a staged rename's old name comes back into the index too (a hidden one stays as it is: the commit check then refuses it)
    const olds = l.paths.map((p) => l.from.get(p)).filter((o): o is string => !!o && !o.split('/').some(isHidden))
    const r = await run(path, ['--literal-pathspecs', 'restore', '--staged', '--', ...l.paths, ...olds])
    return r.code === 0 ? { ok: true } : fail(r)
  }

  /** Add to .gitignore (api.md §14): appends unstaged rows to `<path>/.gitignore`, a plain file or a new one, never through a link. */
  async function ignore(path: string, paths: unknown): Promise<GitResult> {
    if (many(paths)) return MANY
    const l = await listed(path, paths, false)
    if (!l) return STALE
    if (l.paths.some((p) => /[\n\r]/.test(p))) return { ok: false, message: "Can't ignore a name with a line break in it." }
    // a leading / and the pattern's special characters written out, so each line names that one path and no same-named file deeper down
    const lines = l.paths.map((p) => '/' + p.replace(/[\\[*?]/g, '\\$&').replace(/ $/, '\\ '))
    let fd: number
    try { fd = openSync(join(path, '.gitignore'), constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644) } catch { return { ok: false, message: "Can't write .gitignore here." } }
    try {
      const s = fstatSync(fd)
      if (!s.isFile()) return { ok: false, message: ".gitignore isn't a plain file." }
      const last = Buffer.alloc(1)
      const open = s.size > 0 && readSync(fd, last, 0, 1, s.size - 1) === 1 && last[0] !== 10 // the last line has no line break yet
      writeSync(fd, `${open ? '\n' : ''}${lines.join('\n')}\n`)
      return { ok: true }
    } catch { return { ok: false, message: "Can't write .gitignore here." } } finally { closeSync(fd) }
  }

  /** Commits what is staged (api.md §14). `all`: every listed unstaged change is staged first. `amend`: the last commit is replaced, keeping its message when `message` is empty. */
  async function commit(path: string, message: unknown, opts: GitCommitOptions = {}): Promise<GitResult> {
    const amend = opts.amend === true
    if (typeof message !== 'string' || (!message.trim() && !amend) || message.length > MAX_MSG || message.includes('\0')) return { ok: false, message: 'Enter a commit message.' }
    if (await notRepo(path)) return { ok: false, message: 'Not a git repository.' } // git would commit in, or amend, a parent folder's repo
    if ((await run(path, ['diff', '--name-only', '--diff-filter=U', '-z'])).stdout) return { ok: false, message: 'Resolve the merge conflicts first.' }
    // --no-renames: a hidden file renamed to a plain name is listed under both names
    const staged = async () => (await run(path, ['diff', '--cached', '--name-only', '--no-renames', '-z'])).stdout.split('\0').filter(Boolean)
    let names = await staged()
    if (opts.all === true) {
      // stage only what the panel shows (hidden paths are dropped by parseStatus)
      const st = await run(path, STATUS)
      const paths = [...new Set(parseStatus(st.stdout).changes.filter((c) => !c.staged).map((c) => c.path))]
      const a = paths.length ? await add(path, paths) : null
      if (a) return fail(a)
      names = await staged()
      if (!names.length && !amend) return { ok: false, message: 'Nothing to commit.' }
    }
    // a merge under way whose result equals our side has nothing staged, and still needs its commit
    const merging = (await run(path, ['rev-parse', '--verify', '-q', 'MERGE_HEAD'])).code === 0
    if (!names.length && !amend && !merging) return { ok: false, message: 'There are no staged changes to commit.' }
    if (names.some((n) => n.split('/').some(isHidden))) return { ok: false, message: 'A hidden file (like .env) is staged. Unstage it in a terminal first.' }
    const r = await run(path, ['commit', ...(amend ? ['--amend'] : []), ...(message.trim() ? ['-m', message] : ['--no-edit'])], 60_000)
    return r.code === 0 ? { ok: true } : fail(r)
  }

  async function push(path: string): Promise<GitResult> {
    if (await notRepo(path)) return { ok: false, message: 'Not a git repository.' } // git would act on a parent folder's repo
    const br = await run(path, ['symbolic-ref', '--short', '-q', 'HEAD'])
    const branch = br.stdout.trim()
    if (!branch) return { ok: false, message: 'Not on a branch.' }
    const remotes = (await run(path, ['remote'])).stdout.split('\n').filter(Boolean)
    if (!remotes.length) return { ok: false, message: 'No remote to push to.' }
    const up = await run(path, ['rev-parse', '--abbrev-ref', '@{u}'])
    const r = await run(path, up.code === 0 ? ['push'] : ['push', '-u', remotes.includes('origin') ? 'origin' : remotes[0], branch], 120_000)
    return r.code === 0 ? { ok: true } : fail(r)
  }

  /** An untracked file as all added, without a header. */
  async function newFile(path: string, rel: string): Promise<GitDiff> {
    // --no-index looks inside a folder, or a link to one, even outside the repo: neither gets to git.
    try {
      const s = lstatSync(join(path, rel))
      if (s.isSymbolicLink()) return { state: 'ok', lines: parseDiff(`@@ -0,0 +1 @@\n+${readlinkSync(join(path, rel)).replaceAll('\n', '\\n')}\n`), truncated: false }
      if (!s.isFile()) return { state: 'ok', lines: [], truncated: false } // a repo inside this one
    } catch { return { state: 'none' } }
    const r = await run(path, [...DIFF, '--no-index', '--', '/dev/null', `./${rel}`], 30_000, MAX_DIFF)
    const truncated = r.code === CUT
    if (!truncated && r.code !== 0 && !(r.code === 1 && (r.stdout || !r.stderr))) return { state: 'unavailable' }
    if (/^Binary files /m.test(r.stdout) && !/^@@ /m.test(r.stdout)) return { state: 'binary' }
    return { state: 'ok', lines: parseDiff(r.stdout).slice(1), truncated }
  }

  /** Everything in the working tree at `path` that commit `from` lacks: commits, uncommitted and untracked. With `to`: only what commit `to` changed since `from`. Hidden files are left out. */
  function diffFrom(path: string, from: string, to?: string, only?: string): Promise<GitDiff> {
    return diffRevs(path, to ? [from, to] : [from], !to, only)
  }

  /** `git diff <revs>` as one diff, hidden files left out. `untracked`: untracked files follow, as all added. `only`: just that file. */
  async function diffRevs(path: string, revs: string[], untracked: boolean, only?: string): Promise<GitDiff> {
    const secret = (f: string) => f !== '' && f.split('/').some(isHidden)
    const [names, fresh] = await Promise.all([
      run(path, ['diff', '--name-only', '--no-renames', '--no-relative', '-z', ...revs, '--']),
      untracked ? run(path, ['ls-files', '--others', '--exclude-standard', '-z']) : { code: 0, stdout: '' }
    ])
    if (names.code !== 0 || fresh.code !== 0) return { state: 'unavailable' }
    // `only` also matches what is inside a folder of that name, maybe a hidden file: a file's diff never shows a folder's contents
    const specs = only ? [`:(top,literal)${only}`, `:(top,literal,exclude)${only.replace(/\/+$/, '')}/`] : ['.', ...names.stdout.split('\0').filter(secret).map((f) => `:(top,literal,exclude)${f}`)]
    const r = await run(path, [...DIFF, '-M', ...revs, '--', ...specs], 30_000, MAX_DIFF)
    let truncated = r.code === CUT
    if (!truncated && r.code !== 0) return { state: 'unavailable' }
    const lines = parseDiff(r.stdout)
    let size = r.stdout.length
    for (const f of fresh.stdout.split('\0').filter((f) => f && !secret(f))) {
      if (truncated || size > MAX_DIFF) { truncated = true; break }
      const n = await newFile(path, f)
      const more: GitDiffLine[] = n.state === 'ok' ? n.lines : [{ kind: '@', text: 'Binary file, not shown' }]
      for (const l of [{ kind: '@' as const, text: visible(f) }, ...more]) { lines.push(l); size += l.text.length + 20 } // the 20: many empty files are cut too
      if (n.state === 'ok' && n.truncated) truncated = true
    }
    return lines.length ? { state: 'ok', lines, truncated } : { state: 'none' }
  }

  /** All changes (api.md §11): everything uncommitted, staged or not, and untracked files, as one diff. */
  async function diffAll(path: string, staged?: unknown): Promise<GitDiff> {
    if (staged !== undefined && typeof staged !== 'boolean') return { state: 'invalid' }
    if (await notRepo(path)) return { state: 'unavailable' }
    const head = await run(path, ['rev-parse', '--verify', '-q', 'HEAD'])
    const base = head.code === 0 ? 'HEAD' : EMPTY_TREE // no commit yet
    if (staged === true) return diffRevs(path, ['--cached', base], false) // Open Staged Changes (api.md §14)
    if (staged === false) return diffRevs(path, [], true) // Open Changes: the working tree against the index, and untracked files
    return diffFrom(path, base)
  }

  /** One row of the Changes list as a unified diff (api.md §10). Only a path `git status` lists now. */
  async function diff(path: string, rel: unknown, staged: unknown): Promise<GitDiff> {
    if (typeof rel !== 'string' || !rel || rel.length > 4096 || rel.includes('\0') || typeof staged !== 'boolean' || rel.split('/').some(isHidden)) return { state: 'invalid' }
    if (await notRepo(path)) return { state: 'unavailable' }
    const st = await run(path, STATUS)
    if (st.code !== 0) return { state: 'unavailable' }
    const { changes, from } = parseStatus(st.stdout)
    const change = changes.find((c) => c.path === rel && c.staged === staged)
    if (!change) return { state: 'none' }
    if (change.status === 'U') return newFile(path, rel)
    const old = change.status === 'R' ? from.get(rel) : undefined
    // git pairs a rename only when it gets both names; a hidden old file's text stays out.
    const names = old && !old.split('/').some(isHidden) ? [old, rel] : [rel]
    // A file replaced by a folder: its name also matches what is in the folder, which has rows of its own (or is hidden).
    const specs = names.flatMap((n) => [`:(top,literal)${n}`, `:(top,literal,exclude)${n}/`])
    const args = [staged ? '--cached' : '--ours', '-M', '--', ...specs] // --ours: a conflict against our side
    const r = await run(path, [...DIFF, ...args], 30_000, MAX_DIFF)
    const truncated = r.code === CUT
    if (!truncated && r.code !== 0) return { state: 'unavailable' }
    if (/^Binary files /m.test(r.stdout) && !/^@@ /m.test(r.stdout)) return { state: 'binary' }
    const lines = parseDiff(r.stdout)
    return { state: 'ok', lines: lines.filter((l) => l.kind !== '@' || l.text !== visible(rel)), truncated } // the view already names the file
  }

  /** Pull (round five A2): fast-forward only, so never a merge commit and never a rebase. Failure: git's last stderr line.
   *  A fetch, then a merge, not `git pull`: only `merge` takes --no-overwrite-ignore, which stops a remote that starts tracking a file you ignore (.env) from replacing yours. */
  async function pull(path: string): Promise<GitResult> {
    if (await notRepo(path)) return { ok: false, message: 'Not a git repository.' } // git would act on a parent folder's repo
    await d.ready
    const last = (r: Run): GitResult => ({ ok: false, message: strip(r.stderr).split('\n').filter(Boolean).pop() || fail(r).message })
    const f = await run(path, ['fetch'], 120_000)
    if (f.code !== 0) return last(f)
    const r = await run(path, ['merge', '--ff-only', '--no-overwrite-ignore', '--no-autostash', '@{u}'], 120_000)
    return r.code === 0 ? { ok: true } : last(r)
  }

  /** Sync Changes (api.md §14): Pull, then Push. Nothing is pushed when the pull fails. */
  async function sync(path: string): Promise<GitResult> {
    const p = await pull(path)
    return p.ok ? push(path) : p
  }

  /** Fetch From All Remotes (api.md §14): nothing in the working tree changes. */
  async function fetch(path: string): Promise<GitResult> {
    if (await notRepo(path)) return { ok: false, message: 'Not a git repository.' } // git would act on a parent folder's repo
    const r = await run(path, ['fetch', '--all'], 120_000)
    return r.code === 0 ? { ok: true } : { ok: false, message: strip(r.stderr).split('\n').filter(Boolean).pop() || fail(r).message }
  }

  /** True when a folder on the way to `rel` is a link: git and the Trash would then act outside the repo. */
  function throughLink(path: string, rel: string): boolean {
    for (let at = dirname(rel); at !== '.'; at = dirname(at)) {
      try { if (lstatSync(join(path, at)).isSymbolicLink()) return true } catch { /* gone: nothing to follow */ }
    }
    return false
  }

  /** Discard changes (round five A3): one path `git status` lists now. Tracked: back to its committed state, staged or not. Untracked or newly added: unstaged and handed to `trash` (the Files tree's). */
  async function discard(path: string, rel: unknown, trash: (rel: string) => Promise<GitResult>): Promise<GitResult> {
    const no = (message: string): GitResult => ({ ok: false, message })
    if (typeof rel !== 'string' || !rel || rel.length > 4096 || rel.includes('\0') || rel.split('/').some(isHidden)) return no("Can't discard that.")
    if (await notRepo(path)) return no("Git isn't available here.")
    const st = await run(path, STATUS)
    if (st.code !== 0) return fail(st)
    const { changes, from } = parseStatus(st.stdout)
    const rows = changes.filter((c) => c.path === rel)
    if (!rows.length) return no('That file has no changes any more.')
    const old = from.get(rel) // a rename: the old name comes back too
    if (old?.split('/').some(isHidden)) return no('It was renamed from a hidden file. Discard it in a terminal.')
    if (throughLink(path, rel) || (old && throughLink(path, old))) return no("Can't discard a file behind a link.")
    // A conflict's file may exist on neither side's HEAD: restoring it would delete it for good.
    if ((await run(path, ['--literal-pathspecs', 'ls-files', '-u', '-z', '--', rel])).stdout) return no('Resolve the merge conflict first.')
    // Everything below is checked before anything changes. `git restore` deletes whatever stands where a HEAD file belongs,
    // and removes a file that HEAD doesn't have, so (security review, round five H1):
    const kind = (p: string): 'dir' | 'other' | null => { try { return lstatSync(join(path, p)).isDirectory() ? 'dir' : 'other' } catch { return null } }
    const blocked = (p: string) => { for (let at = dirname(p); at !== '.'; at = dirname(at)) if (kind(at) === 'other') return true; return false }
    const onDisk = kind(rel)
    // a folder where the file was (its contents would go), or a file where one of its folders was
    if (onDisk === 'dir' || blocked(rel) || (old && blocked(old))) return no("A folder or file is in its place. Discard it in a terminal.")
    // a rename's old name comes back: never over something that has taken that name since
    if (old && old.toLowerCase() !== rel.toLowerCase() && kind(old)) return no('Another file has taken its old name. Move that first.')
    // Staged and changed again: only the unstaged edit goes; the staged version comes back from the index and stays staged (VS Code's Discard).
    // Only when the index really holds a staged version: not after `rm --cached` (the disk copy is the only one; its rows are a staged D and an untracked U). An `add -N` entry has no staged row.
    const entry = (await run(path, ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', rel])).stdout
    if (rows.some((c) => c.staged) && rows.some((c) => !c.staged && (c.status === 'M' || c.status === 'D')) && /^\d+ [0-9a-f]+ 0\t/.test(entry)) {
      const r = await run(path, ['--literal-pathspecs', 'restore', '--worktree', '--no-recurse-submodules', '--', rel])
      return r.code === 0 ? { ok: true } : fail(r)
    }
    // a file or a submodule in HEAD, not a folder: a file standing where a HEAD folder was has no committed version
    const inHead = async (p: string) => /^\d+ (blob|commit) /.test((await run(path, ['--literal-pathspecs', 'ls-tree', 'HEAD', '--', p])).stdout)
    // HEAD doesn't have it (untracked, added, add -N, a copy, a rename's new name): the file on disk is the only one, so it goes to the Trash, never deleted.
    if (!(await inHead(rel))) {
      if (rows.some((c) => c.status !== 'U')) {
        const r = await run(path, ['--literal-pathspecs', 'rm', '--cached', '--force', '--quiet', '--', rel])
        if (r.code !== 0) return fail(r)
      }
      if (onDisk) { const t = await trash(rel); if (!t.ok) return t }
      if (!old || !(await inHead(old))) return { ok: true }
      const r = await run(path, ['--literal-pathspecs', 'restore', '--staged', '--worktree', '--source=HEAD', '--no-recurse-submodules', '--', old])
      return r.code === 0 ? { ok: true } : fail(r)
    }
    // HEAD has it but the index doesn't (`git rm --cached`, or removed and written anew): restore would overwrite the only copy of what is on disk
    if (onDisk && !(await run(path, ['--literal-pathspecs', 'ls-files', '-z', '--', rel])).stdout) { const t = await trash(rel); if (!t.ok) return t }
    const r = await run(path, ['--literal-pathspecs', 'restore', '--staged', '--worktree', '--source=HEAD', '--no-recurse-submodules', '--', rel])
    return r.code === 0 ? { ok: true } : fail(r)
  }

  /** What a commit is compared with: its first parent, or the empty tree for a first commit. */
  const parentOf = async (path: string, full: string) => (await run(path, ['rev-parse', '--verify', '-q', `${full}^`])).stdout.trim() || EMPTY_TREE

  /** One commit's diff (round five A4): only a commit the Graph can list (`reachable`). A merge is shown against its first parent. `only` (api.md §14): just that file. */
  async function show(path: string, hash: unknown, only?: unknown): Promise<GitDiff> {
    if (only !== undefined && (typeof only !== 'string' || !only || only.length > 4096 || only.includes('\0') || only.split('/').some(isHidden))) return { state: 'invalid' }
    if (await notRepo(path)) return { state: 'unavailable' }
    const full = await reachable(path, hash)
    if (!full) return { state: 'invalid' }
    return diffFrom(path, await parentOf(path, full), full, only)
  }

  /** The files one commit changed (api.md §14), with its added and removed line counts. Hidden files are left out of both. */
  async function commitFiles(path: string, hash: unknown): Promise<GitCommitFiles> {
    if (await notRepo(path)) return { state: 'unavailable' }
    const full = await reachable(path, hash)
    if (!full) return { state: 'invalid' }
    const from = await parentOf(path, full)
    const names = await run(path, ['diff', '--name-status', '-M', '--no-relative', '-z', from, full, '--'])
    if (names.code !== 0) return { state: 'unavailable' }
    const files: { path: string; status: GitFileStatus }[] = [], secret: string[] = []
    const t = names.stdout.split('\0')
    for (let i = 0; i + 1 < t.length; i += 2) {
      const paired = t[i][0] === 'R' || t[i][0] === 'C' // then two names follow: old, new
      const old = paired ? t[++i] : null, name = t[i + 1]
      for (const n of [old, name]) if (n && n.split('/').some(isHidden)) secret.push(n)
      if (name && !name.split('/').some(isHidden)) files.push({ path: name, status: LETTER[t[paired ? i - 1 : i][0]] ?? 'M' })
    }
    const stat = await run(path, ['diff', '--shortstat', '--no-relative', from, full, '--', '.', ...secret.map((f) => `:(top,literal,exclude)${f}`)])
    const n = (re: RegExp) => Number(re.exec(stat.stdout)?.[1] ?? 0)
    return { state: 'ok', files, added: n(/(\d+) insertion/), removed: n(/(\d+) deletion/) }
  }

  let counting: Promise<GitCount[]> | null = null
  /** Changed files and unpushed commits per repo; one git can't read is left out. A call made while another runs shares its answer. */
  function counts(repos: { root: string; name: string; path: string }[]): Promise<GitCount[]> {
    const queue = [...repos], out: GitCount[] = []
    const worker = async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        if (await notRepo(r.path, 10_000)) continue
        // No command from the config of a repo nobody opened: no fsmonitor, no look inside submodules, and none at all if the repo brings its own filters (status runs them).
        const own = await run(r.path, ['config', '-z', '--show-scope', '--includes', '--name-only', '--get-regexp', '^filter\\.'], 10_000)
        if (own.code !== 1 && (own.code !== 0 || own.stdout.split('\0').some((x) => x === 'local' || x === 'worktree'))) continue // 1 = no filters
        const st = await run(r.path, ['-c', 'core.fsmonitor=false', ...STATUS, '--ignore-submodules=dirty'], 10_000)
        if (st.code !== 0) continue
        const s = parseStatus(st.stdout)
        out.push({ root: r.root, name: r.name, changed: new Set(s.changes.map((c) => c.path)).size, ahead: s.ahead, behind: s.behind })
      }
    }
    return counting ??= Promise.all(Array.from({ length: 4 }, worker)).then(() => out).finally(() => { counting = null })
  }

  /** Go to file (api.md §13 D): tracked files plus untracked ones that aren't ignored, hidden names left out, at most 20,000. [] when git can't list. */
  async function listFiles(path: string): Promise<string[]> {
    if (await notRepo(path)) return []
    // shortcut: a tracked file deleted from disk is still listed (the preview then says it is gone); drop the `ls-files --deleted` names if that gets in the way.
    const r = await run(path, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], 30_000, 8 * 1024 * 1024)
    if (r.code !== 0 && r.code !== CUT) return []
    const names = r.stdout.split('\0')
    names.pop() // what follows the last NUL: nothing, or a name cut short by the buffer limit
    const out = new Set<string>() // a file with a merge conflict is listed once per stage
    for (const f of names) {
      if (out.size >= MAX_FILES) break
      if (f && !f.endsWith('/') && !f.split('/').some(isHidden)) out.add(f) // `sub/`: a repo inside the repo, not a file
    }
    return [...out]
  }

  return { status, commit, push, pull, sync, fetch, stage, unstage, ignore, log, commitFiles, discard, show, diff, diffAll, counts, run, fail, notRepo, diffFrom, listFiles }
}
