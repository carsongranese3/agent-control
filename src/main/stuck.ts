// Stuck chats (spec top-ten.md 7): a Working chat that has gone quiet, or whose agent keeps failing the same command.
// Pure rules; ChatManager.watch feeds them hooks and one timer per chat.
import type { Chat } from '../shared/types'
import type { Hook } from './status'

export const STUCK_MS = 10 * 60_000
const LATE_MS = 60_000 // a timer this late means the Mac slept
const REPEATS = 3
const CLIP = 500 // status.ts cuts a command here

/** Per agent ('' = main): the command it failed last, and how many times in a row. */
export type Fails = Map<string, { command: string; n: number }>
export function applyFails(fails: Fails, h: Hook) {
  const agent = h.agentId ?? ''
  if (h.event === 'UserPromptSubmit' || h.event === 'Stop' || h.event === 'StopFailure' || h.event === 'Interrupt') return void fails.delete('') // background subagents outlive the turn
  if (h.event === 'SubagentStop') return void (h.agentId && fails.delete(h.agentId))
  if (!h.bash) return
  const f = fails.get(agent), same = f?.command === h.bash.command
  if (h.event === 'PostToolUseFailure') {
    // shortcut: commands of 500 characters or more are never counted (the hook keeps only that much, so two could look the same), hash the whole command if long ones get stuck
    if (h.bash.command.length < CLIP) fails.set(agent, { command: h.bash.command, n: same ? f!.n + 1 : 1 })
    else fails.delete(agent)
  } else if (h.event === 'PostToolUse' || !same) fails.delete(agent) // it worked, or another command runs
}
export const repeating = (fails: Fails) => [...fails.values()].some((f) => f.n >= REPEATS)

/** Whether silence means anything: Working, not waiting on listed background work, not compacting (no hook comes until it ends),
 *  and a turn or a subagent is going. A Bash command under 10 minutes old needs no rule: its own PreToolUse hook restarted the clock. */
export const canGoQuiet = (c: Pick<Chat, 'status' | 'waitingOn' | 'subagents' | 'compacting'>, turnOver: boolean) =>
  c.status === 'working' && !c.waitingOn && !c.compacting && (!turnOver || !!c.subagents)

/** When the timer set at `at` fires: silent since `at`, or undefined = it fired far too late, so the Mac slept and the clock starts again.
 *  shortcut: a sleep that ends before the timer is due counts as quiet time, use powerMonitor 'resume' if that gives false alarms. */
export const quietSince = (at: number, now: number, ms: number) => (now - at - ms > LATE_MS ? undefined : at)
