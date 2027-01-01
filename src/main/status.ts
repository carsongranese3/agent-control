import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { sep } from 'node:path'
import type { Chat, ChatCommand, ChatSubagent, NeedsReason } from '../shared/types'
import { stripMd } from './docs'

export interface Hook { event: string; notificationType?: string; message?: string; toolName?: string; agentId?: string; url?: string; transcriptPath?: string
  data?: unknown // AgentControlStatusLine: Claude Code's status line JSON, unchecked (usage.ts)
  agentType?: string; report?: string; source?: string; call?: string; sessionId?: string
  tasks?: Task[]; agents?: string[]; lastMessage?: string; asked?: boolean
  window?: number // Stop: the context window in tokens, when the hook says
  bash?: { id: string; command: string; description?: string; background: boolean; output?: string }
  agentTool?: { id: string; type: string; description?: string; agentId?: string; async: boolean }
  path?: string // a file tool's file (Read, Edit, MultiEdit, Write, NotebookEdit), as the hook gave it
  arg?: string // another tool's main argument, ready to show: Grep and Glob's pattern and WebSearch's query in quotes, WebFetch's host
  edited?: true } // PostToolUse of Edit, MultiEdit, Write or NotebookEdit that didn't fail
/** Background work Claude Code lists at Stop. */
export interface Task { type: string; text?: string }
export type Next = { status: 'working' } | { status: 'needs_you'; reason: NeedsReason; tool?: string; message?: string } | null

/** Not a Claude Code hook: sent by resources/bin/open when a chat opens a web URL (api.md §3). */
export const OPEN_URL = 'AgentControlOpenUrl'
/** Likewise, from resources/hook/statusline.sh (api.md §12). */
export const STATUS_LINE = 'AgentControlStatusLine'
const ALLOWED = new Set(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'PermissionRequest', 'Notification', 'Stop', 'StopFailure', 'Interrupt', 'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact', OPEN_URL, STATUS_LINE])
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
  const hook: Hook = { event, notificationType: s(p.notification_type), message: s(p.message), toolName: s(p.tool_name), agentId: typeof p.agent_id === 'string' && p.agent_id.length <= 128 ? p.agent_id : undefined, url: s(p.url), transcriptPath: s(p.transcript_path) }
  if (event === STATUS_LINE) hook.data = p.data
  if (isUuid(p.session_id)) hook.sessionId = p.session_id
  if (hook.toolName && PROMPT_EVENTS.has(event)) hook.call = callOf(hook, p.tool_input)
  if (p.tool_name === 'Bash') hook.bash = bashOf(p)
  else if (hook.toolName && (event === 'PreToolUse' || event === 'PostToolUse')) targetOf(hook, p)
  const at = s(p.agent_type)?.trim().slice(0, 100)
  if (at) hook.agentType = at
  if (event === 'Interrupt' || event === 'SessionStart') hook.source = s(p.source)
  if (event === 'SubagentStop') { const r = s(p.last_assistant_message)?.slice(0, REPORT_MAX); if (r?.trim()) hook.report = r }
  if (event === 'Stop' || event === 'StopFailure') { hook.tasks = tasksOf(p.background_tasks); hook.agents = agentsOf(p.background_tasks); hook.lastMessage = stripMd((s(p.last_assistant_message) ?? '').slice(0, 2000)).slice(0, 300) || undefined }
  if (event === 'Stop' && endsInQuestion(s(p.last_assistant_message) ?? '')) {
    hook.asked = true
    const m = s(p.last_assistant_message)!
    if (m.length > 300) hook.lastMessage = '…' + stripMd(m.slice(-2000)).slice(-299) // the question is at the end
  }
  if (event === 'Stop') hook.window = windowOf(p)
  if (event === 'PermissionRequest' && p.tool_name === 'AskUserQuestion') hook.message = questionOf(p.tool_input)
  if (p.tool_name === 'Agent' || p.tool_name === 'Task') hook.agentTool = agentToolOf(p) // 'Task' = older Claude Code
  return { chatId, hook }
}

