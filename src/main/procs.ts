import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { parsePs, shellTrees } from './status'

const run = promisify(execFile)

/** Background shells under a chat's claude pid: shells not in `baseline` whose subtree has no listening TCP socket (a dev server). Any error: none. */
export async function backgroundShells(root: number, baseline: ReadonlySet<number>): Promise<number[]> {
  try {
    const ps = await run('/bin/ps', ['-A', '-o', 'pid=,ppid=,command='], { maxBuffer: 8 * 1024 * 1024 })
    const cands = shellTrees(parsePs(ps.stdout), root, baseline)
    if (!cands.length) return []
    let listening = new Set<number>()
    try {
      const all = [...new Set(cands.flatMap((c) => c.tree))].join(',')
      const l = await run('/usr/sbin/lsof', ['-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-p', all, '-F', 'p'])
      listening = new Set(l.stdout.split('\n').filter((x) => x[0] === 'p').map((x) => +x.slice(1)))
    } catch (e) { // lsof exits 1 when nothing listens; its stdout is still valid
      const out = (e as { stdout?: string }).stdout ?? ''
      listening = new Set(out.split('\n').filter((x) => x[0] === 'p').map((x) => +x.slice(1)))
    }
    return cands.filter((c) => !c.tree.some((p) => listening.has(p))).map((c) => c.pid)
  } catch { return [] }
}

// ---- Memory per chat (api.md §3 Memory). In memory only.
export const HEAVY = 2 * 1024 ** 3 // a chat whose process tree holds this much is heavy
export const PRESSURE_FLOOR = 500 * 1024 ** 2 // under macOS memory pressure the heaviest chat is heavy from here
export const MEMORY_MS = 15_000 // one `top` sample costs about 0.3 s of CPU

export interface MemRow { pid: number; ppid: number; mem: number } // mem in bytes
const UNIT: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }

/** Rows of `top -l 1 -stats pid,ppid,mem`; header lines don't match. */
export function parseTop(text: string): MemRow[] {
  const rows: MemRow[] = []
  for (const l of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)([BKMGT])/.exec(l)
    if (m) rows.push({ pid: +m[1], ppid: +m[2], mem: +m[3] * UNIT[m[4]] })
  }
  return rows
}

/** Memory of each root's whole process tree; 0 for a root the sample doesn't have.
 *  shortcut: a job that detached from its chat (nohup, reparented to launchd) isn't counted, track process groups if that hides a heavy one. */
export function treeMem(rows: MemRow[], roots: number[]): number[] {
  const kids = new Map<number, MemRow[]>(), by = new Map(rows.map((r) => [r.pid, r]))
  for (const r of rows) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r])
  const sum = (pid: number, seen: Set<number>): number => {
    if (seen.has(pid)) return 0
    seen.add(pid)
    return (by.get(pid)?.mem ?? 0) + (kids.get(pid) ?? []).reduce((n, k) => n + sum(k.pid, seen), 0)
  }
  return roots.map((r) => (by.has(r) ? sum(r, new Set()) : 0))
}

/** Which chats are heavy: over HEAVY, or the heaviest one over PRESSURE_FLOOR while macOS reports memory pressure. */
export function heavyOf(mem: number[], pressure: boolean): boolean[] {
  const max = Math.max(0, ...mem)
  return mem.map((m) => m >= HEAVY || (pressure && m >= PRESSURE_FLOOR && m === max))
}

/** One sample of every process's memory footprint (what Activity Monitor shows: `ps` rss leaves out compressed and swapped memory,
 *  so a 1.3 GB job reads as 17 MB on a full Mac), and whether macOS reports memory pressure (warning or critical). Any error: nothing, no pressure. */
export async function sampleMemory(): Promise<{ rows: MemRow[]; pressure: boolean }> {
  const [top, level] = await Promise.all([
    run('/usr/bin/top', ['-l', '1', '-stats', 'pid,ppid,mem'], { maxBuffer: 8 * 1024 * 1024, timeout: 10_000 }).then((r) => r.stdout, () => ''),
    run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 10_000 }).then((r) => +r.stdout, () => 1)
  ])
  return { rows: parseTop(top), pressure: level >= 2 }
}
