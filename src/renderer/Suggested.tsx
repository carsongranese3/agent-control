import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Suggestion } from '../shared/types'
import { useStill } from './still'

const api = window.agentControl

/** Chats another chat suggested (specs/top-ten.md 8): all of them on the board, one project's in its Sessions pane. Nothing starts until a click. */
export function Suggested({ project, onOpen }: { project?: { root: string; repo: string }; onOpen(chatId: string): void }) {
  const [all, setAll] = useState<Suggestion[]>([])
  useEffect(() => {
    let changed = false
    const off = api.onSuggestionsChanged((l) => { changed = true; setAll(l) })
    api.listSuggestions().then((l) => { if (!changed) setAll(l) })
    return off
  }, [])
  const list = project ? all.filter((s) => s.root === project.root && s.repo === project.repo) : all
  if (!list.length) return null
  return (
    <section className="lane" aria-labelledby="suggest-h2">
      <h2 id="suggest-h2">Suggested<span className="mono count">{list.length}</span></h2>
      <ul className="suggested">{list.map((s) => <Card key={s.id} s={s} repo={!project} onOpen={onOpen} />)}</ul>
    </section>
  )
}

function Card({ s, repo, onOpen }: { s: Suggestion; repo: boolean; onOpen(chatId: string): void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cut, setCut] = useState(false)
  const pre = useRef<HTMLPreElement>(null)
  const { ref, still } = useStill<HTMLDivElement>()
  useLayoutEffect(() => { setCut(pre.current!.scrollHeight > pre.current!.clientHeight) })

  async function start(e: React.MouseEvent) {
    if (!still(e)) return
    setBusy(true)
    setError('')
    const r = await api.startSuggestion(s.id)
    setBusy(false)
    if (r.ok) onOpen(r.value.id); else setError(r.error.message)
  }
  function dismiss(e: React.MouseEvent) {
    if (!still(e)) return
    void api.dismissSuggestion(s.id)
    if (e.detail === 0) (document.getElementById('board-h1') ?? document.getElementById('ws-name'))?.focus({ preventScroll: true }) // by keyboard: the pressed button is about to go
  }
  return (
    <li>
      <span className="who" title={`Suggested by ${s.from}`}><span className="title">{s.title}</span>{repo && <span className="mono small muted">{s.repo}</span>}</span>
      <div className="what">
        <span>{s.reason}</span>
        <pre ref={pre} tabIndex={cut ? 0 : undefined} role="group" aria-label={`Prompt: ${s.title}`}>{s.prompt}</pre>
        {cut && <span className="muted small">Scroll to read the whole prompt.</span>}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="actions" ref={ref}>
        <button className="btn ghost" disabled={busy} aria-label={`Dismiss ${s.title}`} onClick={dismiss}>Dismiss</button>
        <button className="btn ghost" disabled={busy} aria-label={`Start chat: ${s.title}`} onClick={start}>Start chat</button>
      </div>
    </li>
  )
}