/** The context window a hook names (Claude Code 2.1.345+): `context_window.context_window_size`, else 1M for a `[1m]` model id. undefined = not said. */
function windowOf(p: Record<string, unknown>): number | undefined {
  const n = (p.context_window as { context_window_size?: unknown } | null)?.context_window_size
  if (typeof n === 'number' && Number.isInteger(n) && n >= 1000 && n <= 100_000_000) return n
  return typeof p.model === 'string' && p.model.endsWith('[1m]') ? 1_000_000 : undefined
}

/** The turn ended on a question: the last non-empty line of the whole message ends in `?`, markdown and closing marks aside. */
export function endsInQuestion(message: string): boolean {
  const last = message.slice(-2000).split('\n').map(stripMd).filter(Boolean).pop() ?? ''
  return /\?[\s)*_"'\u201d\u2019]*$/.test(last)
}

/** Stop's `background_tasks`: what Claude itself is waiting on. undefined = no list (older Claude Code): the process check decides alone.
 *  Subagents have their own hooks; a teammate may sit idle, and a monitor watch a log, for the whole session. */
const NOT_WAITED = new Set(['subagent', 'teammate', 'monitor'])
const ENDED = new Set(['completed', 'failed', 'killed', 'stopped'])
function tasksOf(v: unknown): Task[] | undefined {
  if (!Array.isArray(v)) return undefined
  return v.slice(0, 100).flatMap((t) => {
    if (!t || typeof t !== 'object' || typeof t.type !== 'string' || NOT_WAITED.has(t.type) || ENDED.has(t.status)) return []
    const text = [t.description, t.command, t.name].find((x) => typeof x === 'string' && x.trim())
    return [{ type: t.type.slice(0, 40), ...(text && { text: text.trim().slice(0, 200) }) }]
  })
}

/** Ids of the subagents (and teammates) the same list says are alive. undefined = can't tell: no list, or one without an id. */
function agentsOf(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const ids = v.filter((t) => (t?.type === 'subagent' || t?.type === 'teammate') && !ENDED.has(t.status)).map((t) => t.id)
  return ids.every((x) => typeof x === 'string') ? ids : undefined
}

/** The first question of an AskUserQuestion call. */
function questionOf(input: unknown): string | undefined {
  const q = (input as { questions?: { question?: unknown }[] } | null)?.questions
  const t = Array.isArray(q) ? q[0]?.question : undefined
  return typeof t === 'string' ? t.slice(0, 500) : undefined
}

// ---- Open permission prompts (api.md §3 "Safe to type"). The lane can't say: another agent's hook turns it Working while a prompt is still up.
const PROMPT_EVENTS = new Set(['PermissionRequest', 'PostToolUse', 'PostToolUseFailure'])
const ANSWERED_IN_INPUT = new Set(['AskUserQuestion', 'ExitPlanMode']) // their input changes with the answer
/** Names a tool call: PermissionRequest carries no tool_use_id, so agent, tool and input stand in for it. */
const callOf = (h: Hook, input: unknown) =>
  `${h.agentId ?? ''}|${h.toolName}|${ANSWERED_IN_INPUT.has(h.toolName!) ? '' : createHash('sha256').update(JSON.stringify(input) ?? '').digest('hex')}`

/** Mutates the list of prompts still open. One closes when its own call ends, or its agent's turn does; when unsure it stays open. */
export function applyPrompts(open: string[], h: Hook) {
  const drop = (agent: string) => { for (let i = open.length - 1; i >= 0; i--) if (open[i].startsWith(agent + '|')) open.splice(i, 1) }
  if (h.event === 'PermissionRequest') { open.push(h.call ?? `${h.agentId ?? ''}|`) }
  else if (h.event === 'PostToolUse' || h.event === 'PostToolUseFailure') { const i = h.call ? open.indexOf(h.call) : -1; if (i >= 0) open.splice(i, 1) }
  else if (h.event === 'UserPromptSubmit' || h.event === 'Stop' || h.event === 'StopFailure' || h.event === 'Interrupt') drop('')
  else if (h.event === 'SubagentStop' && h.agentId) drop(h.agentId)
}

