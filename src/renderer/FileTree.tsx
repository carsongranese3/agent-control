import { useCallback, useEffect, useRef, useState } from 'react'
import type { DirListing, GitFileStatus } from '../shared/types'
import { pollFocused } from './util'

const api = window.agentControl

interface Row { path: string; name: string; depth: number; kind: 'dir' | 'file' | 'note'; link?: boolean; text?: string }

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

export function FileTree({ root, repo, selected, onOpenFile, gitStatus = {} }: { root: string; repo: string; selected: string | null; onOpenFile(path: string, byKey?: boolean): void; gitStatus?: Record<string, GitFileStatus> }) {
  const [lists, setLists] = useState<Record<string, DirListing>>({})
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [focus, setFocus] = useState('')
  const live = useRef({ open, lists })
  live.current = { open, lists }
  const ref = useRef<HTMLUListElement>(null)

  const load = useCallback((dir: string) =>
    api.listDir(root, repo, dir).then((l) => setLists((s) => JSON.stringify(s[dir]) === JSON.stringify(l) ? s : { ...s, [dir]: l })).catch(() => setLists((s) => ({ ...s, [dir]: { state: 'unreadable' } }))),
  [root, repo])

  // Top level on mount; expanded dirs are re-listed on window focus (spec §7.5) and every few seconds, so new files show.
  useEffect(() => {
    load('')
    return pollFocused(() => ['', ...live.current.open].forEach(load))
  }, [load])

  const toggle = (path: string, to?: boolean) => {
    const isOpen = live.current.open.has(path)
    const next = to ?? !isOpen
    if (next === isOpen) return
    setOpen((s) => { const n = new Set(s); next ? n.add(path) : n.delete(path); return n })
    if (next) load(path)
  }

  // Nested render so a pinned folder row (position: sticky) is released when its subtree ends.
  // `rows` stays the flat, visible-order list that keyboard navigation uses.
  const rows: Row[] = []
  let cur: string | undefined // roving tabindex target, known once rows are collected
  const walk = (dir: string, depth: number): React.ReactNode[] => {
    const out: React.ReactNode[] = []
    const note = (key: string, text: string) => {
      rows.push({ path: key, name: '', depth, kind: 'note', text })
      out.push(<li role="none" key={key} className="tnote muted small" style={{ paddingLeft: 10 + depth * 14 }}>{text}</li>)
    }
    const l = lists[dir]
    if (!l) { if (dir) note(dir + '/\0load', 'Loading…'); return out }
    if (l.state !== 'ok') { if (dir) note(dir + '/\0err', NOTE[l.state]); return out }
    for (const e of l.entries) {
      const path = dir ? `${dir}/${e.name}` : e.name
      const r: Row = { path, name: e.name, depth, kind: e.kind, link: e.isSymlink }
      rows.push(r)
      const isOpen = e.kind === 'dir' && open.has(path)
      out.push(
        <li role="none" key={path}>
          {item(r)}
          {isOpen && <ul role="group">{walk(path, depth + 1)}</ul>}
        </li>
      )
    }
    if (l.truncated) note(dir + '/\0more', `${l.truncated} more not shown`)
    return out
  }
  const item = (r: Row) => {
    const st = r.kind === 'dir' ? folderStatus(gitStatus, r.path) : gitStatus[r.path]
    return (
      <div id={'ti:' + r.path} role="treeitem" aria-level={r.depth + 1}
        aria-expanded={r.kind === 'dir' ? open.has(r.path) : undefined}
        aria-selected={r.kind === 'file' ? selected === r.path : undefined}
        tabIndex={r.path === cur ? 0 : -1} className={`titem ${r.kind === 'dir' ? 'tdirrow ' : ''}${st ? gitClass(st) : ''}`}
        style={{ paddingLeft: 10 + r.depth * 14, '--d': r.depth } as React.CSSProperties}
        onFocus={(e) => e.target === e.currentTarget && setFocus(r.path)}
        onKeyDown={(e) => e.target === e.currentTarget && onKey(e, r)}
        onClick={() => (r.kind === 'dir' ? toggle(r.path) : onOpenFile(r.path))}>
        <span className="tcaret" aria-hidden="true">{r.kind === 'dir' ? '>' : ''}</span>
        <span className={r.kind === 'dir' ? 'tname tdir' : 'tname'}>{r.name}</span>
        {r.link && <span className="faint" title="Symlink" aria-hidden="true"> ↗</span>}
        {r.kind === 'file' && st && <span className="tstat" aria-hidden="true">{st}</span>}
      </div>
    )
  }
  walk('', 0) // first pass collects `rows`; the second renders with `cur` known
  let nav = rows.filter((r) => r.kind !== 'note')
  cur = nav.some((r) => r.path === focus) ? focus : nav[0]?.path
  rows.length = 0
  const tree = walk('', 0)
  nav = rows.filter((r) => r.kind !== 'note') // same row objects the handlers close over

  const top = lists['']
  if (!top) return <p className="muted small">Loading files…</p>
  if (top.state !== 'ok') return <p className="muted small">{NOTE[top.state]}</p>
  if (rows.length === 0) return <p className="muted small">No files</p>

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
      Enter: () => (r.kind === 'dir' ? toggle(r.path) : onOpenFile(r.path, true)),
      ' ': () => (r.kind === 'dir' ? toggle(r.path) : onOpenFile(r.path, true))
    }
    if (keys[e.key]) { e.preventDefault(); keys[e.key]() }
  }

  return <ul role="tree" aria-label={`Files in ${repo}`} className="tree" ref={ref}>{tree}</ul>
}
