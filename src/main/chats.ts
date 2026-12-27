import * as pty from 'node-pty'
import type { Chat, ChatCommand, ChatSubagent } from '../shared/types'
import { applyPrompts, applyStatus, applySubagent, applyTool, INTERRUPT_QUIET_MS, mapHook, runningOf, RECHECK_MS, settleStep, stopSubagents, subagentsOf, type Hook, type SubState } from './status'
import { backgroundShells } from './procs'

// shortcut: scrollback capped by characters, not lines (trimmed from the front); switch to a line ring if memory matters
const MAX_SCROLLBACK = 2_000_000

interface Entry { autoTitle?: boolean; chat: Chat; proc: pty.IPty; buf: string; end: number; lastOutput: number; exited: boolean
  cmds: ChatCommand[]; subs: SubState; prompts: string[]; baseline?: Set<number>; timer?: NodeJS.Timeout; seq: number; lastHook: number; waitStart?: number
  interrupted?: { at: number; byUser: boolean } } // the turn ended by an Interrupt, not a Stop

/** Background shell pids under a chat's claude pid, minus the baseline. Injectable for tests. */
export type Probe = (pid: number, baseline: ReadonlySet<number>) => Promise<number[]>
interface Handlers {
  onChange(): void
  onCommandsChanged?(chatId: string): void
  onSubagentsChanged?(chatId: string): void
  onData(chatId: string, data: string, end: number): void
  onNeedsYou(chat: Chat): void  // a transition into the Needs you lane (hook or non-zero exit)
  onRemoved(chatId: string): void
}
export interface StartOpts { chat: Chat; file: string; args: string[]; cwd: string; env: Record<string, string>; autoTitle?: boolean }

export class ChatManager {
  private entries = new Map<string, Entry>()
  constructor(private h: Handlers, private probe: Probe = backgroundShells) {}

  list(): Chat[] { return [...this.entries.values()].map((e) => ({ ...e.chat })) } // insertion order = startedAt order
  commands(id: string): ChatCommand[] { return (this.entries.get(id)?.cmds ?? []).map((c) => ({ ...c })) }
  subagents(id: string): ChatSubagent[] {
    const e = this.entries.get(id)
    if (!e) return []
    return e.subs.list.map((a) => {
      const r = a.state === 'running' ? runningOf(e.cmds.filter((c) => c.agentId === a.id)) : undefined
      return { ...a, ...(r && { running: r }) }
    })
  }
  get(id: string): Chat | undefined { return this.entries.get(id)?.chat }
  openCount(): number { return this.entries.size }
  pids(): Record<string, number> { return Object.fromEntries([...this.entries].map(([id, e]) => [id, e.proc.pid])) }

  start(o: StartOpts): Chat {
    const proc = pty.spawn(o.file, o.args, { name: 'xterm-256color', cols: 120, rows: 32, cwd: o.cwd, env: o.env })
    const e: Entry = { autoTitle: o.autoTitle, chat: o.chat, proc, buf: '', end: 0, lastOutput: 0, exited: false, cmds: [], subs: { list: [], pending: [] }, prompts: [], seq: 0, lastHook: 0 }
    if (o.chat.status !== 'unknown') o.chat.noTyping = true // until its first hook: before that it may be asking whether to trust the folder
    this.entries.set(o.chat.id, e)
    proc.onData((d) => {
      e.buf += d
      e.end += d.length
      e.lastOutput = Date.now()
      // Trim only after 12.5% overshoot: trimming on every chunk copied the whole 2M buffer per chunk and pinned main.
      if (e.buf.length > MAX_SCROLLBACK + (MAX_SCROLLBACK >> 3)) e.buf = e.buf.slice(e.buf.length - MAX_SCROLLBACK)
      this.h.onData(o.chat.id, d, e.end)
    })
    proc.onExit(({ exitCode }) => {
      e.exited = true
      this.cancel(e) // no more settle polling for a dead chat
      this.tools(e, { event: 'Exit' }) // running commands never close (not a hook: main's own event)
      if (stopSubagents(e.subs, Date.now())) this.subsChanged(e)
      if (this.entries.get(o.chat.id) !== e) return // ended by the user
      if (exitCode === 0) return this.remove(o.chat.id)
      e.chat.status = 'exited'
      e.chat.exitCode = exitCode
      e.chat.statusSince = Date.now()
      delete e.chat.needsReason
      delete e.chat.message
      delete e.chat.noTyping
      this.h.onChange()
      this.h.onNeedsYou({ ...e.chat })
    })
    this.h.onChange()
    return { ...o.chat }
  }

  hook(id: string, hook: Hook): boolean {
    const e = this.entries.get(id)
    if (!e) return false
    const ev = hook.event
    applyPrompts(e.prompts, hook)
    if (ev === 'SessionStart') { this.typing(e); return true } // only says claude is up (also after /clear and a compact)
    e.lastHook = Date.now()
    if (applySubagent(e.subs, hook, Date.now())) this.subsChanged(e)
    this.tools(e, hook)
    if (ev === 'Interrupt') this.stopForeground(e)
    if (ev === 'Stop' || ev === 'StopFailure' || ev === 'Interrupt') {
      this.cancel(e)
      if (ev === 'Interrupt') e.interrupted = { at: e.lastHook, byUser: hook.source === 'user' }
      this.typing(e)
      void this.settle(e)
      return true
    }
    if (ev !== 'SubagentStart' && ev !== 'SubagentStop') this.cancel(e) // a resumed turn cancels a pending finish
    if (ev === 'UserPromptSubmit' && !e.baseline) { // shells already there (MCP servers) never count as background work
      const b = (e.baseline = new Set())
      void this.probe(e.proc.pid, b).then((p) => p.forEach((x) => b.add(x)))
    }
    this.apply(e, mapHook(hook))
    this.typing(e)
    return true
  }

