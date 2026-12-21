import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Chat, Decision } from '../shared/types'

export const isNeeds = (c: Chat) => c.status === 'needs_you' || c.status === 'exited'

export const isFinished = (c: Chat) => c.status === 'needs_you' && c.needsReason === 'finished'

/** Backslash-escape a path for a shell prompt, like iTerm: anything but plain path characters, incl. unicode spaces (U+202F in screenshot names). */
export const escapeShellPath = (p: string) => p.replace(/\p{Cc}/gu, '').replace(/[^\p{L}\p{M}\p{N}_\-.,:/@%+=~]|\p{Zs}/gu, '\\$&')

export function statusLabel(c: Chat): string {
  if (c.status === 'exited') return `Exited (code ${c.exitCode ?? '?'})`
  if (c.status === 'working') return 'Working'
  if (c.status === 'unknown') return 'Open'
  if (c.needsReason === 'permission') return 'Asking permission'
  if (c.needsReason === 'finished') return 'Finished'
  return 'Waiting for input'
}

/** h:mm:ss or m:ss between two ms timestamps. */
export function elapsed(from: number, to: number): string {
  const s = Math.max(0, Math.floor((to - from) / 1000))
  const h = Math.floor(s / 3600)
  return h
    ? `${h}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function clock(c: Chat, now: number): string | null {
  if (c.status !== 'working') return null // only Working shows a clock (v2 §4)
  return elapsed(c.statusSince, now)
}

export function when(d: Decision | undefined): string {
  if (!d) return ''
  if (!d.date) return 'decisions.md'
  const [y, m, day] = d.date.split('-').map(Number)
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(y, m - 1, day).getTime()) / 864e5)
  const w = days === 0 ? 'today' : days === 1 ? 'yesterday' : days >= 2 && days <= 6 ? `${days} days ago` : days >= 7 && days <= 13 ? 'last week' : d.date
  return `decisions.md, ${w}`
}

// view-transition-name must be a valid CSS ident.
export const vtName = (prefix: string, key: string) => `${prefix}-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`

export function go(update: () => void, focusId: string | null) {
  const done = () => focusId && document.getElementById(focusId)?.focus()
  // flushSync so the DOM is committed before the transition snapshots the new state.
  const run = () => flushSync(update)
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!document.startViewTransition || reduce) {
    run()
    done()
    return
  }
  document.startViewTransition(run).finished.finally(done)
}

export function useNow() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

export const sameProject = (c: Chat, root: string, repo: string) => c.root === root && c.repo === repo

// A markdown link/image target -> repo-relative path, as GitHub resolves it: relative to the file's folder, `/` = repo root.
// null for URLs with a scheme, pure anchors, or paths that climb out of the repo.
export function repoPath(dir: string, target: string): string | null {
  const t = target.split(/[?#]/)[0]
  if (!t || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('//')) return null
  let rel: string
  try { rel = decodeURIComponent(t) } catch { return null }
  const out = rel.startsWith('/') ? [] : dir.split('/').filter(Boolean)
  for (const s of rel.split('/')) {
    if (s === '..') { if (!out.length) return null; out.pop() } else if (s && s !== '.') out.push(s)
  }
  return out.length ? out.join('/') : null
}

// The shell command that starts a repo, from its top-level file names and its CLAUDE.md / package.json text (null = no such file).
// Order: the brief's `- Run dev: \`…\`` line, a package.json dev/start script, then Cargo, Go, Django. null = can't tell.
export function runCommand(names: string[], claudeMd: string | null, pkgJson: string | null): string | null {
  const brief = claudeMd?.match(/^[ \t]*[-*][ \t]*Run dev:[ \t]*`([^`\n]+)`/m)?.[1].trim()
  // Printable ASCII only, so the command shown is exactly what gets typed (no bidi, zero-width or homoglyph tricks);
  // `<command>` is an unfilled template placeholder.
  if (brief && /^[\x20-\x7E]+$/.test(brief) && !/^<.*>$/.test(brief)) return brief
  const has = (n: string) => names.includes(n)
  if (pkgJson !== null) {
    let scripts: Record<string, unknown> = {}
    try { scripts = JSON.parse(pkgJson)?.scripts ?? {} } catch { /* broken package.json: fall through */ }
    const script = ['dev', 'start'].find((s) => typeof scripts[s] === 'string')
    const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') || has('bun.lockb') ? 'bun' : 'npm'
    // node_modules is hidden from listDir, so the shell checks for it.
    if (script) return `[ -d node_modules ] || ${pm} install && ${pm} run ${script}`
  }
  if (has('Cargo.toml')) return 'cargo run'
  if (has('go.mod')) return 'go run .'
  if (has('manage.py')) return 'python3 manage.py runserver'
  return null
}

// Leading YAML frontmatter (`---` … `---`) split into key/value rows for the markdown preview, like GitHub's table.
// shortcut: top-level `key: value` only; indented or block-scalar lines join the previous value. Upgrade to a YAML parser if nested maps need showing.
export function splitFrontmatter(text: string): { meta: [string, string][]; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!m) return { meta: [], body: text }
  const meta: [string, string][] = []
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w.-]+):[ \t]*(.*)$/.exec(line)
    if (kv) meta.push([kv[1], kv[2].replace(/^[|>][+-]?$/, '').replace(/^(["'])(.*)\1$/, '$2')])
    else if (line.trim() && meta.length) meta[meta.length - 1][1] = `${meta[meta.length - 1][1]} ${line.trim()}`.trim()
  }
  return meta.length ? { meta, body: text.slice(m[0].length) } : { meta: [], body: text }
}

/** HQ area card (api.md §2 listEntryItems hq): its review age and whether it is Due (never reviewed, or more than 14 days ago). */
export function reviewAge(reviewed: string | null | undefined, now: Date): { label: string; due: boolean } | null {
  if (reviewed === 'never') return { label: 'Never reviewed', due: true }
  const m = reviewed ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(reviewed) : null
  if (!m) return null
  // Calendar days in local time, so "today" flips at midnight, not 24h after the review.
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(+m[1], +m[2] - 1, +m[3]).getTime()) / 864e5)
  if (Number.isNaN(days)) return null
  return { label: days <= 0 ? 'Reviewed today' : days === 1 ? 'Reviewed yesterday' : `Reviewed ${days} days ago`, due: days > 14 }
}
