import { useEffect, useRef, useState } from 'react'
import type { EndedChat } from '../shared/types'
import { endedText, partText } from './util'

const api = window.agentControl
const SHOW_MS = 8000
const KEPT_MS = 55_000 // main keeps the chat for 60 s: the bar never offers one that is gone
const TICK_MS = 200

interface Bar { chats: EndedChat[]; at: number; error?: string; busy?: boolean }
/** "Chat ended · Undo" (specs/top-ten.md 5). A chat that ends while the bar shows joins it: "Ended 4 chats", and Undo brings them all back (round five F1). */
export function UndoBar({ onOpen }: { onOpen(chatId: string): void }) {
  const [bar, setBar] = useState<Bar | null>(null)
  const left = useRef(0)
  const box = useRef<HTMLDivElement>(null)
  const open = useRef(onOpen)
  open.current = onOpen // the view may change while the old process closes

  // `at` stays the first chat's: the bar never offers one main has let go. While an Undo runs, a chat that ends starts a bar of its own.
  useEffect(() => api.onChatEnded((chat) => { left.current = SHOW_MS; setBar((b) => (b && !b.busy ? { ...b, chats: [...b.chats, chat], error: undefined } : { chats: [chat], at: Date.now() })) }), [])
  useEffect(() => {
    if (!bar || bar.busy) return
    const t = setInterval(() => {
      if (document.hasFocus() && !box.current?.matches(':hover, :focus-within')) left.current -= TICK_MS
      if (left.current <= 0 || Date.now() - bar.at > KEPT_MS) setBar(null)
    }, TICK_MS)
    return () => clearInterval(t)
  }, [bar])

  // ⌘Z while the bar shows: tabbing to it from a terminal takes longer than it stays. Text being edited keeps its own undo.
  const press = useRef(() => {})
  press.current = () => void undo()
  const shown = !!bar && !bar.busy
  useEffect(() => {
    if (!shown) return
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || e.key.toLowerCase() !== 'z' || document.querySelector('dialog:modal')) return
      const t = e.target as HTMLElement
      if (t instanceof HTMLInputElement || (t instanceof HTMLTextAreaElement && !t.closest('.xterm'))) return
      e.preventDefault()
      e.stopPropagation()
      press.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shown])

  async function undo() {
    if (!bar || bar.busy) return
    const mine: Bar = { ...bar, busy: true, error: undefined }
    setBar(mine)
    const all = await Promise.all(mine.chats.map((c) => api.undoEnd(c.id).catch((): Awaited<ReturnType<typeof api.undoEnd>> => ({ ok: false, error: { code: 'SPAWN_FAILED', message: "The chat couldn't be started." } }))))
    const failed = mine.chats.filter((_, i) => !all[i].ok) // they stay on the bar: a failed start can be tried again
    const why = all.find((r) => !r.ok)
    left.current = SHOW_MS
    setBar((b) => (b !== mine ? b /* another chat ended meanwhile */ : why && !why.ok ? { chats: failed, at: mine.at, error: partText(all.length - failed.length, all.length, why.error.message) } : null))
    // one chat opens as before; several were ended from the board, so the board stays
    if (all.length === 1 && all[0].ok) open.current(all[0].value.id)
  }

  return (
    <div className="undobar" role="status" ref={box}>
      {bar && (
        <div title={bar.chats.map((c) => `${c.title} (${c.repo})`).join('\n')}>
          <span>{bar.error ?? endedText(bar.chats)}</span>
          <span aria-hidden="true">·</span>
          {/* the second click of a double-click on End chat must not land here */}
          <button className="btn ghost" aria-keyshortcuts="Meta+Z" title="Undo (⌘Z)" disabled={bar.busy} onClick={(e) => { if (e.detail < 2) void undo() }}>{bar.busy ? 'Undoing…' : 'Undo'}</button>
        </div>
      )}
    </div>
  )
}
