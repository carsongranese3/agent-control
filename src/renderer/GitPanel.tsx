import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { GitChange, GitCommit, GitCommitFiles, GitFileStatus, GitResult, GitState } from '../shared/types'
import { ChevronIcon, gitClass } from './FileTree'
import { fileIcon } from './fileIcon'
import { graphArt, graphRows, LANE_W, ROW_H, type GraphRow } from './gitGraph'
import { ask } from './Unsaved'
import { ago, pollFocused } from './util'

// Source control, laid out and worded like VS Code's Source Control view (specs/source-control-vscode.md).
const api = window.agentControl
const drafts = new Map<string, string>() // `${root}/${repo}` -> its unsent commit message, until quit
let reveal = '' // `${root}/${repo}` whose Source control opens next (Commit them first)
/** Opens that project's own Source control (not a copy's), now or as soon as it is on screen. */
export function revealGit(root: string, repo: string) { reveal = `${root}/${repo}`; window.dispatchEvent(new Event('ac:git')) }
type Item = [label: string, run: () => void, checked?: boolean] | null // null = a separator
type Menu = { x: number; y: number; name: string; back: string; items: Item[] }
type GroupId = 'merge' | 'staged' | 'work'
type Ok = Promise<GitResult>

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
// control and bidi characters written out, so a file's name can't disguise which file a question is about
const plain = (p: string) => p.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
const kept = (key: string, fallback: string) => { try { return localStorage.getItem(key) ?? fallback } catch { return fallback } }
const keep = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* full or blocked: just not remembered */ } }
const GROUPS: Record<GroupId, string> = { merge: 'Merge Changes', staged: 'Staged Changes', work: 'Changes' }
const TIP: Record<GitFileStatus, [unstaged: string, staged: string]> = {
  M: ['Modified', 'Index Modified'], A: ['Intent to Add', 'Index Added'], D: ['Deleted', 'Index Deleted'], R: ['Renamed', 'Index Renamed'], U: ['Untracked', 'Untracked'], '!': ['Conflict', 'Conflict']
}

export function Chevron({ open }: { open: boolean }) {
  return <span className="tcaret chev" data-open={open} aria-hidden="true"><ChevronIcon /></span>
}

const ICONS = {
  file: 'M9 2.5H4.5v11h7V5L9 2.5zM9 2.5V5h2.5M6.5 9.5h3M8.5 8 10 9.5 8.5 11',
  discard: 'M3 6.5h6.5a3 3 0 0 1 0 6H6M3 6.5l3-3M3 6.5l3 3',
  plus: 'M8 3.5v9M3.5 8h9',
  minus: 'M3.5 8h9',
  diffs: 'M5.5 4.5h7v9h-7zM3.5 11.5v-9h7M7.5 8h3M9 6.5v3M7.5 11.5h3',
  check: 'M3 8.5l3.2 3.2L13 4.8',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 3v3h-3',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  down: 'M4 6l4 4 4-4',
  sync: 'M3 7.5a5 5 0 0 1 8.6-3L13 6M13 3v3h-3M13 8.5a5 5 0 0 1-8.6 3L3 10M3 13v-3h3',
  upload: 'M4.5 12a3 3 0 0 1 .3-6 4 4 0 0 1 7.6 1 2.5 2.5 0 0 1-.4 5M8 13.5v-5M6 10.5l2-2 2 2',
  cloud: 'M4.5 12a3 3 0 0 1 .3-6 4 4 0 0 1 7.6 1 2.5 2.5 0 0 1-.4 5z',
  target: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
  fetch: 'M8 2.5v6M5.5 6 8 8.5 10.5 6M3.5 11h9M3.5 13.5h9',
  pull: 'M8 2.5v9M4.5 8 8 11.5 11.5 8M3.5 13.5h9',
  push: 'M8 13.5v-9M4.5 8 8 4.5 11.5 8M3.5 2.5h9',
  branch: 'M5 3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM5 10a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM11 4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM5 6v4M11 7c0 2.5-6 1-6 3'
} as const
function Icon({ name, size = 16 }: { name: keyof typeof ICONS; size?: number }) {
  return <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true"><path d={ICONS[name]} fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 2 : 1.3} strokeLinecap="round" strokeLinejoin="round" /></svg>
}
/** An icon button of a row or header: VS Code's name as the tooltip, a fuller one for screen readers. */
function Act({ icon, title, label, disabled, onClick }: { icon: keyof typeof ICONS; title: string; label?: string; disabled?: boolean; onClick(e: React.MouseEvent<HTMLButtonElement>): void }) {
  return <button className="gact" title={title} aria-label={label ?? title} disabled={disabled} onClick={onClick}><Icon name={icon} /></button>
}

