import { useCallback, useEffect, useRef, useState } from 'react'
import type { GitHubList, GitHubRepo } from '../shared/types'
import { BackButton } from './ChatView'
import { vtName } from './util'

const api = window.agentControl

interface Props {
  active: boolean   // the GitHub tab, or a project view opened from it, is shown
  show: boolean     // the list itself is visible (active and no project view over it)
  rootDisplay: string
  list: string | null       // the GitHub List drilled into (kept in App so Back from a repo returns to it); null = the lists page
  onList(name: string | null): void
  onOpenProject(repo: string, vt: string): void
  onCloned(): void  // refresh() so Projects and the sidebar see the new project
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
function ago(ms: number): string {
  const s = Math.round((ms - Date.now()) / 1000)
  for (const [unit, n] of [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]] as const) {
    if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), unit)
  }
  return 'just now'
}

const blockedNote = (r: GitHubRepo, root: string) =>
  r.blocked === 'folder_exists' ? `A folder named ${r.name} is already in ${root}.`
    : r.blocked === 'hidden_name' ? "Can't clone: names starting with . are hidden here."
    : `${root} is missing or can't be used.`

export function GitHub({ active, show, rootDisplay, list: sel, onList, onOpenProject, onCloned }: Props) {
  const [list, setList] = useState<GitHubList | null>(null)
  const [okList, setOkList] = useState<Extract<GitHubList, { state: 'ok' }> | null>(null) // last good list; stays under an error banner
  const [busy, setBusy] = useState<Set<string>>(new Set())       // clones this window started (by nameWithOwner)
  const [failed, setFailed] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [live, setLive] = useState('')
  const seq = useRef(0)
  const seen = useRef(new Set<string>()) // failures that have been on screen; they go when you leave the tab, the rest stay

  const load = useCallback(async () => {
    const n = ++seq.current
    const r = await api.listGitHubRepos()
    if (n !== seq.current) return
    setList(r)
    if (r.state === 'ok') setOkList(r)
  }, [])

  // Opening the tab: re-list and forget old clone notes. Leaving it: forget failures you saw. Window focus: re-list, only while active.
  useEffect(() => {
    if (!active) return
    setNotes({})
    load()
    window.addEventListener('focus', load)
    return () => {
      window.removeEventListener('focus', load)
      const gone = new Set(seen.current)
      seen.current.clear()
      setFailed((f) => Object.fromEntries(Object.entries(f).filter(([id]) => !gone.has(id))))
    }
  }, [active, load])

  async function clone(r: GitHubRepo) {
    const id = r.nameWithOwner
    setFailed(({ [id]: _, ...f }) => f)
    seen.current.delete(id)
    setBusy((b) => new Set(b).add(id))
    const res = await api.cloneGitHubRepo(id)
    setBusy((b) => { const n = new Set(b); n.delete(id); return n })
    if (res.ok) {
      const { desktop, desktopMessage } = res.value
      setNotes((n) => ({ ...n, [id]: desktop === 'opened' ? 'Cloned and added to GitHub Desktop.'
        : desktop === 'not_installed' ? "Cloned. GitHub Desktop isn't installed, so it wasn't added there."
        : `Cloned. Couldn't open GitHub Desktop: ${desktopMessage ?? 'unknown error'}.` }))
      setLive(`Cloned ${r.name}`)
      onCloned()
      await load()
      setTimeout(() => document.getElementById(`gh-${r.name}`)?.focus())
    } else if (res.error.code !== 'CLONE_IN_PROGRESS' && res.error.code !== 'CLONE_CANCELLED') {
      setFailed((f) => ({ ...f, [id]: res.error.message }))
      setLive(`Clone of ${r.name} failed`)
      load() // TARGET_EXISTS, UNKNOWN_GITHUB_REPO and the rest: marks may have changed
    } else load()
  }

  const card = (r: GitHubRepo) => {
    const id = r.nameWithOwner
    const cloning = busy.has(id) || r.cloning
    const markSeen = () => { if (failed[id]) seen.current.add(id) }
    const pills = (
      <span className="pills">
        {r.isPrivate && <span className="pill">private</span>}
        {r.isFork && <span className="pill">fork</span>}
        {r.isArchived && <span className="pill">archived</span>}
        {r.local !== null && <span className="pill">local</span>}
      </span>
    )
    const body = (
      <>
        <span className="pname">{r.name}</span>
        {pills}
        {r.description && <span className="desc ghdesc">{r.description}</span>}
        <span className="mono muted">{r.pushedAt ? `pushed ${ago(r.pushedAt)}` : 'never pushed'}</span>
      </>
    )
    if (r.local !== null) {
      const vt = vtName('proj', `default-${r.local}`)
      return (
        <button key={r.nameWithOwner} id={`gh-${r.name}`} className="proj ghcard" aria-label={`Open ${r.name}`} style={{ viewTransitionName: vt }}
          onClick={() => onOpenProject(r.local!, vt)}>
          {body}
          {notes[id] && <span className="muted small">{notes[id]}</span>}
        </button>
      )
    }
    return (
      <article key={r.nameWithOwner} className="proj ghcard" aria-busy={cloning || undefined}>
        {body}
        {r.blocked ? <p className="muted small ghnote" ref={markSeen}>{blockedNote(r, rootDisplay)}</p> : (
          <button className="btn ghost solid ghclone" disabled={cloning} aria-label={cloning ? `Cloning ${r.name}` : `Clone ${r.name}`} onClick={() => clone(r)}>
  {cloning ? 'Cloning…' : 'Clone'}
          </button>
        )}
        {failed[id] && !r.blocked && <p className="small ghfail" role="alert" ref={markSeen}>Clone failed: {failed[id]}</p>}
      </article>
    )
  }

  if (!show) return null

  const shown = list?.state === 'ok' || list?.state === 'error' ? okList : null
  const stale = shown?.repos
  const byId = new Map((stale ?? []).map((r) => [r.nameWithOwner, r]))
  const starred = (shown?.lists ?? []).map((l) => [l.name, l.repos.flatMap((id) => byId.get(id) ?? [])] as const).filter(([, r]) => r.length)
  const listed = new Set(starred.flatMap(([, rs]) => rs))
  const unlisted = (stale ?? []).filter((r) => !listed.has(r))
  // With non-empty lists the tab opens on All repos, then one card per list; a repo in two lists is in both.
  const sections = starred.length ? [['All repos', stale!] as [string, GitHubRepo[]], ...starred.map(([n, r]) => [n, r] as [string, GitHubRepo[]]), ...(unlisted.length ? [['Not in a list', unlisted] as [string, GitHubRepo[]]] : [])] : null
  const cur = sections?.find(([t]) => t === sel)
  const repoCount = (n: number) => (n === 1 ? '1 repo' : `${n} repos`)
  const sub = list === null ? 'Loading your GitHub repos…'
    : list.state === 'ok' && list.repos.length === 0 ? 'No repos on your GitHub account.'
    : cur ? `${repoCount(cur[1].length)} · ${cur[1].filter((r) => r.local !== null).length} local`
    : stale?.length ? `${repoCount(stale.length)} · ${shown!.owner} · ${stale.filter((r) => r.local !== null).length} local` : ''

  return (
    <>
      <header className="boardhead">
        <div>
          <h1 id="board-h1" tabIndex={-1}>{cur ? cur[0] : 'GitHub'}</h1>
          {sub && <p className="sub">{sub}</p>}
        </div>
        {cur && <div style={{ alignSelf: 'flex-start' }}><BackButton label="All lists" onClick={() => onList(null)} /></div>}
        {list?.state === 'gh_missing' && <p className="banner warn" role="status">GitHub CLI (<code>gh</code>) not found. Install it (<code className="mono">brew install gh</code>), run <code className="mono">gh auth login</code> in a terminal, then come back to this window.</p>}
        {list?.state === 'signed_out' && <p className="banner warn" role="status">You're not signed in to the GitHub CLI. Run <code className="mono">gh auth login</code> in a terminal, then come back to this window.</p>}
        {list?.state === 'error' && (
          <p className="banner warn ghbanner" role="status">
            <span>Couldn't load your GitHub repos: {list.message}</span>
            <button className="btn ghost" onClick={load}>Retry</button>
          </p>
        )}
      </header>
      <p className="sr" role="status" aria-live="polite">{live}</p>
      <section className="lane">
        {list === null ? (
          <div className="grid projs" aria-busy="true" aria-label="Loading repos">
            {Array.from({ length: 6 }, (_, i) => <div key={i} className="proj skel" aria-hidden="true" />)}
          </div>
        ) : stale?.length ? (
          cur ? <div className="grid projs">{cur[1].map((r) => card(r))}</div>
          : sections ? (
            <div className="grid projs">
              {sections.map(([title, repos], i) => (
                <button className="proj" key={i} aria-label={`Open list ${title}`} onClick={() => onList(title)}>
                  <span className="pname">{title}</span>
                  <span className="desc">{repoCount(repos.length)} · {repos.filter((r) => r.local !== null).length} local</span>
                  {repos.some((r) => failed[r.nameWithOwner] && !r.blocked) && <span className="small ghfail">Clone failed</span>}
                </button>
              ))}
            </div>
          ) : (
            <div className="grid projs">{stale.map((r) => card(r))}</div>
          )
        ) : null}
      </section>
    </>
  )
}
