import { useEffect, useRef, useState } from 'react'
import type { Chat, EntryItem, Project, Root } from '../shared/types'
import { rank, type SearchItem } from './searchRank'
import { laneOf, statusLabel } from '../shared/status'
import { guardKeys, LANE_COLOR, wakeField } from './util'

const api = window.agentControl
const LISTS = [['skills', 'Skills'], ['agents', 'Agents'], ['plugins', 'Plugins']] as const
// The setting labels on the Settings page (Settings.tsx); ac-search.spec.ts fails if they drift.
const SETTINGS = ['Coding agent', 'Claude model', 'Start in its own copy', 'Chats use Chrome', 'New subagent box',
  'Tell me when a chat needs an answer', 'Tell me when a chat finishes', 'Tell me when a chat crashes', 'Tell me when a chat may be stuck', 'Tell me when a chat is heavy on memory', 'Notification sound', 'Mark a chat stuck after', 'Keep the Mac awake',
  'Terminal text size', 'Open the app on', 'Show browsers Claude opens', 'Open at login']

interface Props {
  chats: Chat[]
  projects: Project[]
  roots: Root[]
  pages: Array<{ name: string; open(): void }>
  onChat(id: string): void
  onProject(root: string, repo: string): void
  onItem(entry: string, name: string, file: string | null): void
  onSettings(): void
  onShortcuts(): void
}
type Result = SearchItem & { id: string; note?: string; chat?: Chat; open(): void }

// ⌘K from anywhere, the terminals included. A <webview> page keeps its own keys, so not from inside a Browser page.
export function Search(props: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  // close() hands focus back to where it was before returning, so whatever a result opens takes focus after it.
  const close = () => {
    ref.current?.close()
    setOpen(false)
    if (document.activeElement?.id !== 'chat-term') wakeField()
    // A held Esc or Enter must not carry on into claude.
    if (document.activeElement?.id === 'chat-term') guardKeys('Enter', 'Escape')
  }
  useEffect(() => {
    // Capture phase: xterm never sees the key, so nothing reaches the pty.
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      if (ref.current) close()
      else if (!document.querySelector('dialog:modal')) setOpen(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  return open ? <Box {...props} dialog={ref} close={close} /> : null
}

function Box({ chats, projects, roots, pages, onChat, onProject, onItem, onSettings, onShortcuts, dialog, close }:
  Props & { dialog: React.RefObject<HTMLDialogElement | null>; close(): void }) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string | null>(null) // by id, so results arriving or leaving don't move the selection
  const [lists, setLists] = useState<EntryItem[][] | null>(null)
  useEffect(() => {
    dialog.current?.showModal()
    Promise.all(LISTS.map(([id]) => api.listEntryItems(id))).then(setLists, () => setLists([]))
  }, [dialog])

  const all: Result[] = [
    ...chats.map((c): Result => ({ id: c.id, group: 'Chats', title: c.title, also: c.repo, note: c.repo, chat: c, open: () => onChat(c.id) })),
    ...projects.flatMap((p): Result[] => {
      const root = roots.find((r) => r.id === p.root) // entry projects (HQ, Claude…) are under Pages
      return root ? [{ id: `p:${p.root}/${p.name}`, group: 'Projects', title: p.name, note: root.display, open: () => onProject(p.root, p.name) }] : []
    }),
    ...pages.map((p): Result => ({ id: `page:${p.name}`, group: 'Pages', title: p.name, open: p.open })),
    ...(lists ?? []).flatMap((l, n) => l.map((it, i): Result => ({
      id: `${LISTS[n][0]}:${i}`, group: LISTS[n][1], title: it.name, note: it.group ?? undefined, open: () => onItem(LISTS[n][0], LISTS[n][1], it.file)
    }))),
    ...SETTINGS.map((s): Result => ({ id: `set:${s}`, group: 'Settings', title: s, open: onSettings })),
    { id: 'set:keys', group: 'Settings', title: 'Keyboard shortcuts', open: onShortcuts }
  ]
  const groups = rank(all, query)
  const flat = groups.flatMap((g) => g.items)
  const active = flat.find((r) => r.id === picked) ?? flat[0]
  const domId = (r: Result) => `search-${flat.indexOf(r)}`

  useEffect(() => { if (active) document.getElementById(domId(active))?.scrollIntoView({ block: 'nearest' }) }, [active?.id, query]) // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (r: Result) => { close(); r.open() }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (active) setPicked(flat[(flat.indexOf(active) + (e.key === 'ArrowDown' ? 1 : flat.length - 1)) % flat.length].id)
    } else if (e.key === 'Enter') {
      e.preventDefault() // no keypress for whatever takes focus next
      if (active && !e.repeat) pick(active)
    }
  }
  return (
    // Esc closes the dialog natively; it must not also reach the window's own Esc handlers (Back, close preview).
    <dialog ref={dialog} className="search" aria-label="Search" {...{ closedby: 'any' }}
      onKeyDown={(e) => { if (e.key === 'Escape') e.nativeEvent.stopPropagation() }}
      onCancel={(e) => { e.preventDefault(); close() }} onClose={close}>
      <input className="field" role="combobox" aria-label="Search" aria-expanded={flat.length > 0} aria-controls="search-list" aria-autocomplete="list"
        aria-activedescendant={active ? domId(active) : undefined} placeholder="Search chats, projects, skills" autoFocus
        autoComplete="off" spellCheck={false} value={query} onKeyDown={onKeyDown}
        onChange={(e) => { setQuery(e.target.value); setPicked(null) }} />
      <div id="search-list" role="listbox" aria-label="Results" tabIndex={-1} className="sresults">
        {groups.map((g) => (
          <div role="group" aria-labelledby={`search-g-${g.group}`} key={g.group}>
            <div role="presentation" className="sgroup" id={`search-g-${g.group}`}>{g.group}</div>
            {g.items.map((r) => (
              <div key={r.id} id={domId(r)} role="option" aria-selected={r === active} className="sopt"
                onMouseDown={(e) => e.preventDefault()} onMouseMove={() => setPicked(r.id)} onClick={() => pick(r)}>
                {r.chat && <span className="dot" style={{ background: LANE_COLOR[laneOf(r.chat)] }} />}
                <span className="grow">{r.title}</span>
                {r.note && <span className="snote mono">{r.note}</span>}
                {r.chat && <span className="snote">{statusLabel(r.chat)}</span>}
              </div>
            ))}
          </div>
        ))}
      </div>
      {!flat.length && <p className="muted small pad" role="status">{!query.trim() ? 'No open chats or projects.' : lists ? 'No matches.' : 'Searching…'}</p>}
    </dialog>
  )
}