/** A Graph row's element id: its menu's Esc goes back to it. */
const commitId = (hash: string) => `gh:${hash}`
/** A Changes row's element id: closing its diff goes back to it. */
export const changeId = (path: string, staged: boolean) => `gc:${staged ? 's' : 'w'}:${path}`

interface Dir { name: string; path: string; dirs: Dir[]; files: GitChange[] }
/** Rows as folders, a chain of single-child folders folded into one (`a/b/c`), folders first. */
function toTree(rows: GitChange[]): Dir {
  const top: Dir = { name: '', path: '', dirs: [], files: [] }
  for (const c of rows) {
    const parts = c.path.split('/')
    let d = top
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts.slice(0, i + 1).join('/')
      let n = d.dirs.find((x) => x.path === p)
      if (!n) { n = { name: parts[i], path: p, dirs: [], files: [] }; d.dirs.push(n) }
      d = n
    }
    d.files.push(c)
  }
  const fold = (d: Dir): Dir => {
    const dirs = d.dirs.map(fold).sort((a, b) => a.name.localeCompare(b.name))
    const files = [...d.files].sort((a, b) => base(a.path).localeCompare(base(b.path)))
    return d.path && dirs.length === 1 && !files.length ? { ...dirs[0], name: `${d.name}/${dirs[0].name}` } : { ...d, dirs, files }
  }
  return fold(top)
}
const under = (d: Dir): GitChange[] => [...d.dirs.flatMap(under), ...d.files]

function Lanes({ row, only }: { row: GraphRow; only?: boolean /* a commit's file row: just the lanes passing below the commit */ }) {
  if (only) return (
    <svg width={LANE_W * (row.output.length + 1)} height={ROW_H} aria-hidden="true">
      {row.output.map((l, i) => <path key={i} d={`M ${LANE_W * (i + 1)} 0 V ${ROW_H}`} stroke={l.color} strokeWidth="1" fill="none" />)}
    </svg>
  )
  const art = graphArt(row)
  return (
    <svg width={art.width} height={ROW_H} aria-hidden="true">
      {art.paths.map((p, i) => <path key={i} d={p.d} stroke={p.color} strokeWidth="1" strokeLinecap="round" fill="none" />)}
      {art.circles.map((c, i) => <circle key={i} cx={LANE_W * (art.index + 1)} cy={ROW_H / 2} r={c.r} strokeWidth={c.w} fill={c.fill ?? 'var(--lane-bg)'} stroke={c.dashed ?? 'var(--lane-bg)'} strokeDasharray={c.dashed ? '4,2' : undefined} />)}
    </svg>
  )
}

function Pills({ c, git }: { c: GitCommit; git: Extract<GitState, { state: 'ok' }> }) {
  const names = c.refs.map((r) => r.replace(/^HEAD -> /, ''))
  const cur = !!git.branch && names.includes(git.branch), rem = !!git.upstream && names.includes(git.upstream)
  return (
    <>
      {cur && <span className="gpill ref"><Icon name="branch" size={12} /><span>{git.branch}</span></span>}
      {rem && <span className="gpill remote" title={git.upstream!}><Icon name="cloud" size={12} />{cur ? <span className="sr">{git.upstream}</span> : <span>{git.upstream}</span>}</span>}
    </>
  )
}

