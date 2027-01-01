import { useEffect, useRef, useState } from 'react'
import type { Chat, EntryItem, Project, Root } from '../shared/types'
import { rank, rankFiles } from './searchRank'
import { laneOf, statusLabel } from '../shared/status'
import { guardKeys, LANE_COLOR, wakeField } from './util'

const api = window.agentControl
const LISTS = [['skills', 'Skills'], ['agents', 'Agents'], ['plugins', 'Plugins']] as const
// The setting labels on the Settings page (Settings.tsx); ac-search.spec.ts fails if they drift.
const SETTINGS = ['Coding agent', 'Claude model', 'Start in its own copy', 'Chats use Chrome', 'New subagent box',
  'Tell me when a chat needs an answer', 'Tell me when a chat finishes', 'Tell me when a chat crashes', 'Tell me when a chat may be stuck', 'Tell me when a chat is heavy on memory', 'Tell me when a plan limit is nearly used', 'Notification sound', 'Mark a chat stuck after', 'Keep the Mac awake',
  'Terminal text size', 'Open the app on', 'Show browsers Claude opens', 'Open at login']

interface Props {
  chats: Chat[]
  projects: Project[]
  roots: Root[]
  pages: Array<{ name: string; open(): void }>
  noClaude: boolean
  onChat(id: string): void
  onProject(root: string, repo: string): void
  onNewChat(root: string, repo: string): void
  onItem(entry: string, name: string, file: string | null): void
  onSettings(): void
  onShortcuts(): void
}
interface Row { id: string; title: string; note?: string; chat?: Chat; open(): void }
type Groups = Array<{ group: string; items: Row[] }>
type DialogRef = React.RefObject<HTMLDialogElement | null>

/** ⌘<key> opens and closes a search dialog from anywhere, the terminals included. A <webview> page keeps its own keys, so not from inside a Browser page. */
function useSearchKey(key: string): [open: boolean, dialog: DialogRef, close: () => void] {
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
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== key) return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      if (ref.current) close()
      else if (!document.querySelector('dialog:modal')) setOpen(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [key])
  return [open, ref, close]
}

// ⌘K
export function Search(props: Props) {
  const [open, ref, close] = useSearchKey('k')
  return open ? <Box {...props} dialog={ref} close={close} /> : null
}

/** ⌘P, Go to file (specs/round-five.md D1): the files of the project on screen, so it is mounted by the project view only. */
export function GoToFile({ root, repo, copy, onOpen }: { root: string; repo: string; copy?: string; onOpen(path: string): void }) {
  const [open, ref, close] = useSearchKey('p')
  return open ? <FileBox root={root} repo={repo} copy={copy} onOpen={onOpen} dialog={ref} close={close} /> : null
}

function FileBox({ root, repo, copy, onOpen, dialog, close }: { root: string; repo: string; copy?: string; onOpen(path: string): void; dialog: DialogRef; close(): void }) {
  const [files, setFiles] = useState<string[] | null>(null) // fetched once, when the box opens
  useEffect(() => { api.listFiles(root, repo, copy).then(setFiles, () => setFiles([])) }, [root, repo, copy])
  const find = (query: string): Groups => {
    const items = rankFiles(files ?? [], query).map((f): Row => {
      const cut = f.lastIndexOf('/')
      return { id: f, title: f.slice(cut + 1), note: cut < 0 ? undefined : f.slice(0, cut), open: () => onOpen(f) }
    })
    return items.length ? [{ group: 'Files', items }] : []
  }
  return <Picker label="Go to file" placeholder={`Go to a file in ${repo}`} dialog={dialog} close={close} find={find}
    empty={() => !files ? 'Searching…' : files.length ? 'No matches.' : 'No files to search here'} />
}

