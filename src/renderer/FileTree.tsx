import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DirListing, FileOpResult, GitFileStatus } from '../shared/types'
import { openable } from '../shared/openable'
import { fileIcon } from './fileIcon'
import { ask, isUnsaved } from './Unsaved'
import { pollFocused } from './util'

const api = window.agentControl

// One row of the tree, laid out like VS Code's Explorer (specs/file-explorer.md).
interface Row {
  id: string     // the path the row stands for; a compact `a/b/c` row keeps `a`
  path: string   // where its children are listed: `a/b/c` for that row
  name: string; depth: number; kind: 'dir' | 'file' | 'note'; link?: boolean; text?: string
  parent?: Row; pos: number; size: number
}
export interface TreeHandle { refresh(): void; collapseAll(): void; newEntry(kind: 'file' | 'dir'): void }

const NOTE: Record<string, string> = {
  gone: 'This folder is gone.', unreadable: "Can't read this folder", outside: "Can't show this: it points outside the repo.", invalid: "Can't read this folder"
}

const GIT_CLASS: Record<GitFileStatus, string> = { M: 'git-mod', R: 'git-mod', A: 'git-add', U: 'git-add', D: 'git-del', '!': 'git-del' }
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

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const moved = (p: string, from: string, to: string) => (p === from || p.startsWith(from + '/') ? to + p.slice(from.length) : p)
const FAILED: FileOpResult = { ok: false, message: "That didn't work." }

/** The name box for New File, New Folder and Rename (specs/file-explorer.md pass 2). Enter accepts, Esc cancels, clicking away accepts a valid changed name. */
function NameBox({ kind, initial, siblings, depth, onDone, onCancel }: { kind: 'file' | 'dir'; initial: string; siblings: string[]; depth: number; onDone(name: string, byKey: boolean): Promise<string | null>; onCancel(byKey: boolean): void /* byKey: left with Enter or Esc, not by clicking away */ }) {
  const [v, setV] = useState(initial)
  const [refused, setRefused] = useState('') // what main said
  const over = useRef(false)
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const dot = kind === 'file' ? initial.lastIndexOf('.') : -1
    box.current?.focus()
    box.current?.setSelectionRange(0, dot > 0 ? dot : initial.length) // the name without its extension
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const error = !v.trim() ? 'A file or folder name must be provided.'
    : /^[/\\]/.test(v) ? 'A file or folder name cannot start with a slash.'
    : v !== initial && siblings.includes(v) ? `A file or folder ${v} already exists at this location. Please choose a different name.`
    : initial && v.includes('/') ? `The name ${v} is not valid as a file or folder name. Please choose a different name.` : refused
  const warn = !error && v.split('/').some((x) => x !== x.trim()) ? 'Leading or trailing whitespace detected in file or folder name.' : ''
  const cancel = (byKey: boolean) => { if (!over.current) { over.current = true; onCancel(byKey) } }
  const submit = async (byKey: boolean) => {
    if (over.current || error) return
    if (v === initial) return cancel(byKey)
    over.current = true
    const m = await onDone(v, byKey)
    if (m) { over.current = false; setRefused(m); box.current?.focus() }
  }
  const [char, color] = kind === 'dir' ? [] : fileIcon(baseOf(v))
  return (
    <div className="titem tedit" style={{ paddingLeft: 8 + depth * 8 }}>
      {kind === 'dir' ? <span className="tcaret" aria-hidden="true"><ChevronIcon /></span> : <span className="ticon" aria-hidden="true" style={{ color }}>{char}</span>}
      <input ref={box} className="tinput" value={v} spellCheck={false} autoComplete="off" maxLength={1000}
        aria-label={initial ? `New name for ${initial}` : kind === 'dir' ? 'New folder name' : 'New file name'} aria-invalid={!!error} aria-describedby="tmsg"
        onChange={(e) => { setV(e.target.value); setRefused('') }}
        onBlur={() => (error || v === initial ? cancel(false) : void submit(false))}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.nativeEvent.isComposing) return // the key belongs to the input method
          if (e.key === 'Enter') { e.preventDefault(); void submit(true) }
          else if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); cancel(true) } // Esc only leaves the box
        }} />
      {(error || warn) && <div id="tmsg" role="alert" className={error ? 'tmsg err' : 'tmsg'}>{error || warn}</div>}
    </div>
  )
}

