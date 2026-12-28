// Undo End chat (specs/top-ten.md 5): the records of chats the user just ended, in memory only.
import type { Chat, Result } from '../shared/types'
import type { OpenRecord } from './resume'

export class EndedChats {
  private held = new Map<string, { record: OpenRecord; gone: Promise<void> }>() // by the ended chat's id
  /** waitMs: how long undo waits for the old process; just above the SIGKILL delay. */
  constructor(private waitMs: number, private keepMs = 60_000) {}

  /** `gone` resolves once the chat's process has exited. */
  add(record: OpenRecord, gone: Promise<void>) {
    this.held.set(record.id, { record, gone })
    setTimeout(() => this.held.delete(record.id), this.keepMs).unref()
  }

  /** Could a chat in this copy still be brought back? */
  usesCopy(copy: string): boolean { return [...this.held.values()].some((h) => h.record.copy === copy) }

  /** Runs `start` once the old process is gone: two processes on one session lose messages. One use; a failed start can be tried again. */
  async undo(id: string, start: (r: OpenRecord) => Promise<Result<Chat>>): Promise<Result<Chat>> {
    const h = this.held.get(id)
    if (!h) return { ok: false, error: { code: 'INVALID_ARGUMENT', message: "That chat can't be brought back any more" } }
    let timer: NodeJS.Timeout
    const late = new Promise<boolean>((r) => { timer = setTimeout(() => r(false), this.waitMs) })
    const gone = await Promise.race([h.gone.then(() => true), late])
    clearTimeout(timer!)
    if (!gone) return { ok: false, error: { code: 'SPAWN_FAILED', message: 'The old chat is still closing. Try again in a moment.' } }
    const r = await start(h.record)
    if (r.ok) this.held.delete(id)
    return r
  }
}