const FILE_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit']), EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])
/** What a tool call other than Bash is about (round five C3, C4): Hook.path, Hook.arg and Hook.edited. */
function targetOf(h: Hook, p: Record<string, unknown>) {
  const i = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>
  const s = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const t = h.toolName!
  if (FILE_TOOLS.has(t)) {
    const f = s(i.file_path) ?? s(i.notebook_path) // NotebookEdit names its file notebook_path
    if (f && f.length <= 4096) h.path = f
    // a failed call normally comes as PostToolUseFailure; a PostToolUse whose response is the error text is one too
    if (h.path && h.event === 'PostToolUse' && EDIT_TOOLS.has(t) && typeof p.tool_response !== 'string') h.edited = true
  } else if (t === 'Grep' || t === 'Glob') { const v = s(i.pattern); if (v) h.arg = `"${v.slice(0, 120)}"` }
  else if (t === 'WebSearch') { const v = s(i.query); if (v) h.arg = `"${v.slice(0, 120)}"` }
  else if (t === 'WebFetch') { const v = s(i.url); if (v && v.length <= 4096) try { h.arg = new URL(v).host || undefined } catch { /* the tool's name alone */ } }
}

/** Bash fields of a Pre/Post hook (api.md §3 "Bash command tracking"); undefined = not trackable. */
function bashOf(p: Record<string, unknown>): Hook['bash'] {
  const id = p.tool_use_id, i = p.tool_input as Record<string, unknown> | null
  if (typeof id !== 'string' || id.length > 128 || !i || typeof i !== 'object' || typeof i.command !== 'string') return undefined
  const r = p.tool_response as Record<string, unknown> | string | null | undefined
  let out = ''
  if (typeof r === 'string') out = r.slice(-4096)
  else if (r && typeof r === 'object') {
    out = typeof r.stdout === 'string' ? r.stdout.slice(-4096) : ''
    if (typeof r.stderr === 'string' && r.stderr) out += '\n' + r.stderr.slice(-4096)
  }
  const d = typeof i.description === 'string' ? i.description.slice(0, 200) : ''
  return { id, command: i.command.slice(0, 500), description: d || undefined, background: i.run_in_background === true, output: out ? out.slice(-4096) : undefined }
}

/** Fields of a Pre/Post hook for the Agent tool (api.md §3 "Subagent tracking"); undefined = not trackable. */
function agentToolOf(p: Record<string, unknown>): Hook['agentTool'] {
  const id = p.tool_use_id, i = p.tool_input as Record<string, unknown> | null
  if (typeof id !== 'string' || id.length > 128 || !i || typeof i !== 'object') return undefined
  const r = p.tool_response as Record<string, unknown> | null | undefined
  const agentId = r && typeof r === 'object' && typeof r.agentId === 'string' && r.agentId.length <= 128 ? r.agentId : undefined
  const type = (typeof i.subagent_type === 'string' && i.subagent_type.trim().slice(0, 100)) || 'general-purpose' // Claude Code's default
  const d = typeof i.description === 'string' ? i.description.trim().slice(0, 200) : ''
  return { id, type, description: d || undefined, agentId, async: !!r && typeof r === 'object' && r.status === 'async_launched' }
}

export const REPORT_MAX = 16_384
const MAX_DONE = 100, MAX_RUNNING = 32
/** Mutates a chat's command log (oldest first). Returns true if it changed. Pre adds, Post/PostFailure close; Stop/StopFailure/Interrupt/UserPromptSubmit
 *  drop the running ones except a subagent's (background subagents outlive the turn), SubagentStop drops that subagent's, Exit drops all. */
