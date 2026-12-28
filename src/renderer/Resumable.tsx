import { useEffect, useState } from 'react'
import type { ResumableChat } from '../shared/types'

const api = window.agentControl

/** Chats board: the chats that were open when the app last closed (specs/next-four.md C). Nothing starts until a click. */
export function Resumable({ onOpen }: { onOpen(chatId: string): void }) {
  const [list, setList] = useState<ResumableChat[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const load = () => { api.listResumable().then(setList) }
    const off = api.onResumableChanged(load) // subscribe first, so no change is missed
    load()
    return off
  }, [])

  async function resume(ids: string[], open: boolean) {
    setBusy(true)
    for (const id of ids) {
      const r = await api.resumeChat(id)
      setErrors((e) => ({ ...e, [id]: r.ok ? '' : r.error.message }))
      if (r.ok && open) onOpen(r.value.id)
    }
    setBusy(false)
  }

  // The second click of a double-click never counts: End chat can bring the board, and these buttons, under the pointer.
  // By keyboard the pressed button goes away, so focus moves to the heading.
  const once = (f: () => void) => (e: React.MouseEvent) => {
    if (e.detail > 1) return
    f()
    if (e.detail === 0) document.getElementById('board-h1')?.focus({ preventScroll: true })
  }

  if (!list.length) return null
  return (
    <section className="lane" aria-labelledby="resume-h2">
      <div className="resume-head">
        <h2 id="resume-h2">Pick back up<span className="mono count">{list.length}</span></h2>
        {list.length > 1 && (
          <>
            <button className="btn ghost" disabled={busy} onClick={once(() => { void resume(list.map((c) => c.id), false) })}>Resume all</button>
            <button className="btn ghost" disabled={busy} title="Paused chats stay" onClick={once(() => list.filter((c) => !c.paused).forEach((c) => api.dismissResumable(c.id)))}>Dismiss all</button>
          </>
        )}
      </div>
      <ul className="resumable">
        {list.map((c) => (
          <li key={c.id}>
            <span className="who"><span className="title" title={c.title}>{c.title}</span><span className="mono small muted">{c.repo}{c.paused && <> · <span className="paused">Paused</span></>}</span></span>
            <button className="btn ghost" disabled={busy} aria-label={`Dismiss ${c.title}`} onClick={once(() => { void api.dismissResumable(c.id) })}>Dismiss</button>
            <button className="btn ghost" disabled={busy} aria-label={`Resume ${c.title}`} onClick={once(() => { void resume([c.id], true) })}>Resume</button>
            {errors[c.id] && <p role="alert">{errors[c.id]}</p>}
          </li>
        ))}
      </ul>
    </section>
  )
}