  /** Chat.noTyping, after each hook. */
  private typing(e: Entry) {
    const no = e.prompts.length > 0 || e.chat.needsReason === 'permission'
    if (e.exited || no === !!e.chat.noTyping) return
    if (no) e.chat.noTyping = true; else delete e.chat.noTyping
    this.h.onChange()
  }

  /** Update the command log; chats:changed only if Chat.running changed (the exit path's own onChange follows). */
  private tools(e: Entry, hook: Hook) {
    if (!applyTool(e.cmds, hook, Date.now())) return
    this.h.onCommandsChanged?.(e.chat.id)
    if (hook.bash && e.subs.list.some((a) => a.id === hook.agentId && a.state === 'running')) this.h.onSubagentsChanged?.(e.chat.id) // its row shows its running command
    const r = runningOf(e.cmds)
    if (r?.text === e.chat.running?.text && r?.since === e.chat.running?.since) return
    if (r) e.chat.running = r; else delete e.chat.running
    if (!e.exited) this.h.onChange()
  }

  /** Subagent list changed; chats:changed only if the board summary did (the exit path's own onChange follows). */
  private subsChanged(e: Entry) {
    this.h.onSubagentsChanged?.(e.chat.id)
    const s = subagentsOf(e.subs.list)
    const o = e.chat.subagents
    if (s?.running === o?.running && s?.type === o?.type && s?.since === o?.since) return
    if (s) e.chat.subagents = s; else delete e.chat.subagents
    if (!e.exited) this.h.onChange()
  }

  /** An interrupt kills the turn's own subagents, and Claude Code may send no SubagentStop for them: left running they would hold Finished back. */
  private stopForeground(e: Entry) {
    const was = e.subs.list.filter((a) => a.state === 'running')
    if (!stopSubagents(e.subs, Date.now(), true)) return
    for (const a of was) if (a.state !== 'running') { const h = { event: 'SubagentStop', agentId: a.id }; this.tools(e, h); applyPrompts(e.prompts, h) } // drops its running commands and prompts
    this.subsChanged(e)
  }

  private apply(e: Entry, next: ReturnType<typeof mapHook>, quiet = false) {
    const { changed, entered } = applyStatus(e.chat, next, Date.now())
    if (changed) this.h.onChange()
    if (entered && !quiet) this.h.onNeedsYou({ ...e.chat })
  }

  private cancel(e: Entry) {
    e.seq++
    clearTimeout(e.timer)
    e.timer = undefined
    e.waitStart = undefined
    e.interrupted = undefined
  }

  /** After a Stop: Finished once nothing is in flight (and, if we had to wait, nothing has happened for the settle delay). */
  private async settle(e: Entry) {
    const seq = e.seq
    const busy = e.subs.list.some((a) => a.state === 'running') || (await this.probe(e.proc.pid, e.baseline ?? new Set())).length > 0
    if (seq !== e.seq || e.exited || this.entries.get(e.chat.id) !== e) return
    const now = Date.now()
    if (busy) e.waitStart ??= now
    const step = settleStep({ busy, waiting: e.waitStart !== undefined, waitedMs: now - (e.waitStart ?? now), quietMs: now - e.lastHook })
    const i = e.interrupted
    if (step === 'finish') { this.cancel(e); this.apply(e, { status: 'needs_you', reason: 'finished' }, i?.byUser && now - i.at < INTERRUPT_QUIET_MS); return this.typing(e) }
    if (i && e.chat.needsReason === 'permission') { this.apply(e, { status: 'working' }); this.typing(e) } // Esc at the prompt: it's gone, background work isn't
    e.timer = setTimeout(() => void this.settle(e), RECHECK_MS)
  }

  /** Retitle a chat that started unnamed (Claude Code's session title); named chats never change. */
  autoRetitle(id: string, title: string) {
    const e = this.entries.get(id)
    if (!e?.autoTitle || e.chat.title === title) return
    e.chat.title = title
    this.h.onChange()
  }

  lastOutput(id: string) { return this.entries.get(id)?.lastOutput ?? 0 } // ms of its last output, for terminal_read (api.md §9)
  scrollback(id: string) { const e = this.entries.get(id); return e ? { data: e.buf, end: e.end } : { data: '', end: 0 } }
  write(id: string, data: string) { const e = this.entries.get(id); if (e && !e.exited) e.proc.write(data) }
  resize(id: string, cols: number, rows: number) {
    const e = this.entries.get(id)
    if (e && !e.exited && Number.isInteger(cols) && Number.isInteger(rows) && cols >= 1 && cols <= 1000 && rows >= 1 && rows <= 1000) e.proc.resize(cols, rows)
  }

  end(id: string) {
    const e = this.entries.get(id)
    if (!e) return
    this.kill(e)
    this.remove(id)
  }
  dismiss(id: string) { if (this.entries.get(id)?.chat.status === 'exited') this.remove(id) }
  killAll() { for (const e of this.entries.values()) this.kill(e) } // shortcut: no SIGKILL escalation on quit, the app exits right after

  private remove(id: string) {
    const e = this.entries.get(id)
    if (e) this.cancel(e)
    this.entries.delete(id)
    this.h.onRemoved(id)
    this.h.onChange()
  }
  private kill(e: Entry) {
    if (e.exited) return
    try { e.proc.kill('SIGHUP') } catch { /* already gone */ }
    setTimeout(() => { if (!e.exited) try { process.kill(e.proc.pid, 'SIGKILL') } catch { /* gone */ } }, 2000).unref()
  }
}
