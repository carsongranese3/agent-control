import { useEffect, useState } from 'react'
import type { EntryItem, Project } from '../shared/types'
import { BackButton } from './ChatView'

const api = window.agentControl

// The Skills / Agents / Plugins page: one card per item, like the Projects tab (docs/api.md §2 listEntryItems).
// Agents with team subfolders get a teams page first; `team` (kept in App so Back from an opened agent returns to it) picks one team's list.
export function Entry({ id, name, display, projects, team, onTeam, onAllFiles, onOpen }: {
  id: string; name: string; display: string; projects: Project[] | null; team: string | null; onTeam(t: string | null): void
  onAllFiles(): void; onOpen(file: string | null): void
}) {
  const [items, setItems] = useState<EntryItem[] | null>(null)
  // Refetch on open and whenever the project list refreshes (window focus, folder change).
  useEffect(() => {
    let live = true
    api.listEntryItems(id).then((l) => live && setItems(l))
    return () => { live = false }
  }, [id, projects])

  const noun = id.slice(0, -1)
  const isShared = (g: string | null) => g?.toLowerCase() === 'shared'
  const teams = items && id === 'agents' ? [...new Set(items.flatMap((i) => i.group ? [i.group] : []))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })) : []
  const inTeam = (t: string) => (items ?? []).filter((i) => i.group === t || (!isShared(t) && isShared(i.group)))
  const plural = (n: number) => `${n} ${n === 1 ? 'agent' : 'agents'}`

  if (items && team && teams.includes(team)) {
    const list = inTeam(team)
    return (
      <>
        <header className="boardhead">
          <div>
            <h1 id="board-h1" tabIndex={-1}>{team}</h1>
            <p className="sub">{plural(list.length)} in {display}/{team}</p>
          </div>
          <div style={{ alignSelf: 'flex-start' }}><BackButton label="All agents" onClick={() => onTeam(null)} /></div>
        </header>
        <section className="lane">
          <div className="grid projs">
            {list.map((it, i) => (
              <button className="proj" key={`${i}:${it.name}`} aria-label={`Open ${it.name}`} onClick={() => onOpen(it.file)}>
                <span className="pname">{it.name}</span>
                {isShared(it.group) && !isShared(team) && <span className="pills"><span className="pill">shared</span></span>}
                {it.description && <span className="desc clamp">{it.description}</span>}
              </button>
            ))}
          </div>
        </section>
      </>
    )
  }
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
              {teams.map((t) => (
                <button className="proj" key={`team:${t}`} aria-label={`Open ${t}`} onClick={() => onTeam(t)}>
                  <span className="pname">{t}</span>
                  <span className="desc">{plural(inTeam(t).length)}</span>
                </button>
              ))}
              {items.filter((it) => !it.group).map((it, i) => (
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
