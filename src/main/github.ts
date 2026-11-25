import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { accessSync, closeSync, constants, existsSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ErrorCode, GitHubCloneResult, GitHubList, GitHubRepo, GitHubStarList, Result } from '../shared/types'
import { discoverProjects, validRepoName } from './repos'
import { rootState } from './roots'

const NWO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]{1,100}$/
const GH_ENV = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0' }
const FIELDS = 'name,nameWithOwner,description,isPrivate,isFork,isArchived,pushedAt'
// shortcut: first 100 lists x 100 items each, upgrade if an account has more (lists past that just lack repos)
const LISTS_QUERY = 'query { viewer { lists(first: 100) { nodes { name items(first: 100) { nodes { ... on Repository { nameWithOwner } } } } } } }'
const CLONE_TIMEOUT = 10 * 60_000

// ---- pure helpers (unit tests)

/** Any GitHub remote URL form -> lowercase 'owner/name', else null (spec §3 rule 1). */
export function normaliseGitHubUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const u = url.trim()
  const m = /^(?:https?|ssh):\/\/(?:[^@/\s]+@)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(u) ??
    /^git@github\.com:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(u)
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null
}

/** The `url` of [remote "origin"] in a .git/config text, normalised; null if none or not GitHub. */
export function originFromConfig(text: string): string | null {
  let inOrigin = false
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) { inOrigin = /^\s*\[remote\s+"origin"\]\s*$/i.test(line); continue }
    const m = inOrigin ? /^\s*url\s*=\s*(.*?)\s*$/i.exec(line) : null
    if (m) return normaliseGitHubUrl(m[1])
  }
  return null
}

export interface ListItem { nameWithOwner: string; name: string; description: string | null; isPrivate: boolean; isFork: boolean; isArchived: boolean; pushedAt: number | null }

/** Validates gh's JSON; drops (and logs) bad items. Null if the top level isn't an array. */
export function validateRepos(raw: unknown): ListItem[] | null {
  if (!Array.isArray(raw)) return null
  const out: ListItem[] = []
  for (const r of raw) {
    const ok = r && typeof r === 'object' && typeof r.name === 'string' && typeof r.nameWithOwner === 'string' &&
      NWO.test(r.nameWithOwner) && r.nameWithOwner.split('/')[1] === r.name &&
      (r.description == null || typeof r.description === 'string') &&
      typeof r.isPrivate === 'boolean' && typeof r.isFork === 'boolean' && typeof r.isArchived === 'boolean' &&
      (r.pushedAt == null || typeof r.pushedAt === 'string')
    if (!ok) { console.error('[github] dropped item:', JSON.stringify(r)?.slice(0, 120)); continue }
    const desc = ((r.description ?? '') as string).replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 300)
    const t = r.pushedAt ? Date.parse(r.pushedAt) : NaN
    out.push({ nameWithOwner: r.nameWithOwner, name: r.name, description: desc || null,
      isPrivate: r.isPrivate, isFork: r.isFork, isArchived: r.isArchived, pushedAt: t > 0 ? t : null })
  }
  return out
}

/** gh api graphql output -> star lists, keeping only repos in `repos` (their spelling and order). Never throws; bad shape -> []. */
export function validateLists(raw: unknown, repos: { nameWithOwner: string }[]): GitHubStarList[] {
  try {
    const nodes = (raw as any)?.data?.viewer?.lists?.nodes
    if (!Array.isArray(nodes)) return []
    const out: GitHubStarList[] = []
    for (const n of nodes) {
      const name = typeof n?.name === 'string' ? n.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 100).trim() : ''
      if (!name) continue
      const want = new Set<string>()
      for (const i of Array.isArray(n.items?.nodes) ? n.items.nodes : []) if (typeof i?.nameWithOwner === 'string') want.add(i.nameWithOwner.toLowerCase())
      out.push({ name, repos: repos.filter((r) => want.has(r.nameWithOwner.toLowerCase())).map((r) => r.nameWithOwner) })
    }
    return out
  } catch { return [] }
}

export interface LocalProject { name: string; origin: string | null }
export interface MatchCtx { rootOk: boolean; exists: (name: string) => boolean }

/** Spec §3 rules 1-4: which default-root project (if any) is this repo, else why Clone is blocked. */
export function matchLocal(repo: { nameWithOwner: string; name: string }, projects: LocalProject[], ctx: MatchCtx): Pick<GitHubRepo, 'local' | 'blocked'> {
  const nwo = repo.nameWithOwner.toLowerCase()
  const lname = repo.name.toLowerCase()
  const byOrigin = projects.filter((p) => p.origin === nwo).sort((a, b) => a.name.localeCompare(b.name))
  const hit = byOrigin.find((p) => p.name.toLowerCase() === lname) ?? byOrigin[0] ??
    projects.find((p) => !p.origin && p.name.toLowerCase() === lname)
  if (hit) return { local: hit.name, blocked: null }
  if (!ctx.rootOk) return { local: null, blocked: 'root_unavailable' }
  if (repo.name.startsWith('.')) return { local: null, blocked: 'hidden_name' }
  return { local: null, blocked: ctx.exists(repo.name) ? 'folder_exists' : null }
}

