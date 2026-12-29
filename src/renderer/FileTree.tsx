import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { DirListing, GitFileStatus } from '../shared/types'
import { fileIcon } from './fileIcon'
import { pollFocused } from './util'

const api = window.agentControl

// One row of the tree, laid out like VS Code's Explorer (specs/file-explorer.md).
interface Row {
  id: string     // the path the row stands for; a compact `a/b/c` row keeps `a`
  path: string   // where its children are listed: `a/b/c` for that row
  name: string; depth: number; kind: 'dir' | 'file' | 'note'; link?: boolean; text?: string
  parent?: Row; pos: number; size: number
}
export interface TreeHandle { refresh(): void; collapseAll(): void }

const NOTE: Record<string, string> = {
  gone: 'This folder is gone.', unreadable: "Can't read this folder", outside: "Can't show this: it points outside the repo.", invalid: "Can't read this folder"
}

const GIT_CLASS: Record<GitFileStatus, string> = { M: 'git-mod', R: 'git-mod', A: 'git-add', U: 'git-add', D: 'git-del' }
export const gitClass = (s: GitFileStatus) => GIT_CLASS[s]

// A folder takes the colour of its changed descendants: modified wins over added/untracked, then deleted.
function folderStatus(gitStatus: Record<string, GitFileStatus>, dir: string): GitFileStatus | undefined {
  const found = Object.keys(gitStatus).filter((p) => p.startsWith(dir + '/')).map((p) => GIT_CLASS[gitStatus[p]])
  return found.includes('git-mod') ? 'M' : found.includes('git-add') ? 'A' : found.includes('git-del') ? 'D' : undefined
}

const ancestors = (path: string) => path.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))
const readOpen = (key: string) => { try { return new Set<string>(JSON.parse(localStorage.getItem(key) ?? '[]')) } catch { return new Set<string>() } }
const own = <T,>(o: Record<string, T>, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined) // a folder can be named `constructor`
const TYPE_MS = 800 // typed letters build one prefix until this long a pause

export const ChevronIcon = () => <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>

