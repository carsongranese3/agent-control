// Allow / Deny on the board (spec next-four.md D): each main-agent PermissionRequest hook (resources/hook/ask.sh) holds its
// own connection open here, and an answer is written to that connection only. Closing it without a reply is "no decision":
// the hook prints nothing and the terminal's own prompt decides.
import { randomUUID } from 'node:crypto'
import { chmodSync, unlinkSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import type { PermissionAsk } from '../shared/types'
import { parseWire } from './status'

export const ASK_HOOK_TIMEOUT_S = 600      // Claude Code's limit on ask.sh
export const ASK_TIMEOUT_MS = 570_000      // ours, shorter
export const DETAIL_MAX = 1500, DETAIL_LINES = 30 // the card shows all of it without scrolling, or offers no Allow
const MAX_BYTES = 1024 * 1024
const HEARTBEAT_MS = 1000

/** The only two things ever written back; ask.sh prints a reply only if it is exactly one of these. Never `interrupt`, `updatedInput` or `updatedPermissions`. */
const reply = (decision: object) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } })
export const ALLOW_REPLY = reply({ behavior: 'allow' })
export const DENY_REPLY = reply({ behavior: 'deny', message: 'Denied from Agent Control' })

/** Their answer is more than yes or no: the terminal has to take it. */
const TERMINAL_ONLY = new Set(['AskUserQuestion', 'ExitPlanMode'])
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** Bash fields that grant nothing. Any other is shown: an Allow would grant it too (allowed_domains, say). */
const BASH_PLAIN = new Set(['command', 'description', 'timeout', 'run_in_background', 'dangerouslyDisableSandbox'])

const escaped = (s: string) => [...s].map((c) => `\\u{${c.codePointAt(0)!.toString(16)}}`).join('')
/** Control, bidi, invisible and look-alike space characters, written out as \u{..}; also accents stacked 3 or more deep, which draw over other lines. Newline, tab and space stay. */
export const visible = (s: string) =>
  s.replace(/(?![\n\t ])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]|\p{M}{3,}/gu, escaped)

export function detailOf(tool: string, input: Record<string, unknown>): { detail: string; clipped: boolean } {
  const path = input.file_path ?? input.notebook_path
  const text = tool === 'Bash' && typeof input.command === 'string'
    ? Object.entries(input).filter(([k]) => !BASH_PLAIN.has(k)).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}\n`).join('') +
      (input.dangerouslyDisableSandbox ? 'Runs OUTSIDE the sandbox:\n' : '') + input.command
    : EDITS.has(tool) && typeof path === 'string' ? path : JSON.stringify(input)
  const all = visible(text)
  const detail = all.split('\n', DETAIL_LINES).join('\n').slice(0, DETAIL_MAX)
  return { detail, clipped: detail !== all }
}

/** Same wire format as the status hook. Null = don't hold it: a subagent's ask (its terminal prompt waits for the hook), a terminal-only tool, or junk. */
export function parseAsk(buf: Buffer): { chatId: string; call: string; ask: PermissionAsk } | null {
  const m = parseWire(buf)
  if (!m || m.hook.event !== 'PermissionRequest' || !m.hook.toolName || !m.hook.call || TERMINAL_ONLY.has(m.hook.toolName)) return null
  const p = JSON.parse(buf.subarray(buf.indexOf(10) + 1).toString('utf8')) as { agent_id?: unknown; tool_input?: unknown }
  const input = p.tool_input
  if (p.agent_id !== undefined || !input || typeof input !== 'object' || Array.isArray(input)) return null
  return { chatId: m.chatId, call: m.hook.call, ask: { id: randomUUID(), tool: visible(m.hook.toolName).slice(0, 100), ...detailOf(m.hook.toolName, input as Record<string, unknown>) } }
}

/** One held hook. `call` is applyPrompts' name for its prompt; it is never used to route an answer. */
export interface Held {
  call: string
  ask: PermissionAsk
  send(allow: boolean): boolean // false = the hook is already gone
  close(): void
}
export interface AskTarget {
  addAsk(chatId: string, held: Held): boolean
  removeAsk(chatId: string, askId: string): void
}

/** Typed input that can answer a terminal prompt (Enter, a menu number, y/n, shift+tab, Esc, Ctrl+C). */
export const answersPrompt = (data: string) => data.includes('\r') || /^[1-9yn]$/.test(data) || ['\x1b[Z', '\x1b', '\x03'].includes(data)

export function startAsks(path: string, target: AskTarget, timeoutMs = ASK_TIMEOUT_MS): Promise<Server> {
  return new Promise((resolve, reject) => {
    try { unlinkSync(path) } catch { /* no stale socket */ }
    // allowHalfOpen: macOS nc shuts its sending side as soon as the hook's message is out, and still waits for the reply
    const server = createServer({ allowHalfOpen: true }, (c) => {
      const chunks: Buffer[] = []
      let n = 0, got = false
      const timers = [setTimeout(() => c.destroy(), 5000)] // to send the whole message
      c.on('error', () => c.destroy())
      c.on('close', () => timers.forEach(clearTimeout))
      c.on('end', () => { if (!got) c.destroy() })
      c.on('data', (d) => {
        if (got) return
        n += d.length
        if (n > MAX_BYTES) return void c.destroy()
        const end = d.indexOf(0) // ask.sh ends its message with a NUL, which JSON text can't hold
        chunks.push(end < 0 ? d : d.subarray(0, end))
        if (end < 0) return
        got = true
        clearTimeout(timers[0])
        let m: ReturnType<typeof parseAsk> = null
        try { m = parseAsk(Buffer.concat(chunks)) } catch { /* released below */ }
        if (!m) return void c.destroy()
        const { chatId, call, ask } = m
        const held: Held = {
          call, ask,
          send: (allow) => {
            if (c.destroyed || !c.writable) return false
            c.end(allow ? ALLOW_REPLY : DENY_REPLY)
            return true
          },
          close: () => void c.destroy()
        }
        if (!target.addAsk(chatId, held)) return void c.destroy()
        c.on('close', () => target.removeAsk(chatId, ask.id))
        // a hook that was killed only shows when a write fails; ask.sh keeps just the last line, so blank lines cost nothing
        timers.push(setInterval(() => { if (c.writable) c.write('\n') }, HEARTBEAT_MS), setTimeout(() => c.destroy(), timeoutMs))
      })
    })
    server.once('error', reject)
    server.listen(path, () => { chmodSync(path, 0o600); resolve(server) })
  })
}
