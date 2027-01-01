// The Usage page's data (specs/usage-settings.md 1): tokens from Claude Code's stats file, plan limits from the status line.
import { chmodSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Usage, UsageLimit } from '../shared/types'

const MAX_STATS = 2 * 1024 * 1024
const DAY = 86_400_000
const DAYS = 30
type Days = Usage['days']
type Windows = Pick<Usage['limits'], 'fiveHour' | 'sevenDay'>
const WINDOWS = [['fiveHour', 'five_hour'], ['sevenDay', 'seven_day']] as const
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A real calendar day as UTC ms, else NaN. */
function dayMs(d: unknown): number {
  const t = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : NaN
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d as string) ? t : NaN
}

/** 30 calendar days, oldest first, ending at `lastComputedDate` (else the newest day listed); [] if the shape is wrong. */
export function readDays(json: unknown): Days {
  if (!isObject(json) || !Array.isArray(json.dailyModelTokens)) return []
  const by = new Map<number, Record<string, number>>()
  let newest = NaN
  for (const d of json.dailyModelTokens) {
    const t = isObject(d) ? dayMs(d.date) : NaN
    if (Number.isNaN(t)) continue
    if (!(t <= newest)) newest = t
    const tokens = isObject(d.tokensByModel) ? d.tokensByModel : {}
    by.set(t, Object.fromEntries(Object.entries(tokens).filter((e): e is [string, number] => e[0].length <= 80 && typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] >= 0)))
  }
  const last = dayMs(json.lastComputedDate), end = Number.isNaN(last) ? newest : last
  if (Number.isNaN(end)) return []
  return Array.from({ length: DAYS }, (_, i) => {
    const t = end - (DAYS - 1 - i) * DAY
    return { date: new Date(t).toISOString().slice(0, 10), tokens: by.get(t) ?? {} }
  })
}

/** Any error (no file, too big, not JSON): []. */
export function readStats(file: string): Days {
  try {
    const s = statSync(file)
    return s.isFile() && s.size <= MAX_STATS ? readDays(JSON.parse(readFileSync(file, 'utf8'))) : []
  } catch { return [] }
}

/** A window that is in range and not over yet. `resetsAt` is Unix seconds, `now` ms. */
function limitOf(used: unknown, resetsAt: unknown, now: number): UsageLimit | undefined {
  return typeof used === 'number' && used >= 0 && used <= 100 && typeof resetsAt === 'number' && Number.isFinite(resetsAt) && resetsAt * 1000 > now && (!now || resetsAt * 1000 < now + 8 * DAY)
    ? { used, resetsAt } : undefined
}

/** The valid windows in a status line message's `rate_limits`. */
export function takeLimits(data: unknown, now: number): Windows {
  const rates = isObject(data) && isObject(data.rate_limits) ? data.rate_limits : {}
  const out: Windows = {}
  for (const [key, name] of WINDOWS) {
    const w = rates[name]
    const l = isObject(w) ? limitOf(w.used_percentage, w.resets_at, now) : undefined
    if (l) out[key] = l
  }
  return out
}

/** Chat.context from a status line message (round five C1): `context_window.used_percentage`, a number 0-100, rounded. undefined = not said. */
export function contextOf(data: unknown): number | undefined {
  const n = isObject(data) && isObject(data.context_window) ? data.context_window.used_percentage : undefined
  return typeof n === 'number' && n >= 0 && n <= 100 ? Math.round(n) : undefined // NaN fails both comparisons
}

/** The plan-limit notice's marks (round five B1): the highest one `used` has reached, 0 = none. */
export const markOf = (used: number): 0 | 80 | 95 => (used >= 95 ? 95 : used >= 80 ? 80 : 0)
type Key = typeof WINDOWS[number][0]
type Marks = Partial<Record<Key, { resetsAt: number; mark: 80 | 95 }>> // the highest mark already notified in the window that ends at `resetsAt`

/** The last reported limits, kept in usage.json (0600, atomic, written only when a value changed) with the marks already notified.
 *  `crossed` is called once per mark per window: a window is told apart by its `resetsAt`, and a jump past both marks is one call (the higher).
 *  shortcut: a window whose `resets_at` drifted between reports would count as new and notify again, compare with a tolerance if Claude Code ever reports it that way. */
export function createLimits(file: string, changed: () => void, crossed?: (key: Key, limit: UsageLimit) => void) {
  let saved: Usage['limits'] = {}
  const marks: Marks = {}
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'))
    for (const [key] of WINDOWS) { const l = limitOf(j?.[key]?.used, j?.[key]?.resetsAt, 0); if (l) saved[key] = l }
    if (typeof j?.asOf === 'number' && Number.isFinite(j.asOf)) saved.asOf = j.asOf
    for (const [key] of WINDOWS) { const m = j?.marks?.[key]; if ((m?.mark === 80 || m?.mark === 95) && typeof m.resetsAt === 'number' && Number.isFinite(m.resetsAt)) marks[key] = { resetsAt: m.resetsAt, mark: m.mark } }
  } catch { /* nothing saved yet */ }
  return {
    report(data: unknown, now = Date.now()) {
      const got = takeLimits(data, now)
      if (!got.fiveHour && !got.sevenDay) return
      // within one window use only rises, so an idle chat redrawing its line can't bring back an older number
      for (const [key] of WINDOWS) { const g = got[key], s = saved[key]; if (g && s && g.resetsAt === s.resetsAt && g.used < s.used) got[key] = s }
      const differs = WINDOWS.some(([key]) => got[key] && (got[key]!.used !== saved[key]?.used || got[key]!.resetsAt !== saved[key]?.resetsAt))
      saved = { ...saved, ...got, asOf: now }
      const fresh: Key[] = []
      for (const [key] of WINDOWS) {
        const g = got[key], mark = g ? markOf(g.used) : 0
        if (!g || !mark || (marks[key]?.resetsAt === g.resetsAt && marks[key]!.mark >= mark)) continue
        marks[key] = { resetsAt: g.resetsAt, mark }
        fresh.push(key)
      }
      if (!differs && !fresh.length) return
      try { // the marks are saved before anyone is told, so a crash in between can't notify twice
        const tmp = join(dirname(file), `.usage.${process.pid}.tmp`)
        writeFileSync(tmp, JSON.stringify({ ...saved, marks }), { mode: 0o600 })
        chmodSync(tmp, 0o600)
        renameSync(tmp, file)
      } catch (e) { console.error('[usage] limits not saved:', (e as Error).message) }
      if (differs) changed()
      for (const key of fresh) crossed?.(key, got[key]!)
    },
    get(now = Date.now()): Usage['limits'] {
      const out: Usage['limits'] = {}
      for (const [key] of WINDOWS) { const l = saved[key]; if (l && l.resetsAt * 1000 > now) out[key] = l }
      return out.fiveHour || out.sevenDay ? { ...out, asOf: saved.asOf } : out
    }
  }
}

/** The user's own `statusLine` in Claude Code's settings.json (read-only): its object, and the command to run after ours. */
export function readStatusLine(file: string): { line?: Record<string, unknown>; command?: string } {
  try {
    const line = JSON.parse(readFileSync(file, 'utf8'))?.statusLine
    if (!isObject(line) || line.type !== 'command') return {}
    const c = line.command
    return { line, ...(typeof c === 'string' && c && c.length <= 4096 && !c.includes('\0') && { command: c }) }
  } catch { return {} }
}