export function applyTool(cmds: ChatCommand[], h: Hook, now: number): boolean {
  const ev = h.event
  if (ev === 'Stop' || ev === 'StopFailure' || ev === 'Interrupt' || ev === 'UserPromptSubmit' || ev === 'Exit' || (ev === 'SubagentStop' && h.agentId)) {
    const drop = (c: ChatCommand) => ev === 'Exit' || (ev === 'SubagentStop' ? c.agentId === h.agentId : !c.agentId)
    const keep = cmds.filter((c) => c.endedAt !== undefined || !drop(c))
    if (keep.length === cmds.length) return false
    cmds.splice(0, cmds.length, ...keep)
    return true
  }
  const b = h.bash
  if (!b) return false
  const at = cmds.findIndex((c) => c.id === b.id)
  if (ev === 'PreToolUse') {
    if (at >= 0 || cmds.filter((c) => c.endedAt === undefined).length >= MAX_RUNNING) return false
    cmds.push({ id: b.id, command: b.command, ...(b.description && { description: b.description }), background: b.background, startedAt: now,
      ...(h.agentId && { agentId: h.agentId, agent: h.agentType ?? 'subagent' }) })
    return true
  }
  if (ev !== 'PostToolUse' && ev !== 'PostToolUseFailure') return false
  const c = cmds[at]
  if (!c || c.endedAt !== undefined) return false
  c.endedAt = now
  c.ok = ev === 'PostToolUse' || b.background
  if (b.background) c.background = true
  if (b.output) c.output = b.output
  const done = cmds.filter((x) => x.endedAt !== undefined)
  if (done.length > MAX_DONE) cmds.splice(cmds.indexOf(done[0]), 1)
  return true
}

/** The latest-started in-flight non-background command, for Chat.running. */
export function runningOf(cmds: ChatCommand[]): Chat['running'] {
  for (let i = cmds.length - 1; i >= 0; i--) {
    const c = cmds[i]
    if (c.endedAt === undefined && !c.background) return { text: c.description || c.command, since: c.startedAt }
  }
  return undefined
}

// ---- Subagent tracking (api.md §3). In memory only.
export interface SubState { list: ChatSubagent[]; pending: { tool: string; type: string; description?: string }[] }
const MAX_SUBS_RUNNING = 256, MAX_SUBS_DONE = 50, MAX_PENDING = 32

/** Mutates a chat's subagent state. Returns true if `list` changed. */
export function applySubagent(st: SubState, h: Hook, now: number): boolean {
  const ev = h.event, t = h.agentTool
  if (ev === 'Stop' || ev === 'StopFailure' || ev === 'Interrupt') { st.pending.length = 0; return false }
  if (t && ev === 'PreToolUse' && !h.agentId) { // only the chat's own Agent calls; a subagent's nested ones are not described
    if (st.pending.length < MAX_PENDING && !st.pending.some((x) => x.tool === t.id)) st.pending.push({ tool: t.id, type: t.type, description: t.description })
    return false
  }
  if (t && (ev === 'PostToolUse' || ev === 'PostToolUseFailure')) {
    const i = st.pending.findIndex((x) => x.tool === t.id)
    if (i >= 0) st.pending.splice(i, 1)
    const a = t.agentId ? st.list.find((x) => x.id === t.agentId) : undefined
    if (!a) return false
    let changed = false
    if (t.async && !a.background) { a.background = true; changed = true }
    if (!a.description && t.description) { a.description = t.description; changed = true }
    return changed
  }
  if (ev === 'SubagentStart' && h.agentId) {
    const running = st.list.filter((x) => x.state === 'running').length
    if (running >= MAX_SUBS_RUNNING || st.list.some((x) => x.id === h.agentId)) return false
    const type = h.agentType ?? 'subagent'
    // shortcut: the description is matched to its subagent FIFO by type (no shared id until the tool returns); parallel same-type launches may swap descriptions until PostToolUse fixes them
    const i = st.pending.findIndex((x) => x.type === type)
    const desc = i >= 0 ? st.pending.splice(i, 1)[0].description : undefined
    st.list.push({ id: h.agentId, type, ...(desc && { description: desc }), background: false, state: 'running', startedAt: now })
    return true
  }
  if (ev === 'SubagentStop' && h.agentId) {
    const a = st.list.find((x) => x.id === h.agentId)
    if (!a || a.state === 'done') return false // 'stopped' by an interrupt: its late SubagentStop still brings the report
    a.state = 'done'
    a.endedAt = now
    delete a.doing
    if (h.report) a.report = h.report
    const done = st.list.filter((x) => x.state !== 'running')
    if (done.length > MAX_SUBS_DONE) st.list.splice(st.list.indexOf(done[0]), 1)
    return true
  }
  return false
}