function Graph({ root, repo, copy, git, onOpen, onMenu }: {
  root: string; repo: string; copy?: string; git: Extract<GitState, { state: 'ok' }>; onOpen(c: GitCommit, path?: string): void; onMenu(e: React.MouseEvent, c: GitCommit): void
}) {
  const [more, setMore] = useState<GitCommit[]>([]) // the pages after the first
  const [done, setDone] = useState(false)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [files, setFiles] = useState<Map<string, GitCommitFiles>>(new Map())
  const [hover, setHover] = useState<{ c: GitCommit; x: number; y: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const loading = useRef(false)
  const last = useRef<HTMLLIElement>(null)
  // A new first page (a commit, a pull, a fetch) starts the list over.
  const first = `${git.head}|${git.upstreamHead}|${git.commits[0]?.hash}|${git.commits.length}`
  useEffect(() => { setMore([]); setDone(false) }, [first]) // `files` stays: a commit's files never change
  useEffect(() => () => clearTimeout(timer.current), [])
  const all = useMemo(() => [...git.commits, ...more], [git.commits, more])
  const rows = useMemo(() => graphRows(all, git), [all, git])
  const paged = git.commits.length >= 50 && !done

  useEffect(() => {
    const el = last.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting || loading.current) return
      loading.current = true
      void api.gitLog(root, repo, all.length, copy).catch(() => [] as GitCommit[]).then((next) => {
        loading.current = false
        const seen = new Set(all.map((c) => c.hash)), fresh = next.filter((c) => !seen.has(c.hash))
        if (next.length < 50 || !fresh.length) setDone(true)
        if (fresh.length) setMore((m) => [...m, ...fresh])
      })
    })
    io.observe(el)
    return () => io.disconnect()
  }, [root, repo, copy, all, paged])

  const load = (hash: string) => { if (!files.has(hash)) void api.gitCommitFiles(root, repo, hash, copy).catch(() => ({ state: 'unavailable' as const })).then((f) => setFiles((m) => new Map(m).set(hash, f))) }
  const toggle = (c: GitCommit) => { setOpen((o) => { const n = new Set(o); if (!n.delete(c.hash)) n.add(c.hash); return n }); load(c.hash) }
  const enter = (e: React.MouseEvent, c: GitCommit) => {
    const r = e.currentTarget.getBoundingClientRect()
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { if (document.querySelector('.tmenu[role=menu]')) return; load(c.hash); setHover({ c, x: r.right + 8, y: r.top }) }, 500) // never over an open menu
  }
  const leave = () => { clearTimeout(timer.current); setHover(null) }

  if (rows.length === 0) return <p className="muted small gpad">No commits yet.</p>
  const shown = hover && files.get(hover.c.hash)
  return (
    <>
      <ol className="graph" aria-label="Commits">
        {rows.map((row) => {
          const c = row.commit
          if (row.kind === 'incoming' || row.kind === 'outgoing') return (
            <li key={c.hash} className="gc"><div className="grow"><span className="gcb"><Lanes row={row} /><span className="gsubj">{c.subject}</span><span className="gauth">{c.author}</span></span></div></li>
          )
          const f = open.has(c.hash) ? files.get(c.hash) : null
          return (
            <li key={c.hash} className={row.kind === 'HEAD' ? 'gc head' : 'gc'}>
              <div className="grow">
                <button id={commitId(c.hash)} data-row className="gcb" aria-expanded={open.has(c.hash)} aria-label={`${c.subject}, commit ${c.hash.slice(0, 7)}`}
                  onClick={() => toggle(c)} onContextMenu={(e) => { leave(); onMenu(e, c) }} onMouseEnter={(e) => enter(e, c)} onMouseLeave={leave}>
                  <Lanes row={row} /><span className="gsubj">{c.subject}</span><span className="gauth">{c.author}</span><Pills c={c} git={git} />
                </button>
                <span className="gacts"><Act icon="diffs" title="Open Changes" label={`Open changes of commit ${c.hash.slice(0, 7)}`} onClick={() => onOpen(c)} /></span>
              </div>
              {open.has(c.hash) && (
                <ul className="gfiles" aria-label={`Files changed in commit ${c.hash.slice(0, 7)}`}>
                  {!f ? <li className="gnote"><Lanes row={row} only />Loading…</li>
                    : f.state !== 'ok' ? <li className="gnote"><Lanes row={row} only />Can't read this commit.</li>
                    : f.files.length === 0 ? <li className="gnote"><Lanes row={row} only />No files changed.</li>
                    : f.files.map((x) => {
                      const [char, color] = fileIcon(base(x.path))
                      return (
                        <li key={x.path} className="gcrow">
                          <button data-row className="gchange" title={x.path} aria-label={`${x.path}, ${x.status}, in commit ${c.hash.slice(0, 7)}`} onClick={() => onOpen(c, x.path)}>
                            <Lanes row={row} only /><span className="ticon" aria-hidden="true" style={{ color }}>{char}</span>
                            <span className={x.status === 'D' ? 'gname gone' : 'gname'}>{base(x.path)}</span>{dir(x.path) && <span className="gdir">{dir(x.path)}</span>}
                          </button>
                          <span className={`tstat ${gitClass(x.status)}`} title={TIP[x.status][1].replace('Index ', '')} aria-hidden="true">{x.status}</span>
                        </li>
                      )
                    })}
                </ul>
              )}
            </li>
          )
        })}
        {paged && <li ref={last} className="gnote" aria-hidden="true">Loading more…</li>}
      </ol>
      {hover && createPortal(
        <div role="tooltip" className="ghover" style={{ left: Math.min(hover.x, window.innerWidth - 330), top: Math.max(8, Math.min(hover.y, window.innerHeight - 170)) }}>
          <p className="ghwho"><strong>{hover.c.author}</strong>{hover.c.date && <span>{ago(Date.parse(hover.c.date), Date.now())} ({new Date(hover.c.date).toLocaleString()})</span>}</p>
          <p className="ghmsg">{hover.c.subject}</p>
          {shown && shown.state === 'ok' && <p className="ghstat">{shown.files.length} file{shown.files.length === 1 ? '' : 's'} changed, <span className="git-add">+{shown.added}</span> <span className="git-del">−{shown.removed}</span></p>}
          <p className="ghrefs"><Pills c={hover.c} git={git} /><span className="mono">{hover.c.hash.slice(0, 7)}</span></p>
        </div>, document.body)}
    </>
  )
}

