import { useCallback, useEffect, useState } from 'react'
import type { GitChange, GitCommit, GitState } from '../shared/types'
import { ChevronIcon, gitClass } from './FileTree'
import { pollFocused } from './util'

const api = window.agentControl
const drafts = new Map<string, string>() // `${root}/${repo}` -> its unsent commit message, until quit

/** Git state for the project view: on mount, on window focus, every 5s while focused, and on demand. */
export function useGit(root: string, repo: string, copy?: string) {
  const [git, setGit] = useState<GitState | null>(null)
  const refresh = useCallback(() => api.gitStatus(root, repo, copy).then(setGit).catch(() => setGit({ state: 'unavailable' })), [root, repo, copy])
  useEffect(() => {
    setGit(null)
    refresh()
    return pollFocused(refresh)
  }, [refresh])
  return { git, refresh }
}

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const dir = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

export function Chevron({ open }: { open: boolean }) {
  return <span className="tcaret chev" data-open={open} aria-hidden="true"><ChevronIcon /></span>
}

function refPills(refs: string[], branch: string | null) {
  return refs.map((r) => {
    const head = r.startsWith('HEAD -> ')
    const name = head ? r.slice(8) : r
    return { name, local: head || name === branch }
  })
}

function Graph({ commits, branch }: { commits: GitCommit[]; branch: string | null }) {
  if (commits.length === 0) return <p className="muted small gpad">No commits yet.</p>
  return (
    <ol className="graph" aria-label="Commits">
      {commits.map((c, i) => (
        <li key={c.hash} className={i === 0 ? 'gc head' : 'gc'} title={`${c.author}, ${c.date.slice(0, 10)}`}>
          <span className="gdot" aria-hidden="true" />
          <span className="gsubj">{c.subject}</span>
          {refPills(c.refs, branch).map((r) => <span key={r.name} className={r.local ? 'gpill local' : 'gpill'}>{r.name}</span>)}
        </li>
      ))}
    </ol>
  )
}

/** A Changes row's element id: closing its diff goes back to it. */
export const changeId = (path: string, staged: boolean) => `gc:${staged ? 's' : 'w'}:${path}`

export function GitPanel({ root, repo, copy, git, refresh, onOpenDiff, onOpenAll }: {
  root: string; repo: string; copy?: string /* a chat's own copy: commits there, never pushes */; git: GitState | null; refresh(): void; onOpenDiff(path: string, staged: boolean, fromKey: boolean): void; onOpenAll(): void
}) {
  const [open, setOpen] = useState(false)
  const [changesOpen, setChangesOpen] = useState(true)
  const [graphOpen, setGraphOpen] = useState(true)
  const draft = copy ? `${root}/${repo}/${copy}` : `${root}/${repo}`
  const [message, setText] = useState(() => drafts.get(draft) ?? '')
  const setMessage = (m: string) => { drafts.set(draft, m); setText(m) }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!git || git.state === 'gone' || git.state === 'invalid') return null
  if (git.state !== 'ok' && git.state === 'not-git') return <section className="gitpanel" aria-label="Source control"><p className="muted small gpad">Not a git repository</p></section>
  if (git.state !== 'ok') return <section className="gitpanel" aria-label="Source control"><p className="muted small gpad">Git isn't available</p></section>

  const hasChanges = git.changes.length > 0
  const publish = !copy && !hasChanges && !git.upstream && !!git.branch && git.hasRemote // a copy's way out is Merge
  const push = !copy && !hasChanges && !publish && git.ahead > 0
  const staged = git.changes.filter((c) => c.staged).length // gitCommit takes only these if there are any, else everything
  const label = hasChanges ? (staged ? `Commit ${staged} staged` : `Commit all ${git.changes.length}`) : publish ? 'Publish Branch' : push ? `Push ↑${git.ahead}` : 'Commit'
  const disabled = busy || (!hasChanges && !publish && !push) || (hasChanges && !message.trim())

  async function run() {
    if (disabled) return
    setBusy(true); setError(null)
    try {
      const res = hasChanges ? await api.gitCommit(root, repo, message, copy) : await api.gitPush(root, repo)
      if (res.ok) { if (hasChanges) setMessage('') } else setError(res.message)
    } catch { setError('Git failed to run.') }
    setBusy(false)
    refresh()
  }

  const onChange = (c: GitChange) => (
    <li key={`${c.path}:${c.staged}`}>
      <button id={changeId(c.path, c.staged)} className={`gchange ${gitClass(c.status)}`} onClick={(e) => onOpenDiff(c.path, c.staged, e.detail === 0)}
        title={c.path} aria-label={`${c.path}, ${c.status}${c.staged ? ', staged' : ''}`}>
        <span className="gname">{base(c.path)}</span>
        {dir(c.path) && <span className="gdir">{dir(c.path)}</span>}
        <span className="tstat" aria-hidden="true">{c.staged && <span className="pill tag">staged</span>} {c.status}</span>
      </button>
    </li>
  )

  return (
    <section className={`gitpanel${open ? ' open' : ''}`} aria-label="Source control">
      {/* the inner div grows with the content, which is what lets the sticky header ride the whole scroll */}
      <div>
      <h2 className="ghead"><button aria-expanded={open} onClick={() => setOpen(!open)}><Chevron open={open} />Source control</button></h2>
      {open && (
        <div className="gbody">
          <h3 className="gsec"><button aria-expanded={changesOpen} onClick={() => setChangesOpen(!changesOpen)}>
            <Chevron open={changesOpen} />Changes</button>
            {hasChanges && <span className="gcount">{git.changes.length}</span>}
          </h3>
          {changesOpen && (
            <>
              <div className="gcommit">
                <label className="sr" htmlFor="git-msg">Commit message</label>
                <textarea id="git-msg" className="field" rows={2} value={message} disabled={busy}
                  placeholder={`Message (⌘Enter to commit on "${git.branch ?? 'detached HEAD'}")`}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run() }
                    // Esc here blurs only; stop it reaching the window's "Back" handler.
                    else if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); e.currentTarget.blur() }
                  }} />
                <button className="btn gbtn" disabled={disabled} onClick={run}>{busy ? 'Working…' : label}</button>
                {error && <p role="alert" className="gerr">{error}</p>}
              </div>
              {hasChanges && <button className="btn ghost gall" title="Every uncommitted change as one diff" onClick={onOpenAll}>All changes</button>}
              {hasChanges ? <ul className="gchanges">{git.changes.map(onChange)}</ul> : <p className="muted small gpad">No changes.</p>}
            </>
          )}
          <h3 className="gsec"><button aria-expanded={graphOpen} onClick={() => setGraphOpen(!graphOpen)}><Chevron open={graphOpen} />Graph</button></h3>
          {graphOpen && <Graph commits={git.commits} branch={git.branch} />}
        </div>
      )}
      </div>
    </section>
  )
}
