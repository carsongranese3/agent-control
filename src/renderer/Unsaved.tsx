import { useEffect, useRef, useSyncExternalStore } from 'react'
import { wakeField } from './util'

// Unsaved preview edits, shared by everything that could close the preview (at most one is on screen).
interface Unsaved { path: string; save(): Promise<boolean>; discard(): void }
interface Question { title: string; actions: string[]; done(action: string | null): void }
let unsaved: Unsaved | null = null
let question: Question | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }

export const isUnsaved = () => unsaved !== null
export const useUnsaved = () => useSyncExternalStore(subscribe, isUnsaved)
export function setUnsaved(u: Unsaved | null) { unsaved = u; emit() }

/** One question in an in-app modal; resolves to the chosen action, or null (Cancel, Esc, or another question is already open). */
export function ask(title: string, actions: string[]): Promise<string | null> {
  if (question) return Promise.resolve(null)
  return new Promise((done) => { question = { title, actions, done }; emit() })
}

/** Runs `next` (something the user did that closes or replaces the preview) once no edits would be lost. */
export function guard(next: () => void) {
  if (!unsaved) return next()
  void ask(`Save changes to ${unsaved.path.split('/').pop()}?`, ['Discard', 'Save']).then(async (a) => {
    if (!a) return
    if (a === 'Discard') unsaved?.discard()
    else if (unsaved && !(await unsaved.save())) return
    setUnsaved(null) // the preview itself catches up on its next render
    next()
  })
}

export function AskDialog() {
  const q = useSyncExternalStore(subscribe, () => question)
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (q && !ref.current?.open) ref.current?.showModal() }, [q])
  const answer = (a: string | null) => {
    const was = question
    question = null
    ref.current?.close() // before `done`, so focus is back where it was when the action runs
    wakeField()
    emit()
    was?.done(a)
  }
  return (
    // Esc closes natively; it must not reach the window's own Esc handlers too.
    <dialog ref={ref} className="ask" aria-labelledby="ask-title" onKeyDown={(e) => { if (e.key === 'Escape') e.nativeEvent.stopPropagation() }}
      onClose={(e) => { if (!e.currentTarget.open) answer(null) }}>
      {q && <>
        <h2 id="ask-title">{q.title}</h2>
        <div className="actions">
          <button className="btn ghost" onClick={() => answer(null)}>Cancel</button>
          {/* three answers (Source control's Never / Always / Yes): only the last, the usual one, is filled, as in VS Code */}
          {q.actions.map((a, i) => <button key={a} className={q.actions.length > 2 && i < q.actions.length - 1 ? 'btn ghost' : 'btn ghost solid'} onClick={() => answer(a)}>{a}</button>)}
        </div>
      </>}
    </dialog>
  )
}
