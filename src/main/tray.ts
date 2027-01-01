// The tray's right-click menu and the plan-limit notice as plain text (specs/round-five.md B1, B4). Pure: index.ts builds the menu from it.
import type { Chat, Usage, UsageLimit } from '../shared/types'
import { resetText } from '../renderer/usageData'
import { laneOf, memText } from '../shared/status'

export const LIMIT_NAME = { fiveHour: '5-hour limit', sevenDay: 'Weekly limit' } as const
const DAY = 86_400_000

/** `resets in 1 h 48 min`, the Usage page's wording; `short` gives only the weekday once it is a day or more away (`resets Sat`). */
function resets(l: UsageLimit, now: number, short: boolean): string {
  if (short && l.resetsAt * 1000 - now >= DAY) return `resets ${new Date(l.resetsAt * 1000).toLocaleDateString('en-US', { weekday: 'short' })}`
  return resetText(l.resetsAt, now).replace(/^R/, 'r')
}

/** The notification's body: `5-hour limit at 81% · resets in 1 h 48 min`. */
export const limitNotice = (key: keyof typeof LIMIT_NAME, l: UsageLimit, now: number) => `${LIMIT_NAME[key]} at ${Math.floor(l.used)}% · ${resets(l, now, false)}`

/** A menu label from text a chat or a folder supplied: control characters out, one line, at most `max` characters. */
export function plain(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const t = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

export const MAX_WAITING = 9
/** `waiting`: the chats that need an answer, longest-waiting first, at most 9 (`Title · repo`). `info`: the read-only lines, each only when known. */
export function trayLines(chats: Chat[], limits: Usage['limits'], now: number): { waiting: { id: string; label: string }[]; info: string[] } {
  const waiting = chats.filter((c) => laneOf(c) === 'answer').sort((a, b) => a.statusSince - b.statusSince).slice(0, MAX_WAITING)
    .map((c) => ({ id: c.id, label: `${plain(c.title, 60) || 'Chat'} · ${plain(c.repo, 40)}` }))
  const info: string[] = []
  for (const key of ['fiveHour', 'sevenDay'] as const) {
    const l = limits[key]
    if (l) info.push(`${LIMIT_NAME[key]} ${Math.floor(l.used)}% · ${resets(l, now, true)}`)
  }
  const mem = chats.reduce((n, c) => n + (c.mem ?? 0), 0)
  if (mem > 0) info.push(`Chats hold ${memText(mem)}`)
  return { waiting, info }
}
