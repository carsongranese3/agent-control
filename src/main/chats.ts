import * as pty from 'node-pty'
import type { Chat } from '../shared/types'
import { applyStatus, mapHook, type Hook } from './status'

// shortcut: scrollback capped by characters, not lines (trimmed from the front); switch to a line ring if memory matters
const MAX_SCROLLBACK = 2_000_000

interface Entry { autoTitle?: boolean; chat: Chat; proc: pty.IPty; buf: string; end: number; exited: boolean }
interface Handlers {
  onChange(): void
  onData(chatId: string, data: string, end: number): void
  onNeedsYou(chat: Chat): void  // a transition into the Needs you lane (hook or non-zero exit)
  onRemoved(chatId: string): void
}
export interface StartOpts { chat: Chat; file: string; args: string[]; cwd: string; env: Record<string, string>; autoTitle?: boolean }

export class ChatManager {
  private entries = new Map<string, Entry>()
  constructor(private h: Handlers) {}

  list(): Chat[] { return [...this.entries.values()].map((e) => ({ ...e.chat })) } // insertion order = startedAt order
  get(id: string): Chat | undefined { return this.entries.get(id)?.chat }
  openCount(): number { return this.entries.size }
  pids(): Record<string, number> { return Object.fromEntries([...this.entries].map(([id, e]) => [id, e.proc.pid])) }

  start(o: StartOpts): Chat {
    const proc = pty.spawn(o.file, o.args, { name: 'xterm-256color', cols: 120, rows: 32, cwd: o.cwd, env: o.env })
    const e: Entry = { autoTitle: o.autoTitle, chat: o.chat, proc, buf: '', end: 0, exited: false }
    this.entries.set(o.chat.id, e)
    proc.onData((d) => {
      e.buf += d
      e.end += d.length
      if (e.buf.length > MAX_SCROLLBACK) e.buf = e.buf.slice(e.buf.length - MAX_SCROLLBACK)
      this.h.onData(o.chat.id, d, e.end)
    })
    proc.onExit(({ exitCode }) => {
      e.exited = true
      if (this.entries.get(o.chat.id) !== e) return // ended by the user
      if (exitCode === 0) return this.remove(o.chat.id)
      e.chat.status = 'exited'
      e.chat.exitCode = exitCode
      e.chat.statusSince = Date.now()
      delete e.chat.needsReason
      delete e.chat.message
      this.h.onChange()
      this.h.onNeedsYou({ ...e.chat })
    })
    this.h.onChange()
    return { ...o.chat }
  }

  hook(id: string, hook: Hook): boolean {
    const e = this.entries.get(id)
    if (!e) return false
    const { changed, entered } = applyStatus(e.chat, mapHook(hook), Date.now())
    if (changed) this.h.onChange()
    if (entered) this.h.onNeedsYou({ ...e.chat })
    return true
  }

  /** Retitle a chat that started unnamed (Claude Code's session title); named chats never change. */
  autoRetitle(id: string, title: string) {
    const e = this.entries.get(id)
    if (!e?.autoTitle || e.chat.title === title) return
    e.chat.title = title
    this.h.onChange()
  }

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
