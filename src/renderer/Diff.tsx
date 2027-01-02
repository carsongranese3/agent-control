import { useEffect, useState, type ReactNode } from 'react'
import type { GitDiff, GitState } from '../shared/types'
import { pollFocused } from './util'

const api = window.agentControl
const MSG = {
  binary: 'Binary file, not shown.', none: 'Nothing has changed here any more.', gone: 'This project no longer exists.',
  invalid: "Can't show this file.", unavailable: "Git couldn't read this change."
} as const
const CLS = { '+': 'dl add', '-': 'dl del', ' ': 'dl', '@': 'dl hunk' } as const

/** path: the one file shown, for Send to chat; without it (many files) only the text is sent. */
function Rows({ diff, path }: { diff: GitDiff | null; path?: string }) {
  return (
    <>
      {!diff ? <p className="muted note">Loading…</p>
        : diff.state !== 'ok' ? <p className="muted note">{MSG[diff.state]}</p>
        : diff.lines.length === 0 ? <p className="muted note">No lines to show.</p>
        : (
          <div className="code diff" data-send={path ?? ''}>
            {diff.lines.map((l, i) => l.kind === '@' ? <div key={i} className={CLS['@']}>{l.text}</div> : (
              <div key={i} className={CLS[l.kind]} data-line={path && l.new /* a removed line has no place in the file */}>
                <span className="dn">{l.old}</span><span className="dn">{l.new}</span><span className="ds">{l.kind}</span><span className="dt">{l.text}</span>
              </div>
            ))}
          </div>
        )}
      {diff?.state === 'ok' && diff.truncated && <p className="muted note">Showing the first 256 KB of this diff.</p>}
    </>
  )
}

/** Centre view of everything a chat's own copy changed: commits and uncommitted. */
export function CopyDiff({ id, onClose }: { id: string; onClose(): void }) {
  const [diff, setDiff] = useState<GitDiff | null>(null)
  useEffect(() => {
    let live = true
    const load = () => { void api.copyDiff(id).catch(() => ({ state: 'unavailable' as const })).then((d) => { if (live) setDiff((o) => (JSON.stringify(o) === JSON.stringify(d) ? o : d)) }) }
    load()
    const offs = [api.onCopiesChanged(load), pollFocused(load)]
    return () => { live = false; offs.forEach((f) => f()) }
  }, [id])
  return (
    <div className="preview" data-preview role="region" aria-label="Changes in this copy">
      <div className="toprow">
        <span className="pactions" style={{ alignSelf: 'center' }}>Changes in this copy</span>
        <span className="pactions"><button className="btn ghost" onClick={onClose}>Close <span className="kbd">esc</span></button></span>
      </div>
      {diff?.state === 'none' ? <p className="muted note">No changes yet.</p> : diff?.state === 'gone' ? <p className="muted note">This copy is gone.</p> : <Rows diff={diff} />}
    </div>
  )
}

/** Centre view of everything uncommitted (All changes). `git` is the panel's state: each new one refetches. */
export function AllDiff({ root, repo, copy, git, staged, onClose }: { root: string; repo: string; copy?: string; git: GitState | null; staged?: boolean /* only that group (specs/source-control-vscode.md A4) */; onClose(): void }) {
  const [diff, setDiff] = useState<GitDiff | null>(null)
  useEffect(() => {
    let live = true
    api.gitDiffAll(root, repo, copy, staged).catch(() => ({ state: 'unavailable' as const }))
      .then((d) => { if (live) setDiff((o) => (JSON.stringify(o) === JSON.stringify(d) ? o : d)) })
    return () => { live = false }
  }, [root, repo, copy, git, staged])
  const title = staged === undefined ? 'All changes' : staged ? 'Staged changes' : 'Changes'
  return (
    <div className="preview" data-preview role="region" aria-label={title}>
      <div className="toprow">
        <span className="pactions" style={{ alignSelf: 'center' }}>{title}</span>
        <span className="pactions"><button className="btn ghost" onClick={onClose}>Close <span className="kbd">esc</span></button></span>
      </div>
      {diff?.state === 'none' ? <p className="muted note">No changes.</p> : <Rows diff={diff} />}
    </div>
  )
}

/** Centre view of one commit from the Graph (round five A4). */
export function CommitDiff({ root, repo, copy, hash, path, title, onClose }: { root: string; repo: string; copy?: string; hash: string; path?: string /* only this file of the commit */; title: string; onClose(): void }) {
  const [diff, setDiff] = useState<GitDiff | null>(null)
  useEffect(() => {
    let live = true
    api.gitShow(root, repo, hash, copy, path).catch(() => ({ state: 'unavailable' as const })).then((d) => { if (live) setDiff(d) })
    return () => { live = false }
  }, [root, repo, copy, hash, path])
  return (
    <div className="preview" data-preview role="region" aria-label={`Commit ${title}`}>
      <div className="toprow">
        <span className="pactions ppath" style={{ alignSelf: 'center' }}>{title}</span>
        <span className="pactions"><button className="btn ghost" onClick={onClose}>Close <span className="kbd">esc</span></button></span>
      </div>
      {diff?.state === 'none' ? <p className="muted note">This commit changed no files.</p> : diff?.state === 'invalid' ? <p className="muted note">This commit is no longer in the Graph.</p> : <Rows diff={diff} />}
    </div>
  )
}

/** Centre view of one Changes row. `git` is the panel's state: each new one refetches the diff. */
export function Diff({ root, repo, copy, path, staged, git, back, onClose, onOpenFile }: {
  root: string; repo: string; copy?: string; path: string; staged: boolean; git: GitState | null; back: ReactNode; onClose(): void; onOpenFile(path: string): void
}) {
  const [diff, setDiff] = useState<GitDiff | null>(null)
  useEffect(() => {
    let live = true
    api.gitDiff(root, repo, path, staged, copy).catch(() => ({ state: 'unavailable' as const }))
      .then((d) => { if (live) setDiff((o) => (JSON.stringify(o) === JSON.stringify(d) ? o : d)) })
    return () => { live = false }
  }, [root, repo, copy, path, staged, git])
  const rows = git?.state === 'ok' ? git.changes.filter((c) => c.path === path) : []
  const onDisk = rows.find((c) => !c.staged) ?? rows[0] // the working tree's state wins: staged M, then deleted
  return (
    <div className="preview" data-preview role="region" aria-label={`Diff of ${path}${staged ? ', staged' : ''}`}>
      <div className="toprow">
        <span className="pactions">{back}<span className="mono ppath" style={{ alignSelf: 'center' }}>{path}</span>{staged && <span className="pill tag" style={{ alignSelf: 'center' }}>staged</span>}</span>
        <span className="pactions">
          {onDisk && onDisk.status !== 'D' && <button className="btn ghost" onClick={() => onOpenFile(path)}>Open file</button>}
          <button className="btn ghost" onClick={onClose}>Close <span className="kbd">esc</span></button>
        </span>
      </div>
      <Rows diff={diff} path={path} />
    </div>
  )
}
