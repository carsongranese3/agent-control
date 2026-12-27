import { useLayoutEffect, useRef } from 'react'
import type { Chat, PermissionAsk } from '../shared/types'
import { statusLabel } from '../shared/status'

const GUARD_MS = 500
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) // as in src/main/asks.ts

/** A board card's oldest permission request, with Allow / Deny (spec next-four.md D). */
export function Asks({ chat }: { chat: Chat }) {
  const ask = chat.asks?.[0]
  // keyed by ask: a new one gets new buttons, so neither focus nor a half-made click carries over to it
  return ask ? <Ask key={ask.id} chatId={chat.id} title={chat.title} ask={ask} more={chat.asks!.length - 1} /> : null
}

function Ask({ chatId, title, ask, more }: { chatId: string; title: string; ask: PermissionAsk; more: number }) {
  const row = useRef<HTMLDivElement>(null)
  const armed = useRef({ at: '', since: 0 })
  const place = () => { const r = row.current!.getBoundingClientRect(); return `${r.x},${r.y}` }
  // clicks count only once the buttons have sat still for GUARD_MS: after they appear, and after the card moves under the pointer
  useLayoutEffect(() => {
    const at = place()
    if (at !== armed.current.at) armed.current = { at, since: performance.now() }
  })
  const label = statusLabel({ status: 'needs_you', needsReason: 'permission', needsTool: ask.tool })
  const answer = (allow: boolean) => (e: React.MouseEvent) => {
    const at = place() // something above it may have moved the card without rendering it again
    if (at !== armed.current.at) armed.current = { at, since: performance.now() }
    if (e.detail > 1 || performance.now() - armed.current.since < GUARD_MS) return
    void window.agentControl.answerPermission(chatId, ask.id, allow)
    if (e.detail === 0) document.getElementById('board-h1')?.focus({ preventScroll: true }) // by keyboard: the pressed button is about to go
  }
  return (
    <div className="perm" role="group" aria-label={`Permission request: ${ask.tool}, ${title}`}>
      <div className="what">
      <span className="row">
        <span className="status">{label}{label === 'Needs permission' && <> <span className="mono">{ask.tool}</span></>}</span>
        {more > 0 && <span className="muted">+{more} more</span>}
      </span>
      <pre>{ask.detail}</pre>
      {ask.clipped && <span className="muted">Too long to show in full. Open the chat to allow it.</span>}
      {EDITS.has(ask.tool) && <span className="muted">Only the path is shown. Open the chat to see the change.</span>}
      </div>
      <div className="actions" ref={row}>
        {/* Deny last: it takes the place Open had, so a click meant for Open never allows */}
        {!ask.clipped && <button className="btn ghost" onClick={answer(true)}>Allow</button>}
        <button className="btn ghost" onClick={answer(false)}>Deny</button>
      </div>
    </div>
  )
}