type Edit = { mode: 'file' | 'dir'; dir: string } | { mode: 'rename'; id: string }

export function FileTree({ root, repo, copy, selected, onOpenFile, gitStatus = {}, ref }: { root: string; repo: string; copy?: string /* list that copy's files */; selected: string | null; onOpenFile(path: string, byKey?: boolean): void; gitStatus?: Record<string, GitFileStatus>; ref?: React.Ref<TreeHandle> }) {
  const storeKey = `tree:${root}/${repo}/${copy ?? ''}` // open folders are remembered per project
  const [lists, setLists] = useState<Record<string, DirListing>>({})
  const [open, setOpen] = useState(() => readOpen(storeKey))
  const [focus, setFocus] = useState('')
  const [sel, setSel] = useState<Set<string>>(new Set()) // row ids; several with ⌘ or ⇧
  const anchor = useRef('')                                // where a ⇧ range starts
  const [edit, setEdit] = useState<Edit | null>(null)
  const [clip, setClip] = useState<{ paths: string[]; cut: boolean } | null>(null) // the tree's own clipboard, not the Mac's
  const [menu, setMenu] = useState<{ x: number; y: number; row: Row | null } | null>(null)
  const [drop, setDrop] = useState<string | undefined>(undefined) // folder row a drag would land in; '' = the top
  const [notice, setNotice] = useState('')
  const live = useRef(open)
  live.current = open
  const selNow = useRef(sel)
  selNow.current = sel
  const shown = useRef<string[]>([]) // every folder whose listing is on screen, re-listed by the poll and Refresh
  const reveal = useRef<string | null>(null) // the open file, until its row has been scrolled into view
  const want = useRef<{ paths: string[]; until: number; focus: boolean } | null>(null) // paths to select (and focus) once their rows are listed, after an operation
  const quiet = useRef<string | null>(null) // the previewed file's new path after a rename or move: the selection stays where the operation put it
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<Row[] | null>(null)
  const hover = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null)
  const typed = useRef({ text: '', at: 0 })
  const [, redraw] = useState(0)

  const load = useCallback((dir: string) =>
    api.listDir(root, repo, dir, copy).then((l) => setLists((s) => JSON.stringify(s[dir]) === JSON.stringify(l) ? s : { ...s, [dir]: l })).catch(() => setLists((s) => ({ ...s, [dir]: { state: 'unreadable' } }))),
  [root, repo, copy])
  const reload = () => ['', ...shown.current].forEach(load)

  // Top level on mount; folders on screen are re-listed on window focus (spec §7.5) and every few seconds, so new files show.
  useEffect(() => {
    load('')
    return pollFocused(() => ['', ...shown.current].forEach(load))
  }, [load])
  useEffect(() => { try { localStorage.setItem(storeKey, JSON.stringify([...open])) } catch { /* full or blocked: just not remembered */ } }, [open, storeKey])

  // The tree follows the open file: its folders open and its row is selected and focused.
  useEffect(() => {
    if (!selected) return
    if (quiet.current === selected) { quiet.current = null; return }
    reveal.current = selected
    // a row clicked open is selected already; by the time its file arrives the selection may have grown (⇧↑)
    if (!selNow.current.has(selected)) { setSel(new Set([selected])); setFocus(selected); anchor.current = selected }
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
  const refresh = () => { reload(); if (selected) { reveal.current = selected; openTo(selected) } redraw((n) => n + 1) }

  // ---- file operations (pass 2). Main does the work and the checking; here is only what the tree shows around it.
  const pick = (paths: string | string[], focus = true) => { want.current = { paths: [paths].flat(), until: Date.now() + 3000, focus }; redraw((n) => n + 1) }
  const run = async (op: Promise<FileOpResult>) => {
    setNotice('')
    const res = await op.catch(() => FAILED)
    reload()
    new Set((res.paths ?? []).map(parentOf)).forEach(load) // a closed folder that was listed before
    if (!res.ok) setNotice(res.message)
    return res
  }
  /** After a rename or move: open folders and the previewed file keep up with the new path. */
  const follow = (from: string, to: string) => {
    setOpen((s) => new Set([...s].map((d) => moved(d, from, to))))
    if (selected && moved(selected, from, to) !== selected) { quiet.current = moved(selected, from, to); onOpenFile(quiet.current) }
  }
  /** Unsaved edits in the preview would be lost with the file's old name, so it is saved or discarded first. */
  const held = (paths: string[]) => {
    if (!selected || !isUnsaved() || !paths.some((p) => selected === p || selected.startsWith(p + '/'))) return false
    setNotice(`Save or discard your changes to ${baseOf(selected)} first.`)
    return true
  }
  const startRename = (r: Row) => { setNotice(''); if (!held([r.path])) setEdit({ mode: 'rename', id: r.id }) }
  /** The rows a command on `r` acts on: the selection when `r` is part of it, without rows inside another picked one. */
  const picked = (r: Row) => {
    const rs = sel.size > 1 && sel.has(r.id) ? nav.filter((n) => sel.has(n.id)) : [r]
    return rs.filter((x) => !rs.some((o) => o !== x && x.path.startsWith(o.path + '/')))
  }
  const folderOf = (r: Row | null) => (!r ? '' : r.kind === 'dir' ? r.path : parentOf(r.path))
  const startNew = (mode: 'file' | 'dir', r: Row | null) => {
    setNotice('')
    const row = r && (r.kind === 'dir' ? r : r.parent)
    if (row) toggle(row, true)
    setEdit({ mode, dir: folderOf(r) })
  }
  const create = async (mode: 'file' | 'dir', dir: string, name: string, byKey: boolean) => {
    const res = await run(api.createEntry(root, repo, dir, name, name.endsWith('/') ? 'dir' : mode, copy))
    if (!res.ok && byKey) { setNotice(''); return res.message } // the name box shows it
    setEdit(null)
    if (!res.ok) return null // clicked away: the box goes, the message shows under the tree
    const made = res.paths[0]
    openTo(made); pick(made, byKey)
    if (mode === 'file' && !name.endsWith('/')) onOpenFile(made)
    return null
  }
  const rename = async (r: Row, name: string, byKey: boolean) => {
    const res = await run(api.renameEntry(root, repo, r.path, name, copy))
    if (!res.ok && byKey) { setNotice(''); return res.message } // the name box shows it
    setEdit(null)
    if (!res.ok) return null
    follow(r.path, res.paths[0])
    pick(res.paths[0], byKey)
    return null
  }
  const remove = async (r: Row) => {
    const rs = picked(r)
    if (held(rs.map((x) => x.path))) return
    const what = rs.length > 1 ? `these ${rs.length} items` : `'${baseOf(rs[0].path)}'${rs[0].kind === 'dir' ? ' and its contents' : ''}`
    if (!(await ask(`Are you sure you want to delete ${what}? You can restore from the Trash.`, ['Move to Trash']))) return go(r)
    const gone = (n: Row) => rs.some((x) => n.path === x.path || n.path.startsWith(x.path + '/'))
    const i = nav.indexOf(rs[rs.length - 1])
    const next = nav.slice(i + 1).find((n) => !gone(n)) ?? nav.slice(0, i).reverse().find((n) => !gone(n))
    const res = await run(api.trashEntries(root, repo, rs.map((x) => x.path), copy))
    if (res.ok && next) pick(next.path)
  }
  /** Move or copy `paths` into the folder `dest`, then select what landed there. */
  const moveInto = async (paths: string[], dest: string, asCopy: boolean) => {
    const from = asCopy ? paths : paths.filter((p) => parentOf(p) !== dest) // already there: nothing to move
    if (!from.length) return true
    if (!asCopy && held(from)) return false
    const res = await run(api.moveEntries(root, repo, from, dest, asCopy, copy))
    const done = res.paths ?? []
    if (!asCopy) done.forEach((to, i) => follow(from[i], to))
    if (done[0]) { openTo(done[0]); pick(done) }
    return res.ok
  }
  const paste = async (r: Row | null) => {
    if (!clip) return
    const self = r?.kind === 'dir' && clip.paths.includes(r.path) // pasted onto the copied folder itself: it lands beside it
    if (r?.kind === 'dir' && !self) toggle(r, true)
    await moveInto(clip.paths, self ? parentOf(r.path) : folderOf(r), !clip.cut)
    if (clip.cut) setClip(null) // done or not, a cut is used once
  }
  // Drag to move (⌥ copies). A drop on a file means its folder; on the space under the rows, the top.
  const landing = (r: Row | null, alt: boolean) => {
    const row = r && (r.kind === 'dir' ? r : r.parent ?? null), dest = row?.path ?? ''
    const ok = !!drag.current?.every((s) => s.path !== dest && !dest.startsWith(s.path + '/') && (alt || parentOf(s.path) !== dest))
    return { row, dest, ok }
  }
  const endDrag = () => { drag.current = null; setDrop(undefined); if (hover.current) { clearTimeout(hover.current.timer); hover.current = null } }
  const onDragOver = (e: React.DragEvent, r: Row | null) => {
    if (!drag.current) return // not one of the tree's own rows (a file from Finder, text)
    e.stopPropagation()
    const { row, ok } = landing(r, e.altKey)
    if (!ok) return setDrop(undefined)
    e.preventDefault()
    e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move'
    setDrop(row?.id ?? '')
    const closed = r && r.kind === 'dir' && !open.has(r.id) ? r : null
    if (hover.current && hover.current.id !== closed?.id) { clearTimeout(hover.current.timer); hover.current = null }
    if (closed && !hover.current) hover.current = { id: closed.id, timer: setTimeout(() => toggle(closed, true), 500) } // a folder opens when hovered
  }
  const onDrop = async (e: React.DragEvent, r: Row | null) => {
    if (!drag.current) return
    e.preventDefault(); e.stopPropagation()
    const rs = drag.current, alt = e.altKey, { dest, ok } = landing(r, alt)
    endDrag()
    if (!ok) return
    const what = rs.length > 1 ? `these ${rs.length} items` : `'${baseOf(rs[0].path)}'`
    if (!alt && !(await ask(`Are you sure you want to move ${what} into '${dest ? baseOf(dest) : repo}'?`, ['Move']))) return
    void moveInto(rs.map((x) => x.path), dest, alt)
  }
  const newEntry = (kind: 'file' | 'dir') => startNew(kind, nav.find((n) => n.id === focus) ?? null)
  useImperativeHandle(ref, () => ({ refresh, collapseAll, newEntry }))

  // Nested render so a pinned folder row (position: sticky) is released when its subtree ends.
  // `rows` stays the flat, visible-order list that keyboard navigation uses.
  const rows: Row[] = []
  const seen: string[] = [], missing: string[] = [], links: string[] = []
  let cur: string | undefined // roving tabindex target, known once rows are collected
  let lit: string | undefined // the folder whose indent guide stays lit: the focused row's
  const names = (dir: string) => { const l = own(lists, dir); return l?.state === 'ok' ? l.entries.map((e) => e.name) : [] }
  const walk = (dir: string, depth: number, parent?: Row): React.ReactNode[] => {
    const out: React.ReactNode[] = []
    const note = (key: string, text: string) => {
      rows.push({ id: key, path: key, name: '', depth, kind: 'note', text, pos: 0, size: 0 })
      out.push(<li role="none" key={key} className="tnote muted small" style={{ paddingLeft: 30 + depth * 8 }}>{text}</li>)
    }
    if (edit && edit.mode !== 'rename' && edit.dir === dir) {
      const mode = edit.mode
      out.push(<li role="none" key={'\0new'}><NameBox kind={mode} initial="" siblings={names(dir)} depth={depth} onDone={(n, byKey) => create(mode, dir, n, byKey)} onCancel={() => setEdit(null)} /></li>)
    }
    const l = own(lists, dir)
    if (!l) { if (dir) { missing.push(dir); note(dir + '/\0load', 'Loading…') } return out }
    if (l.state !== 'ok') { if (dir) note(dir + '/\0err', NOTE[l.state]); return out }
    if (dir) seen.push(dir)
    l.entries.forEach((e, i) => {
      const id = dir ? `${dir}/${e.name}` : e.name
      // Compact folders: a folder whose only entry is a folder shares its row, `a/b/c`.
      let path = id, name = e.name
      for (let c = own(lists, path); e.kind === 'dir' && c?.state === 'ok' && !c.truncated && c.entries.length === 1 && c.entries[0].kind === 'dir' && !c.entries[0].isSymlink /* a link can loop */ && !(edit && edit.mode !== 'rename' && edit.dir === path) /* a new entry goes in this one */; c = own(lists, path)) {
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
  const onRowClick = (e: React.MouseEvent, r: Row) => {
    if (e.metaKey) { anchor.current = r.id; return setSel((s) => { const n = new Set(s); n.has(r.id) ? n.delete(r.id) : n.add(r.id); return n }) }
    if (e.shiftKey) return setSel(range(r.id))
    setNotice('')
    setSel(new Set([r.id])); anchor.current = r.id
    if (r.kind === 'dir') toggle(r); else onOpenFile(r.id)
  }
  const item = (r: Row) => {
    const dir = r.kind === 'dir'
    if (edit?.mode === 'rename' && edit.id === r.id) return <NameBox kind={r.kind === 'dir' ? 'dir' : 'file'} initial={baseOf(r.path)} siblings={names(parentOf(r.path))} depth={r.depth} onDone={(n, byKey) => rename(r, n, byKey)} onCancel={(byKey) => { setEdit(null); if (byKey) pick(r.path) }} />
    const st = dir ? folderStatus(gitStatus, r.id) : own(gitStatus, r.id)
    const litAt = lit === undefined ? -1 : under(r, lit)
    const [char, color] = dir ? [] : fileIcon(r.name)
    const isCut = clip?.cut && clip.paths.some((p) => r.path === p || r.path.startsWith(p + '/'))
    const isDrop = drop !== undefined && drop !== '' && (r.id === drop || under(r, drop) >= 0)
    return (
      <div id={'ti:' + r.id} role="treeitem" aria-level={r.depth + 1} aria-setsize={r.size} aria-posinset={r.pos}
        aria-expanded={dir ? open.has(r.id) : undefined} aria-selected={sel.has(r.id)}
        tabIndex={r.id === cur ? 0 : -1} className={`titem ${dir ? 'tdirrow ' : ''}${isCut ? 'cut ' : ''}${isDrop ? 'drop ' : ''}${st ? gitClass(st) : ''}`} title={`${repo}/${r.path}`}
        style={{ paddingLeft: 8 + r.depth * 8, '--d': r.depth } as React.CSSProperties}
        draggable={!edit}
        onDragStart={(e) => {
          const rs = picked(r)
          drag.current = rs
          e.dataTransfer.effectAllowed = 'copyMove'
          e.dataTransfer.setData('text/plain', rs.map((x) => x.path).join('\n'))
          if (rs.length > 1) { // several rows drag as a count
            const tag = Object.assign(document.createElement('div'), { className: 'tdragtag', textContent: String(rs.length) })
            document.body.append(tag)
            e.dataTransfer.setDragImage(tag, 0, 0)
            setTimeout(() => tag.remove())
          }
        }}
        onDragEnd={endDrag} onDragOver={(e) => onDragOver(e, r)} onDrop={(e) => void onDrop(e, r)}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (!sel.has(r.id)) { setSel(new Set([r.id])); anchor.current = r.id } setFocus(r.id); setMenu({ x: e.clientX, y: e.clientY, row: r }) }}
        onFocus={(e) => e.target === e.currentTarget && setFocus(r.id)}
        onKeyDown={(e) => e.target === e.currentTarget && onKey(e, r)}
        onClick={(e) => onRowClick(e, r)}>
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
  /** The rows from the ⇧ anchor to `id`, in the order shown. */
  const range = (id: string) => {
    const a = nav.findIndex((n) => n.id === anchor.current), b = nav.findIndex((n) => n.id === id)
    return new Set(nav.slice(Math.min(a < 0 ? b : a, b), Math.max(a, b) + 1).map((n) => n.id))
  }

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
  // After an operation the keyboard goes to the row it made, or the one after what it removed.
  useEffect(() => {
    const w = want.current
    if (!w || edit) return
    // a path inside a compact row (`a/b` shown as one row) is that row
    const found = w.paths.map((p) => nav.find((n) => n.id === p || (p.startsWith(n.id + '/') && (n.path + '/').startsWith(p + '/'))))
    if (found.some((n) => !n)) { if (Date.now() >= w.until) want.current = null; return }
    want.current = null
    const ids = found.map((n) => n!.id)
    setSel(new Set(ids)); setFocus(ids[0]); anchor.current = ids[0]
    if (w.focus) document.getElementById('ti:' + ids[0])?.focus()
  })
  // The space under the rows belongs to the pane, not the list: a right-click or a drop there means the top folder.
  useEffect(() => {
    const pane = box.current?.closest<HTMLElement>('.files')
    if (!pane) return
    const free = (e: Event) => !(e.target as Element).closest?.('.tree, .ghead, .gitpanel, .tedit')
    const onMenu = (e: MouseEvent) => { if (free(e)) { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, row: null }) } }
    const over = (e: DragEvent) => { if (free(e)) onDragOver(e as unknown as React.DragEvent, null) }
    const dropped = (e: DragEvent) => { if (free(e)) void onDrop(e as unknown as React.DragEvent, null) }
    pane.addEventListener('contextmenu', onMenu); pane.addEventListener('dragover', over); pane.addEventListener('drop', dropped)
    return () => { pane.removeEventListener('contextmenu', onMenu); pane.removeEventListener('dragover', over); pane.removeEventListener('drop', dropped) }
  })
  // The right-click menu closes on a click anywhere, when the window loses focus, or on Esc (which then does nothing else).
  useEffect(() => {
    if (!menu) return
    const back = menu.row?.id
    const close = () => setMenu(null)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); if (back) document.getElementById('ti:' + back)?.focus() } }
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('click', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key, true) }
  }, [menu])

  const top = own(lists, '')
  const empty = edit ? null : !top ? 'Loading files…' : top.state !== 'ok' ? NOTE[top.state] : rows.length === 0 ? 'No files' : null

  const go = (r?: Row) => { if (r) { setFocus(r.id); document.getElementById('ti:' + r.id)?.focus() } }

  function onKey(e: React.KeyboardEvent, r: Row) {
    if (e.ctrlKey || e.altKey) return
    const i = nav.indexOf(r)
    const isOpen = open.has(r.id)
    const page = Math.max(1, Math.floor(((e.currentTarget.closest('.filesbody')?.clientHeight ?? 0) - 28) / 22) - 1)
    const act = () => { setSel(new Set([r.id])); anchor.current = r.id; if (r.kind === 'dir') toggle(r); else onOpenFile(r.id, true) }
    const extend = (n?: Row) => { if (n) { go(n); setSel(range(n.id)) } } // ⇧ with an arrow grows the selection
    const keys: Record<string, () => void> = e.metaKey ? {
      ArrowDown: act,
      ArrowLeft: () => { let t = r; while (t.parent) t = t.parent; collapseAll(); go(t) },
      Backspace: () => void remove(r),
      c: () => setClip({ paths: picked(r).map((x) => x.path), cut: false }),
      x: () => setClip({ paths: picked(r).map((x) => x.path), cut: true }),
      v: () => void paste(r),
      a: () => setSel(new Set(nav.map((n) => n.id)))
    } : e.shiftKey ? {
      ArrowDown: () => extend(nav[i + 1]),
      ArrowUp: () => extend(nav[i - 1])
    } : {
      ArrowDown: () => go(nav[i + 1]),
      ArrowUp: () => go(nav[i - 1]),
      Home: () => go(nav[0]),
      End: () => go(nav[nav.length - 1]),
      PageDown: () => go(nav[Math.min(nav.length - 1, i + page)]),
      PageUp: () => go(nav[Math.max(0, i - page)]),
      ArrowRight: () => { if (r.kind === 'dir') isOpen ? nav[i + 1]?.parent === r && go(nav[i + 1]) : toggle(r, true) },
      ArrowLeft: () => (r.kind === 'dir' && isOpen ? toggle(r, false) : go(r.parent)),
      Enter: () => startRename(r), // as in VS Code on a Mac; Space or ⌘↓ opens
      F2: () => startRename(r),
      ' ': act
    }
    if (keys[e.key]) { e.preventDefault(); return keys[e.key]() }
    if (e.key === 'Escape' && clip?.cut) { e.nativeEvent.stopPropagation(); return setClip(null) } // Esc first drops a pending cut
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

  // Right-click menu, in VS Code's order. A file has no New File or Paste; the space under the rows stands for the top folder.
  const m = menu?.row ?? null, inFolder = !m || m.kind === 'dir'
  const items: ([label: string, run: () => void, key?: string, off?: boolean] | null)[] = !menu ? [] : [
    ...(inFolder ? [['New File…', () => startNew('file', m)], ['New Folder…', () => startNew('dir', m)]] as [string, () => void][] : []),
    ['Reveal in Finder', () => void api.revealEntry(root, repo, m?.path ?? '', copy)],
    ...(m && m.kind === 'file' && openable(m.path) ? [['Open in default app', () => void api.openEntry(root, repo, m.path, copy)]] as [string, () => void][] : []),
    null,
    ...(m ? [['Cut', () => setClip({ paths: picked(m).map((x) => x.path), cut: true }), '⌘X'], ['Copy', () => setClip({ paths: picked(m).map((x) => x.path), cut: false }), '⌘C']] as [string, () => void, string][] : []),
    ...(inFolder ? [['Paste', () => void paste(m), '⌘V', !clip]] as [string, () => void, string, boolean][] : []),
    null,
    ['Copy Path', () => void api.copyEntryPath(root, repo, m?.path ?? '', false, copy)],
    ['Copy Relative Path', () => void api.copyEntryPath(root, repo, m?.path ?? '', true, copy)],
    ...(m ? [null, ['Rename…', () => startRename(m), '↵'], ['Delete', () => void remove(m), '⌘⌫']] as (null | [string, () => void, string])[] : [])
  ]

  return (
    <div ref={box}>
      {empty ? <p className="muted small">{empty}</p> : (
        <ul role="tree" aria-label={`Files in ${repo}`} aria-multiselectable="true" className={`tree${edit ? ' editing' : ''}${drop === '' ? ' droptop' : ''}`}
          onDragOver={(e) => onDragOver(e, null)} onDrop={(e) => void onDrop(e, null)} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(undefined) }}
          onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, row: null }) }}>{tree}</ul>
      )}
      {notice && <p role="alert" className="tnotice small">{notice}</p>}
      {menu && createPortal(
        <div role="menu" aria-label={m ? `Actions for ${baseOf(m.path)}` : `Actions for ${repo}`} className="ctxmenu tmenu"
          style={{ left: Math.min(menu.x, window.innerWidth - 230), top: Math.max(8, Math.min(menu.y, window.innerHeight - 30 * items.length - 16)) }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
            e.preventDefault()
            const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')], k = all.indexOf(document.activeElement as HTMLButtonElement)
            all[(k + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus()
          }}>
          {items.map((it, k) => it === null ? <hr key={k} /> : (
            <button key={it[0]} role="menuitem" autoFocus={k === 0} disabled={it[3]} onClick={() => { document.getElementById('ti:' + (m?.id ?? cur))?.focus(); it[1]() }}><span>{it[0]}</span>{it[2] && <span className="mkey" aria-hidden="true">{it[2]}</span>}</button>
          ))}
        </div>, document.body)}
    </div>
  )
}
