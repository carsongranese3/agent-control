import { useEffect, useState } from 'react'
import type { Chat, Project, Root } from '../shared/types'
import type { Tab } from './App'
import { isNeeds, sameProject } from './util'

const api = window.agentControl
const STATE_NOTE = { missing: 'Folder not found', unreadable: "Can't read this folder" } as const

interface Props {
  tab: Tab
  hidden: boolean
  roots: Root[]
  projects: Project[]
  chats: Chat[]
  selRoot: string
  onSelRoot(id: string): void
  onOpenProject(root: string, repo: string): void
  onRootsChanged(): void
}

export function Sidebar({ tab, hidden, roots, projects, chats, selRoot, onSelRoot, onOpenProject, onRootsChanged }: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [note, setNote] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; root: Root } | null>(null)

  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(null), 6000)
    return () => clearTimeout(t)
  }, [note])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('click', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key) }
  }, [menu])

  const setOpen = (id: string, open: boolean) =>
    setCollapsed((s) => { const n = new Set(s); open ? n.delete(id) : n.add(id); return n })
  const allCollapsed = roots.length > 0 && roots.every((r) => collapsed.has(r.id))

  async function add() {
    setNote(null)
    const r = await api.addRoot()
    if (r.ok) {
      setOpen(r.value.root.id, true)
      onRootsChanged()
      if (!r.value.added) setTimeout(() => document.querySelector<HTMLElement>(`[data-root="${r.value.root.id}"]`)?.focus(), 50)
      return
    }
    const { code, message } = r.error
    if (code === 'CANCELLED') return
    setNote(code === 'ROOT_FORBIDDEN' ? "Can't use / or your home folder as a root."
      : code === 'ROOT_SAVE_FAILED' ? `Couldn't save roots: ${message}`
      : code === 'ROOT_UNREADABLE' ? "Can't read that folder." : message)
  }

  async function remove(root: Root) {
    setNote(null)
    setMenu(null)
    const r = await api.removeRoot(root.id)
    if (!r.ok) setNote(r.error.code === 'ROOT_SAVE_FAILED' ? `Couldn't save roots: ${r.error.message}` : r.error.message)
    else onRootsChanged()
  }

  const addBtn = <button className="btn ghost sbbtn" onClick={add}>Add root</button>

  return (
    <aside aria-label="Projects" className="sidebar" hidden={hidden}>
      <div className="sbhead">
        {addBtn}
        {tab === 'chats' && (
          <button className="btn ghost sbbtn" onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(roots.map((r) => r.id)))}>
            {allCollapsed ? 'Expand all' : 'Collapse all'}
          </button>
        )}
      </div>
      {note && <p className="note err pad" role="alert">{note}</p>}

      {roots.map((root) => {
        const open = !collapsed.has(root.id)
        const mine = projects.filter((p) => p.root === root.id)
        const ctx = (e: React.MouseEvent) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, root }) }
        const x = !root.isDefault && (
          <button className="x" aria-label={`Remove root ${root.display}`} onClick={() => remove(root)}>×</button>
        )
        if (tab === 'projects') return (
          <div className="rootrow" key={root.id} onContextMenu={ctx}>
            <button className="roothead" aria-label={`Show projects in ${root.display}`} aria-current={selRoot === root.id ? 'true' : undefined} onClick={() => onSelRoot(root.id)}>
              <span className="grow">{root.display}</span>
            </button>
            {x}
          </div>
        )
        return (
          <div role="group" aria-label={root.display} key={root.id}>
            <div className="rootrow" onContextMenu={ctx}>
              <button className="roothead" data-root={root.id} aria-expanded={open} onClick={() => setOpen(root.id, !open)}>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true" style={{ transform: open ? 'rotate(90deg)' : undefined }}><path d="M9 5l7 7-7 7" /></svg>
                <span className="grow">{root.display}</span>
              </button>
              {x}
            </div>
            {open && (root.state !== 'ok' ? <p className="muted small pad">{STATE_NOTE[root.state]}</p>
              : mine.length === 0 ? <p className="muted small pad">No repos found</p>
              : mine.map((p) => {
                const n = chats.filter((c) => sameProject(c, p.root, p.name))
                const needs = n.some(isNeeds)
                const color = needs ? 'var(--needs)' : n.length ? 'var(--working)' : '#3A3D46'
                return (
                  <button key={p.name} className="repo" aria-label={`Open ${p.name}`} onClick={() => onOpenProject(p.root, p.name)}>
                    <span className={`dot ${n.length && !needs ? 'pulse' : ''}`} style={{ background: color }} />
                    <span className="grow">{p.name}</span>
                    <span className="mono muted small">{n.length || ''}</span>
                  </button>
                )
              }))}
          </div>
        )
      })}

      {menu && (
        <div role="menu" aria-label="Root actions" className="ctxmenu" style={{ left: menu.x, top: menu.y }}>
          <button role="menuitem" disabled={menu.root.isDefault} autoFocus onClick={() => remove(menu.root)}>Remove root</button>
        </div>
      )}
    </aside>
  )
}