const sort = (a: ListItem, b: ListItem) =>
  (a.pushedAt === null ? 1 : 0) - (b.pushedAt === null ? 1 : 0) || (b.pushedAt ?? 0) - (a.pushedAt ?? 0) ||
  a.name.toLowerCase().localeCompare(b.name.toLowerCase())

// ---- impure

function readOrigin(projectPath: string): string | null {
  try {
    if (!lstatSync(join(projectPath, '.git')).isDirectory()) return null
    const fd = openSync(join(projectPath, '.git', 'config'), 'r')
    try {
      const buf = Buffer.alloc(65536)
      return originFromConfig(buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString('utf8'))
    } finally { closeSync(fd) }
  } catch { return null }
}

const CTRL = /[\u0000-\u001f\u007f-\u009f]/g
const firstLine = (s: string, max: number) => s.split('\n').map((l) => l.replace(CTRL, '').trim()).find(Boolean)?.slice(0, max)
const lastLine = (s: string, max: number) => s.split('\n').map((l) => l.replace(CTRL, '').trim()).filter(Boolean).pop()?.slice(0, max)
const err = (code: ErrorCode, message: string): Result<never> => ({ ok: false, error: { code, message } })

export interface GitHubDeps {
  root: string                                    // default root
  test: boolean                                   // NODE_ENV=test and unpackaged: gh only from AGENT_CONTROL_GH
  ready: Promise<void>                            // login env captured
  env: () => Record<string, string>               // cached login env (withoutClaudeSession)
  desktopInstalled: () => boolean
  openDesktop: (url: string) => Promise<void>
}

interface Running { child: ChildProcess; cancelled: boolean; done: Promise<void> }

