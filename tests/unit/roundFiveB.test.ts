// Round five, group B (specs/round-five.md B1-B4): the plan-limit marks, which chats Pause idle chats picks, the tray menu's labels.
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Chat } from '../../src/shared/types'
import { createLimits, markOf } from '../../src/main/usage'
import { limitNotice, plain, trayLines } from '../../src/main/tray'
import { IDLE_MS, idleChats } from '../../src/shared/status'

const file = () => join(mkdtempSync(join(tmpdir(), 'ac-r5b-')), 'usage.json')
const NOW = 1_800_000_000_000, END = NOW / 1000 + 108 * 60
const five = (used: unknown, resets = END) => ({ rate_limits: { five_hour: { used_percentage: used, resets_at: resets } } })
const week = (used: unknown, resets = END + 86_400) => ({ rate_limits: { seven_day: { used_percentage: used, resets_at: resets } } })

describe('B1 plan-limit marks', () => {
  it('markOf', () => {
    expect([0, 79.9, 80, 94.9, 95, 100].map(markOf)).toEqual([0, 0, 80, 80, 95, 95])
  })
  it('once per mark per window; a new window starts over; each limit on its own', () => {
    const got: string[] = []
    const s = createLimits(file(), () => {}, (key, l) => got.push(`${key} ${l.used}`))
    const say = (d: unknown) => { s.report(d, NOW); return got.splice(0) }
    expect(say(five(79))).toEqual([])
    expect(say(five(81))).toEqual(['fiveHour 81'])
    expect(say(five(85))).toEqual([])
    expect(say(five(81))).toEqual([]) // a stale, lower report
    expect(say(five(96))).toEqual(['fiveHour 96'])
    expect(say(five(99))).toEqual([])
    expect(say(five(10, END + 18_000))).toEqual([]) // a new window
    expect(say(five(82, END + 18_000))).toEqual(['fiveHour 82'])
    expect(say(week(97))).toEqual(['sevenDay 97']) // straight past both marks: one call
    expect(say(five('90'))).toEqual([]) // untrusted input is still dropped
  })
  it('the marks survive a restart in usage.json (0600), so a value already notified says nothing at launch', () => {
    const f = file(), got: number[] = []
    createLimits(f, () => {}, (_k, l) => got.push(l.used)).report(five(81), NOW)
    expect(statSync(f).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(f, 'utf8')).marks).toEqual({ fiveHour: { resetsAt: END, mark: 80 } })
    const again = createLimits(f, () => {}, (_k, l) => got.push(l.used))
    again.report(five(81), NOW + 1)
    again.report(five(85), NOW + 2)
    expect(got).toEqual([81])
    again.report(five(95), NOW + 3)
    expect(got).toEqual([81, 95])
  })
  it('a mark is saved even when the number itself did not change, and the page is not told again', () => {
    const f = file()
    writeFileSync(f, JSON.stringify({ fiveHour: { used: 85, resetsAt: END }, asOf: NOW })) // the shape before round five: no marks
    let changes = 0, notices = 0
    const s = createLimits(f, () => changes++, () => notices++)
    s.report(five(85), NOW)
    expect([changes, notices]).toEqual([0, 1])
    expect(JSON.parse(readFileSync(f, 'utf8')).marks.fiveHour.mark).toBe(80)
  })
  it('wrong marks in the file read as none and never throw', () => {
    const f = file()
    for (const marks of [5, 'x', null, { fiveHour: 80 }, { fiveHour: { resetsAt: END, mark: 90 } }, { fiveHour: { resetsAt: 'x', mark: 95 } }]) {
      writeFileSync(f, JSON.stringify({ fiveHour: { used: 50, resetsAt: END }, marks }))
      const got: number[] = []
      const s = createLimits(f, () => {}, (_k, l) => got.push(l.used))
      expect(s.get(NOW).fiveHour).toEqual({ used: 50, resetsAt: END }) // marks never reach the page
      s.report(five(96), NOW)
      expect(got).toEqual([96])
    }
    writeFileSync(f, '{nope')
    expect(createLimits(f, () => {}).get(NOW)).toEqual({})
  })
  it('the notice text', () => {
    expect(limitNotice('fiveHour', { used: 80.6, resetsAt: END }, NOW)).toBe('5-hour limit at 80% · resets in 1 h 48 min')
    expect(limitNotice('sevenDay', { used: 95, resetsAt: NOW / 1000 + 600 }, NOW)).toBe('Weekly limit at 95% · resets in 10 min')
  })
})

