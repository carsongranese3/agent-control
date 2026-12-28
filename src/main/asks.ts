// Allow / Deny on the board (spec next-four.md D): each main-agent PermissionRequest hook (resources/hook/ask.sh) holds its
// own connection open here, and an answer is written to that connection only. Closing it without a reply is "no decision":
// the hook prints nothing and the terminal's own prompt decides.
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, unlinkSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import type { AskQuestion, GitDiffLine, PermissionAsk } from '../shared/types'
import { parseWire } from './status'

export const ASK_HOOK_TIMEOUT_S = 600      // Claude Code's limit on ask.sh
export const ASK_TIMEOUT_MS = 570_000      // ours, shorter
export const DETAIL_MAX = 1500, DETAIL_LINES = 30 // the card shows all of it without scrolling, or offers no Allow
const MAX_BYTES = 1024 * 1024
const HEARTBEAT_MS = 1000

/** What Allow and Deny write back; ask.sh prints those only if they are exactly one of these. The one other reply is a question's answer
 *  (questionsOf below), which alone has an `updatedInput`. Never `interrupt` or `updatedPermissions`. */
const reply = (decision: object) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } })
export const ALLOW_REPLY = reply({ behavior: 'allow' })
export const DENY_REPLY = reply({ behavior: 'deny', message: 'Denied from Agent Control' })

/** Its answer is more than yes or no: the terminal has to take it. */
const TERMINAL_ONLY = new Set(['ExitPlanMode'])
const CAN_ANSWER = existsSync('/usr/bin/jq') // ask.sh checks a question's answer with it (macOS 15 and later); without it the terminal asks
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** Bash fields that grant nothing. Any other is shown: an Allow would grant it too (allowed_domains, say). */
const BASH_PLAIN = new Set(['command', 'description', 'timeout', 'run_in_background', 'dangerouslyDisableSandbox'])

const escaped = (s: string) => [...s].map((c) => `\\u{${c.codePointAt(0)!.toString(16)}}`).join('')
/** Control, bidi, invisible and look-alike space characters, written out as \u{..}; also accents stacked 3 or more deep, which draw over other lines. Newline, tab and space stay. */
export const visible = (s: string) =>
  s.replace(/(?![\n\t ])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]|\p{M}{3,}/gu, escaped)

/** An Allow would change more than the lines shown. */
const replacesAll = (input: Record<string, unknown>) =>
  input.replace_all === true || (Array.isArray(input.edits) && input.edits.some((e) => !!e && typeof e === 'object' && (e as { replace_all?: unknown }).replace_all === true))

