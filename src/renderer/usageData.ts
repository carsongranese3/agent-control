// Pure helpers for the Usage page (specs/usage-settings.md 2).
import type { Usage } from '../shared/types'

/** `claude-opus-5-6-20260101[1m]` -> `Opus 5.6`; an id of any other shape is shown as is. */
export function modelName(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id.replace(/\[1m\]$/, '').replace(/-\d{8}$/, ''))
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[3] ? `${m[2]}.${m[3]}` : m[2]}` : id
}

export const tokenText = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e8 ? `${Math.round(n / 1e6)}M` : n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n)

/** 'YYYY-MM-DD' -> 'Dec 27' (a calendar day, so no time zone shift). */
export function dayText(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** `resetsAt` in epoch seconds. */
export function resetText(resetsAt: number, now: number): string {
  const at = new Date(resetsAt * 1000)
  const min = Math.max(1, Math.round((at.getTime() - now) / 60_000))
  if (min < 24 * 60) return `Resets in ${min < 60 ? '' : `${Math.floor(min / 60)} h `}${min % 60} min`
  return `Resets ${at.toLocaleDateString('en-US', { weekday: 'long' })} ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
}

/** null while the report is at most a minute old. */
export function updatedText(asOf: number, now: number): string | null {
  const min = Math.floor((now - asOf) / 60_000)
  if (min < 1) return null
  const days = Math.floor(min / 1440)
  return `Updated ${min < 60 ? `${min} min` : days < 1 ? `${Math.floor(min / 60)} h` : `${days} ${days === 1 ? 'day' : 'days'}`} ago`
}

export interface ModelRow { name: string; color: string; days: number[] }  // days: one total per entry of Usage.days

const COLORS = ['var(--needs)', 'var(--working)', 'var(--done)', '#C9C7C1']

/** The four names with the most tokens over all the days, most first, then the rest as Other. Ids with one name are added up. */
export function modelRows(days: Usage['days']): ModelRow[] {
  const by = new Map<string, number[]>()
  days.forEach((d, i) => {
    for (const [id, n] of Object.entries(d.tokens)) {
      const name = modelName(id)
      if (!by.has(name)) by.set(name, days.map(() => 0))
      by.get(name)![i] += n
    }
  })
  const all = [...by].map(([name, list]) => ({ name, days: list, sum: sum(list) })).filter((m) => m.sum > 0).sort((a, b) => b.sum - a.sum)
  const rows: ModelRow[] = all.slice(0, 4).map((m, i) => ({ name: m.name, color: COLORS[i], days: m.days }))
  const rest = all.slice(4)
  if (rest.length) rows.push({ name: 'Other', color: '#5A5E6A', days: days.map((_, i) => sum(rest.map((m) => m.days[i]))) })
  return rows
}

export const sum = (list: number[]) => list.reduce((a, b) => a + b, 0)
