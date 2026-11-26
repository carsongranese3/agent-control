import { execFile } from 'node:child_process'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { GitChange, GitCommit, GitFileStatus, GitResult, GitState } from '../shared/types'
import { isHidden } from './repos'

const MAX_MSG = 10_000
const strip = (s: string) => s.replace(/:\/\/[^\s/@]*@/g, '://').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '').trim().slice(0, 2000)
const LETTER: Record<string, GitFileStatus> = { M: 'M', T: 'M', A: 'A', D: 'D', R: 'R', C: 'R' }

/** `git status --porcelain=v1 -z -b` output -> branch info + changes (hidden paths dropped). Pure, for unit tests. */
export function parseStatus(out: string): { branch: string | null; upstream: string | null; ahead: number; behind: number; changes: GitChange[] } {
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
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (e.length < 4) continue
    const x = e[0], y = e[1], path = e.slice(3)
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++ // next entry is the old path
    if (x === '!' || path.split('/').some(isHidden)) continue
    if (x === '?') { changes.push({ path, status: 'U', staged: false }); continue }
    const conflict = x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')
    if (conflict) { changes.push({ path, status: 'M', staged: false }); continue }
    if (LETTER[x]) changes.push({ path, status: LETTER[x], staged: true })
    if (LETTER[y]) changes.push({ path, status: LETTER[y], staged: false })
  }
  return { branch, upstream, ahead, behind, changes }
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
  const run = (cwd: string, args: string[], timeout = 30_000): Promise<Run> => new Promise((resolve) => {
    const c = execFile(findGit(), ['--no-optional-locks', ...args], { cwd, env: { ...d.env(), GIT_TERMINAL_PROMPT: '0' }, timeout, maxBuffer: 10 * 1024 * 1024 },
      (e, stdout, stderr) => resolve({ code: e ? ((e as { code?: number | string }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) }))
    c.stdin?.end()
  })
  const fail = (r: Run): GitResult => ({ ok: false, message: strip(r.stderr || r.stdout) || `git exited with code ${r.code}` })

  async function status(path: string): Promise<GitState> {
    await d.ready
    const top = await run(path, ['rev-parse', '--show-toplevel'])
    if (top.code === 'ENOENT') return { state: 'unavailable' }
    let same = false
    try { same = top.code === 0 && realpathSync(top.stdout.trim()) === path } catch { /* not a repo */ }
    if (!same) return { state: 'not-git' }
    const [st, rem, log] = await Promise.all([
      run(path, ['status', '--porcelain=v1', '-z', '-b', '-uall']),
      run(path, ['remote']),
      run(path, ['log', '-n', '50', '--decorate=short', '--format=%H%x1f%an%x1f%aI%x1f%D%x1f%s%x1e'])
    ])
    if (st.code !== 0) return { state: 'unavailable' }
    const commits: GitCommit[] = log.code !== 0 ? [] : log.stdout.split('\x1e').map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
      const [hash, author, date, refs, subject] = r.split('\x1f')
      return { hash, author, date, subject: subject ?? '', refs: refs ? refs.split(', ') : [] }
    })
    return { state: 'ok', ...parseStatus(st.stdout), hasRemote: rem.stdout.trim() !== '', commits }
  }

  async function commit(path: string, message: unknown): Promise<GitResult> {
    if (typeof message !== 'string' || !message.trim() || message.length > MAX_MSG || message.includes('\0')) return { ok: false, message: 'Enter a commit message.' }
    await d.ready
    if ((await run(path, ['diff', '--name-only', '--diff-filter=U', '-z'])).stdout) return { ok: false, message: 'Resolve the merge conflicts first.' }
    const staged = async () => (await run(path, ['diff', '--cached', '--name-only', '-z'])).stdout.split('\0').filter(Boolean)
    let names = await staged()
    if (!names.length) {
      // stage only what the panel shows (hidden paths are dropped by parseStatus)
      // shortcut: one add call, upgrade to chunking if a change set exceeds the OS arg limit
      const st = await run(path, ['status', '--porcelain=v1', '-z', '-b', '-uall'])
      const paths = [...new Set(parseStatus(st.stdout).changes.map((c) => c.path))]
      if (!paths.length) return { ok: false, message: 'Nothing to commit.' }
      const a = await run(path, ['--literal-pathspecs', 'add', '-A', '--', ...paths])
      if (a.code !== 0) return fail(a)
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

  return { status, commit, push }
}