const chat = (id: string, o: Partial<Chat> = {}): Chat => ({ id, root: 'default', repo: 'alpha', title: id, status: 'needs_you', needsReason: 'finished', statusSince: NOW - IDLE_MS, startedAt: 0, ...o } as Chat)

describe('B3 which chats Pause idle chats picks', () => {
  it('Finished or Asked for 10 minutes or more, never Working, asking, Not started or the viewed one', () => {
    const list = [
      chat('old'), chat('asked', { needsReason: 'asked', statusSince: NOW - 3 * IDLE_MS }), chat('young', { statusSince: NOW - IDLE_MS + 1 }),
      chat('working', { status: 'working', needsReason: undefined, statusSince: 0 }), chat('new', { needsReason: 'new', statusSince: 0 }),
      chat('permission', { needsReason: 'permission', statusSince: 0 }), chat('crashed', { status: 'exited', statusSince: 0 }),
      chat('handing', { handingOff: true } as Partial<Chat>), chat('viewed')
    ]
    expect(idleChats(list, NOW, 'viewed').map((c) => c.id)).toEqual(['old', 'asked'])
    expect(idleChats(list, NOW, null).map((c) => c.id)).toEqual(['old', 'asked', 'viewed'])
  })
})

describe('B4 tray menu labels', () => {
  const at = (days: number, h: number) => { const d = new Date(NOW); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d }
  it('waiting chats first (longest wait first, title and project), then each line that is known', () => {
    const reset = at(3, 9)
    const lines = trayLines([
      chat('Fix login', { needsReason: 'permission', statusSince: 5, mem: 1024 ** 3 }), chat('done', { mem: 1024 ** 3 }),
      chat('Crashed one', { status: 'exited', repo: 'beta', statusSince: 2 }), chat('busy', { status: 'working', needsReason: undefined, mem: 512 * 1024 ** 2 })
    ], { fiveHour: { used: 62.9, resetsAt: END }, sevenDay: { used: 41, resetsAt: reset.getTime() / 1000 } }, NOW)
    expect(lines.waiting).toEqual([{ id: 'Crashed one', label: 'Crashed one · beta' }, { id: 'Fix login', label: 'Fix login · alpha' }])
    expect(lines.info).toEqual(['5-hour limit 62% · resets in 1 h 48 min', `Weekly limit 41% · resets ${reset.toLocaleDateString('en-US', { weekday: 'short' })}`, 'Chats hold 2.5 GB'])
  })
  it('nothing known: no lines; a weekly limit under a day away counts down', () => {
    expect(trayLines([chat('a')], {}, NOW)).toEqual({ waiting: [], info: [] })
    expect(trayLines([], { sevenDay: { used: 99, resetsAt: NOW / 1000 + 7200 } }, NOW).info).toEqual(['Weekly limit 99% · resets in 2 h 0 min'])
  })
  it('at most 9 chats; labels are one plain line with a length cap', () => {
    const many = Array.from({ length: 12 }, (_, i) => chat(`c${i}`, { needsReason: 'asked', statusSince: i }))
    expect(trayLines(many, {}, NOW).waiting.map((w) => w.id)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'])
    const [w] = trayLines([chat('x', { needsReason: 'asked', title: `a\u001b[31m\nb\u0000\u2028 ${'z'.repeat(200)}`, repo: 'r\te\u007fpo' })], {}, NOW).waiting
    expect(w.label).toBe(`a [31m b ${'z'.repeat(50)}… · r e po`)
    expect(plain('  \n ', 10)).toBe('')
    expect(trayLines([chat('x', { needsReason: 'asked', title: '\u0007' })], {}, NOW).waiting[0].label).toBe('Chat · alpha')
  })
})