/** Focus goes back to what opened a menu. A header button that only shows on hover or focus is hidden by then: its header takes focus first. */
function goBack(id: string) {
  const el = document.getElementById(id)
  el?.focus()
  if (!el || document.activeElement === el) return
  el.closest('h3, .gcrow, .grow, .gsec')?.querySelector<HTMLElement>('button')?.focus() // focus inside the header shows its buttons again
  el.focus()
}

export function GitPanel({ root, repo, copy, git, refresh, onOpenDiff, onOpenFile, onOpenAll, onOpenCommit }: {
  root: string; repo: string; copy?: string /* a chat's own copy: commits there, never pushes */; git: GitState | null; refresh(): void
  onOpenDiff(path: string, staged: boolean, fromKey: boolean): void; onOpenFile(path: string): void
  onOpenAll(staged?: boolean): void /* one diff of a group: staged or not */; onOpenCommit(c: GitCommit, path?: string): void /* a commit's diff, or one of its files' */
}) {
  const [open, setOpen] = useState(false)
  const [changesOpen, setChangesOpen] = useState(true)
  const [graphOpen, setGraphOpen] = useState(true)
  const draft = copy ? `${root}/${repo}/${copy}` : `${root}/${repo}`
  const [message, setText] = useState(() => drafts.get(draft) ?? '')
  const setMessage = (m: string) => { drafts.set(draft, m); setText(m) }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [view, setView] = useState(() => kept('ac:git:view', 'list')) // 'list' | 'tree'
  const [sort, setSort] = useState(() => kept('ac:git:sort', 'path')) // 'name' | 'path' | 'status'
  const [smart, setSmart] = useState(() => kept('ac:git:smartCommit', 'ask')) // nothing staged: 'ask' | 'always' | 'never'
  const [shut, setShut] = useState<Set<string>>(new Set()) // collapsed groups (`merge`) and folders (`work:src/lib`)
  const [sel, setSel] = useState<Set<string>>(new Set()) // selected rows, by changeId
  const anchor = useRef<string | null>(null)
  const order = useRef<GitChange[]>([]) // the rows on screen, top to bottom: what Shift-click ranges over
  useEffect(() => {
    if (copy) return
    const show = () => { if (reveal === `${root}/${repo}`) { reveal = ''; setOpen(true); setChangesOpen(true) } }
    show()
    window.addEventListener('ac:git', show)
    return () => window.removeEventListener('ac:git', show)
  }, [root, repo, copy])
  // The menus close like the Files tree's: a click anywhere, the window losing focus, or Esc (which then does nothing else).
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); goBack(menu.back) }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault(); e.stopImmediatePropagation() // ↑ ↓ move through the menu, as in the Files tree's
      const items = [...document.querySelectorAll<HTMLElement>('.tmenu[role=menu] button')]
      items[(items.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
    }
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('click', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key, true) }
  }, [menu])

  if (!git || git.state === 'gone' || git.state === 'invalid') return null
  if (git.state !== 'ok' && git.state === 'not-git') return <section className="gitpanel" aria-label="Source control"><p className="muted small gpad">Not a git repository</p></section>
  if (git.state !== 'ok') return <section className="gitpanel" aria-label="Source control"><p className="muted small gpad">Git isn't available</p></section>

  const rowsOf: Record<GroupId, GitChange[]> = {
    merge: git.changes.filter((c) => c.status === '!'), staged: git.changes.filter((c) => c.staged), work: git.changes.filter((c) => !c.staged && c.status !== '!')
  }
  const canCommit = rowsOf.staged.length > 0 || (smart !== 'never' && rowsOf.work.length > 0) || (git.merging && !rowsOf.merge.length) // a merge that left nothing staged still needs its commit
  const publish = !copy && !!git.branch && !git.upstream && git.hasRemote // a copy's way out is Merge
  const syncs = !copy && !!git.upstream && (git.ahead > 0 || git.behind > 0)
  const mode = canCommit ? 'commit' : publish ? 'publish' : syncs ? 'sync' : 'none'

  /** Runs one git action, shows what git said, rereads. */
  async function act(call: () => Ok) {
    if (busy) return
    setBusy(true); setError(null)
    const res = await call().catch(() => ({ ok: false as const, message: 'Git failed to run.' }))
    if (!res.ok) setError(res.message)
    setBusy(false)
    setSel(new Set()) // the rows have moved: a selection left behind would act on rows nobody is looking at
    refresh()
  }
  const paths = (rows: GitChange[]) => [...new Set(rows.map((c) => c.path))]

  async function commit(kind: 'commit' | 'amend' | 'push' | 'sync') {
    if (busy) return
    const amend = kind === 'amend'
    if (!amend && !message.trim()) { setError('Enter a commit message.'); return }
    let all = false
    if (!rowsOf.staged.length && rowsOf.work.length && !(git?.state === 'ok' && git.merging)) { // concluding a merge never sweeps other files in
      if (smart === 'always') all = true
      else if (smart === 'ask') {
        const a = await ask('There are no staged changes to commit.\n\nWould you like to stage all your changes and commit them directly?', ['Never', 'Always', 'Yes'])
        if (!a) return
        if (a !== 'Yes') { setSmart(a.toLowerCase()); keep('ac:git:smartCommit', a.toLowerCase()) }
        if (a === 'Never') return
        all = true
      }
    }
    await act(async () => {
      const r = await api.gitCommit(root, repo, message, copy, { all, amend })
      if (!r.ok) return r
      setMessage('')
      return kind === 'push' ? api.gitPush(root, repo) : kind === 'sync' ? api.gitSync(root, repo) : r
    })
  }
  async function sync() {
    if (kept('ac:git:confirmSync', 'ask') === 'ask') {
      const a = await ask(`This action will pull and push commits from and to "${git?.state === 'ok' ? git.upstream : ''}".`, ["OK, Don't Show Again", 'OK'])
      if (!a) return
      if (a !== 'OK') keep('ac:git:confirmSync', 'no')
    }
    void act(() => api.gitSync(root, repo))
  }
  async function stage(rows: GitChange[]) {
    const conflicts = rows.filter((c) => c.status === '!')
    if (conflicts.length && await ask(`Are you sure you want to stage ${conflicts.length === 1 ? plain(base(conflicts[0].path)) : `${conflicts.length} files`} with merge conflicts?`, ['Yes']) !== 'Yes') return
    void act(() => api.gitStage(root, repo, paths(rows), copy))
  }
  const unstage = (rows: GitChange[]) => void act(() => api.gitUnstage(root, repo, paths(rows), copy))
  async function discard(rows: GitChange[]) {
    const list = paths(rows), n = list.length
    if (!n) return
    const partly = (p: string) => git?.state === 'ok' && git.changes.some((x) => x.path === p && x.staged) && git.changes.some((x) => x.path === p && !x.staged && (x.status === 'M' || x.status === 'D')) // staged and changed again, as main decides it: only the unstaged edit goes
    const fresh = (p: string) => !partly(p) && git?.state === 'ok' && git.changes.some((x) => x.path === p && (x.status === 'U' || x.status === 'A' || x.status === 'R')) // no committed version under this name: main moves it to the Trash
    const [text, button] = n > 1
      ? list.every(fresh) ? [`Are you sure you want to DELETE the ${n} untracked files?\n\nYou can restore these files from the Trash.`, 'Move to Trash']
        : [`Are you sure you want to discard ALL changes in ${n} files?\n\nThis is IRREVERSIBLE!\nYour current working set will be FOREVER LOST if you proceed.`, `Discard All ${n} Files`]
      : fresh(list[0]) ? [`Are you sure you want to DELETE the following untracked file: '${plain(list[0])}'?\n\nYou can restore this file from the Trash.`, 'Move to Trash']
        : rows[0].status === 'D' ? [`Are you sure you want to restore '${plain(list[0])}'?`, 'Restore File']
          : [`Are you sure you want to discard changes in '${plain(list[0])}'?`, 'Discard File']
    if (await ask(text, [button]) !== button) return
    void act(async () => {
      for (const p of list) { const r = await api.gitDiscard(root, repo, p, copy); if (!r.ok) return r }
      return { ok: true }
    })
  }
  const ignore = (rows: GitChange[]) => void act(() => api.gitIgnore(root, repo, paths(rows), copy))

  const openMenu = (e: React.MouseEvent, name: string, back: string, items: Item[]) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, name, back, items }) }
  /** A menu hung under a button. */
  const dropMenu = (e: React.MouseEvent<HTMLButtonElement>, name: string, items: Item[]) => {
    e.stopPropagation() // or the window's click closes it at once
    const r = e.currentTarget.getBoundingClientRect()
    if (!e.currentTarget.id) e.currentTarget.id = `gm:${name}`
    setMenu({ x: r.left, y: r.bottom + 2, name, back: e.currentTarget.id, items })
  }
  const toggleShut = (key: string) => setShut((s) => { const n = new Set(s); if (!n.delete(key)) n.add(key); return n })
  const idOf = (c: GitChange) => changeId(c.path, c.staged)
  /** The rows a row's button or menu acts on: every selected row of its group when it is one of them, else itself. */
  const picked = (c: GitChange, g: GroupId) => (sel.has(idOf(c)) ? rowsOf[g].filter((x) => sel.has(idOf(x))) : [c])
  const click = (e: React.MouseEvent, c: GitChange) => {
    const id = idOf(c)
    if (e.metaKey || e.ctrlKey) { setSel((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n }); anchor.current = id; return }
    const ids = order.current.map(idOf), from = anchor.current ? ids.indexOf(anchor.current) : -1
    if (e.shiftKey && from !== -1) { const to = ids.indexOf(id); setSel(new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1))); return }
    setSel(new Set([id])); anchor.current = id
    onOpenDiff(c.path, c.staged, e.detail === 0)
  }
  /** ↑ / ↓ between the rows and headers of the panel. */
  const arrows = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !(e.target as Element).matches('[data-row]')) return
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-row]')]
    const next = all[all.indexOf(e.target as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next) { e.preventDefault(); next.focus() }
  }

  const rowActs = (g: GroupId, rows: () => GitChange[], what: string, openPath?: string) => (
    <span className="gacts">
      {openPath && <Act icon="file" title="Open File" label={`Open file ${openPath}`} onClick={() => onOpenFile(openPath)} />}
      {g === 'work' && <Act icon="discard" title="Discard Changes" label={`Discard changes to ${what}`} disabled={busy} onClick={() => void discard(rows())} />}
      {g === 'staged'
        ? <Act icon="minus" title="Unstage Changes" label={`Unstage ${what}`} disabled={busy} onClick={() => unstage(rows())} />
        : <Act icon="plus" title="Stage Changes" label={`Stage ${what}`} disabled={busy} onClick={() => void stage(rows())} />}
    </span>
  )
  const rowMenu = (c: GitChange, g: GroupId): Item[] => {
    const rows = picked(c, g)
    return [
      ['Open Changes', () => onOpenDiff(c.path, c.staged, false)] as Item,
      ...(c.status === 'D' ? [] : [['Open File', () => onOpenFile(c.path)] as Item]),
      null,
      ...(g === 'work' ? [['Discard Changes', () => void discard(rows)], ['Stage Changes', () => void stage(rows)], ['Add to .gitignore', () => ignore(rows)]] as Item[]
        : g === 'staged' ? [['Unstage Changes', () => unstage(rows)] as Item] : [['Stage Changes', () => void stage(rows)] as Item]),
      null,
      ['Reveal in Finder', () => void api.revealEntry(root, repo, c.path, copy)]
    ]
  }
  const row = (c: GitChange, g: GroupId, depth: number) => {
    const id = idOf(c), [char, color] = fileIcon(base(c.path))
    order.current.push(c)
    return (
      <li key={id} className={sel.has(id) ? 'gcrow sel' : 'gcrow'} onContextMenu={(e) => openMenu(e, base(c.path), id, rowMenu(c, g))}>
        <button id={id} data-row className="gchange" style={{ paddingLeft: 22 + 8 * depth }} onClick={(e) => click(e, c)}
          title={c.path} aria-label={`${c.path}, ${c.status}${c.staged ? ', staged' : ''}`} aria-current={sel.has(id) || undefined}>
          <span className="ticon" aria-hidden="true" style={{ color }}>{char}</span>
          <span className={c.status === 'D' ? 'gname gone' : 'gname'}>{base(c.path)}</span>
          {view !== 'tree' && dir(c.path) && <span className="gdir">{dir(c.path)}</span>}
        </button>
        {rowActs(g, () => picked(c, g), c.path, c.status === 'D' ? undefined : c.path)}
        <span className={`tstat ${gitClass(c.status)}`} title={TIP[c.status][c.staged ? 1 : 0]} aria-hidden="true">{c.status}</span>
      </li>
    )
  }
  const folder = (d: Dir, g: GroupId, depth: number): React.ReactNode => {
    const key = `${g}:${d.path}`, isOpen = !shut.has(key)
    return (
      <li key={key}>
        <div className="gcrow">
          <button data-row className="gchange gfolder" style={{ paddingLeft: 6 + 8 * depth }} aria-expanded={isOpen} title={d.path} onClick={() => toggleShut(key)}><Chevron open={isOpen} /><span className="gname">{d.name}</span></button>
          {rowActs(g, () => under(d), `everything in ${d.path}`)}
        </div>
        {isOpen && <ul className="gchanges">{d.dirs.map((x) => folder(x, g, depth + 1))}{d.files.map((c) => row(c, g, depth + 1))}</ul>}
      </li>
    )
  }
  const sorted = (rows: GitChange[]) => [...rows].sort((a, b) =>
    (sort === 'name' ? base(a.path).localeCompare(base(b.path)) : sort === 'status' ? a.status.localeCompare(b.status) : 0) || a.path.localeCompare(b.path))
  const group = (g: GroupId) => {
    const rows = rowsOf[g], isOpen = !shut.has(g), n = rows.length, none = busy || !n
    if (!n && g !== 'work') return null // Merge and Staged hide when empty; Changes always shows
    const acts: [icon: keyof typeof ICONS, title: string, run: () => void][] = g === 'work'
      ? [['diffs', 'Open Changes', () => onOpenAll(false)], ['discard', 'Discard All Changes', () => void discard(rows)], ['plus', 'Stage All Changes', () => void stage(rows)]]
      : g === 'staged' ? [['diffs', 'Open Staged Changes', () => onOpenAll(true)], ['minus', 'Unstage All Changes', () => unstage(rows)]]
        : [['plus', 'Stage All Merge Changes', () => void stage(rows)]]
    const tree = view === 'tree' ? toTree(rows) : null
    return (
      <div key={g} className="ggroup" role="group" aria-label={GROUPS[g]}>
        <div className="ghd" onContextMenu={(e) => { if (n) openMenu(e, GROUPS[g], `gg:${g}`, acts.filter(([icon]) => icon !== 'diffs').map(([, title, run]) => [title, run] as Item)) }}>
          <button id={`gg:${g}`} data-row aria-expanded={isOpen} aria-label={`${GROUPS[g]}, ${n} file${n === 1 ? '' : 's'}`} onClick={() => toggleShut(g)}><Chevron open={isOpen} />{GROUPS[g]}</button>
          <span className="gacts">{acts.map(([icon, title, run]) => <Act key={title} icon={icon} title={title} disabled={none} onClick={run} />)}</span>
          <span className="gcount" aria-hidden="true">{n}</span>
        </div>
        {isOpen && n > 0 && <ul className="gchanges">{tree ? <>{tree.dirs.map((d) => folder(d, g, 0))}{tree.files.map((c) => row(c, g, 0))}</> : sorted(rows).map((c) => row(c, g, 0))}</ul>}
      </div>
    )
  }

  const pick = (key: string, value: string, set: (v: string) => void) => () => { set(value); keep(key, value) }
  const viewMenu: Item[] = [
    ['Open All Changes', () => onOpenAll()], null, // everything uncommitted as one diff (round four): VS Code has no such view
    ['View as List', pick('ac:git:view', 'list', setView), view !== 'tree'], ['View as Tree', pick('ac:git:view', 'tree', setView), view === 'tree'],
    ...(view === 'tree' ? [] : [null, ...(['Name', 'Path', 'Status'] as const).map((s) => [`Sort Changes by ${s}`, pick('ac:git:sort', s.toLowerCase(), setSort), sort === s.toLowerCase()] as Item)])
  ]
  const commitMenu: Item[] = [
    ['Commit', () => void commit('commit')], ['Commit (Amend)', () => void commit('amend')],
    ...(copy ? [] : [null, ['Commit & Push', () => void commit('push')], ['Commit & Sync', () => void commit('sync')]] as Item[])
  ]
  const ahead = `${git.behind ? ` ${git.behind}↓` : ''}${git.ahead ? ` ${git.ahead}↑` : ''}`
  const primary = mode === 'commit' ? () => void commit('commit') : mode === 'publish' ? () => void act(() => api.gitPush(root, repo)) : mode === 'sync' ? () => void sync() : undefined
  const off = busy || mode === 'none' || (mode === 'commit' && !message.trim())
  order.current = []

  return (
    <section className={`gitpanel${open ? ' open' : ''}`} aria-label="Source control">
      {/* the inner div grows with the content, which is what lets the sticky header ride the whole scroll */}
      <div>
      <h2 className="ghead"><button aria-expanded={open} onClick={() => setOpen(!open)}><Chevron open={open} />Source control</button></h2>
      {open && (
        <div className="gbody" onKeyDown={arrows}>
          <h3 className="gsec"><button aria-expanded={changesOpen} onClick={() => setChangesOpen(!changesOpen)}><Chevron open={changesOpen} />Changes</button>
            {changesOpen && <span className="gacts">
              <Act icon="check" title="Commit" label="Commit, from the Changes header" disabled={off || mode !== 'commit'} onClick={() => void commit('commit')} />
              <Act icon="refresh" title="Refresh" label="Refresh changes" onClick={refresh} />
              <Act icon="more" title="Views and More Actions..." onClick={(e) => dropMenu(e, 'Views and More Actions', viewMenu)} />
            </span>}
          </h3>
          {changesOpen && (
            <>
              <div className="gcommit">
                <label className="sr" htmlFor="git-msg">Commit message</label>
                <textarea id="git-msg" className="field gmsg" rows={1} value={message} disabled={busy}
                  placeholder={git.branch ? `Message (⌘Enter to commit on "${git.branch}")` : 'Message (⌘Enter to commit)'}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!off) primary?.() }
                    // Esc here blurs only; stop it reaching the window's "Back" handler.
                    else if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); e.currentTarget.blur() }
                  }} />
                <div className="gsplit">
                  <button className="btn gbtn" disabled={off} onClick={primary}
                    title={mode === 'sync' ? `Pull and push commits between ${git.upstream}` : mode === 'publish' ? 'Publish Branch' : git.branch ? `Commit Changes on "${git.branch}"` : 'Commit Changes'}>
                    {busy ? 'Working…' : mode === 'sync' ? <><Icon name="sync" size={14} />Sync Changes{ahead}</> : mode === 'publish' ? <><Icon name="upload" size={14} />Publish Branch</> : <><Icon name="check" size={14} />Commit</>}
                  </button>
                  {mode === 'commit' && <button className="btn gbtn gmore" aria-label="More Actions..." title="More Actions..." aria-haspopup="menu" disabled={busy} onClick={(e) => dropMenu(e, 'More Actions', commitMenu)}><Icon name="down" size={14} /></button>}
                </div>
                {error && <p role="alert" className="gerr">{error}</p>}
              </div>
              {(['merge', 'staged', 'work'] as const).map(group)}
            </>
          )}
          <h3 className="gsec"><button aria-expanded={graphOpen} onClick={() => setGraphOpen(!graphOpen)}><Chevron open={graphOpen} />Graph</button>
            {graphOpen && <span className="gacts on">
              <Act icon="target" title="Go to Current History Item" disabled={!git.head} onClick={() => { const el = git.head && document.getElementById(commitId(git.head)); if (el) { el.scrollIntoView({ block: 'center' }); el.focus() } }} />
              {!copy && <>
                <Act icon="fetch" title="Fetch From All Remotes" disabled={busy || !git.hasRemote} onClick={() => void act(() => api.gitFetch(root, repo))} />
                <Act icon="pull" title="Pull" disabled={busy || !git.upstream} onClick={() => void act(() => api.gitPull(root, repo))} />
                {git.upstream || !git.hasRemote
                  ? <Act icon="push" title="Push" disabled={busy || !git.upstream} onClick={() => void act(() => api.gitPush(root, repo))} />
                  : <Act icon="upload" title="Publish Branch..." label="Publish Branch, from the Graph header" disabled={busy || !git.branch} onClick={() => void act(() => api.gitPush(root, repo))} />}
              </>}
              <Act icon="refresh" title="Refresh" label="Refresh graph" onClick={refresh} />
            </span>}
          </h3>
          {graphOpen && <Graph root={root} repo={repo} copy={copy} git={git} onOpen={onOpenCommit}
            onMenu={(e, c) => openMenu(e, c.subject, commitId(c.hash), [
              ['Open Changes', () => onOpenCommit(c)], null,
              ['Copy Commit Hash', () => void navigator.clipboard.writeText(c.hash).catch(() => {})], ['Copy Commit Message', () => void navigator.clipboard.writeText(c.body ? `${c.subject}\n\n${c.body}` : c.subject).catch(() => {})]
            ])} />}
        </div>
      )}
      </div>
      {menu && createPortal(
        <div role="menu" aria-label={`Actions for ${menu.name}`} className="ctxmenu tmenu" style={{ zIndex: 3001 /* above the commit hover card */, left: Math.max(8, Math.min(menu.x, window.innerWidth - 230)), top: Math.max(8, Math.min(menu.y, window.innerHeight - 30 * menu.items.length - 16)) }}>
          {menu.items.map((it, k) => it === null ? <hr key={k} />
            : <button key={it[0]} role={it[2] === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={it[2]} autoFocus={k === 0} onClick={() => { goBack(menu.back); it[1]() }}><span>{it[0]}</span>{it[2] && <span className="mkey" aria-hidden="true">✓</span>}</button>)}
        </div>, document.body)}
    </section>
  )
}
