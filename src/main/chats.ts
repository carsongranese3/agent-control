import * as pty from 'node-pty'
import type { Chat, ChatCommand, ChatFile, ChatSubagent } from '../shared/types'
import { applyPrompts, applyStatus, applySubagent, applyTool, INTERRUPT_QUIET_MS, mapHook, markUnseen, turnOver, runningOf, RECHECK_MS, settleStep, stopSubagents, subagentsOf, type Hook, type SubState, type Task } from './status'
import { backgroundShells, heavyOf, treeMem, type MemRow } from './procs'
import { answersPrompt, validPicks, type Held } from './asks'
import { applyFails, canGoQuiet, quietSince, repeating, STUCK_MS, type Fails } from './stuck'
import { applyDoing, applyFile } from './toolUse'

// shortcut: scrollback capped by characters, not lines (trimmed from the front); switch to a line ring if memory matters
const MAX_SCROLLBACK = 2_000_000
export const KILL_MS = 2000 // End chat: SIGHUP, then SIGKILL after this
const MAX_HELD = 20 // permission asks on one card; past it the terminal asks
const HEAVY_AGAIN_MS = 10 * 60_000 // a chat that turns heavy again this soon after it last was heavy doesn't notify again (hovering at the threshold)

interface Entry { autoTitle?: boolean; chat: Chat; proc: pty.IPty; buf: string; end: number; lastOutput: number; exited: boolean
  dir: string; files: ChatFile[] // the folder it runs in (a real path), and the files its edits changed there (toolUse.ts)
  cmds: ChatCommand[]; subs: SubState; prompts: string[]; held: Held[]; baseline?: Set<number>; timer?: NodeJS.Timeout; seq: number; lastHook: number; waitStart?: number; tasks?: Task[]
  turnOver?: boolean // the main turn ended (Stop); only background work may still send hooks
  asked?: boolean // ...and its last message ended in a question
  fails: Fails; quiet?: NodeJS.Timeout; quietFrom?: number; told?: 'quiet' | 'repeating' // stuck.ts; told = the episode already notified about
  interrupted?: { at: number; byUser: boolean } // the turn ended by an Interrupt, not a Stop
  heavyLast?: number } // the last sample that found it heavy

/** Background shell pids under a chat's claude pid, minus the baseline. Injectable for tests. */
export type Probe = (pid: number, baseline: ReadonlySet<number>) => Promise<number[]>
interface Handlers {
  onChange(): void
  onCommandsChanged?(chatId: string): void
  onSubagentsChanged?(chatId: string): void
  onFilesChanged?(chatId: string): void
  onData(chatId: string, data: string, end: number): void
  isViewed?(chatId: string): boolean  // the user is looking at this chat right now (Chat.unseen)
  onNeedsYou(chat: Chat): void  // a transition into the Needs you lane (hook or non-zero exit)
  onStuck?(chat: Chat): void    // Chat.stuck appeared: once per episode
  onHeavy?(chat: Chat): void    // Chat.heavy appeared, and it wasn't heavy in the last HEAVY_AGAIN_MS
  onRemoved(chatId: string, chat: Chat | undefined, gone: Promise<void>): void  // gone: its process has exited
}
export interface StartOpts { chat: Chat; file: string; args: string[]; cwd: string; env: Record<string, string>; autoTitle?: boolean }

export class ChatManager {
  private entries = new Map<string, Entry>()
  private running = new Set<Entry>() // until the process has exited, so also a chat just ended
  constructor(private h: Handlers, private probe: Probe = backgroundShells, private stuckMs: () => number = () => STUCK_MS) {} // read each time: Settings can change it; 0 = never quiet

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
  files(id: string): ChatFile[] { return (this.entries.get(id)?.files ?? []).map((f) => ({ ...f })) }
  get(id: string): Chat | undefined { return this.entries.get(id)?.chat }
  openCount(): number { return this.entries.size }
  pids(): Record<string, number> { return Object.fromEntries([...this.entries].map(([id, e]) => [id, e.proc.pid])) }

