import { useEffect, useState } from 'react'
import type { EntryItem, Project } from '../shared/types'

const api = window.agentControl

// The Skills / Agents / Plugins page: one card per item, like the Projects tab (docs/api.md §2 listEntryItems).
export function Entry({ id, name, display, projects, onAllFiles, onOpen }: {
  id: string; name: string; display: string; projects: Project[] | null; onAllFiles(): void; onOpen(file: string | null): void
}) {
  const [items, setItems] = useState<EntryItem[] | null>(null)
  // Refetch on open and whenever the project list refreshes (window focus, folder change).
  useEffect(() => {
    let live = true
    api.listEntryItems(id).then((l) => live && setItems(l))
    return () => { live = false }
  }, [id, projects])

  const noun = id.slice(0, -1)
  return (
    <>
      <header className="boardhead">
        <div>
          <h1 id="board-h1" tabIndex={-1}>{name}</h1>
          <p className="sub">{items === null ? ' ' : `${items.length} ${items.length === 1 ? noun : id} in ${display}`}</p>
        </div>
        <button className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={onAllFiles}>All files</button>
      </header>
      <section className="lane">
        {items === null ? <p className="muted note">Loading {id}…</p>
          : items.length === 0 ? <p className="muted note">No {id} found in {display}.</p>
          : (
            <div className="grid projs">
              {items.map((it, i) => (
                <button className="proj" key={`${i}:${it.name}`} aria-label={`Open ${it.name}`} onClick={() => onOpen(it.file)}>
                  <span className="pname">{it.name}</span>
                  {it.description && <span className="desc clamp">{it.description}</span>}
                </button>
              ))}
            </div>
          )}
      </section>
    </>
  )
}