/** Ends running subagents that will never send a SubagentStop: all of them (the chat process is gone), or those `which` picks. */
export function stopSubagents(st: SubState, now: number, which: (a: ChatSubagent) => boolean = () => true): boolean {
  let changed = false
  for (const a of st.list) if (a.state === 'running' && which(a)) { a.state = 'stopped'; a.endedAt = now; delete a.doing; changed = true }
  st.pending.length = 0
  return changed
}

/** Board summary for Chat.subagents: how many run, and the latest-started one. */
export function subagentsOf(list: ChatSubagent[]): Chat['subagents'] {
  const run = list.filter((x) => x.state === 'running')
  const last = run[run.length - 1]
  return last ? { running: run.length, type: last.type, since: last.startedAt } : undefined
}

export function mapHook(h: Hook): Next {
  switch (h.event) {
    case 'UserPromptSubmit': case 'PreToolUse': case 'PostToolUse': case 'PostToolUseFailure':
      return { status: 'working' }
    case 'PermissionRequest':
      return { status: 'needs_you', reason: 'permission', tool: h.toolName, message: h.toolName && h.toolName !== 'AskUserQuestion' ? `Claude needs your permission to use ${h.toolName}` : h.message }
    case 'Notification':
      if (h.notificationType === 'permission_prompt') return { status: 'needs_you', reason: 'permission', message: h.message }
      if (h.notificationType && INPUT_TYPES.has(h.notificationType)) return { status: 'needs_you', reason: 'input', message: h.message }
      return null
    case 'Stop': case 'StopFailure': case 'Interrupt':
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
  // the permission_prompt notification that follows a PermissionRequest names no tool: it says nothing new
  if (chat.needsTool && next.status === 'needs_you' && next.reason === 'permission' && !next.tool) return { changed: false, entered: false }
  const reason = next.status === 'needs_you' ? next.reason : undefined
  const tool = next.status === 'needs_you' ? next.tool?.slice(0, 200) : undefined
  const message = next.status === 'needs_you' ? next.message?.slice(0, 500) : undefined
  const same = chat.status === next.status && chat.needsReason === reason
  const entered = !same && next.status === 'needs_you' && !inNeedsLane(chat.status)
  const changed = !same || chat.message !== message || chat.needsTool !== tool
  if (!changed) return { changed, entered }
  if (chat.status !== next.status) chat.statusSince = now // clock resets only on a lane change, not a reason change
  chat.status = next.status
  if (reason) chat.needsReason = reason; else delete chat.needsReason
  if (tool) chat.needsTool = tool; else delete chat.needsTool
  if (message) chat.message = message; else delete chat.message
  return { changed, entered }
}

/** Its turn is over: Finished or Asked a question. */
export const turnOver = (c: Pick<Chat, 'status' | 'needsReason'>) => c.status === 'needs_you' && (c.needsReason === 'finished' || c.needsReason === 'asked')
/** Chat.unseen (specs/round-five.md F3), after a status change. `was`: its turn was already over before the change; `viewed`: the user is looking at it.
 *  Set only on the change into Finished / Asked, never for the viewed chat; gone as soon as it is anything else. */
export function markUnseen(chat: Chat, was: boolean, viewed: boolean) {
  if (!turnOver(chat)) delete chat.unseen
  else if (!was && !viewed) chat.unseen = true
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

/** How full the context is, 0-100 (specs/round-four.md 10): the main agent's last assistant entry's input tokens over the window
 *  (the hook's, else 1M for a `[1m]` model id, else 200,000). undefined = no such entry or no usage in it. */
export function contextFromTranscript(text: string, window?: number): number | undefined {
  const m = lastAssistant(text)
  const u = m?.usage
  const parts = [u?.input_tokens, u?.cache_read_input_tokens ?? 0, u?.cache_creation_input_tokens ?? 0]
  if (!m || !parts.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)) return undefined
  const size = window ?? (typeof m.model === 'string' && m.model.endsWith('[1m]') ? 1_000_000 : 200_000)
  return Math.min(100, Math.round((parts[0] + parts[1] + parts[2]) / size * 100))
}

/** Chat.model: the model id in that same entry, control characters dropped, max 100 chars. undefined = no such entry or no id in it. */
export function modelFromTranscript(text: string): string | undefined {
  const m = lastAssistant(text)?.model
  return (typeof m === 'string' && m.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 100)) || undefined
}