export function detailOf(tool: string, input: Record<string, unknown>): { detail: string; clipped: boolean } {
  const path = input.file_path ?? input.notebook_path
  const text = tool === 'Bash' && typeof input.command === 'string'
    ? Object.entries(input).filter(([k]) => !BASH_PLAIN.has(k)).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}\n`).join('') +
      (input.dangerouslyDisableSandbox ? 'Runs OUTSIDE the sandbox:\n' : '') + input.command
    : EDITS.has(tool) && typeof path === 'string' ? path + (replacesAll(input) ? '\nReplaces every occurrence in the file' : '') : JSON.stringify(input)
  const all = visible(text)
  const detail = all.split('\n', DETAIL_LINES).join('\n').slice(0, DETAIL_MAX)
  return { detail, clipped: detail !== all }
}

// ---- AskUserQuestion on the card (spec top-ten.md 3)
export const QUESTION_MAX = 4000 // all the text of one request, as shown: the card shows every word or doesn't offer it
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const only = (o: object, keys: string[]) => Object.keys(o).every((k) => keys.includes(k))
/** Text as the card shows it; undefined = not a string, blank, or too long to show in full. Lone surrogates can't survive the reply. */
function shown(v: unknown, max: number, lines = 1, blank = false): string | undefined {
  if (typeof v !== 'string' || /\p{Cs}/u.test(v) || (!blank && !v.trim())) return undefined
  const t = visible(v)
  return t.length <= max && t.split('\n').length <= lines ? t : undefined
}

/** The questions as the card shows them, and the hook reply for a set of picks, built from the original strings.
 *  Null = anything out of the ordinary (an option `preview`, any unknown field): the terminal asks. */
export function questionsOf(input: Record<string, unknown>): { questions: AskQuestion[]; reply(picks: number[][]): string } | null {
  const raw = input.questions
  if (!only(input, ['questions']) || !Array.isArray(raw) || raw.length < 1 || raw.length > 4) return null
  const questions: AskQuestion[] = []
  let size = 0
  for (const q of raw as unknown[]) {
    if (!isObj(q) || !only(q, ['question', 'header', 'options', 'multiSelect']) || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4) return null
    if (q.multiSelect !== undefined && typeof q.multiSelect !== 'boolean') return null
    const multiSelect = q.multiSelect === true
    const question = shown(q.question, 500, 10), header = shown(q.header, 60, 1, true)
    if (question === undefined || header === undefined) return null
    const options: AskQuestion['options'] = []
    for (const o of q.options as unknown[]) {
      if (!isObj(o) || !only(o, ['label', 'description'])) return null
      const label = shown(o.label, 120), description = shown(o.description, 500, 10, true)
      if (label === undefined || description === undefined || options.some((x) => x.label === label)) return null
      if (multiSelect && (o.label as string).includes(',')) return null // several labels go back joined with commas
      options.push({ label, description })
      size += label.length + description.length
    }
    if (questions.some((x) => x.question === question)) return null // answers are keyed by the question's text
    questions.push({ question, header, multiSelect, options })
    size += question.length + header.length
  }
  if (size > QUESTION_MAX) return null
  const src = raw as { question: string; options: { label: string }[] }[]
  return {
    questions,
    reply: (picks) => reply({ behavior: 'allow', updatedInput: { questions: raw,
      answers: Object.fromEntries(src.map((q, i) => [q.question, q.options.filter((_, n) => picks[i].includes(n)).map((o) => o.label).join(', ')])) } })
  }
}

/** One list of option indexes per question: at least one, exactly one without multiSelect. */
export const validPicks = (qs: AskQuestion[], picks: unknown): picks is number[][] =>
  Array.isArray(picks) && picks.length === qs.length && qs.every((q, i) => {
    const p: unknown = picks[i]
    return Array.isArray(p) && p.length >= 1 && (q.multiSelect || p.length === 1) && new Set(p).size === p.length &&
      p.every((n) => Number.isInteger(n) && n >= 0 && n < q.options.length)
  })

// ---- The change on an edit's card (spec round-four.md 4)
const EDIT_KEYS = ['old_string', 'new_string', 'replace_all']
/** The removed and added lines of an Edit, MultiEdit, Write or NotebookEdit, as the card shows them: the first DETAIL_LINES lines and DETAIL_MAX
 *  characters (a line that doesn't fit is cut and counted in `more`). Undefined = any unknown or wrongly typed field: the card shows the path only. */
export function editOf(tool: string, input: Record<string, unknown>): PermissionAsk['edit'] {
  const str = (v: unknown): v is string => typeof v === 'string'
  const pairs: [GitDiffLine['kind'], string][] = []
  const edit = (e: Record<string, unknown>) => {
    if (!str(e.old_string) || !str(e.new_string) || (e.replace_all !== undefined && typeof e.replace_all !== 'boolean')) return false
    pairs.push(['-', e.old_string], ['+', e.new_string])
    return true
  }
  if (tool === 'Edit') { if (!only(input, ['file_path', ...EDIT_KEYS]) || !str(input.file_path) || !edit(input)) return undefined }
  else if (tool === 'MultiEdit') {
    const list = input.edits
    if (!only(input, ['file_path', 'edits']) || !str(input.file_path) || !Array.isArray(list) || !list.length) return undefined
    for (const e of list as unknown[]) if (!isObj(e) || !only(e, EDIT_KEYS) || !edit(e)) return undefined
  } else if (tool === 'Write') {
    if (!only(input, ['file_path', 'content']) || !str(input.file_path) || !str(input.content)) return undefined
    pairs.push(['+', input.content])
  } else if (tool === 'NotebookEdit') {
    const { cell_id: id, cell_type: type, edit_mode: mode } = input
    if (!only(input, ['notebook_path', 'new_source', 'cell_id', 'cell_type', 'edit_mode']) || !str(input.notebook_path) || !str(input.new_source)) return undefined
    if ((id !== undefined && !str(id)) || (type !== undefined && !str(type)) || (mode !== undefined && mode !== 'replace' && mode !== 'insert')) return undefined // delete: nothing to show but the path
    pairs.push(['+', input.new_source])
  } else return undefined
  const lines: GitDiffLine[] = []
  let total = 0, shown = 0, left = DETAIL_MAX, cut = false
  for (const [kind, s] of pairs) for (const l of s ? s.split('\n') : []) {
    total++
    if (cut || lines.length >= DETAIL_LINES) continue
    const text = visible(l)
    if (text.length <= left) { lines.push({ kind, text }); left -= text.length; shown++ }
    else { if (left > 0) lines.push({ kind, text: text.slice(0, left) + '…' }); cut = true }
  }
  return { lines, more: total - shown }
}

/** Same wire format as the status hook. Null = don't hold it: a subagent's ask (its terminal prompt waits for the hook), a terminal-only tool, or junk. */
export function parseAsk(buf: Buffer): { chatId: string; call: string; ask: PermissionAsk; reply?(picks: number[][]): string } | null {
  const m = parseWire(buf)
  if (!m || m.hook.event !== 'PermissionRequest' || !m.hook.toolName || !m.hook.call || TERMINAL_ONLY.has(m.hook.toolName)) return null
  const p = JSON.parse(buf.subarray(buf.indexOf(10) + 1).toString('utf8')) as { agent_id?: unknown; tool_input?: unknown }
  const input = p.tool_input
  if (p.agent_id !== undefined || !isObj(input)) return null
  if (m.hook.toolName === 'AskUserQuestion') {
    const q = CAN_ANSWER ? questionsOf(input) : null
    return q && { chatId: m.chatId, call: m.hook.call, reply: q.reply, ask: { id: randomUUID(), tool: m.hook.toolName, detail: q.questions[0].question, clipped: false, questions: q.questions } }
  }
  const edit = editOf(m.hook.toolName, input)
  return { chatId: m.chatId, call: m.hook.call, ask: { id: randomUUID(), tool: visible(m.hook.toolName).slice(0, 100), ...detailOf(m.hook.toolName, input), ...(edit && { edit }) } }
}

/** One held hook. `call` is applyPrompts' name for its prompt; it is never used to route an answer. */
export interface Held {
  call: string
  ask: PermissionAsk
  send(answer: boolean | number[][]): boolean // allow, deny, or a question's picks (already checked); false = the hook is already gone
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
        const { chatId, call, ask, reply: answers } = m
        const held: Held = {
          call, ask,
          send: (answer) => {
            const text = Array.isArray(answer) ? answers?.(answer) : answer ? ALLOW_REPLY : DENY_REPLY
            if (!text || c.destroyed || !c.writable) return false
            c.end(text)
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
