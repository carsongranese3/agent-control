import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { GitChange, GitCommit, GitState } from '../shared/types'
import { ChevronIcon, gitClass } from './FileTree'
import { ask } from './Unsaved'
import { pollFocused } from './util'

const api = window.agentControl
const drafts = new Map<string, string>() // `${root}/${repo}` -> its unsent commit message, until quit
let reveal = '' // `${root}/${repo}` whose Source control opens next (Commit them first)
/** Opens that project's own Source control (not a copy's), now or as soon as it is on screen. */
export function revealGit(root: string, repo: string) { reveal = `${root}/${repo}`; window.dispatchEvent(new Event('ac:git')) }
type RowMenu = { x: number; y: number; name: string; back: string; items: [label: string, run: () => void][] }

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

/** A Graph row's element id: its menu's Esc goes back to it. */
const commitId = (hash: string) => `gh:${hash}`

function Graph({ commits, branch, onOpen, onMenu }: { commits: GitCommit[]; branch: string | null; onOpen(c: GitCommit): void; onMenu(e: React.MouseEvent, c: GitCommit): void }) {
  if (commits.length === 0) return <p className="muted small gpad">No commits yet.</p>
  return (
    <ol className="graph" aria-label="Commits">
      {commits.map((c, i) => (
        <li key={c.hash} className={i === 0 ? 'gc head' : 'gc'} title={`${c.author}, ${c.date.slice(0, 10)}`}>
          <button id={commitId(c.hash)} aria-label={`${c.subject}, commit ${c.hash.slice(0, 7)}`} onClick={() => onOpen(c)} onContextMenu={(e) => onMenu(e, c)}>
            <span className="gdot" aria-hidden="true" />
            <span className="gsubj">{c.subject}</span>
            {refPills(c.refs, branch).map((r) => <span key={r.name} className={r.local ? 'gpill local' : 'gpill'}>{r.name}</span>)}
          </button>
        </li>
      ))}
    </ol>
  )
}

/** A Changes row's element id: closing its diff goes back to it. */
export const changeId = (path: string, staged: boolean) => `gc:${staged ? 's' : 'w'}:${path}`

export function GitPanel({ root, repo, copy, git, refresh, onOpenDiff, onOpenAll, onOpenCommit }: {
  root: string; repo: string; copy?: string /* a chat's own copy: commits there, never pushes */; git: GitState | null; refresh(): void; onOpenDiff(path: string, staged: boolean, fromKey: boolean): void; onOpenAll(): void; onOpenCommit(c: GitCommit): void
}) {
  const [open, setOpen] = useState(false)
  const [changesOpen, setChangesOpen] = useState(true)
  const [graphOpen, setGraphOpen] = useState(true)
  const draft = copy ? `${root}/${repo}/${copy}` : `${root}/${repo}`
  const [message, setText] = useState(() => drafts.get(draft) ?? '')
  const setMessage = (m: string) => { drafts.set(draft, m); setText(m) }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [menu, setMenu] = useState<RowMenu | null>(null)
  useEffect(() => {
    if (copy) return
    const show = () => { if (reveal === `${root}/${repo}`) { reveal = ''; setOpen(true); setChangesOpen(true) } }
    show()
    window.addEventListener('ac:git', show)
    return () => window.removeEventListener('ac:git', show)
  }, [root, repo, copy])
  // The right-click menu closes like the Files tree's: a click anywhere, the window losing focus, or Esc (which then does nothing else).
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); document.getElementById(menu.back)?.focus() } }
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('click', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key, true) }
  }, [menu])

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

  /** Pull and Discard: run, show what git said, reread. */
  async function act(call: () => Promise<{ ok: true } | { ok: false; message: string }>) {
    if (busy) return
    setBusy(true); setError(null)
    const res = await call().catch(() => ({ ok: false as const, message: 'Git failed to run.' }))
    if (!res.ok) setError(res.message)
    setBusy(false)
    refresh()
  }
  const changes = git.changes
  async function discard(c: GitChange) {
    const fresh = changes.some((x) => x.path === c.path && (x.status === 'U' || x.status === 'A' || x.status === 'R')) // no committed version under this name: main moves it to the Trash
    // control and bidi characters written out, so a file's name can't disguise which file this is
    const name = c.path.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
    if (await ask(fresh ? `Discard ${name}? It moves to the Trash.` : `Discard changes to ${name}? This can't be undone.`, ['Discard']) !== 'Discard') return
    void act(() => api.gitDiscard(root, repo, c.path, copy))
  }
  const openMenu = (e: React.MouseEvent, name: string, back: string, items: RowMenu['items']) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, name, back, items }) }

  const onChange = (c: GitChange) => (
    <li key={`${c.path}:${c.staged}`} className="gcrow" onContextMenu={(e) => openMenu(e, base(c.path), changeId(c.path, c.staged), [['Discard changes', () => void discard(c)]])}>
      <button id={changeId(c.path, c.staged)} className={`gchange ${gitClass(c.status)}`} onClick={(e) => onOpenDiff(c.path, c.staged, e.detail === 0)}
        title={c.path} aria-label={`${c.path}, ${c.status}${c.staged ? ', staged' : ''}`}>
        <span className="gname">{base(c.path)}</span>
        {dir(c.path) && <span className="gdir">{dir(c.path)}</span>}
        <span className="tstat" aria-hidden="true">{c.staged && <span className="pill tag">staged</span>} {c.status}</span>
      </button>
      <button className="gdisc" aria-label={`Discard changes to ${c.path}`} title="Discard changes" disabled={busy} onClick={() => void discard(c)}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 6.5h6.5a3 3 0 0 1 0 6H6M3 6.5l3-3M3 6.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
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
                {!copy && git.upstream && <button className="btn ghost" disabled={busy} title={`Fast-forward from ${git.upstream}, as of the last fetch`} onClick={() => void act(() => api.gitPull(root, repo))}>{git.behind > 0 ? `Pull ↓${git.behind}` : 'Pull'}</button>}
                {error && <p role="alert" className="gerr">{error}</p>}
              </div>
              {hasChanges && <button className="btn ghost gall" title="Every uncommitted change as one diff" onClick={onOpenAll}>All changes</button>}
              {hasChanges ? <ul className="gchanges">{git.changes.map(onChange)}</ul> : <p className="muted small gpad">No changes.</p>}
            </>
          )}
          <h3 className="gsec"><button aria-expanded={graphOpen} onClick={() => setGraphOpen(!graphOpen)}><Chevron open={graphOpen} />Graph</button></h3>
          {graphOpen && <Graph commits={git.commits} branch={git.branch} onOpen={onOpenCommit}
            onMenu={(e, c) => openMenu(e, c.subject, commitId(c.hash), [['Copy hash', () => void navigator.clipboard.writeText(c.hash).catch(() => {})]])} />}
        </div>
      )}
      </div>
      {menu && createPortal(
        <div role="menu" aria-label={`Actions for ${menu.name}`} className="ctxmenu tmenu" style={{ left: Math.min(menu.x, window.innerWidth - 230), top: Math.max(8, Math.min(menu.y, window.innerHeight - 30 * menu.items.length - 16)) }}>
          {menu.items.map(([label, go], k) => <button key={label} role="menuitem" autoFocus={k === 0} onClick={() => { document.getElementById(menu.back)?.focus(); go() }}><span>{label}</span></button>)}
        </div>, document.body)}
    </section>
  )
}