/** The `message` of the main agent's last assistant entry. */
function lastAssistant(text: string): any {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"')) continue
    let r: any
    try { r = JSON.parse(lines[i]) } catch { continue }
    if (r?.type !== 'assistant' || r.isSidechain || r.message?.model === '<synthetic>') continue // a subagent's, or an error text Claude Code wrote itself
    return r.message ?? {}
  }
  return undefined
}

const TAIL = 1024 * 1024
/** Title from the last 1 MiB of a transcript (see readTranscript). */
export const readTranscriptTitle = (path: string, projectsDir: string): string | undefined => {
  const t = readTranscript(path, projectsDir)
  return t === undefined ? undefined : titleFromTranscript(t)
}
/** The last 1 MiB of a transcript, from its first whole line, only if its real path is a .jsonl under projectsDir. Any error: undefined. */
export function readTranscript(path: string, projectsDir: string): string | undefined {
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
      return start > 0 ? t.slice(t.indexOf('\n') + 1) : t
    } finally { closeSync(fd) }
  } catch { return undefined }
}


// ---- "Finished" = everything finished (decisions 2026-11-27)
export const SETTLE_MS = 5_000
export const RECHECK_MS = 3_000
export const INTERRUPT_QUIET_MS = 15_000 // a chat that finishes this soon after the user interrupted it sends no notification

/** After a Stop: finish now, or keep waiting. `waiting` = an earlier check found work in flight. */
export function settleStep(s: { busy: boolean; waiting: boolean; quietMs: number }): 'finish' | 'wait' {
  if (s.busy) return 'wait'
  return !s.waiting || s.quietMs >= SETTLE_MS ? 'finish' : 'wait'
}

export interface PsRow { pid: number; ppid: number; command: string }
export function parsePs(text: string): PsRow[] {
  const rows: PsRow[] = []
  for (const l of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)
    if (m) rows.push({ pid: +m[1], ppid: +m[2], command: m[3] })
  }
  return rows
}
const SHELLS = new Set(['zsh', 'bash', 'sh', 'fish', 'dash'])
const isShell = (command: string) => SHELLS.has((command.split(/\s+/)[0].split('/').pop() ?? '').replace(/^-/, ''))

/** Shells that are nobody's command: the app's hook scripts, and the git watcher Claude Code itself keeps running all session (it starts after the baseline). */
const NOT_WORK = /hook\/(hook|ask|statusline)\.sh|^\S*sh -c exec 3<&0; "\$@" & watcher=/

/** Shell processes under `root` (not in `baseline`, not NOT_WORK), each with its subtree pids. */
export function shellTrees(rows: PsRow[], root: number, baseline: ReadonlySet<number>): { pid: number; tree: number[] }[] {
  const kids = new Map<number, PsRow[]>()
  for (const r of rows) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r])
  const sub = (pid: number, seen = new Set<number>()): number[] => {
    if (seen.has(pid)) return []
    seen.add(pid)
    return [pid, ...(kids.get(pid) ?? []).flatMap((k) => sub(k.pid, seen))]
  }
  const out: { pid: number; tree: number[] }[] = []
  const walk = (pid: number, seen: Set<number>) => {
    for (const k of kids.get(pid) ?? []) {
      if (seen.has(k.pid)) continue
      seen.add(k.pid)
      if (isShell(k.command) && !NOT_WORK.test(k.command) && !baseline.has(k.pid)) out.push({ pid: k.pid, tree: sub(k.pid) })
      walk(k.pid, seen)
    }
  }
  walk(root, new Set())
  return out
}
