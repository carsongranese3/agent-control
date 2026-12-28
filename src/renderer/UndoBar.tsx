import { useEffect, useRef, useState } from 'react'
import type { EndedChat } from '../shared/types'

const api = window.agentControl
const SHOW_MS = 8000
const KEPT_MS = 55_000 // main keeps the chat for 60 s: the bar never offers one that is gone
const TICK_MS = 200

/** "Chat ended · Undo" (specs/top-ten.md 5). The newest ended chat only. */
export function UndoBar({ onOpen }: { onOpen(chatId: string): void }) {
  const [bar, setBar] = useState<{ chat: EndedChat; at: number; error?: string; busy?: boolean } | null>(null)
  const left = useRef(0)
  const box = useRef<HTMLDivElement>(null)
  const open = useRef(onOpen)
  open.current = onOpen // the view may change while the old process closes

  useEffect(() => api.onChatEnded((chat) => { left.current = SHOW_MS; setBar({ chat, at: Date.now() }) }), [])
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
    const { chat } = bar
    setBar({ ...bar, busy: true, error: undefined })
    const r = await api.undoEnd(chat.id)
    left.current = SHOW_MS
    setBar((b) => (b?.chat.id !== chat.id ? b /* another chat ended meanwhile */ : r.ok ? null : { ...b, busy: false, error: r.error.message }))
    if (r.ok) open.current(r.value.id)
  }

  return (
    <div className="undobar" role="status" ref={box}>
      {bar && (
        <div title={`${bar.chat.title} (${bar.chat.repo})`}>
          <span>{bar.error ?? (bar.chat.wasWorking ? 'Chat ended while working' : 'Chat ended')}</span>
          <span aria-hidden="true">·</span>
          {/* the second click of a double-click on End chat must not land here */}
          <button className="btn ghost" aria-keyshortcuts="Meta+Z" title="Undo (⌘Z)" disabled={bar.busy} onClick={(e) => { if (e.detail < 2) void undo() }}>{bar.busy ? 'Undoing…' : 'Undo'}</button>
        </div>
      )}
    </div>
  )
}
