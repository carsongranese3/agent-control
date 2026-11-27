import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { sep } from 'node:path'
import type { Chat, NeedsReason } from '../shared/types'

export interface Hook { event: string; notificationType?: string; message?: string; toolName?: string; url?: string; transcriptPath?: string }
export type Next = { status: 'working' } | { status: 'needs_you'; reason: NeedsReason; message?: string } | null

/** Not a Claude Code hook: sent by resources/bin/open when a chat opens a web URL (api.md §3). */
export const OPEN_URL = 'AgentControlOpenUrl'
const ALLOWED = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'PermissionRequest', 'Notification', 'Stop', 'StopFailure', OPEN_URL])
const INPUT_TYPES = new Set(['idle_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID.test(s)

/** Wire format (decisions 2026-11-21): line 1 = chat id, rest = raw hook JSON. Null = drop. */
export function parseWire(buf: Buffer): { chatId: string; hook: Hook } | null {
  const nl = buf.indexOf(10)
  if (nl < 0) return null
  const chatId = buf.subarray(0, nl).toString('utf8').trim()
  if (!isUuid(chatId)) return null
  let p: Record<string, unknown>
  try { p = JSON.parse(buf.subarray(nl + 1).toString('utf8')) } catch { return null }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null
  const event = p.hook_event_name
  if (typeof event !== 'string' || !ALLOWED.has(event)) return null
  const s = (v: unknown) => (typeof v === 'string' ? v : undefined)
  return { chatId, hook: { event, notificationType: s(p.notification_type), message: s(p.message), toolName: s(p.tool_name), url: s(p.url), transcriptPath: s(p.transcript_path) } }
}

export function mapHook(h: Hook): Next {
  switch (h.event) {
    case 'UserPromptSubmit': case 'PreToolUse': case 'PostToolUse': case 'PostToolUseFailure':
      return { status: 'working' }
    case 'PermissionRequest':
      return { status: 'needs_you', reason: 'permission', message: h.toolName ? `Claude needs your permission to use ${h.toolName}` : h.message }
    case 'Notification':
      if (h.notificationType === 'permission_prompt') return { status: 'needs_you', reason: 'permission', message: h.message }
      if (h.notificationType && INPUT_TYPES.has(h.notificationType)) return { status: 'needs_you', reason: 'input', message: h.message }
      return null
    case 'Stop': case 'StopFailure':
      return { status: 'needs_you', reason: 'finished' }
    default:
      return null
  }
}

const inNeedsLane = (s: Chat['status']) => s === 'needs_you' || s === 'exited'

/** Mutates the chat. `entered` = moved into the Needs you lane from another lane (notify). */
export function applyStatus(chat: Chat, next: Next, now: number): { changed: boolean; entered: boolean } {
  if (!next || chat.status === 'exited') return { changed: false, entered: false }
  // AC19: within needs_you, an input signal never replaces finished/permission
  if (chat.status === 'needs_you' && next.status === 'needs_you' && next.reason === 'input' && chat.needsReason && chat.needsReason !== 'input') return { changed: false, entered: false }
  const reason = next.status === 'needs_you' ? next.reason : undefined
  const message = next.status === 'needs_you' ? next.message?.slice(0, 500) : undefined
  const same = chat.status === next.status && chat.needsReason === reason
  const entered = !same && next.status === 'needs_you' && !inNeedsLane(chat.status)
  const changed = !same || chat.message !== message
  if (!changed) return { changed, entered }
  if (chat.status !== next.status) chat.statusSince = now // clock resets only on a lane change, not a reason change
  chat.status = next.status
  if (reason) chat.needsReason = reason; else delete chat.needsReason
  if (message) chat.message = message; else delete chat.message
  return { changed, entered }
}

/** Claude Code's session title (what /resume shows): last custom-title, else last ai-title. */
export function titleFromTranscript(text: string): string | undefined {
  let custom: string | undefined, ai: string | undefined
  for (const line of text.split('\n')) {
    if (!line.includes('"custom-title"') && !line.includes('"ai-title"')) continue
    try {
      const r = JSON.parse(line)
      if (r?.type === 'custom-title' && typeof r.customTitle === 'string' && r.customTitle.trim()) custom = r.customTitle
      else if (r?.type === 'ai-title' && typeof r.aiTitle === 'string' && r.aiTitle.trim()) ai = r.aiTitle
    } catch { /* junk line */ }
  }
  return custom ?? ai
}

const TAIL = 1024 * 1024
/** Title from the last 1 MiB of a transcript, only if its real path is a .jsonl under projectsDir. Any error: undefined. */
export function readTranscriptTitle(path: string, projectsDir: string): string | undefined {
  try {
    const p = realpathSync(path)
    if (!p.endsWith('.jsonl') || !p.startsWith(realpathSync(projectsDir) + sep)) return undefined
    const fd = openSync(p, constants.O_RDONLY | constants.O_NONBLOCK) // a FIFO named *.jsonl must not block main
    try {
      const st = fstatSync(fd)
      if (!st.isFile()) return undefined
      const size = st.size
      const start = Math.max(0, size - TAIL)
      const b = Buffer.alloc(size - start)
      readSync(fd, b, 0, b.length, start)
      const t = b.toString('utf8')
      return titleFromTranscript(start > 0 ? t.slice(t.indexOf('\n') + 1) : t)
    } finally { closeSync(fd) }
  } catch { return undefined }
}
