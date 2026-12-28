// Memory of chats that have been Finished for over an hour (specs/round-four.md 5): which chats, when to look, and the sum.
import type { Chat } from '../shared/types'
import { parsePs } from './status'

export const IDLE_MS = 3_600_000
export const SAMPLE_MS = 60_000
const finished = (c: Chat) => c.status === 'needs_you' && c.needsReason === 'finished'

export const idleChats = (chats: Chat[], now: number, idleMs = IDLE_MS) => chats.filter((c) => finished(c) && now - c.statusSince >= idleMs)

/** ms until a sample is due: 0 when a chat is idle now, else until the first Finished chat turns idle. null = no Finished chat: no timer at all. */
export function untilIdle(chats: Chat[], now: number, idleMs = IDLE_MS): number | null {
  const due = chats.filter(finished).map((c) => Math.max(0, c.statusSince + idleMs - now))
  return due.length ? Math.min(...due) : null
}

/** `ps -axo pid=,ppid=,rss=` (rss in KiB) -> each root pid's own plus its descendants' memory, whole MB. A root ps didn't list is left out. */
export function treeMb(psText: string, roots: number[]): Map<number, number> {
  const rows = parsePs(psText)
  const kids = new Map<number, number[]>(), rss = new Map<number, number>()
  for (const r of rows) { rss.set(r.pid, Number(r.command) || 0); kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r.pid]) }
  const sum = (pid: number, seen: Set<number>): number => {
    if (seen.has(pid)) return 0 // a pid reused mid-listing must not loop
    seen.add(pid)
    return (rss.get(pid) ?? 0) + (kids.get(pid) ?? []).reduce((n, k) => n + sum(k, seen), 0)
  }
  return new Map(roots.filter((p) => rss.has(p)).map((p) => [p, Math.round(sum(p, new Set()) / 1024)]))
}
