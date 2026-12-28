// Memory per chat (docs/api.md §3 Memory): the top parser, the tree sum, the heavy rule, and ChatManager.memory.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const procs: Array<{ pid: number; exit(code: number): void }> = []
vi.mock('node-pty', () => ({
  spawn: () => {
    let onExit: (e: { exitCode: number }) => void = () => {}
    const p = { pid: 100 + procs.length, onData() {}, onExit(f: typeof onExit) { onExit = f }, kill() {}, write() {}, resize() {}, exit: (exitCode: number) => onExit({ exitCode }) }
    procs.push(p)
    return p
  }
}))
import { ChatManager } from '../../src/main/chats'
import { HEAVY, heavyOf, parseTop, PRESSURE_FLOOR, treeMem } from '../../src/main/procs'
import { memText } from '../../src/shared/status'

const MB = 1024 ** 2, GB = 1024 ** 3

test('parseTop reads top rows and skips its header', () => {
  const out = 'Processes: 442 total, 3 running\nPhysMem: 7168M used (1618M wired), 463M unused.\n\nPID    PPID  MEM  \n99964  80136 140M \n98826  1     3489K\n37815  80618 11G+\n7      1     0B\n'
  expect(parseTop(out)).toEqual([{ pid: 99964, ppid: 80136, mem: 140 * MB }, { pid: 98826, ppid: 1, mem: 3489 * 1024 }, { pid: 37815, ppid: 80618, mem: 11 * GB }, { pid: 7, ppid: 1, mem: 0 }])
})

test('treeMem sums each root with everything under it, and survives a loop', () => {
  const rows = [{ pid: 10, ppid: 1, mem: 300 }, { pid: 11, ppid: 10, mem: 50 }, { pid: 12, ppid: 11, mem: 1000 }, { pid: 20, ppid: 1, mem: 7 }, { pid: 30, ppid: 31, mem: 1 }, { pid: 31, ppid: 30, mem: 2 }]
  expect(treeMem(rows, [10, 20, 99, 30])).toEqual([1350, 7, 0, 3])
})

test('heavy: over 2 GB, or the heaviest over 500 MB under memory pressure', () => {
  expect(heavyOf([HEAVY, HEAVY - 1, 0], false)).toEqual([true, false, false])
  expect(heavyOf([PRESSURE_FLOOR, PRESSURE_FLOOR + 1, 3 * GB], true)).toEqual([false, false, true])
  expect(heavyOf([PRESSURE_FLOOR + 1, PRESSURE_FLOOR], true)).toEqual([true, false])
  expect(heavyOf([PRESSURE_FLOOR - 1], true)).toEqual([false])
})

test('memText', () => {
  expect([memText(340 * MB), memText(1023.6 * MB), memText(1.24 * GB), memText(11 * GB)]).toEqual(['340 MB', '1.0 GB', '1.2 GB', '11.0 GB'])
})

let mgr: ChatManager, told: number[], changes: number
const chat = (id: string) => mgr.start({ chat: { id, root: 'r', repo: 'alpha', browserId: 'b', title: id, status: 'working', statusSince: 0, startedAt: 0 }, file: 'x', args: [], cwd: '/', env: {} })
beforeEach(() => {
  procs.length = 0; told = []; changes = 0
  mgr = new ChatManager({ onChange: () => { changes++ }, onData() {}, onRemoved() {}, onNeedsYou() {}, onHeavy: (c) => { told.push(c.mem!) } }, async () => [])
  chat('a'); chat('b')
})
afterEach(() => vi.restoreAllMocks())
const rows = (a: number, b: number) => [{ pid: 100, ppid: 1, mem: 300 * MB }, { pid: 500, ppid: 100, mem: a - 300 * MB }, { pid: 101, ppid: 1, mem: b }]

test('a chat gets its tree total; heavy is told once, not again on a quick second crossing', () => {
  mgr.memory(rows(GB, 400 * MB), false, 0)
  expect(mgr.list().map((c) => [c.mem, c.heavy])).toEqual([[GB, undefined], [400 * MB, undefined]])
  mgr.memory(rows(3 * GB, 400 * MB), false, 1000)
  expect(mgr.get('a')!.heavy).toBe(true)
  expect(told).toEqual([3 * GB])
  mgr.memory(rows(GB, 400 * MB), false, 2000)
  expect(mgr.get('a')!.heavy).toBeUndefined()
  mgr.memory(rows(3 * GB, 400 * MB), false, 3000)
  expect(told).toEqual([3 * GB])
  mgr.memory(rows(GB, 400 * MB), false, 4000)
  for (let t = 5000; t < 3_600_000; t += 30_000) { mgr.memory(rows(3 * GB, 400 * MB), false, t); mgr.memory(rows(GB, 400 * MB), false, t + 15_000) } // hovering for an hour
  expect(told).toEqual([3 * GB])
  mgr.memory(rows(4 * GB, 400 * MB), false, 3_600_000 + 11 * 60_000)
  expect(told).toEqual([3 * GB, 4 * GB])
})

test('an unchanged sample sends no change; a missed chat keeps its figure; a crashed one loses it', () => {
  mgr.memory(rows(GB, 400 * MB), true, 0)
  expect(mgr.get('a')!.heavy).toBe(true) // heaviest, under pressure
  const n = changes
  mgr.memory(rows(GB, 400 * MB), true, 1)
  expect(changes).toBe(n)
  mgr.memory([], false, 2)
  expect(mgr.get('a')!.mem).toBe(GB)
  procs[0].exit(1)
  expect([mgr.get('a')!.mem, mgr.get('a')!.heavy]).toEqual([undefined, undefined])
  mgr.memory(rows(GB, 400 * MB), false, 3)
  expect(mgr.get('a')!.mem).toBeUndefined()
})
