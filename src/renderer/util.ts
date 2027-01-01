import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Chat, Decision, EndedChat, Settings } from '../shared/types'
import { laneOf, type Lane } from '../shared/status'

/** Your move: Claude asked something, crashed, or finished. */
export const isNeeds = (c: Chat) => laneOf(c) === 'answer' || laneOf(c) === 'finished'

export const LANE_COLOR: Record<Lane, string> = { answer: 'var(--needs)', finished: 'var(--done)', working: 'var(--working)', new: 'var(--faint)' }

/** Where End chat on `ended` goes next; only ever the same project, undefined = the Chats board. */
export function nextChat(chats: Chat[], ended: Chat): Chat | undefined {
  const rank = (c: Chat) => ['answer', 'finished', 'working', 'new'].indexOf(laneOf(c))
  return chats.filter((c) => c.id !== ended.id && sameProject(c, ended.root, ended.repo))
    .sort((a, b) => rank(a) - rank(b) || a.statusSince - b.statusSince)[0]
}

/** ⌘J: the chat that has waited longest for you, in any project: Needs an answer, then the Finished chats not read yet (Chat.unseen); pressed again, the next one. */
export function nextNeedsYou(chats: Chat[], onScreen?: string): Chat | undefined {
  const rank = (c: Chat) => (laneOf(c) === 'answer' ? 0 : 1)
  const list = chats.filter((c) => laneOf(c) === 'answer' || (laneOf(c) === 'finished' && c.unseen)).sort((a, b) => rank(a) - rank(b) || a.statusSince - b.statusSince)
  const at = list.findIndex((c) => c.id === onScreen)
  // Opening a Finished chat reads it, so it has left the list: carry on from where it stood, not from the top.
  const read = at < 0 ? chats.find((c) => c.id === onScreen && laneOf(c) === 'finished') : undefined
  const next = read ? list.find((c) => rank(c) === 1 && c.statusSince > read.statusSince) ?? list[0]
    : list[(at + 1) % list.length] // from a waiting chat: the one after it, so every one gets its turn
  return next?.id === onScreen ? undefined : next
}

/** The Undo bar's words for the chats it holds (specs/round-five.md F1). */
export const endedText = (chats: Pick<EndedChat, 'wasWorking'>[]) => chats.length > 1 ? `Ended ${chats.length} chats` : chats[0]?.wasWorking ? 'Chat ended while working' : 'Chat ended'
/** What it says after Undo brought back only `back` of `all` chats. */
export const partText = (back: number, all: number, why: string) => all === 1 ? why : back ? `Brought back ${back} of ${all} chats. ${why}` : `Couldn't bring the ${all} chats back. ${why}`

/** Run in… (specs/round-five.md F2): the prompt that runs a skill, only for a name that is safe to hand to claude as one. */
export const skillPrompt = (name: string) => (/^[A-Za-z0-9_:-]+$/.test(name) ? `/${name}` : null)

/** Backslash-escape a path for a shell prompt, like iTerm: anything but plain path characters, incl. unicode spaces (U+202F in screenshot names). */
export const escapeShellPath = (p: string) => p.replace(/\p{Cc}/gu, '').replace(/[^\p{L}\p{M}\p{N}_\-.,:/@%+=~]|\p{Zs}/gu, '\\$&')

/** What takes focus when a chat comes on screen: its terminal's input, or the heading once it has exited. */
export const chatFocusId = (c?: Chat) => (c?.status === 'exited' ? 'chat-h1' : 'chat-term')

// The key that opened a chat (or closed what covered it) may still be down, or be pressed again, when the terminal takes focus:
// Enter would answer a permission prompt, Esc would interrupt claude. Only one chat terminal is on screen, so one guard is enough.
const GUARD_MS = 500
let guard: { at: number; keys: string[] } | null = null
/** Call right after focusing the chat terminal for the user; no keys = the user went there themselves. */
export const guardKeys = (...keys: string[]) => { guard = keys.length ? { at: performance.now(), keys } : null }
/** Should the chat terminal swallow this keydown? Until a fresh press of the key, at least GUARD_MS after the focus. */
export function isStrayKey(e: Pick<KeyboardEvent, 'key' | 'repeat' | 'metaKey'>): boolean {
  if (!guard?.keys.includes(e.key) || (e.key === 'Escape' && e.metaKey)) return false // ⌘Esc always leaves
  if (e.repeat || performance.now() - guard.at < GUARD_MS) return true
  guard = null
  return false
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

/** How long a chat has been waiting for you: coarse, so only Working ticks (v2 §4). */
export function ago(from: number, now: number): string {
  const m = Math.floor((now - from) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.floor(m / 60)} hr ago` : `${Math.floor(m / 1440)} days ago`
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
  const done = () => {
    if (!focusId) return
    document.getElementById(focusId)?.focus()
    if (focusId === 'chat-term') guardKeys('Enter', 'Escape') // a preview or report over the chat closed
  }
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

const POLL_MS = 5000
/** Runs `fn` on window focus and every 5s while focused (files and git have no change events). Returns the stop function. */
export function pollFocused(fn: () => void) {
  const id = setInterval(() => { if (document.hasFocus()) fn() }, POLL_MS)
  window.addEventListener('focus', fn)
  return () => { clearInterval(id); window.removeEventListener('focus', fn) }
}

/** A path a chat printed -> repo-relative: one in its own copy is in the copy's folder. Absolute paths stay. */
export const inCopy = (dir: string | undefined, path: string) => (dir && !path.startsWith('/') ? `${dir}/${path}` : path)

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

/** After a modal closes: Chromium focuses an edit box behind it without its caret, and typing then does nothing. Focus it again. */
export function wakeField() {
  const field = document.activeElement
  if (field instanceof HTMLTextAreaElement) { field.blur(); field.focus() }
}

/** Main's Settings (null until read), kept current; the setter takes what setSetting resolves to. */
export function useSettings() {
  const [s, setS] = useState<Settings | null>(null)
  useEffect(() => {
    const off = window.agentControl.onSettingsChanged(setS)
    void window.agentControl.getSettings().then(setS)
    return off
  }, [])
  return [s, setS] as const
}
