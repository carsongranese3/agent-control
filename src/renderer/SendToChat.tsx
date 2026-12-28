import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Chat } from '../shared/types'
import type { TermHandle } from './Terminal'

export interface SendFrom { path: string; line?: number; endLine?: number }
interface Picked { text: string; from?: SendFrom; x: number; y: number }

const MAX = 20_000 // main refuses more (api.md §10)
const newlines = (s: string) => s.split('\n').length - 1
const isField = (e: Element | null): e is HTMLTextAreaElement => e instanceof HTMLTextAreaElement && e.dataset.send !== undefined

function fromField(f: HTMLTextAreaElement, mouse: { x: number; y: number } | null): Picked | null {
  const text = f.value.slice(f.selectionStart, f.selectionEnd).replace(/\n+$/, '')
  if (!f.isConnected || !text.trim()) return null
  const line = newlines(f.value.slice(0, f.selectionStart)) + 1
  const b = f.getBoundingClientRect() // a textarea can't say where its selection is: by the mouse, else its top right corner
  return { text, from: { path: f.dataset.send!, line, endLine: line + newlines(text) }, x: mouse?.x ?? b.right, y: mouse?.y ?? b.top + 8 }
}

/** The page's selection, if it starts or ends in a `data-send="<path>"` container ('' = no path). Lines come from `data-line` rows (a diff), or by counting in `pre.code`. */
function fromPage(): Picked | null {
  const s = getSelection()
  if (!s?.rangeCount || s.isCollapsed) return null
  const all = s.getRangeAt(0), r = all.cloneRange()
  const boxOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>('[data-send]')
  const box = boxOf(r.startContainer) ?? boxOf(r.endContainer)
  if (!box || isField(box)) return null
  if (!box.contains(r.startContainer)) r.setStart(box, 0)
  if (!box.contains(r.endContainer)) r.setEnd(box, box.childNodes.length) // e.g. a triple click on the last line ends in the next element
  // The selection's own text leaves out what can't be selected (line numbers); a range's doesn't, so it is only for one that ran out of the box.
  const text = (r.toString() === all.toString() ? s.toString() : r.toString()).replace(/\n+$/, '')
  if (!text.trim()) return null
  const at = r.getBoundingClientRect()
  const p: Picked = { text, x: at.left, y: at.bottom + 6 }
  const path = box.dataset.send
  if (!path) return p
  p.from = { path }
  const rows = [...box.querySelectorAll<HTMLElement>('[data-line]')].filter((el) => r.intersectsNode(el))
  if (rows.length) {
    const tail = r.cloneRange()
    tail.setStart(rows[rows.length - 1], 0)
    if (rows.length > 1 && !tail.toString()) rows.pop() // ends before that row's first character
    const n = rows.map((el) => Number(el.dataset.line))
    p.from = { path, line: Math.min(...n), endLine: Math.max(...n) }
  } else if (box.matches('pre.code')) {
    const before = document.createRange()
    before.setStart(box, 0)
    before.setEnd(r.startContainer, r.startOffset)
    const line = newlines(before.toString()) + 1
    p.from = { path, line, endLine: line + newlines(text) }
  }
  return p
}

