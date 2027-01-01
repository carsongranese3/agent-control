// What a chat's state is called and which group it belongs to: one place for the board, the chat view, the menu bar and notifications.
import type { Chat } from './types'

export type Lane = 'answer' | 'finished' | 'working' | 'new'
export function laneOf(c: Pick<Chat, 'status' | 'needsReason'>): Lane {
  if (c.status === 'exited') return 'answer'
  if (c.status !== 'needs_you') return 'working' // unknown too
  return c.needsReason === 'finished' ? 'finished' : c.needsReason === 'new' ? 'new' : 'answer'
}

const EDITS = new Set(['Edit', 'MultiEdit', 'NotebookEdit'])
export function statusLabel(c: Pick<Chat, 'status' | 'needsReason' | 'needsTool' | 'compacting'>): string {
  if (c.status === 'exited') return 'Crashed'
  if (c.status === 'working') return c.compacting ? 'Compacting' : 'Working'
  if (c.status === 'unknown') return 'Open'
  if (c.needsReason === 'finished') return 'Finished'
  if (c.needsReason === 'new') return 'Not started'
  if (c.needsReason === 'asked') return 'Asked a question'
  if (c.needsReason !== 'permission') return 'Waiting for a reply'
  const t = c.needsTool
  return t === 'Bash' ? 'Wants to run' : t === 'Write' ? 'Wants to write' : t && EDITS.has(t) ? 'Wants to edit' : t === 'AskUserQuestion' ? 'Has a question' : t === 'ExitPlanMode' ? 'Has a plan' : 'Needs permission'
}

/** `Waiting on <what>` for a chat whose turn is over but whose background work isn't. */
export const waitingText = (w: NonNullable<Chat['waitingOn']>) => `Waiting on ${w.text ?? (w.count === 1 ? '1 command' : `${w.count} commands`)}`

/** Why a Working chat is flagged (Chat.stuck). */
export const stuckText = (s: NonNullable<Chat['stuck']>, now: number) =>
  s.kind === 'repeating' ? 'Same command failed 3 times' : `No activity for ${Math.max(1, Math.floor((now - s.since) / 60_000))} min`

/** Pause (specs/round-four.md 5): only a chat whose turn is over and that asks for nothing a keypress would answer. A chat with no conversation yet
 *  (Not started) has nothing `claude --resume` could bring back, so End is its only way out. */
export const canPause = (c: Pick<Chat, 'status' | 'needsReason' | 'asks' | 'noTyping' | 'handingOff'>) =>
  c.status === 'needs_you' && (c.needsReason === 'finished' || c.needsReason === 'asked') && !c.asks?.length && !c.noTyping && !c.handingOff
/** A chat's memory (Chat.mem, bytes): `340 MB`, `1.2 GB`. */
export const memText = (bytes: number) => (bytes >= 1023.5 * 1024 ** 2 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`)

/** Pause idle chats (specs/round-five.md B3): every chat Pause allows whose status began 10 minutes ago or more, never the one on screen. */
export const IDLE_MS = 10 * 60_000
export const idleChats = <C extends Pick<Chat, 'id' | 'status' | 'needsReason' | 'asks' | 'noTyping' | 'handingOff' | 'statusSince'>>(chats: C[], now: number, viewed: string | null) =>
  chats.filter((c) => canPause(c) && now - c.statusSince >= IDLE_MS && c.id !== viewed)

/** End all (specs/round-five.md F1): the chats that are Finished, so never one that asked a question or still waits on background work. Offered from two. */
export const endable = <C extends Pick<Chat, 'status' | 'needsReason' | 'waitingOn'>>(chats: C[]) => chats.filter((c) => laneOf(c) === 'finished' && !c.waitingOn)
