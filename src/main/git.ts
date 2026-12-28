import { execFile } from 'node:child_process'
import { accessSync, constants, lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { GitChange, GitCommit, GitCount, GitDiff, GitDiffLine, GitFileStatus, GitResult, GitState } from '../shared/types'
import { visible } from './asks'
import { isHidden } from './repos'

const MAX_MSG = 10_000
const MAX_DIFF = 256 * 1024
const strip = (s: string) => s.replace(/:\/\/[^\s/@]*@/g, '://').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '').trim().slice(0, 2000)
const STATUS = ['status', '--porcelain=v1', '-z', '-b', '-uall']
const DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/']
const CUT = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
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
    if (conflict) { changes.push({ path, status: 'M', staged: false }); continue }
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
    const c = execFile(findGit(), ['--no-optional-locks', ...args], { cwd, env: { ...d.env(), GIT_TERMINAL_PROMPT: '0' }, timeout, maxBuffer },
      (e, stdout, stderr) => resolve({ code: e ? ((e as { code?: number | string }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) }))
    c.stdin?.end()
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
    const [st, rem, log] = await Promise.all([
      run(path, STATUS),
      run(path, ['remote']),
      run(path, ['log', '-n', '50', '--decorate=short', '--format=%H%x1f%an%x1f%aI%x1f%D%x1f%s%x1e'])
    ])
    if (st.code !== 0) return { state: 'unavailable' }
    const commits: GitCommit[] = log.code !== 0 ? [] : log.stdout.split('\x1e').map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
      const [hash, author, date, refs, subject] = r.split('\x1f')
      return { hash, author, date, subject: subject ?? '', refs: refs ? refs.split(', ') : [] }
    })
    const { from: _from, ...parsed } = parseStatus(st.stdout)
    return { state: 'ok', ...parsed, hasRemote: rem.stdout.trim() !== '', commits }
  }

  /** `all`: every listed change, not only the staged ones. */
  async function commit(path: string, message: unknown, all = false): Promise<GitResult> {
    if (typeof message !== 'string' || !message.trim() || message.length > MAX_MSG || message.includes('\0')) return { ok: false, message: 'Enter a commit message.' }
    await d.ready
    if ((await run(path, ['diff', '--name-only', '--diff-filter=U', '-z'])).stdout) return { ok: false, message: 'Resolve the merge conflicts first.' }
    const staged = async () => (await run(path, ['diff', '--cached', '--name-only', '-z'])).stdout.split('\0').filter(Boolean)
    let names = await staged()
    if (all || !names.length) {
      // stage only what the panel shows (hidden paths are dropped by parseStatus)
      // shortcut: one add call, upgrade to chunking if a change set exceeds the OS arg limit
      const st = await run(path, STATUS)
      const paths = [...new Set(parseStatus(st.stdout).changes.filter((c) => !c.staged).map((c) => c.path))]
      if (!paths.length && !names.length) return { ok: false, message: 'Nothing to commit.' }
      const a = paths.length ? await run(path, ['--literal-pathspecs', 'add', '-A', '--', ...paths]) : null
      if (a && a.code !== 0) return fail(a)
      names = await staged()
      if (!names.length) return { ok: false, message: 'Nothing to commit.' }
    }
    if (names.some((n) => n.split('/').some(isHidden))) return { ok: false, message: 'A hidden file (like .env) is staged. Unstage it in a terminal first.' }
    const r = await run(path, ['commit', '-m', message], 60_000)
    return r.code === 0 ? { ok: true } : fail(r)
  }

  async function push(path: string): Promise<GitResult> {
    await d.ready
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

  /** Everything in the working tree at `path` that commit `from` lacks: commits, uncommitted and untracked. Hidden files are left out. */
  async function diffFrom(path: string, from: string): Promise<GitDiff> {
    const secret = (f: string) => f !== '' && f.split('/').some(isHidden)
    const [names, fresh] = await Promise.all([
      run(path, ['diff', '--name-only', '--no-renames', '--no-relative', '-z', from, '--']),
      run(path, ['ls-files', '--others', '--exclude-standard', '-z'])
    ])
    if (names.code !== 0 || fresh.code !== 0) return { state: 'unavailable' }
    const r = await run(path, [...DIFF, '-M', from, '--', '.', ...names.stdout.split('\0').filter(secret).map((f) => `:(top,literal,exclude)${f}`)], 30_000, MAX_DIFF)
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
  async function diffAll(path: string): Promise<GitDiff> {
    if (await notRepo(path)) return { state: 'unavailable' }
    const head = await run(path, ['rev-parse', '--verify', '-q', 'HEAD'])
    return diffFrom(path, head.code === 0 ? 'HEAD' : '4b825dc642cb6eb9a060e54bf8d69288fbee4904') // no commit yet: against git's empty tree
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
        out.push({ root: r.root, name: r.name, changed: new Set(s.changes.map((c) => c.path)).size, ahead: s.ahead })
      }
    }
    return counting ??= Promise.all(Array.from({ length: 4 }, worker)).then(() => out).finally(() => { counting = null })
  }

  return { status, commit, push, diff, diffAll, counts, run, fail, notRepo, diffFrom }
}