/** A **Send to chat** button by whatever is selected in the centre pane; it is the pane's last child. */
export function SendToChat({ chat, terminal, onSend }: {
  chat: Chat; terminal(): TermHandle | undefined
  onSend(chatId: string, text: string, from: SendFrom | undefined, sent: () => void): void
}) {
  const [picked, setPicked] = useState<Picked | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLTextAreaElement | null>(null) // the edit box the selection is in; it keeps it while the button has focus
  const mouse = useRef<{ x: number; y: number } | null>(null) // where the mouse let go; null after a key
  const down = useRef(false)
  const dismissed = useRef<string | null>(null) // the text Esc was pressed on, until that selection goes
  const back = useRef<HTMLElement | null>(null) // what had focus before the button

  const update = useRef(() => {
    const p = down.current ? null : (field.current && fromField(field.current, mouse.current)) ?? fromPage() ?? fromTerm.current()
    if (!p && !down.current) dismissed.current = null
    const next = p && p.text !== dismissed.current ? p : null
    setPicked((o) => (JSON.stringify(o) === JSON.stringify(next) ? o : next))
  }).current
  const fromTerm = useRef<() => Picked | null>(() => null)
  fromTerm.current = () => { const s = terminal()?.selection(); return s?.text.trim() ? { ...s, y: s.y + 6 } : null }
  useLayoutEffect(update) // a tab, preview or terminal came or went

  useEffect(() => {
    const onSelect = () => {
      if (document.activeElement !== btn.current) field.current = isField(document.activeElement) ? document.activeElement : null
      update()
    }
    const onDown = (e: PointerEvent) => {
      if (btn.current?.contains(e.target as Node)) return
      down.current = true
      dismissed.current = null
      update()
    }
    const onCaret = (e: KeyboardEvent) => { if (/^(Arrow|Home|End|Page)/.test(e.key)) dismissed.current = null } // selecting anew, maybe the same text
    const onUp = (e: PointerEvent) => {
      if (!down.current || e.buttons) return // also on the first move after a release the page never saw (a scrollbar)
      down.current = false
      mouse.current = { x: e.clientX, y: e.clientY + 12 }
      setTimeout(update) // after a click has cleared the old selection, and xterm has set its own
    }
    document.addEventListener('selectionchange', onSelect)
    window.addEventListener('pointerdown', onDown, true)
    const ups = ['pointerup', 'pointercancel', 'pointermove'] as const
    ups.forEach((t) => window.addEventListener(t, onUp, true))
    window.addEventListener('keydown', onCaret, true)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      document.removeEventListener('selectionchange', onSelect)
      window.removeEventListener('pointerdown', onDown, true)
      ups.forEach((t) => window.removeEventListener(t, onUp, true))
      window.removeEventListener('keydown', onCaret, true)
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [update])

  // Capture phase: Esc hides the button before it closes a preview, goes Back or reaches a shell; Tab goes to it from the selection.
  useEffect(() => {
    if (!picked) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as Element
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog:modal')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        dismissed.current = picked.text
        if (document.activeElement === btn.current) back.current?.focus()
        update()
      } else if (e.key === 'Tab' && !e.shiftKey && t !== btn.current && !t.closest('.xterm') && (t === document.body || btn.current?.parentElement?.contains(t))) {
        if (btn.current?.disabled) return
        e.preventDefault()
        btn.current?.focus()
      } else if (t !== btn.current) mouse.current = null
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [picked, update])

  // Beside the selection, but always inside the pane.
  useLayoutEffect(() => {
    const b = btn.current, pane = b?.parentElement?.getBoundingClientRect()
    if (!b || !pane || !picked) return
    const clamp = (v: number, min: number, max: number) => `${Math.max(min, Math.min(v, max))}px`
    b.style.left = clamp(picked.x, pane.left + 8, Math.min(pane.right, innerWidth) - b.offsetWidth - 16)
    b.style.top = clamp(picked.y, Math.max(pane.top, 0) + 8, Math.min(pane.bottom, innerHeight) - b.offsetHeight - 8)
  }, [picked])

  if (!picked) return null
  const off = chat.status === 'exited' ? 'This chat exited' : chat.status === 'unknown' ? 'Chat status is off'
    : chat.noTyping ? "Answer what it's asking first" : picked.text.length > MAX ? 'Too long to send (20,000 characters at most)' : undefined
  return (
    <button ref={btn} className="btn ghost sendbtn" disabled={!!off} title={off ?? `Paste into ${chat.title}`}
      onMouseDown={(e) => e.preventDefault() /* keeps the selection and the focus */} onFocus={(e) => { back.current = e.relatedTarget as HTMLElement | null }}
      onClick={() => onSend(chat.id, picked.text, picked.from, () => { getSelection()?.removeAllRanges(); terminal()?.clearSelection(); field.current = null; update() })}>
      Send to chat
    </button>
  )
}
