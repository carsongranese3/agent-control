import { useEffect, useState } from 'react'
import type { EntryItem, Project, Root } from '../shared/types'
import { BackButton } from './ChatView'
import { RunIn } from './Search'
import { skillPrompt } from './util'

const api = window.agentControl

// The HQ / Skills / Agents / Plugins page: one card per item, like the Projects tab (docs/api.md §2 listEntryItems).
// Agents with team subfolders get a teams page first; `team` (kept in App so Back from an opened agent returns to it) picks one team's list.
// HQ: an "All of HQ" card first, then one card per area; Run checkup starts an HQ chat running /checkup.
export function Entry({ id, name, display, projects, team, onTeam, onAllFiles, onOpen, onCheckup, roots, noClaude, onRun }: {
  id: string; name: string; display: string; projects: Project[] | null; team: string | null; onTeam(t: string | null): void
  onAllFiles(): void; onOpen(file: string | null, name: string): void; onCheckup?(): void
  roots: Root[]; noClaude: boolean; onRun(root: string, repo: string, prompt: string): void
}) {
  const [items, setItems] = useState<EntryItem[] | null>(null)
  const [run, setRun] = useState<string | null>(null) // the skill whose Run in… list is open
  // Refetch on open and whenever the project list refreshes (window focus, folder change).
  useEffect(() => {
    let live = true
    api.listEntryItems(id).then((l) => live && setItems(l))
    return () => { live = false }
  }, [id, projects])

  const hq = id === 'hq'
  const [noun, nouns] = hq ? ['area', 'areas'] : [id.slice(0, -1), id]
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
              <button className="proj" key={`${i}:${it.name}`} aria-label={`Open ${it.name}`} onClick={() => onOpen(it.file, it.name)}>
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
          <p className="sub">{items === null ? ' ' : `${items.length} ${items.length === 1 ? noun : nouns} in ${display}`}</p>
        </div>
        {hq ? <button className="btn ghost" style={{ alignSelf: 'flex-start' }} title="Start an HQ chat that runs /checkup" onClick={onCheckup}>Run checkup</button>
          : <button className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={onAllFiles}>All files</button>}
      </header>
      <section className="lane">
        {items === null ? <p className="muted note">Loading {nouns}…</p>
          : items.length === 0 && !hq ? <p className="muted note">No {nouns} found in {display}.</p>
          : (
            <div className="grid projs">
              {hq && (
                <button className="proj" aria-label="Open all of HQ" onClick={onAllFiles}>
                  <span className="pname">All of HQ</span>
                  <span className="desc">Every area and file in {display}</span>
                </button>
              )}
              {teams.map((t) => (
                <button className="proj" key={`team:${t}`} aria-label={`Open ${t}`} onClick={() => onTeam(t)}>
                  <span className="pname">{t}</span>
                  <span className="desc">{plural(inTeam(t).length)}</span>
                </button>
              ))}
              {items.filter((it) => !it.group).map((it, i) => {
                const card = (
                  <button className="proj" key={`${i}:${it.name}`} aria-label={`Open ${it.name}`} onClick={() => onOpen(it.file, it.name)}>
                    <span className="pname">{it.name}</span>
                    {it.description && <span className="desc clamp">{it.description}</span>}
                  </button>
                )
                // Run in… (round five F2): skills only, never agents; a button can't sit inside the card's own button
                return id !== 'skills' || noClaude || !skillPrompt(it.name) ? card : (
                  <div className="runcard" key={`${i}:${it.name}`}>
                    {card}
                    <button className="btn ghost" aria-label={`Run ${it.name} in…`} aria-haspopup="dialog" title={`Start a chat that runs /${it.name}`} onClick={() => setRun(it.name)}>Run in…</button>
                  </div>
                )
              })}
            </div>
          )}
      </section>
      {run && <RunIn skill={run} projects={projects ?? []} roots={roots} onClose={() => setRun(null)} onPick={(root, repo) => onRun(root, repo, skillPrompt(run)!)} />}
    </>
  )
}