export function createGitHub(d: GitHubDeps) {
  let ids = new Set<string>()
  let listing: Promise<GitHubList> | null = null
  const running = new Map<string, Running>()

  function findGh(): string | null {
    const dirs = d.test ? [] : (d.env().PATH ?? '').split(':')
    const cands = d.test ? [process.env.AGENT_CONTROL_GH ?? ''] : dirs.map((x) => join(x, 'gh'))
    for (const f of cands) {
      if (!f.startsWith('/')) continue
      try { if (statSync(f).isFile()) { accessSync(f, constants.X_OK); return f } } catch { /* next */ }
    }
    return null
  }
  const ghEnv = () => ({ ...d.env(), ...GH_ENV })

  async function fetchList(): Promise<GitHubList> {
    await d.ready
    const gh = findGh()
    if (!gh) return { state: 'gh_missing' }
    // shortcut: only the first 1000 repos are fetched, upgrade if an account passes that
    const run = (args: string[]) => new Promise<{ e: (Error & { code?: unknown; killed?: boolean }) | null; stdout: string; stderr: string }>((resolve) => {
      const c = execFile(gh, args,
        { env: ghEnv(), timeout: 30_000, maxBuffer: 10 * 1024 * 1024 }, (e, stdout, stderr) => resolve({ e, stdout: String(stdout), stderr: String(stderr) }))
      c.stdin?.end()
    })
    const [out, listsOut] = await Promise.all([run(['repo', 'list', '--json', FIELDS, '--limit', '1000']), run(['api', 'graphql', '-f', `query=${LISTS_QUERY}`])])
    if (out.e) {
      const { e, stderr } = out
      if (e.code === 'ENOENT') return { state: 'gh_missing' }
      if (e.code === 4 || stderr.includes('gh auth login')) return { state: 'signed_out' }
      if (e.killed) return { state: 'error', message: 'timed out' }
      if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { state: 'error', message: 'unexpected output' }
      return { state: 'error', message: firstLine(stderr, 200) ?? 'unexpected output' }
    }
    let items: ListItem[] | null = null
    try { items = validateRepos(JSON.parse(out.stdout)) } catch { /* unexpected output */ }
    if (!items) return { state: 'error', message: 'unexpected output' }
    items.sort(sort)
    ids = new Set(items.map((i) => i.nameWithOwner))

    let realRoot: string | null = null
    try { realRoot = realpathSync(d.root) } catch { /* unavailable */ }
    const rootOk = !!realRoot && rootState(realRoot) === 'ok' && !existsSync(join(realRoot, '.git'))
    const projects: LocalProject[] = rootOk
      ? discoverProjects('default', realRoot!).map((p) => ({ name: p.name, origin: readOrigin(join(realRoot!, p.name)) })) : []
    const exists = (n: string) => { try { lstatSync(join(realRoot!, n)); return true } catch { return false } }
    const repos: GitHubRepo[] = items.map((i) => ({ ...i, ...matchLocal(i, projects, { rootOk, exists }), cloning: running.has(i.nameWithOwner) }))
    let lists: GitHubStarList[] = []
    try {
      if (listsOut.e) throw new Error(firstLine(listsOut.stderr, 200) ?? String(listsOut.e.message))
      const j = JSON.parse(listsOut.stdout)
      if (j?.errors) throw new Error('graphql errors')
      lists = validateLists(j, repos)
    } catch (e) { console.error('[github] lists unavailable:', String((e as Error)?.message ?? e).slice(0, 200)) }
    return { state: 'ok', owner: items[0]?.nameWithOwner.split('/')[0] ?? null, repos, lists }
  }

  function list(): Promise<GitHubList> {
    listing ??= fetchList().catch((e): GitHubList => ({ state: 'error', message: String(e?.message ?? e).slice(0, 200) }))
      .finally(() => { listing = null })
    return listing
  }

  function clone(id: unknown): Promise<Result<GitHubCloneResult>> {
    if (typeof id !== 'string') return Promise.resolve(err('INVALID_ARGUMENT', 'Invalid repo'))
    if (!ids.has(id)) return Promise.resolve(err('UNKNOWN_GITHUB_REPO', 'Unknown GitHub repo'))
    if (running.has(id)) return Promise.resolve(err('CLONE_IN_PROGRESS', 'Already cloning'))
    const gh = findGh()
    if (!gh) return Promise.resolve(err('GH_MISSING', 'GitHub CLI (gh) not found'))
    let realRoot: string
    try {
      realRoot = realpathSync(d.root)
      if (rootState(realRoot) !== 'ok' || existsSync(join(realRoot, '.git'))) throw new Error('unusable')
    } catch { return Promise.resolve(err('ROOT_UNREADABLE', 'The default root is missing or unusable')) }
    const name = id.split('/')[1]
    if (!NWO.test(id) || !validRepoName(name)) return Promise.resolve(err('INVALID_REPO', 'Invalid repo name'))
    const target = join(realRoot, name)
    try { lstatSync(target); return Promise.resolve(err('TARGET_EXISTS', `${name} already exists`)) } catch { /* free */ }

    // Registered synchronously (before any await) so a second call sees CLONE_IN_PROGRESS.
    const child = spawn(gh, ['repo', 'clone', id, target], { cwd: realRoot, env: ghEnv(), detached: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr!.on('data', (b) => { stderr = (stderr + b).slice(-8192) })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; stop(run) }, CLONE_TIMEOUT)
    let finish!: () => void
    const run: Running = { child, cancelled: false, done: new Promise((r) => (finish = r)) }
    running.set(id, run)
    return new Promise<Result<GitHubCloneResult>>((resolve) => {
      let settled = false
      const end = (r: Result<GitHubCloneResult> | Promise<Result<GitHubCloneResult>>) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        running.delete(id)
        finish()
        resolve(r as Result<GitHubCloneResult>)
      }
      child.on('error', (e) => end(err('CLONE_FAILED', e.message.slice(0, 300))))
      child.on('close', (code) => {
        if (run.cancelled) return end(err('CLONE_CANCELLED', 'Cancelled'))
        if (timedOut) return end(err('CLONE_FAILED', 'timed out'))
        if (code === 4) return end(err('GH_SIGNED_OUT', 'Not signed in to the GitHub CLI'))
        if (code !== 0) return end(err('CLONE_FAILED', lastLine(stderr, 300) ?? `gh exited with code ${code}`))
        if (!existsSync(join(target, '.git'))) return end(err('CLONE_FAILED', 'Clone finished but no repository was created'))
        settled = true; clearTimeout(timer); running.delete(id); finish()
        desktop(target).then((v) => resolve({ ok: true, value: { project: name, ...v } }))
      })
    })
  }

  async function desktop(target: string): Promise<Omit<GitHubCloneResult, 'project'>> {
    try {
      if (!d.desktopInstalled()) return { desktop: 'not_installed' }
      await d.openDesktop('x-github-client://openLocalRepo/' + encodeURIComponent(realpathSync(target)))
      return { desktop: 'opened' }
    } catch (e) { return { desktop: 'failed', desktopMessage: String((e as Error)?.message ?? e).slice(0, 200) } }
  }

  /** SIGTERM each clone's process group now, SIGKILL after 2s; resolves when all have exited. */
  function stop(r: Running, force = false) {
    const pid = r.child.pid
    if (!pid) return
    const sig = (s: NodeJS.Signals) => { try { process.kill(-pid, s) } catch { /* gone */ } }
    // force: the app is exiting now, so the 2s SIGKILL timer would never fire
    if (force) return sig('SIGKILL')
    sig('SIGTERM')
    const k = setTimeout(() => sig('SIGKILL'), 2000)
    void r.done.then(() => clearTimeout(k))
  }
  function cancelAll(force = false): Promise<void> {
    const all = [...running.values()]
    for (const r of all) { r.cancelled = true; stop(r, force) }
    return Promise.all(all.map((r) => r.done)).then(() => undefined)
  }

  return { list, clone, cancelAll, cloningCount: () => running.size }
}