  start(o: StartOpts): Chat {
    const proc = pty.spawn(o.file, o.args, { name: 'xterm-256color', cols: 120, rows: 32, cwd: o.cwd, env: o.env })
    const e: Entry = { autoTitle: o.autoTitle, chat: o.chat, proc, buf: '', end: 0, lastOutput: 0, exited: false, dir: o.cwd, files: [], cmds: [], subs: { list: [], pending: [] }, prompts: [], held: [], fails: new Map(), seq: 0, lastHook: 0 }
    if (o.chat.status !== 'unknown') o.chat.noTyping = true // until its first hook: before that it may be asking whether to trust the folder
    this.entries.set(o.chat.id, e)
    this.running.add(e)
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
      this.running.delete(e)
      this.dropAsks(e)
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
      delete e.chat.needsTool
      delete e.chat.noTyping
      delete e.chat.mem
      delete e.chat.heavy
      delete e.chat.compacting
      delete e.chat.unseen
      this.watch(e)
      this.h.onChange()
      this.h.onNeedsYou({ ...e.chat })
    })
    this.h.onChange()
    return { ...o.chat }
  }

  hook(id: string, hook: Hook): boolean {
    const e = this.entries.get(id)
    if (!e) return false
    applyFails(e.fails, hook)
    this.take(id, e, hook)
    this.watch(e) // any hook ends a silence
    return true
  }

  private take(id: string, e: Entry, hook: Hook): boolean {
    const ev = hook.event
    applyPrompts(e.prompts, hook)
    // that call ran (identical asks: which one can't be told, so all of them go), or the turn is over
    if (ev === 'PostToolUse' || ev === 'PostToolUseFailure') this.dropAsks(e, (h) => h.call === hook.call)
    else if (ev === 'UserPromptSubmit' || ev === 'Stop' || ev === 'StopFailure' || ev === 'Interrupt') this.dropAsks(e)
    this.syncAsks(e)
    // Compacting (round five C2): the chat's own compaction, until any hook that says it is over. A subagent's carries an agent_id.
    if (ev === 'PreCompact') { if (!hook.agentId) this.compacting(e, true) }
    else if (ev === 'PostCompact' || ev === 'SessionStart' || ev === 'Stop' || ev === 'StopFailure' || ev === 'Interrupt' || ev === 'UserPromptSubmit') { if (!hook.agentId) this.compacting(e, false) }
    if (ev === 'SessionStart') { this.typing(e); return true } // only says claude is up (also after /clear and a compact)
    if (hook.notificationType === 'idle_prompt' && e.waitStart !== undefined) return true // sent 60s after every Stop, background commands or not
    e.lastHook = Date.now()
    if (applySubagent(e.subs, hook, Date.now())) this.subsChanged(e)
    if (applyDoing(e.subs.list, hook, e.dir, Date.now())) this.h.onSubagentsChanged?.(id)
    if (applyFile(e.files, hook, e.dir, Date.now())) this.h.onFilesChanged?.(id)
    this.tools(e, hook)
    // an interrupt kills the turn's own subagents, not the background ones
    if (ev === 'Interrupt') this.stopSubs(e, (a) => !a.background)
    // a background one Claude no longer lists was killed (TaskStop). Only those: a subagent's own foreground one may not be listed
    if (hook.agents) this.stopSubs(e, (a) => a.background && !hook.agents!.includes(a.id))
    if (ev === 'Stop' || ev === 'StopFailure' || ev === 'Interrupt') {
      this.cancel(e)
      e.turnOver = true
      e.tasks = hook.tasks
      e.asked = hook.asked
      this.handingOff(id, false) // the turn ended without the tool
      if (hook.lastMessage) { e.chat.lastMessage = hook.lastMessage; this.h.onChange() }
      if (ev === 'Interrupt') e.interrupted = { at: e.lastHook, byUser: hook.source === 'user' }
      this.typing(e)
      void this.settle(e)
      return true
    }
    // a background subagent ended with its permission request denied (no Post event says so): nothing is asked any more
    const denied = ev === 'SubagentStop' && e.turnOver && e.chat.needsReason === 'permission' && !e.prompts.length
    const next = denied ? { status: 'working' as const } : mapHook(hook)
    if (next?.status === 'working' && !hook.agentId) e.turnOver = false // not on a notification: it names no agent
    // a background subagent at work after the turn: not a resumed turn, so the wait goes on (or starts again, after its permission request)
    const background = e.turnOver && next?.status === 'working'
    if (background && (e.chat.needsReason === 'finished' || e.chat.needsReason === 'asked') && !e.subs.list.some((a) => a.state === 'running')) return true // a hook that came late
    if (next && !background) this.cancel(e) // a resumed turn cancels a pending finish; a hook that says nothing (SubagentStop, other notifications) must not
    if (ev === 'UserPromptSubmit' && e.chat.lastMessage) { delete e.chat.lastMessage; this.h.onChange() }
    if (ev === 'UserPromptSubmit' && !e.baseline) { // shells already there (MCP servers) never count as background work
      const b = (e.baseline = new Set())
      void this.probe(e.proc.pid, b).then((p) => p.forEach((x) => b.add(x)))
    }
    const open = next?.status === 'working' ? e.chat.asks?.[0] : undefined // another call going on doesn't answer this one
    this.apply(e, open ? { status: 'needs_you', reason: 'permission', tool: open.tool, message: open.questions ? open.detail : `Claude needs your permission to use ${open.tool}` } : next)
    this.typing(e)
    if (background && !open && e.waitStart === undefined) { e.waitStart = Date.now(); void this.settle(e) }
    return true
  }

  // ---- Permission asks held for the board (asks.ts)
  addAsk(id: string, held: Held): boolean {
    const e = this.entries.get(id)
    if (!e || e.exited || e.held.length >= MAX_HELD) return false
    e.held.push(held)
    this.syncAsks(e)
    return true
  }

  removeAsk(id: string, askId: string) {
    const e = this.entries.get(id)
    if (!e) return
    e.held = e.held.filter((h) => h.ask.id !== askId)
    this.syncAsks(e)
  }

  /** Answers the one ask shown, once: Allow, Deny, or a question's picks (untrusted). False if it is no longer open, or that answer doesn't fit it. */
  answer(id: string, askId: string, answer: boolean | unknown[]): boolean {
    const e = this.entries.get(id)
    const ask = e?.chat.asks?.find((a) => a.id === askId)
    const h = ask && e!.held.find((x) => x.ask === ask)
    if (!e || !h) return false
    const qs = h.ask.questions, allow = answer !== false
    if (typeof answer !== 'boolean' ? !qs || !validPicks(qs, answer) : allow && (qs || h.ask.clipped)) return false
    e.held.splice(e.held.indexOf(h), 1)
    const sent = h.send(answer as boolean | number[][])
    // the call runs now. Its prompt stays listed, so typing stays blocked, until its Post event
    if (sent && allow && e.prompts.length === 1 && e.chat.needsReason === 'permission') this.apply(e, { status: 'working' })
    // no Post event follows a Deny, so its prompt closes here; with a twin ask still held it can't be told apart, and stays
    if (sent && !allow) {
      const i = e.prompts.indexOf(h.call)
      if (i >= 0 && !e.held.some((x) => x.call === h.call)) e.prompts.splice(i, 1)
      if (!e.prompts.length && e.chat.needsReason === 'permission') this.apply(e, { status: 'working' })
      this.typing(e)
    }
    this.syncAsks(e)
    return sent
  }

  private dropAsks(e: Entry, which: (h: Held) => boolean = () => true) {
    const gone = e.held.filter(which)
    if (!gone.length) return
    e.held = e.held.filter((h) => !gone.includes(h))
    gone.forEach((h) => h.close())
    this.syncAsks(e)
  }

  /** Chat.asks: the held asks whose prompt the status hook has reported too (the two hooks arrive in either order). */
  private syncAsks(e: Entry) {
    const left = [...e.prompts]
    const asks = e.held.filter((h) => { const i = left.indexOf(h.call); if (i >= 0) left.splice(i, 1); return i >= 0 }).map((h) => h.ask)
    const old = e.chat.asks ?? []
    if (asks.length === old.length && asks.every((a, i) => a === old[i])) return
    if (asks.length) e.chat.asks = asks; else delete e.chat.asks
    if (!e.exited) this.h.onChange()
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

  /** Claude Code may send no SubagentStop for a subagent that was killed: left running it would hold Finished back. */
  private stopSubs(e: Entry, which: (a: ChatSubagent) => boolean) {
    const was = e.subs.list.filter((a) => a.state === 'running')
    if (!stopSubagents(e.subs, Date.now(), which)) return
    for (const a of was) if (a.state !== 'running') { const h = { event: 'SubagentStop', agentId: a.id }; this.tools(e, h); applyPrompts(e.prompts, h); applyFails(e.fails, h) } // drops its running commands and prompts
    this.subsChanged(e)
  }

  private apply(e: Entry, next: ReturnType<typeof mapHook>, quiet = false) {
    const was = turnOver(e.chat)
    const { changed, entered } = applyStatus(e.chat, next, Date.now())
    if (changed) markUnseen(e.chat, was, !!this.h.isViewed?.(e.chat.id))
    if (changed) { this.watch(e); this.h.onChange() }
    if (entered && !quiet) this.h.onNeedsYou({ ...e.chat })
  }

  private cancel(e: Entry) {
    e.seq++
    clearTimeout(e.timer)
    e.timer = undefined
    e.waitStart = undefined
    e.interrupted = undefined
    this.waitingOn(e, undefined)
  }

  private waitingOn(e: Entry, w: Chat['waitingOn']) {
    const o = e.chat.waitingOn
    if (o?.count === w?.count && o?.text === w?.text) return
    if (w) e.chat.waitingOn = w; else delete e.chat.waitingOn
    this.watch(e)
    if (!e.exited) this.h.onChange()
  }

  /** The quiet time changed (Settings): running clocks keep the moment they started. */
  rewatch() {
    const ms = this.stuckMs()
    for (const e of this.entries.values()) {
      if (!e.exited && e.quietFrom !== undefined) this.watch(e, ms && Date.now() - e.quietFrom >= ms ? e.quietFrom : undefined, e.quietFrom)
    }
  }

  /** Chat.stuck (stuck.ts), after a hook, a status change or its own timer; `since` = that timer found the chat silent since then.
   *  `from` = the clock started then, not now. */
  private watch(e: Entry, since?: number, from = Date.now()) {
    clearTimeout(e.quiet)
    const again = repeating(e.fails), working = !e.exited && e.chat.status === 'working'
    if (!again && !since) e.told = undefined
    if (!since) {
      e.quietFrom = working && canGoQuiet(e.chat, !!e.turnOver) ? from : undefined
      const ms = this.stuckMs()
      if (e.quietFrom !== undefined && ms) {
        const due = Math.max(Date.now(), from + ms)
        e.quiet = setTimeout(() => this.watch(e, quietSince(from, Date.now(), due - from)), due - Date.now())
      }
    }
    const kind = !working ? undefined : again ? 'repeating' as const : since ? 'quiet' as const : undefined
    if (kind === e.chat.stuck?.kind) return
    if (kind) e.chat.stuck = { kind, since: since ?? Date.now() }; else delete e.chat.stuck
    if (!e.exited) this.h.onChange()
    if (kind && e.told !== kind) { e.told = kind; this.h.onStuck?.({ ...e.chat }) }
  }

  /** After a Stop: Claude's own list says what is still in flight; the process check drops listed shells that are gone (killed: no new Stop) or are dev servers.
   *  No time limit: a build may take hours. shortcut: other listed work (a workflow) has no process to check, so one killed by hand holds Working until the next prompt.
   *  Finished once nothing is in flight (and, if we had to wait, nothing has happened for the settle delay). */
  private async settle(e: Entry) {
    clearTimeout(e.timer)
    const seq = ++e.seq // one check at a time: a newer one ends any still waiting for its process list
    const listed = e.tasks?.filter((t) => t.type === 'shell').length ?? Infinity // no list (older claude, an interrupt): whatever shells there are
    const shells = listed ? Math.min(listed, (await this.probe(e.proc.pid, e.baseline ?? new Set())).length) : 0
    const count = shells + (e.tasks?.filter((t) => t.type !== 'shell').length ?? 0)
    const busy = count > 0 || e.subs.list.some((a) => a.state === 'running')
    if (seq !== e.seq || e.exited || this.entries.get(e.chat.id) !== e) return
    const now = Date.now()
    if (busy) { e.waitStart ??= now; e.lastHook = now } // the settle delay runs from the end of the work: Claude needs a moment to wake up
    const step = settleStep({ busy, waiting: e.waitStart !== undefined, quietMs: now - e.lastHook })
    this.waitingOn(e, count > 0 && e.tasks ? { count, ...(e.tasks.length === 1 && e.tasks[0].text && { text: e.tasks[0].text }), since: e.waitStart ?? now } : undefined)
    const i = e.interrupted
    if (step === 'finish') { this.cancel(e); this.apply(e, { status: 'needs_you', reason: e.asked ? 'asked' : 'finished' }, i?.byUser && now - i.at < INTERRUPT_QUIET_MS); return this.typing(e) }
    if (i && e.chat.needsReason === 'permission') { this.apply(e, { status: 'working' }); this.typing(e) } // Esc at the prompt: it's gone, background work isn't
    e.timer = setTimeout(() => void this.settle(e), RECHECK_MS)
  }

  /** Chat.mem and Chat.heavy from one process sample (procs.ts). A chat the sample missed keeps its last figure. */
  memory(rows: MemRow[], pressure: boolean, now = Date.now()) {
    const live = [...this.entries.values()].filter((e) => !e.exited)
    const mem = treeMem(rows, live.map((e) => e.proc.pid)), heavy = heavyOf(mem, pressure)
    let changed = false
    live.forEach((e, i) => {
      if (!mem[i]) return
      if (mem[i] !== e.chat.mem) { e.chat.mem = mem[i]; changed = true }
      const last = e.heavyLast ?? -Infinity
      if (heavy[i]) e.heavyLast = now
      if (heavy[i] === !!e.chat.heavy) return
      changed = true
      if (!heavy[i]) return void delete e.chat.heavy
      e.chat.heavy = true
      if (now - last >= HEAVY_AGAIN_MS) this.h.onHeavy?.({ ...e.chat })
    })
    if (changed) this.h.onChange()
  }

  /** Retitle a chat that started unnamed (Claude Code's session title); named chats never change. */
  autoRetitle(id: string, title: string) {
    const e = this.entries.get(id)
    if (!e?.autoTitle || e.chat.title === title) return
    e.chat.title = title
    this.h.onChange()
  }

  /** Chat.context and Chat.model (from the transcript at Stop): undefined clears. */
  meter<K extends 'context' | 'model'>(id: string, key: K, v?: Chat[K]) {
    const c = this.entries.get(id)?.chat
    if (!c || c[key] === v) return
    if (v === undefined) delete c[key]; else c[key] = v
    this.h.onChange()
  }

  private compacting(e: Entry, on: boolean) {
    if (on === !!e.chat.compacting) return
    if (on) e.chat.compacting = true; else delete e.chat.compacting
    this.h.onChange()
  }

  /** The user opened this chat, or came back to the window it is on: Chat.unseen goes (round five F3). */
  seen(id: string) {
    const c = this.entries.get(id)?.chat
    if (!c?.unseen) return
    delete c.unseen
    this.h.onChange()
  }

  /** Chat.handingOff: the user pressed Hand off and Claude hasn't written its summary yet. */
  handingOff(id: string, on: boolean) {
    const c = this.entries.get(id)?.chat
    if (!c || on === !!c.handingOff) return
    if (on) c.handingOff = true; else delete c.handingOff
    this.h.onChange()
  }

  lastOutput(id: string) { return this.entries.get(id)?.lastOutput ?? 0 } // ms of its last output, for terminal_read (api.md §9)
  scrollback(id: string) { const e = this.entries.get(id); return e ? { data: e.buf, end: e.end } : { data: '', end: 0 } }
  write(id: string, data: string) {
    const e = this.entries.get(id)
    if (!e || e.exited) return
    // a key that may answer the terminal's prompt: Claude Code sends nothing until the tool ends, so the card must not keep offering it
    if (answersPrompt(data)) this.dropAsks(e)
    e.proc.write(data)
  }
  resize(id: string, cols: number, rows: number) {
    const e = this.entries.get(id)
    if (e && !e.exited && Number.isInteger(cols) && Number.isInteger(rows) && cols >= 1 && cols <= 1000 && rows >= 1 && rows <= 1000) e.proc.resize(cols, rows)
  }

  /** Resolves once the process has really exited. */
  end(id: string): Promise<void> {
    const e = this.entries.get(id)
    if (!e) return Promise.resolve()
    const gone = this.gone(e)
    this.kill(e)
    this.remove(id)
    return gone
  }
  dismiss(id: string) { if (this.entries.get(id)?.chat.status === 'exited') this.remove(id) }
  anyRunning() { return this.running.size > 0 }
  /** For quitting. Resolves once every process has exited: node-pty aborts the whole app if one exits while Node is shutting down. */
  async killAll(): Promise<void> {
    for (const e of this.entries.values()) { this.dropAsks(e); this.kill(e) }
    await Promise.all([...this.running].map((e) => this.gone(e)))
  }

  private gone(e: Entry): Promise<void> { return e.exited ? Promise.resolve() : new Promise((r) => { e.proc.onExit(() => r()) }) }
  private remove(id: string) {
    const e = this.entries.get(id)
    if (e) { this.cancel(e); this.dropAsks(e); clearTimeout(e.quiet) }
    this.entries.delete(id)
    this.h.onRemoved(id, e?.chat, e ? this.gone(e) : Promise.resolve())
    this.h.onChange()
  }
  private kill(e: Entry) {
    if (e.exited) return
    try { e.proc.kill('SIGHUP') } catch { /* already gone */ }
    setTimeout(() => { if (!e.exited) try { process.kill(e.proc.pid, 'SIGKILL') } catch { /* gone */ } }, KILL_MS).unref()
  }
}