export function FileTree({ root, repo, copy, selected, onOpenFile, gitStatus = {}, ref }: { root: string; repo: string; copy?: string /* list that copy's files */; selected: string | null; onOpenFile(path: string, byKey?: boolean): void; gitStatus?: Record<string, GitFileStatus>; ref?: React.Ref<TreeHandle> }) {
  const storeKey = `tree:${root}/${repo}/${copy ?? ''}` // open folders are remembered per project
  const [lists, setLists] = useState<Record<string, DirListing>>({})
  const [open, setOpen] = useState(() => readOpen(storeKey))
  const [focus, setFocus] = useState('')
  const [sel, setSel] = useState<string | null>(null)
  const live = useRef(open)
  live.current = open
  const shown = useRef<string[]>([]) // every folder whose listing is on screen, re-listed by the poll and Refresh
  const reveal = useRef<string | null>(null) // the open file, until its row has been scrolled into view
  const typed = useRef({ text: '', at: 0 })
  const [, redraw] = useState(0)

  const load = useCallback((dir: string) =>
    api.listDir(root, repo, dir, copy).then((l) => setLists((s) => JSON.stringify(s[dir]) === JSON.stringify(l) ? s : { ...s, [dir]: l })).catch(() => setLists((s) => ({ ...s, [dir]: { state: 'unreadable' } }))),
  [root, repo, copy])

  // Top level on mount; folders on screen are re-listed on window focus (spec §7.5) and every few seconds, so new files show.
  useEffect(() => {
    load('')
    return pollFocused(() => ['', ...shown.current].forEach(load))
  }, [load])
  useEffect(() => { try { localStorage.setItem(storeKey, JSON.stringify([...open])) } catch { /* full or blocked: just not remembered */ } }, [open, storeKey])

  // The tree follows the open file: its folders open and its row is selected and focused.
  useEffect(() => {
    if (!selected) return
    reveal.current = selected
    setSel(selected); setFocus(selected)
    openTo(selected)
  }, [selected])

  const openTo = (file: string) => setOpen((s) => { const n = new Set(s); ancestors(file).forEach((d) => n.add(d)); return n.size === s.size ? s : n })
  const toggle = (r: Row, to?: boolean) => {
    const isOpen = live.current.has(r.id)
    const next = to ?? !isOpen
    if (next === isOpen) return
    setOpen((s) => { const n = new Set(s); next ? n.add(r.id) : n.delete(r.id); return n })
    if (next) new Set([r.id, r.path]).forEach(load) // a compact row lists its last folder
  }
  const collapseAll = () => { setOpen(new Set()); setFocus((f) => f.split('/')[0]) }
  // Refresh re-reads what is on screen, then shows the open file again.
  const refresh = () => { ['', ...shown.current].forEach(load); if (selected) { reveal.current = selected; openTo(selected) } redraw((n) => n + 1) }
  useImperativeHandle(ref, () => ({ refresh, collapseAll }))

  // Nested render so a pinned folder row (position: sticky) is released when its subtree ends.
  // `rows` stays the flat, visible-order list that keyboard navigation uses.
  const rows: Row[] = []
  const seen: string[] = [], missing: string[] = [], links: string[] = []
  let cur: string | undefined // roving tabindex target, known once rows are collected
  let lit: string | undefined // the folder whose indent guide stays lit: the focused row's
  const walk = (dir: string, depth: number, parent?: Row): React.ReactNode[] => {
    const out: React.ReactNode[] = []
    const note = (key: string, text: string) => {
      rows.push({ id: key, path: key, name: '', depth, kind: 'note', text, pos: 0, size: 0 })
      out.push(<li role="none" key={key} className="tnote muted small" style={{ paddingLeft: 30 + depth * 8 }}>{text}</li>)
    }
    const l = own(lists, dir)
    if (!l) { if (dir) { missing.push(dir); note(dir + '/\0load', 'Loading…') } return out }
    if (l.state !== 'ok') { if (dir) note(dir + '/\0err', NOTE[l.state]); return out }
    if (dir) seen.push(dir)
    l.entries.forEach((e, i) => {
      const id = dir ? `${dir}/${e.name}` : e.name
      // Compact folders: a folder whose only entry is a folder shares its row, `a/b/c`.
      let path = id, name = e.name
      for (let c = own(lists, path); e.kind === 'dir' && c?.state === 'ok' && !c.truncated && c.entries.length === 1 && c.entries[0].kind === 'dir' && !c.entries[0].isSymlink /* a link can loop */; c = own(lists, path)) {
        seen.push(path)
        name += '/' + c.entries[0].name; path += '/' + c.entries[0].name
        if (open.has(id)) links.push(path)
      }
      const r: Row = { id, path, name, depth, kind: e.kind, link: e.isSymlink, parent, pos: i + 1, size: l.entries.length }
      rows.push(r)
      const isOpen = e.kind === 'dir' && open.has(id)
      out.push(
        <li role="none" key={id}>
          {item(r)}
          {isOpen && <ul role="group">{walk(path, depth + 1, r)}</ul>}
        </li>
      )
    })
    if (l.truncated) note(dir + '/\0more', `${l.truncated} more not shown`)
    return out
  }
  const under = (r: Row, id: string) => { for (let p = r.parent; p; p = p.parent) if (p.id === id) return p.depth; return -1 }
  const item = (r: Row) => {
    const dir = r.kind === 'dir'
    const st = dir ? folderStatus(gitStatus, r.id) : own(gitStatus, r.id)
    const litAt = lit === undefined ? -1 : under(r, lit)
    const [char, color] = dir ? [] : fileIcon(r.name)
    return (
      <div id={'ti:' + r.id} role="treeitem" aria-level={r.depth + 1} aria-setsize={r.size} aria-posinset={r.pos}
        aria-expanded={dir ? open.has(r.id) : undefined} aria-selected={sel === r.id}
        tabIndex={r.id === cur ? 0 : -1} className={`titem ${dir ? 'tdirrow ' : ''}${st ? gitClass(st) : ''}`} title={`${repo}/${r.path}`}
        style={{ paddingLeft: 8 + r.depth * 8, '--d': r.depth } as React.CSSProperties}
        onFocus={(e) => e.target === e.currentTarget && setFocus(r.id)}
        onKeyDown={(e) => e.target === e.currentTarget && onKey(e, r)}
        onClick={() => { setSel(r.id); if (dir) toggle(r); else onOpenFile(r.id) }}>
        {Array.from({ length: r.depth }, (_, k) => <i key={k} className={k === litAt ? 'tguide on' : 'tguide'} style={{ left: 16 + k * 8 }} />)}
        {/* the chevron opens or closes without selecting the folder */}
        {dir ? <span className="tcaret" aria-hidden="true" onClick={(e) => { e.stopPropagation(); toggle(r) }}><ChevronIcon /></span>
          : <span className="ticon" aria-hidden="true" style={{ color }}>{char}</span>}
        <span className={dir ? 'tname tdir' : 'tname'}>{r.name}</span>
        {r.link && <span className="tstat faint" aria-hidden="true">⤷</span>}
        {st && (dir ? <span className="tdot" aria-hidden="true" /> : <span className="tstat" aria-hidden="true">{st}</span>)}
      </div>
    )
  }
  walk('', 0) // first pass collects `rows`; the second renders with `cur` and `lit` known
  let nav = rows.filter((r) => r.kind !== 'note')
  const at = nav.find((r) => r.id === focus) ?? nav[0]
  cur = at?.id
  lit = at && (at.kind === 'dir' && open.has(at.id) ? at.id : at.parent?.id)
  rows.length = seen.length = missing.length = links.length = 0
  const tree = walk('', 0)
  nav = rows.filter((r) => r.kind !== 'note') // same row objects the handlers close over
  shown.current = seen

  // Open folders not listed yet (just opened, remembered, or the next link of a compact row).
  const asked = useRef(new Set<string>())
  useEffect(() => { for (const d of missing) if (!asked.current.has(d)) { asked.current.add(d); load(d) } })
  // Every folder of an open compact row counts as open, so it stays open when the row splits (a second entry appears).
  useEffect(() => { if (links.some((d) => !open.has(d))) setOpen((s) => new Set([...s, ...links])) })
  // Scroll the open file's row to the middle, but only when it isn't fully in view (and once the pane is showing).
  useEffect(() => {
    const el = reveal.current !== null && document.getElementById('ti:' + reveal.current)
    const box = el && el.offsetParent && el.closest('.filesbody')
    if (!el || !box) return
    reveal.current = null
    const b = el.getBoundingClientRect(), s = box.getBoundingClientRect()
    if (b.top < s.top + 28 + 22 * (Number(el.getAttribute('aria-level')) - 1) || b.bottom > s.bottom) el.scrollIntoView({ block: 'center' })
  })

  const top = own(lists, '')
  const empty = !top ? 'Loading files…' : top.state !== 'ok' ? NOTE[top.state] : rows.length === 0 ? 'No files' : null

  const go = (r?: Row) => { if (r) { setFocus(r.id); document.getElementById('ti:' + r.id)?.focus() } }

  function onKey(e: React.KeyboardEvent, r: Row) {
    if (e.ctrlKey || e.altKey) return
    const i = nav.indexOf(r)
    const isOpen = open.has(r.id)
    const page = Math.max(1, Math.floor(((e.currentTarget.closest('.filesbody')?.clientHeight ?? 0) - 28) / 22) - 1)
    const act = () => { setSel(r.id); if (r.kind === 'dir') toggle(r); else onOpenFile(r.id, true) }
    const keys: Record<string, () => void> = e.metaKey ? {
      ArrowDown: act,
      ArrowLeft: () => { let t = r; while (t.parent) t = t.parent; collapseAll(); go(t) }
    } : {
      ArrowDown: () => go(nav[i + 1]),
      ArrowUp: () => go(nav[i - 1]),
      Home: () => go(nav[0]),
      End: () => go(nav[nav.length - 1]),
      PageDown: () => go(nav[Math.min(nav.length - 1, i + page)]),
      PageUp: () => go(nav[Math.max(0, i - page)]),
      ArrowRight: () => { if (r.kind === 'dir') isOpen ? nav[i + 1]?.parent === r && go(nav[i + 1]) : toggle(r, true) },
      ArrowLeft: () => (r.kind === 'dir' && isOpen ? toggle(r, false) : go(r.parent)),
      Enter: act,
      ' ': act
    }
    if (keys[e.key]) { e.preventDefault(); return keys[e.key]() }
    if (e.metaKey || e.key.length !== 1) return
    // Type to jump: the next row whose name starts with what was typed, wrapping. Moves the focus only.
    const t = typed.current, now = Date.now()
    const fresh = now - t.at > TYPE_MS
    t.text = (fresh ? '' : t.text) + e.key.toLowerCase(); t.at = now
    const from = fresh ? i + 1 : i
    for (let k = 0; k < nav.length; k++) {
      const n = nav[(from + k) % nav.length]
      if (n.name.toLowerCase().startsWith(t.text)) { e.preventDefault(); return go(n) }
    }
  }

  return empty ? <p className="muted small">{empty}</p> : <ul role="tree" aria-label={`Files in ${repo}`} className="tree">{tree}</ul>
}
