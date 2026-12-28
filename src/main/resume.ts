// Resume chats after a restart (specs/next-four.md C): <userData>/open-chats.json, one record per open chat that has a conversation.
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Chat, ResumableChat } from '../shared/types'
import { isUuid, type Hook } from './status'

export interface OpenRecord extends ResumableChat { sessionId: string; auto: boolean; copy?: string }   // id = the chat's id; auto = its title follows Claude's; copy = Copy.id it runs in
export interface OpenMeta { root: string; repo: string; title: string; auto: boolean; sessionId: string; copy?: string }
interface Live extends OpenMeta { saved: boolean; resumed: boolean; prompted: boolean }   // saved = it has a conversation, so it has a record
const HAS_CONVERSATION = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop'])
const text = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && s.length <= max && !s.includes('\0')

/** Every field is checked: the session id becomes argv, root and repo a path. */
function valid(r: any): r is OpenRecord {
  return !!r && isUuid(r.id) && isUuid(r.sessionId) && text(r.root, 64) && text(r.repo, 255) && basename(r.repo) === r.repo && r.repo !== '.' && r.repo !== '..' &&
    text(r.title, 100) && typeof r.auto === 'boolean' && (r.copy === undefined || isUuid(r.copy)) && (r.paused === undefined || r.paused === true) && Number.isFinite(r.closedAt)
}

export function loadOpenChats(file: string): OpenRecord[] {
  let raw: string
  try { raw = readFileSync(file, 'utf8') } catch { return [] } // missing = none
  try {
    const j = JSON.parse(raw)
    if (!Array.isArray(j?.chats)) throw new Error('no chats array')
    const seen = new Set<string>()
    return j.chats.filter(valid)
      .filter((r: OpenRecord) => !seen.has(r.id) && !seen.has(r.sessionId) && !!seen.add(r.id).add(r.sessionId))
      .map(({ id, root, repo, title, closedAt, sessionId, auto, copy, paused }: OpenRecord) => ({ id, root, repo, title, closedAt, sessionId, auto, ...(copy && { copy }), ...(paused && { paused }) }))
  } catch (e) {
    console.error('[resume] corrupt open-chats.json, ignoring it:', (e as Error).message)
    return []
  }
}

export class OpenChats {
  private records: Map<string, OpenRecord>
  private live = new Map<string, Live>() // by chat id
  private closed = false
  private written = ''
  private listed: string
  constructor(private file: string, private onChange: () => void = () => {}, private now = Date.now) {
    this.records = new Map(loadOpenChats(file).map((r) => [r.id, r]))
    this.listed = JSON.stringify(this.resumable())
  }

  /** Records waiting for the user: those of no chat open now, paused ones first. */
  resumable(): ResumableChat[] {
    return [...this.records.values()].filter((r) => !this.live.has(r.id))
      .map(({ id, root, repo, title, closedAt, paused }) => ({ id, root, repo, title, closedAt, ...(paused && { paused }) }))
      .sort((a, b) => Number(!!b.paused) - Number(!!a.paused))
  }
  get(id: string): OpenRecord | undefined { return this.live.has(id) ? undefined : this.records.get(id) }

  /** Is any recorded chat, open or not, in this copy? */
  usesCopy(copy: string): boolean { return [...this.records.values()].some((r) => r.copy === copy) }

  /** An open chat's own record; none until it has a conversation. */
  liveRecord(chatId: string): OpenRecord | undefined { return this.live.has(chatId) ? this.records.get(chatId) : undefined }

  /** A chat's claude has started. `from` = the record it resumes: that one moves to this chat in the same write. */
  started(chatId: string, m: OpenMeta, from?: string) {
    if (this.closed) return
    this.live.set(chatId, { ...m, saved: from !== undefined, resumed: from !== undefined, prompted: false })
    if (from !== undefined) this.records.delete(from)
    this.put(chatId)
  }

  /** Follows the main agent's session: /clear starts an empty one, /resume switches to another. */
  hook(chatId: string, h: Hook) {
    const c = this.live.get(chatId)
    if (this.closed || !c || h.agentId || !h.sessionId) return
    c.sessionId = h.sessionId
    if (h.event === 'UserPromptSubmit') c.prompted = true
    if (h.event === 'SessionStart' && h.source === 'clear') c.saved = false
    else if (HAS_CONVERSATION.has(h.event) || (h.event === 'SessionStart' && h.source === 'resume')) c.saved = true
    this.put(chatId)
  }

  titles(chats: Chat[]) {
    if (this.closed) return
    for (const chat of chats) {
      const c = this.live.get(chat.id)
      if (c && c.title !== chat.title) { c.title = chat.title; this.put(chat.id) }
    }
  }

  /** A chat exited with an error. A resume that found no session would only fail again: drop its record. */
  failed(chatId: string, output: string) {
    const c = this.live.get(chatId)
    if (this.closed || !c?.resumed || c.prompted || !output.includes(`No conversation found with session ID: ${c.sessionId}`)) return
    c.saved = false
    this.put(chatId)
  }

  /** Pause (specs/round-four.md 5): the chat is about to be ended on purpose. Its record stays, marked, and is offered at once.
   *  False = it has no conversation to come back to (or the app is quitting): nothing changed. Call before ending the chat. */
  pause(chatId: string): boolean {
    const r = this.closed ? undefined : this.liveRecord(chatId)
    if (!r) return false
    this.live.delete(chatId) // so `ended` leaves the record alone, and late hooks of the dying process can't change it
    r.paused = true
    r.closedAt = this.now()
    this.save()
    return true
  }

  /** End chat, Dismiss, or a self-exit with code 0. */
  ended(chatId: string) {
    if (this.closed || !this.live.delete(chatId)) return
    this.records.delete(chatId)
    this.save()
  }

  dismiss(id: string) {
    if (this.closed || this.live.has(id) || !this.records.delete(id)) return
    this.save()
  }

  /** The app is quitting: the chats it is about to kill keep their records, whatever their processes report from now on. */
  close() {
    if (this.closed) return
    for (const id of this.live.keys()) { const r = this.records.get(id); if (r) r.closedAt = this.now() }
    this.save()
    this.closed = true
  }

  private put(chatId: string) {
    const c = this.live.get(chatId)!
    const old = this.records.get(chatId)
    if (!c.saved) { if (this.records.delete(chatId)) this.save(); return }
    if (old && old.sessionId === c.sessionId && old.title === c.title) return this.save() // nothing new; save() retries a failed write
    for (const [id, r] of this.records) if (r.sessionId === c.sessionId && !this.live.has(id)) this.records.delete(id) // open here now: not offered twice
    const { root, repo, title, auto, sessionId, copy } = c
    this.records.set(chatId, { id: chatId, root, repo, title, auto, sessionId, closedAt: this.now(), ...(copy && { copy }) })
    this.save()
  }

  private save() {
    const json = JSON.stringify({ chats: [...this.records.values()] }, null, 2)
    if (json !== this.written) {
      try {
        const tmp = join(dirname(this.file), `.open-chats.${process.pid}.tmp`)
        writeFileSync(tmp, json, { mode: 0o600 })
        chmodSync(tmp, 0o600)
        renameSync(tmp, this.file)
        this.written = json
      } catch (e) { console.error('[resume] open-chats.json not saved:', (e as Error).message) }
    }
    const listed = JSON.stringify(this.resumable())
    if (listed !== this.listed) { this.listed = listed; this.onChange() }
  }
}
