import { useEffect, useRef, useState } from 'react'
import type { Chat, Copy } from '../shared/types'
import { ask } from './Unsaved'
import { useStill } from './still'

const api = window.agentControl
const n = (count: number, one: string, many = one + 's') => (count ? [`${count} ${count === 1 ? one : many}`] : [])

/** The Own copy tick by New chat (specs/top-ten.md 9). */
export function OwnCopy({ on, onChange, disabled }: { on: boolean; onChange(on: boolean): void; disabled: boolean }) {
  return (
    <label className="owncopy" title="Starts from the last commit, without uncommitted changes, node_modules or .env">
      <input type="checkbox" aria-label="Own copy" checked={on && !disabled} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />Own copy
    </label>
  )
}

/** Changes and Merge; the commit message field shows only once main asks for one. */
function Actions({ id, title, blocked, onChanges, onMerged, children }: { id: string; title: string; blocked?: string; onChanges(): void; onMerged?(): void; children?: React.ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [asked, setAsked] = useState<string | null>(null) // main's request for a message
  const [text, setText] = useState('')
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)
  const { ref, still } = useStill<HTMLFormElement>()
  const button = useRef<HTMLButtonElement>(null)
  const closeField = () => { if (document.activeElement instanceof HTMLInputElement) button.current?.focus(); setAsked(null) } // the field is about to go

  async function merge(e: React.FormEvent) {
    e.preventDefault()
    if (busy || blocked || (asked && !text.trim())) return
    setBusy(true)
    setNote(null)
    const r = await api.mergeCopy(id, asked ? text : undefined).catch(() => ({ ok: false as const, reason: 'failed' as const, message: 'The merge failed to run.' }))
    setBusy(false)
    if (!r.ok && r.reason === 'needs_message') return setAsked(r.message)
    if (r.ok) { setText(''); onMerged?.() }
    if (asked) closeField()
    setNote(r.ok ? { text: 'Merged', bad: false } : { text: r.message, bad: true })
  }
  return (
    <form className="copyacts" ref={ref} onSubmit={merge}>
      <button type="button" className="btn ghost" aria-label={`Changes in ${title}`} onClick={onChanges}>Changes</button>
      {/* aria-disabled while it runs or waits for a message: a disabled button would drop the keyboard focus */}
      <button ref={button} type="submit" className="btn ghost" aria-label={`Merge ${title}`} disabled={!!blocked} aria-disabled={busy || (!!asked && !text.trim())} title={blocked}
        onClick={(e) => { if (e.detail > 0 && !still(e)) e.preventDefault() }}>{busy ? 'Merging…' : 'Merge'}</button>
      {children}
      {asked && (
        <input className="field" aria-label="Commit message" aria-description={asked} placeholder={asked} autoFocus autoComplete="off" value={text} readOnly={busy} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); closeField() } }} />
      )}
      {note && <p role={note.bad ? 'alert' : 'status'} className={note.bad ? 'gerr' : 'muted small'}>{note.text}</p>}
    </form>
  )
}

/** In the header of a chat that runs in its own copy. */
export function CopyBar({ chat, onChanges }: { chat: Chat; onChanges(): void }) {
  const blocked = chat.status === 'working' ? 'Claude is still working' : chat.status === 'unknown' ? 'End the chat first' : chat.noTyping || chat.asks?.length ? 'Answer Claude first' : undefined
  return (
    <div className="copybar">
      <span className="pill" title="This chat works in its own copy of the repo, on this branch">{chat.copy!.branch}</span>
      <Actions id={chat.copy!.id} title={chat.title} blocked={blocked} onChanges={onChanges} />
    </div>
  )
}

/** Sessions pane: copies whose chat has ended but which still hold something. */
export function KeptCopies({ root, repo, onChanges }: { root: string; repo: string; onChanges(id: string): void }) {
  const [list, setList] = useState<Copy[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [said, setSaid] = useState('') // outlives the row it is about
  const left = useRef(false) // an action has just taken its row away
  useEffect(() => {
    if (!left.current || document.activeElement !== document.body) return
    left.current = false
    document.getElementById('ws-name')?.focus({ preventScroll: true })
  }, [list])
  useEffect(() => { if (said) { const t = setTimeout(() => setSaid(''), 5000); return () => clearTimeout(t) } }, [said])
  const went = (text: string) => { left.current = true; setSaid(text) }
  useEffect(() => {
    let last = 0 // answers may come out of order
    const load = () => { const mine = ++last; void api.listCopies(root, repo).then((l) => { if (mine === last) setList(l) }, () => {}) }
    const off = api.onCopiesChanged(load)
    load()
    window.addEventListener('focus', load)
    return () => { last = -1; off(); window.removeEventListener('focus', load) }
  }, [root, repo])

  async function discard(id: string) {
    const c = (await api.listCopies(root, repo).catch(() => [])).find((x) => x.id === id) // what is in it now, not when the list was drawn
    if (!c) return
    const gone = [...n(c.changed, 'uncommitted file'), ...n(c.commits, 'commit'), ...n(c.ignored, 'ignored file')]
    const what = gone.length > 1 ? `${gone.slice(0, -1).join(', ')} and ${gone.at(-1)}` : gone[0] ?? 'the empty copy'
    if (await ask(`Discard ${what} of “${c.title}”?`, ['Discard']) !== 'Discard') return
    left.current = true // the list may change before the answer comes
    const r = await api.discardCopy(id).catch(() => ({ ok: false as const, message: 'Git failed to run.' }))
    setErrors((e) => ({ ...e, [id]: r.ok ? '' : r.message }))
    if (r.ok) went(`Discarded ${c.title}`); else left.current = false
  }

  const kept = list.filter((c) => !c.chatId)
  return (
    <>
    {kept.length > 0 && <section className="lane" aria-labelledby="copies-h2">
      <h2 id="copies-h2">Kept copies<span className="mono count">{kept.length}</span></h2>
      <ul className="copies">
        {kept.map((c) => (
          <li key={c.id}>
            <span className="title" title={c.branch}>{c.title}</span>
            <span className="muted small">{[...(c.changed ? [`${c.changed} changed`] : []), ...n(c.commits, 'commit'), ...(c.ignored ? [`${c.ignored} ignored`] : [])].join(' · ') || 'No changes'}</span>
            <Actions id={c.id} title={c.title} onChanges={() => onChanges(c.id)} onMerged={() => went(`Merged ${c.title}`)}>
              <button type="button" className="btn ghost" aria-label={`Discard ${c.title}`} onClick={() => void discard(c.id)}>Discard</button>
            </Actions>
            {errors[c.id] && <p role="alert" className="gerr">{errors[c.id]}</p>}
          </li>
        ))}
      </ul>
    </section>}
    <p className={said ? 'muted small' : 'sr'} role="status">{said}</p>
    </>
  )
}