/** Run in… on a skill card (specs/round-five.md F2): the projects a chat can start in, as the New chat rows of ⌘K (no rail entries). */
export function RunIn({ skill, projects, roots, onPick, onClose }: { skill: string; projects: Project[]; roots: Root[]; onPick(root: string, repo: string): void; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const find = (query: string): Groups => rank(projects.flatMap((p) => {
    const root = roots.find((r) => r.id === p.root)
    return root ? [{ id: `${p.root}/${p.name}`, group: 'Projects' as const, title: p.name, note: root.display, open: () => onPick(p.root, p.name) }] : []
  }), query)
  return <Picker label={`Run ${skill} in`} placeholder={`Run /${skill} in a project`} dialog={ref} close={() => { ref.current?.close(); onClose() }} find={find}
    empty={(query) => query.trim() ? 'No matches.' : 'No projects.'} />
}

function Box({ chats, projects, roots, pages, noClaude, onChat, onProject, onNewChat, onItem, onSettings, onShortcuts, dialog, close }: Props & { dialog: DialogRef; close(): void }) {
  const [lists, setLists] = useState<EntryItem[][] | null>(null)
  useEffect(() => { Promise.all(LISTS.map(([id]) => api.listEntryItems(id))).then(setLists, () => setLists([])) }, [])

  const find = (query: string): Groups => rank([
    ...chats.map((c) => ({ id: c.id, group: 'Chats' as const, title: c.title, also: c.repo, note: c.repo, chat: c, open: () => onChat(c.id) })),
    ...projects.flatMap((p) => {
      const root = roots.find((r) => r.id === p.root) // entry projects (HQ, Claude…) are under Pages
      if (!root) return []
      const row = { id: `p:${p.root}/${p.name}`, group: 'Projects' as const, title: p.name, note: root.display, open: () => onProject(p.root, p.name) }
      // New chat (round five D4): only for a project the typed text matches, after the projects themselves (rank puts names that start with it first).
      return noClaude || !query.trim() ? [row] : [row, { ...row, id: `new:${p.root}/${p.name}`, title: `New chat in ${p.name}`, open: () => onNewChat(p.root, p.name) }]
    }),
    ...pages.map((p) => ({ id: `page:${p.name}`, group: 'Pages' as const, title: p.name, open: p.open })),
    ...(lists ?? []).flatMap((l, n) => l.map((it, i) => ({
      id: `${LISTS[n][0]}:${i}`, group: LISTS[n][1], title: it.name, note: it.group ?? undefined, open: () => onItem(LISTS[n][0], LISTS[n][1], it.file)
    }))),
    ...SETTINGS.map((s) => ({ id: `set:${s}`, group: 'Settings' as const, title: s, open: onSettings })),
    { id: 'set:keys', group: 'Settings' as const, title: 'Keyboard shortcuts', open: onShortcuts }
  ], query)
  return <Picker label="Search" placeholder="Search chats, projects, skills" dialog={dialog} close={close} find={find}
    empty={(query) => !query.trim() ? 'No open chats or projects.' : lists ? 'No matches.' : 'Searching…'} />
}

/** The dialog both searches share: a text box over grouped results, arrow keys and Enter. `find` gives the results for the typed text. */
function Picker({ label, placeholder, dialog, close, find, empty }: { label: string; placeholder: string; dialog: DialogRef; close(): void; find(query: string): Groups; empty(query: string): string }) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string | null>(null) // by id, so results arriving or leaving don't move the selection
  useEffect(() => { dialog.current?.showModal() }, [dialog])

  const groups = find(query)
  const flat = groups.flatMap((g) => g.items)
  const active = flat.find((r) => r.id === picked) ?? flat[0]
  const domId = (r: Row) => `search-${flat.indexOf(r)}`

  useEffect(() => { if (active) document.getElementById(domId(active))?.scrollIntoView({ block: 'nearest' }) }, [active?.id, query]) // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (r: Row) => { close(); r.open() }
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
    <dialog ref={dialog} className="search" aria-label={label} {...{ closedby: 'any' }}
      onKeyDown={(e) => { if (e.key === 'Escape') e.nativeEvent.stopPropagation() }}
      onCancel={(e) => { e.preventDefault(); close() }} onClose={close}>
      <input className="field" role="combobox" aria-label={label} aria-expanded={flat.length > 0} aria-controls="search-list" aria-autocomplete="list"
        aria-activedescendant={active ? domId(active) : undefined} placeholder={placeholder} autoFocus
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
      {!flat.length && <p className="muted small pad" role="status">{empty(query)}</p>}
    </dialog>
  )
}
