import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { AskQuestion, Chat, PermissionAsk } from '../shared/types'
import { statusLabel } from '../shared/status'

const GUARD_MS = 500
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) // as in src/main/asks.ts

/** A board card's oldest permission request, with Allow / Deny (spec next-four.md D). */
export function Asks({ chat }: { chat: Chat }) {
  const ask = chat.asks?.[0]
  // keyed by ask: a new one gets new buttons, so neither focus nor a half-made click carries over to it
  const p = ask && { chatId: chat.id, title: chat.title, ask, more: chat.asks!.length - 1 }
  return p ? p.ask.questions ? <Questions key={p.ask.id} {...p} questions={p.ask.questions} /> : <Ask key={p.ask.id} {...p} /> : null
}
interface AskProps { chatId: string; title: string; ask: PermissionAsk; more: number }

/** Clicks count only once the element has sat still for GUARD_MS: after it appears, and after the card moves under the pointer. */
function useStill<E extends HTMLElement>() {
  const ref = useRef<E>(null)
  const armed = useRef({ at: '', since: 0 })
  const check = () => {
    const r = ref.current!.getBoundingClientRect()
    const at = `${r.x},${r.y},${r.width},${r.height}`
    if (at !== armed.current.at) armed.current = { at, since: performance.now() }
  }
  useLayoutEffect(check)
  // checked again at the click: something above it may have moved the card without rendering it again
  const counts = (e: React.MouseEvent) => { check(); return e.detail <= 1 && performance.now() - armed.current.since >= GUARD_MS }
  return [ref, counts] as const
}
/** After an answer by keyboard: the pressed button is about to go. */
const refocus = (e: React.MouseEvent) => { if (e.detail === 0) document.getElementById('board-h1')?.focus({ preventScroll: true }) }

function Ask({ chatId, title, ask, more }: AskProps) {
  const [row, counts] = useStill<HTMLDivElement>()
  const label = statusLabel({ status: 'needs_you', needsReason: 'permission', needsTool: ask.tool })
  const answer = (allow: boolean) => (e: React.MouseEvent) => {
    if (!counts(e)) return
    void window.agentControl.answerPermission(chatId, ask.id, allow)
    refocus(e)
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
      {ask.edit ? (
        <>
          {ask.edit.lines.length > 0 && (
            <div className="code diff" role="group" aria-label="The change">
              {ask.edit.lines.map((l, i) => <div key={i} className={l.kind === '+' ? 'dl add' : 'dl del'}><span className="ds">{l.kind}</span><span className="dt">{l.text}</span></div>)}
            </div>
          )}
          {ask.edit.more > 0 && <span className="muted">{ask.edit.more} more {ask.edit.more === 1 ? 'line' : 'lines'} · open the chat to see it all</span>}
        </>
      ) : EDITS.has(ask.tool) && <span className="muted">Only the path is shown. Open the chat to see the change.</span>}
      </div>
      <div className="actions" ref={row}>
        {/* Deny last: it takes the place Open had, so a click meant for Open never allows */}
        {!ask.clipped && <button className="btn ghost" onClick={answer(true)}>Allow</button>}
        <button className="btn ghost" onClick={answer(false)}>Deny</button>
      </div>
    </div>
  )
}

/** Claude's own questions (spec top-ten.md 3). One single-choice question answers on its click; otherwise Send, once each has a pick. */
function Questions({ chatId, title, ask, more, questions }: AskProps & { questions: AskQuestion[] }) {
  const [box, counts] = useStill<HTMLDivElement>()
  const [picks, setPicks] = useState<number[][]>(() => questions.map(() => []))
  const id = useId()
  const direct = questions.length === 1 && !questions[0].multiSelect
  const send = (e: React.MouseEvent, p: number[][]) => { void window.agentControl.answerQuestion(chatId, ask.id, p); refocus(e) }
  const pick = (q: number, o: number) => (e: React.MouseEvent) => {
    if (!counts(e)) return
    if (direct) return send(e, [[o]])
    setPicks(picks.map((p, i) => (i !== q ? p : !questions[q].multiSelect ? [o] : p.includes(o) ? p.filter((x) => x !== o) : [...p, o])))
  }
  return (
    <div className="perm" role="group" aria-label={`Question: ${title}`}>
      <div className="what" ref={box}>
        <span className="row">
          <span className="status">{statusLabel({ status: 'needs_you', needsReason: 'permission', needsTool: ask.tool })}</span>
          {more > 0 && <span className="muted">+{more} more</span>}
        </span>
        {questions.map((q, i) => (
          <div className="q" key={i} role="group" aria-labelledby={`${id}q${i}`}>
            {q.header && <span className="muted small">{q.header}</span>}
            <span className="qtext" id={`${id}q${i}`}>{q.question}</span>
            <div className="qopts">
              {q.options.map((o, n) => (
                <button key={n} className={`btn ghost qopt ${direct ? '' : q.multiSelect ? 'many' : 'one'}`} aria-pressed={direct ? undefined : picks[i].includes(n)}
                  aria-labelledby={`${id}l${i}-${n}`} aria-describedby={o.description ? `${id}d${i}-${n}` : undefined} onClick={pick(i, n)}>
                  <span id={`${id}l${i}-${n}`}>{o.label}</span>
                  {o.description && <span className="muted small" id={`${id}d${i}-${n}`}>{o.description}</span>}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="actions">
        {!direct && <button className="btn ghost" disabled={picks.some((p) => !p.length)} onClick={(e) => { if (counts(e)) send(e, picks) }}>Send</button>}
      </div>
    </div>
  )
}
