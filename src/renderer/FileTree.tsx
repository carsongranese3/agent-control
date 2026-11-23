import { useCallback, useEffect, useRef, useState } from 'react'
import type { DirListing } from '../shared/types'

const api = window.agentControl

interface Row { path: string; name: string; depth: number; kind: 'dir' | 'file' | 'note'; link?: boolean; text?: string }

const NOTE: Record<string, string> = {
  gone: 'This folder is gone.', unreadable: "Can't read this folder", outside: "Can't show this: it points outside the repo.", invalid: "Can't read this folder"
}

export function FileTree({ root, repo, selected, onOpenFile }: { root: string; repo: string; selected: string | null; onOpenFile(path: string): void }) {
  const [lists, setLists] = useState<Record<string, DirListing>>({})
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [focus, setFocus] = useState('')
  const live = useRef({ open, lists })
  live.current = { open, lists }
  const ref = useRef<HTMLUListElement>(null)

  const load = useCallback((dir: string) =>
    api.listDir(root, repo, dir).then((l) => setLists((s) => ({ ...s, [dir]: l }))).catch(() => setLists((s) => ({ ...s, [dir]: { state: 'unreadable' } }))),
  [root, repo])

  // Top level on mount; expanded dirs are re-listed on window focus (spec §7.5).
  useEffect(() => {
    load('')
    const refresh = () => ['', ...live.current.open].forEach(load)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [load])

  const toggle = (path: string, to?: boolean) => {
    const isOpen = live.current.open.has(path)
    const next = to ?? !isOpen
    if (next === isOpen) return
    setOpen((s) => { const n = new Set(s); next ? n.add(path) : n.delete(path); return n })
    if (next) load(path)
  }

  const rows: Row[] = []
  const walk = (dir: string, depth: number) => {
    const l = lists[dir]
    if (!l) { if (dir) rows.push({ path: dir + '/\0load', name: '', depth, kind: 'note', text: 'Loading…' }); return }
    if (l.state !== 'ok') { if (dir) rows.push({ path: dir + '/\0err', name: '', depth, kind: 'note', text: NOTE[l.state] }); return }
    for (const e of l.entries) {
      const path = dir ? `${dir}/${e.name}` : e.name
      rows.push({ path, name: e.name, depth, kind: e.kind, link: e.isSymlink })
      if (e.kind === 'dir' && open.has(path)) walk(path, depth + 1)
    }
    if (l.truncated) rows.push({ path: dir + '/\0more', name: '', depth, kind: 'note', text: `${l.truncated} more not shown` })
  }
  walk('', 0)

  const top = lists['']
  if (!top) return <p className="muted small">Loading files…</p>
  if (top.state !== 'ok') return <p className="muted small">{NOTE[top.state]}</p>
  if (rows.length === 0) return <p className="muted small">No files</p>

  const nav = rows.filter((r) => r.kind !== 'note')
  const cur = nav.some((r) => r.path === focus) ? focus : nav[0]?.path
  const go = (r?: Row) => { if (r) { setFocus(r.path); document.getElementById('ti:' + r.path)?.focus() } }

  function onKey(e: React.KeyboardEvent, r: Row) {
    const i = nav.indexOf(r)
    const isOpen = open.has(r.path)
    const keys: Record<string, () => void> = {
      ArrowDown: () => go(nav[i + 1]),
      ArrowUp: () => go(nav[i - 1]),
      Home: () => go(nav[0]),
      End: () => go(nav[nav.length - 1]),
      ArrowRight: () => { if (r.kind === 'dir') isOpen ? go(nav[i + 1]) : toggle(r.path, true) },
      ArrowLeft: () => {
        if (r.kind === 'dir' && isOpen) return toggle(r.path, false)
        const parent = r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : null
        if (parent !== null) go(nav.find((n) => n.path === parent))
      },
      Enter: () => (r.kind === 'dir' ? toggle(r.path) : onOpenFile(r.path)),
      ' ': () => (r.kind === 'dir' ? toggle(r.path) : onOpenFile(r.path))
    }
    if (keys[e.key]) { e.preventDefault(); keys[e.key]() }
  }

  return (
    <ul role="tree" aria-label={`Files in ${repo}`} className="tree" ref={ref}>
      {rows.map((r) => r.kind === 'note' ? (
        <li role="none" key={r.path} className="tnote muted small" style={{ paddingLeft: 10 + r.depth * 14 }}>{r.text}</li>
      ) : (
        <li key={r.path} id={'ti:' + r.path} role="treeitem" aria-level={r.depth + 1}
          aria-expanded={r.kind === 'dir' ? open.has(r.path) : undefined}
          aria-selected={r.kind === 'file' ? selected === r.path : undefined}
          tabIndex={r.path === cur ? 0 : -1} className="titem" style={{ paddingLeft: 10 + r.depth * 14 }}
          onFocus={(e) => e.target === e.currentTarget && setFocus(r.path)}
          onKeyDown={(e) => e.target === e.currentTarget && onKey(e, r)}
          onClick={() => (r.kind === 'dir' ? toggle(r.path) : onOpenFile(r.path))}>
          <span className="tcaret" aria-hidden="true">{r.kind === 'dir' ? (open.has(r.path) ? '▾' : '▸') : ''}</span>
          <span className={r.kind === 'dir' ? 'tdir' : ''}>{r.name}</span>
          {r.link && <span className="faint" title="Symlink" aria-hidden="true"> ↗</span>}
        </li>
      ))}
    </ul>
  )
}
