import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Chat, Project, Result, Root, RunState, TerminalInfo } from '../shared/types'
import { isLocalUrl } from '../shared/run'
import { BackButton, ChatView } from './ChatView'
import { SubagentPane, SubagentReport, useSubagents } from './Subagents'
import { Terminal, type TermHandle } from './Terminal'
import type { OpenUrl } from './Browser'
import { FileTree, type TreeHandle } from './FileTree'
import { AllDiff, CommitDiff, CopyDiff, Diff } from './Diff'
import { KeptCopies, OwnCopy } from './Copies'
import { changeId, Chevron, GitPanel, revealGit, useGit } from './GitPanel'
import { GhMarkdown, Preview } from './Preview'
import { guard } from './Unsaved'
import { GoToFile } from './Search'
import { Suggested } from './Suggested'
import { SendToChat, type SendFrom } from './SendToChat'
import { chatFocusId, clock, go, guardKeys, inCopy, isNeeds, LANE_COLOR, runCommand, sameProject, useNow, useSettings, vtName } from './util'
import { laneOf, statusLabel } from '../shared/status'

const api = window.agentControl
type CentreTab = 'project' | 'chats' | 'terminal' | 'browser'
const TABS: Array<[CentreTab, string]> = [['project', 'Project'], ['chats', 'Chats'], ['terminal', 'Terminal'], ['browser', 'Browser']]
const ALL = 'all' // a `report` that is the All changes diff; 'all:s' / 'all:w' = only what is staged / what is not
const isAll = (r: string | null) => r === ALL || r === ALL + ':s' || r === ALL + ':w'
const COPY = 'copy:' // a `report` of this form is that copy's diff: both cover the centre and close alike
const COMMIT = 'commit:' // ... and of this form, that commit's diff (its full hash), or one file's: `commit:<hash>:<path>`
const commitOf = (r: string) => ({ hash: r.slice(COMMIT.length, COMMIT.length + 40), path: r.slice(COMMIT.length + 41) || undefined })
const NO_CLAUDE = "claude isn't on your PATH. Install Claude Code, then come back to this window."

interface Props {
  root: string
  repo: string
  chat?: Chat                    // set when a chat is in the centre
  opened: unknown                // a new value on every open, the chat already here included
  vt?: string
  rootInfo?: Root
  project?: Project
  projects: Project[]
  chats: Chat[]
  noClaude: boolean
  backLabel: string
  initialPreview?: string        // file shown in the Preview pane on open
  browserUrl?: OpenUrl | null    // a page the chat whose Browser is on screen opened (api.md §3)
  onBrowserUrlShown(): void
  pages: Record<string, string>  // chat id -> page it opened, not yet shown
  browserSlot: React.RefObject<HTMLDivElement | null>  // where the App-level Browser is laid over (hidden unless the Browser tab shows)
  onBrowserOpen(url: string): void
  onBrowserShown(on: boolean): void  // the Browser tab is what the centre shows
  revealBrowser?: boolean        // Settings: Show browsers Claude opens; that chat opened a page, so show the Browser tab
  onRevealed(): void
  onBack(): void
  onEnd(): void
  onPause(): void
  onOpenChat(id: string): void
  onOpenProject(root: string, repo: string): void   // the project view, leaving the chat
  onNewChat(root: string, repo: string, name?: string, prompt?: string, ownCopy?: boolean): Promise<boolean>
  sendTarget?: Chat              // Send to chat: the open chat, else the one last opened here
  onSend(chatId: string, text: string, from: SendFrom | undefined, sent: () => void): void
}

function Sessions({ root, repo, chat, chats, pages, blockedReason, canCopy, subs, report, onOpenChat, onNewChat, onNew, onOpenReport, onSubStarted, onCommitFirst }: Pick<Props, 'root' | 'repo' | 'chat' | 'chats' | 'pages' | 'onOpenChat' | 'onNewChat'> & {
  blockedReason: string | null; canCopy: boolean; subs: ReturnType<typeof useSubagents>; report: string | null; onNew(): void; onOpenReport(id: string): void; onSubStarted(): void; onCommitFirst(): void }) {
  const now = useNow()
  const [text, setText] = useState('')
  const [picked, setCopy] = useState<boolean | null>(null) // null = not touched: Settings: Start in its own copy
  const [saved] = useSettings()
  const copy = picked ?? !!saved?.ownCopy
  const mine = chats.filter((c) => sameProject(c, root, repo))

  function submit(e?: React.FormEvent) {
    e?.preventDefault()
    if (blockedReason) return
    guard(async () => {
      onNew()
      if (await onNewChat(root, repo, text.trim() || undefined, undefined, copy && canCopy)) { setText(''); setCopy(null) }
    })
  }

  return (
    <aside aria-label="Sessions" className="pane sessions">
      <section className="shalf" aria-label={`Sessions in ${repo}`}>
      <h2>Sessions in {repo}</h2>
      {mine.length === 0 ? <p className="muted small">No chats running.</p> : (
        <div className="slist">
          {mine.map((c) => {
            const t = clock(c, now)
            return (
              <button key={c.id} className="srow" aria-label={`Open ${c.title}`} aria-current={chat?.id === c.id ? 'true' : undefined}
                onClick={() => guard(() => { onNew(); onOpenChat(c.id) })}>
                <span className="dot" style={{ background: LANE_COLOR[laneOf(c)] }} />
                <span className="grow stitle">{c.title}</span>
                <span className="muted small">{pages[c.id] ? 'Page waiting' : statusLabel(c)}</span>
                {t && <span className="mono muted small">{t}</span>}
              </button>
            )
          })}
        </div>
      )}
      <form onSubmit={submit} className="newchat">
        <label className="sr" htmlFor="ws-name">Chat name</label>
        <textarea id="ws-name" className="field prompt" rows={1} placeholder="Name this chat (optional)" autoComplete="off" maxLength={80}
          value={text} disabled={!!blockedReason} title={blockedReason ?? undefined} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
            else if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); e.currentTarget.blur() } // keep the text: Esc only leaves the field
          }} />
        <OwnCopy on={copy} onChange={setCopy} disabled={!!blockedReason || !canCopy} />
        <button className="btn ghost solid" type="submit" aria-label={`New chat in ${repo}`} disabled={!!blockedReason} title={blockedReason ?? undefined}>New chat</button>
      </form>
      <KeptCopies root={root} repo={repo} onChanges={(id) => onOpenReport(COPY + id)} onCommitFirst={onCommitFirst} />
      <Suggested project={{ root, repo }} onOpen={(id) => guard(() => { onNew(); onOpenChat(id) })} />
      </section>
      <SubagentPane chat={chat} list={subs} now={now} selected={report} blockedReason={blockedReason} onOpen={onOpenReport} onStarted={onSubStarted} />
    </aside>
  )
}

/** Run this repo; while its command runs, a green dot and a menu: Stop, Restart, Open <address> (specs/round-four.md 8). */
function RunButton({ root, repo, copy, disabled, title, onRun, onOpenUrl }: { root: string; repo: string; copy?: string; disabled: boolean; title?: string; onRun(): void; onOpenUrl(url: string): void }) {
  const [state, setState] = useState<RunState>({ running: false, url: null })
  const [menu, setMenu] = useState<{ right: number; top: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let live = true
    const load = () => { void api.runState(root, repo, copy).then((s) => { if (live) setState(s) }, () => {}) }
    load()
    const off = api.onRunChanged((m) => { if (m.root === root && m.repo === repo && m.copy === copy) load() })
    return () => { live = false; off() }
  }, [root, repo, copy])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); button.current?.focus() } }
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('click', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key) }
  }, [menu])
  const url = isLocalUrl(state.url) ? state.url : null // only ever a localhost address
  return (
    <>
      <button ref={button} className="btn ghost" aria-label={state.running ? `Run ${repo}, running` : `Run ${repo}`} aria-haspopup={state.running ? 'menu' : undefined} aria-expanded={state.running ? !!menu : undefined}
        disabled={disabled} title={title} onClick={(e) => {
          if (!state.running) return onRun()
          e.stopPropagation() // or this same click closes the menu it opens
          const r = e.currentTarget.getBoundingClientRect()
          setMenu(menu ? null : { right: window.innerWidth - r.right, top: r.bottom + 4 })
        }}>{state.running && <span className="dot rundot" />}Run this repo</button>
      {menu && state.running && createPortal(
        <div role="menu" aria-label="Run this repo" className="ctxmenu runmenu" style={{ right: menu.right, top: menu.top }}>
          <button role="menuitem" autoFocus onClick={() => api.runStop(root, repo, copy)}>Stop</button>
          <button role="menuitem" onClick={() => api.runRestart(root, repo, copy)}>Restart</button>
          {url && <button role="menuitem" onClick={() => onOpenUrl(url)}>Open {url}</button>}
        </div>, document.body)}
    </>
  )
}

export function Workspace(p: Props) {
  const { root, repo, chat } = p
  const [readme, setReadme] = useState<{ path: string; text: string } | null | undefined>(undefined) // undefined = loading, null = none
  const [preview, setPreview] = useState<string | null>(p.initialPreview ?? null)
  const [previewLine, setPreviewLine] = useState<number | undefined>(undefined)
  const [tab, setTab] = useState<CentreTab>(chat ? 'chats' : 'project')
  // Opening a chat shows the Chats tab; leaving it (Back, ended) falls back to Project. Set during render so focus lands right.
  const [shown, setShown] = useState(chat?.id)
  if (shown !== chat?.id) { setShown(chat?.id); setTab((t) => (chat ? 'chats' : t === 'chats' ? 'project' : t)) }
  const mine = p.chats.filter((c) => sameProject(c, root, repo))
  // A chat in its own copy: the tree, Source control, the Terminal tab and Run this repo act on the copy's folder (specs/round-four.md 2).
  const own = chat?.copy, copy = own?.id
  const project = useMemo(() => ({ root, repo, dir: own?.dir, copy }), [root, repo, own?.dir, copy])
  const inOwn = (f: string) => inCopy(own?.dir, f) // a path in the copy -> the repo-relative one the preview reads
  const copyPill = own && <span className="pill tag incopy" title={`These act on this chat's own copy of the repo, on ${own.branch}`}>In copy {own.branch}</span>
  // Project terminals (api.md §2 Terminal): several shells, split into side-by-side groups. null = not loaded yet.
  const [terms, setTerms] = useState<TerminalInfo[] | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [termErr, setTermErr] = useState<string | null>(null)
  const [hasOutput, setHasOutput] = useState<Record<string, boolean>>({})
  const handles = useRef(new Map<string, TermHandle>())
  const shellsOf = useRef(copy) // the repo's shells and each copy's are lists of their own
  if (shellsOf.current !== copy) { shellsOf.current = copy; setTerms(null); setActive(null); setTermErr(null) }
  const loadTerms = (pick?: string) => api.listTerminals(root, repo, copy).then((l) => {
    if (shellsOf.current !== copy) return l // an answer for the list that was left
    setTerms(l)
    setActive((a) => pick ?? (l.some((t) => t.id === a) ? a : l[0]?.id ?? null))
    return l
  })
  const startShell = async (how: () => Promise<Result<{ id: string }>>) => {
    const r = await how().catch(() => null)
    if (!r || !r.ok) { setTermErr(r ? r.error.message : "Couldn't start a shell."); return null }
    setTermErr(null)
    await loadTerms(r.value.id)
    return r.value.id
  }
  useEffect(() => {
    if (tab !== 'terminal' || terms) return
    startShell(() => api.openTerminal(root, repo, copy)) // the first shell, or the live ones again after a remount
  }, [tab, terms, root, repo, copy]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => api.onTerminalExited(() => { setTermErr(null); loadTerms() }), [root, repo, copy]) // eslint-disable-line react-hooks/exhaustive-deps
  const activeTerm = terms?.find((t) => t.id === active)
  const paneTerms = activeTerm ? terms!.filter((t) => t.group === activeTerm.group) : []
  const [renaming, setRenaming] = useState<string | null>(null)
  const focusRow = (id: string) => requestAnimationFrame(() => document.querySelector<HTMLElement>(`.termname[data-id="${id}"]`)?.focus())
  const rename = (id: string, title: string, refocus = false) => {
    setRenaming(null)
    if (title.trim()) { api.renameTerminal(id, title); loadTerms() }
    if (refocus) focusRow(id) // Enter / Esc: back to that row, not <body>
  }
  const [copyNote, setCopyNote] = useState('')
  const copyLast = async () => {
    const ok = active ? await handles.current.get(active)?.copyLastOutput().catch(() => false) : false
    setCopyNote(ok ? 'Copied' : 'Nothing to copy')
    setTimeout(() => setCopyNote(''), 1500)
  }
  const [filesOpen, setFilesOpen] = useState(true) // open each time a project opens (Workspace is keyed by project)
  const tree = useRef<TreeHandle>(null)
  const { git, refresh } = useGit(root, repo, copy)
  const gitStatus = useMemo(() => git?.state === 'ok' ? Object.fromEntries(git.changes.map((c) => [c.path, c.status])) : {}, [git])
  const [diffOf, setDiffOf] = useState<'staged' | 'unstaged' | null>(null) // `preview` shows as this diff, not as a file
  const byKey = useRef(false) // the preview was opened from the file tree or Changes by keyboard: closing returns to that row
  const showFile = (f: string, line?: number, fromTreeKey = false) => { byKey.current = fromTreeKey; go(() => { setPreview(f); setPreviewLine(line); setDiffOf(null) }, null) }
  const openFile = (f: string, line?: number, fromTreeKey = false) => f === preview && !diffOf ? setPreviewLine(line) : guard(() => { setReport(null); showFile(f, line, fromTreeKey) })
  const openDiff = (f: string, staged: boolean, fromKey: boolean) => guard(() => {
    byKey.current = fromKey
    go(() => { setReport(null); setPreview(f); setDiffOf(staged ? 'staged' : 'unstaged') }, null)
  })
  // Files edited (round five C4): a path in the chat's folder -> its diff when Source control lists it, else the file.
  const openEdited = (f: string) => {
    const changes = git?.state === 'ok' ? git.changes.filter((c) => c.path === f) : []
    const c = changes.find((x) => !x.staged) ?? changes[0]
    return c ? openDiff(f, c.staged, false) : openFile(inOwn(f))
  }
  // Commit them first (round five A1): the project view, not the copy, with its Source control open.
  const commitFirst = () => guard(() => { setPreview(null); setReport(null); revealGit(root, repo); p.onOpenProject(root, repo) })
  const [run, setRun] = useState<string | null | undefined>(undefined) // undefined = loading, null = no start command found
  const runRepo = () => guard(async () => {
    if (!run) return
    setPreview(null); setReport(null); setTab('terminal')
    await startShell(() => api.runStart(root, repo, run, copy)) // main types it into the first shell (a fresh one if none is alive) and watches it
  })
  const openInBrowser = (url: string) => guard(() => { setPreview(null); setReport(null); setTab('browser'); p.onBrowserOpen(url) })
  const runBtn = (
    <RunButton root={root} repo={repo} copy={copy} disabled={!p.project || !run} onRun={runRepo} onOpenUrl={openInBrowser}
      title={run || (run === null || !p.project ? "Couldn't tell how to run this repo." : undefined)} />
  )
  // A subagent's status or report in the centre (opened from the Sessions pane); dropped when the chat changes.
  const subs = useSubagents(chat?.id)
  const [report, setReport] = useState<string | null>(null)
  const [reportOf, setReportOf] = useState(chat?.id)
  if (reportOf !== chat?.id) { setReportOf(chat?.id); setReport(null) }
  const shownCommit = report?.startsWith(COMMIT) && git?.state === 'ok' ? git.commits.find((c) => c.hash === commitOf(report).hash) : undefined
  // Opening the chat that is already here (notification, Sessions row) brings it out from behind another tab or a preview.
  const [opened, setOpened] = useState(p.opened)
  if (opened !== p.opened) { setOpened(p.opened); if (chat) { setTab('chats'); setPreview(null); setReport(null) } }
  // Main holds back a chat's notification only while its terminal is really on screen (api.md §2 setViewedChat).
  const viewed = chat && tab === 'chats' && !preview && !report ? chat.id : null
  useEffect(() => { api.setViewedChat(viewed); return () => api.setViewedChat(null) }, [viewed])
  // Both only arrive while nothing is unsaved: App holds them back.
  useEffect(() => { if (p.browserUrl) { openInBrowser(p.browserUrl.url); p.onBrowserUrlShown() } }, [p.browserUrl]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (p.revealBrowser) { setPreview(null); setTab('browser'); p.onRevealed() } }, [p.revealBrowser]) // eslint-disable-line react-hooks/exhaustive-deps

  const browserOn = tab === 'browser' && !preview && !report
  // Parsing the README takes 60-80 ms: do it once per text, and not until the Project tab has been shown (optimize S2).
  const [readmeSeen, setReadmeSeen] = useState(tab === 'project')
  if (tab === 'project' && !readmeSeen) setReadmeSeen(true)
  const mdCb = useRef({ openInBrowser, openFile })
  mdCb.current = { openInBrowser, openFile }
  const readmeEl = useMemo(() => readmeSeen && readme && (
    <GhMarkdown root={root} repo={repo} path={readme.path} text={readme.text} onOpenUrl={(u) => mdCb.current.openInBrowser(u)} onOpenFile={(f) => mdCb.current.openFile(f)} />
  ), [readmeSeen, readme?.path, readme?.text, root, repo]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { p.onBrowserShown(browserOn); return () => p.onBrowserShown(false) }, [browserOn]) // eslint-disable-line react-hooks/exhaustive-deps

  // Refetch whenever the project list refreshes (mount + window focus).
  useEffect(() => {
    let live = true
    const text = (f: string) => api.readFile(root, repo, f).then((r) => r.state === 'text' ? { path: f, text: r.text } : null, () => null)
    text('README.md').then((t) => t ?? text('CLAUDE.md')).then((t) => live && setReadme(t))
    const names = api.listDir(root, repo, '').then((d) => d.state === 'ok' ? d.entries.map((e) => e.name) : [], () => [])
    Promise.all([names, text('CLAUDE.md'), text('package.json')])
      .then(([n, md, pkg]) => live && setRun(runCommand(n, md?.text ?? null, pkg?.text ?? null)))
    return () => { live = false }
  }, [root, repo, p.projects])

  const treePath = preview && own && !diffOf ? (preview.startsWith(own.dir + '/') ? preview.slice(own.dir.length + 1) : null) : preview // the copy's tree has no row for a repo file
  const closePreview = () => guard(() => go(() => setPreview(null), chat && tab === 'chats' && !byKey.current ? chatFocusId(chat) : preview ? diffOf ? changeId(preview, diffOf === 'staged') : 'ti:' + treePath : null))
  const closeReport = () => go(() => setReport(null), chatFocusId(chat)) // a no-op focus while another tab hides the chat
  useEffect(() => {
    if (!preview && !report) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as Element).closest?.('.xterm')) { e.preventDefault() /* or this same Esc closes the question it opens */; if (preview) closePreview(); else closeReport() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const blockedReason = p.noClaude ? NO_CLAUDE : !p.project ? 'That repo is gone' : null
  const stage = p.project?.name === repo ? p.project.docs.run : null // an HQ area borrows HQ's project: not its run

  return (
    <div className="ws">
      <div className={`pane files${filesOpen ? '' : ' shut'}`}>
        <div className="filesbody"><div>
          <h2 className="ghead"><button aria-expanded={filesOpen} onClick={() => setFilesOpen(!filesOpen)}><Chevron open={filesOpen} />Files</button>
            {filesOpen && p.rootInfo && <span className="tacts">
              <button aria-label="New file" title="New file" onClick={() => tree.current?.newEntry('file')}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M9 2.5H4.5v11h4M9 2.5l3 3v2M9 2.5v3h3M12 10v4M10 12h4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
              <button aria-label="New folder" title="New folder" onClick={() => tree.current?.newEntry('dir')}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 12.5H2.5v-9h4l1.5 2h5.5V8M12 10v4M10 12h4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
              <button aria-label="Refresh files" title="Refresh files" onClick={() => tree.current?.refresh()}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 3v3h-3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
              <button aria-label="Collapse folders" title="Collapse folders" onClick={() => tree.current?.collapseAll()}><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M5.5 3.5h7v7M3.5 5.5h7v7h-7zM5.5 9h3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
            </span>}
            {copyPill}</h2>
          {/* hidden, not unmounted, so expanded folders survive a collapse */}
          <div hidden={!filesOpen}>
            {!p.rootInfo ? <p className="muted small">This project's root was removed.</p>
              : <FileTree key={`${root}/${repo}/${copy ?? ''}`} ref={tree} root={root} repo={repo} copy={copy} selected={treePath} gitStatus={gitStatus} onOpenFile={(f, key) => openFile(inOwn(f), undefined, key)} />}
          </div>
        </div></div>
        {p.rootInfo && !(root === 'hq' && repo !== 'HQ') /* an area is a folder of HQ's repo */ && <GitPanel key={copy ?? ''} root={root} repo={repo} copy={copy} git={git} refresh={refresh} onOpenDiff={openDiff} onOpenFile={(f) => openFile(inOwn(f))} onOpenAll={(staged) => guard(() => { setPreview(null); setReport(staged === undefined ? ALL : ALL + (staged ? ':s' : ':w')) })} onOpenCommit={(c, path) => guard(() => { setPreview(null); setReport(COMMIT + c.hash + (path ? ':' + path : '')) })} />}
      </div>

      <div className="pane centre">
        <div role="tablist" aria-label="Centre view" className="ctabs">
          {TABS.filter(([id]) => id !== 'chats' || chat || mine.length > 0).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className="ctab"
              onClick={() => guard(() => { setPreview(null); setReport(null); if (id === 'chats' && !chat) p.onOpenChat(mine[mine.length - 1].id); else setTab(id); if (id === 'chats' && chat) requestAnimationFrame(() => { document.getElementById(chatFocusId(chat))?.focus(); guardKeys('Enter') }) })}>
              {label}{id === 'chats' && chat && !viewed && isNeeds(chat) && <><span className="dot" style={{ background: LANE_COLOR[laneOf(chat)] }} /><span className="sr">{laneOf(chat) === 'finished' ? 'finished' : 'needs an answer'}</span></>}</button>
          ))}
        </div>
        {report?.startsWith(COPY) && !preview && <CopyDiff key={report} id={report.slice(COPY.length)} onClose={closeReport} />}
        {isAll(report) && !preview && <AllDiff root={root} repo={repo} copy={copy} git={git} staged={report === ALL ? undefined : report === ALL + ':s'} onClose={closeReport} />}
        {report?.startsWith(COMMIT) && !preview && <CommitDiff key={report} root={root} repo={repo} copy={copy} {...commitOf(report)} title={`${commitOf(report).path ?? shownCommit?.subject ?? ''}${commitOf(report).path || shownCommit ? ' · ' : ''}${commitOf(report).hash.slice(0, 7)}`} onClose={closeReport} />}
        {report && !isAll(report) && !report.startsWith(COPY) && !report.startsWith(COMMIT) && chat && !preview && <SubagentReport chat={chat} a={subs.find((x) => x.id === report)} onClose={closeReport} onOpenFile={showFile}
          onOpenUrl={(u) => { if (/^https?:\/\//i.test(u)) openInBrowser(u) }} />}
        {preview && diffOf && <Diff key={`${diffOf}:${preview}`} root={root} repo={repo} copy={copy} path={preview} staged={diffOf === 'staged'} git={git} back={<BackButton label={p.backLabel} onClick={p.onBack} esc={false} />} onClose={closePreview} onOpenFile={(f) => openFile(inOwn(f))} />}
        <GoToFile root={root} repo={repo} copy={copy} onOpen={(f) => openFile(inOwn(f))} />
        {preview && !diffOf && <Preview root={root} repo={repo} path={preview} line={previewLine} back={<BackButton label={p.backLabel} onClick={p.onBack} esc={false} />} onClose={closePreview} onOpenInBrowser={openInBrowser} onOpenFile={openFile} />}
        <div ref={p.browserSlot} hidden={!browserOn} className="centre-body" />
        <div hidden={tab !== 'terminal' || !!preview || !!report} className="centre-body">
          {terms && terms.length > 0 ? (
            <div className="tview">
              <div className="ttools" role="toolbar" aria-label="Terminal actions">
                <button className="btn ghost" onClick={() => startShell(() => api.newTerminal(root, repo, undefined, copy))}>New terminal</button>
                <button className="btn ghost" disabled={!active} onClick={() => startShell(() => api.newTerminal(root, repo, active ?? undefined, copy))}>Split terminal</button>
                <button className="btn ghost" disabled={!active} title="⌘F" onClick={() => active && handles.current.get(active)?.find()}>Find</button>
                <button className="btn ghost" disabled={!active || !hasOutput[active]} onClick={copyLast}>Copy last command output</button>
                <button className="btn ghost" disabled={!active} onClick={() => active && api.killTerminal(active)}>Kill terminal</button>
                <span className="muted small" role="status">{copyNote || termErr}</span>
                {copyPill}
              </div>
              <div className="tbody">
                <div className="tpanes">
                  {paneTerms.map((t) => (
                    <div key={t.id} className="tpane" data-active={t.id === active || undefined} onFocusCapture={() => setActive(t.id)}>
                      <Terminal chatId={t.id} readOnly={false} autoFocus={t.id === active} label={`${t.title}: Terminal in ${repo}`} project={project}
                        onOpenFile={openFile} onOpenUrl={(u) => { if (/^https?:\/\//i.test(u)) openInBrowser(u) }}
                        onHandle={(h) => { if (h) handles.current.set(t.id, h); else handles.current.delete(t.id) }}
                        onCommands={(n) => setHasOutput((m) => (m[t.id] === n > 0 ? m : { ...m, [t.id]: n > 0 }))} />
                    </div>
                  ))}
                </div>
                {terms.length > 1 && (
                  <ul className="tlist" aria-label="Terminals">
                    {terms.map((t) => {
                      const g = terms.filter((x) => x.group === t.group)
                      const tree = g.length < 2 ? '' : g[0].id === t.id ? '┌' : g[g.length - 1].id === t.id ? '└' : '├'
                      return (
                        <li key={t.id} className="trow">
                          <span className="ttree" aria-hidden="true">{tree}</span>
                          {renaming === t.id ? (
                            <input className="field trename" aria-label={`Rename ${t.title}`} defaultValue={t.title} autoFocus maxLength={40}
                              onBlur={(e) => rename(t.id, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') rename(t.id, e.currentTarget.value, true)
                                else if (e.key === 'Escape') { e.stopPropagation(); setRenaming(null); focusRow(t.id) }
                              }} />
                          ) : (
                            <button className="termname" data-id={t.id} aria-current={t.id === active || undefined} title="Double-click or F2 to rename"
                              onClick={() => { setActive(t.id); requestAnimationFrame(() => { if (!document.activeElement?.matches('.trename')) document.querySelector<HTMLElement>('.tpane[data-active] .xterm-helper-textarea')?.focus() }) }}
                              onDoubleClick={() => setRenaming(t.id)} onKeyDown={(e) => { if (e.key === 'F2') { e.preventDefault(); setRenaming(t.id) } }}>{t.title}</button>
                          )}
                          <button className="tkill" aria-label={`Kill ${t.title}`} title={`Kill ${t.title}`} onClick={() => api.killTerminal(t.id)}>
                            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" /></svg>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </div>
          ) : terms ? <p className="muted note">The shell exited. <button className="btn ghost" onClick={() => startShell(() => api.newTerminal(root, repo, undefined, copy))}>New terminal</button></p>
            : termErr ? <p className="muted note">{termErr}</p> : null}
        </div>
        <div hidden={tab !== 'chats' || !!preview || !!report} className="centre-body">
          {chat && (
            <ChatView key={chat.id} chat={chat} vt={p.vt} backLabel={p.backLabel} onBack={p.onBack} onEnd={p.onEnd} onPause={p.onPause} actions={<>{copyPill}{runBtn}</>} onOpenFile={openFile} onOpenEdited={openEdited} onCopyChanges={() => chat.copy && setReport(COPY + chat.copy.id)}
              onSetUp={() => guard(() => { setPreview(null); setReport(null); setTab('terminal'); if (terms) void loadTerms() })} onCommitFirst={commitFirst}
              onOpenUrl={(u) => { if (/^https?:\/\//i.test(u)) openInBrowser(u) }} />
          )}
        </div>
        <div hidden={tab !== 'project' || !!preview || !!report} className="centre-body">
          <div className="chatview">
            <div className="toprow"><BackButton label={p.backLabel} onClick={p.onBack} /><span className="pactions">{runBtn}</span></div>
            <div className="card headcard" style={{ viewTransitionName: chat ? undefined : p.vt ?? vtName('proj', `${root}-${repo}`) }}>
              <h1 id="project-h1" tabIndex={-1}>{repo}</h1>
              <span className="pills"><span className="pill">{p.rootInfo?.display ?? 'root removed'}</span></span>
              {stage && (
                <div className="runstage small" role="group" aria-label="Current run">
                  <span><span className="muted">Run: </span>{stage.step}</span>
                  {stage.waiting && <span style={{ color: 'var(--needs)' }}>Waiting on you: {stage.waiting}</span>}
                  {mine.length === 0 && <button className="btn ghost" disabled={!!blockedReason} title={blockedReason ?? 'Start a chat that runs /feature resume'}
                    onClick={() => guard(() => { void p.onNewChat(root, repo, 'Resume run', '/feature resume') })}>Resume run</button>}
                </div>
              )}
            </div>
            {readme === undefined ? null : readme === null ? <p className="muted note">No README.md or CLAUDE.md in this project.</p>
              : readmeEl}
          </div>
        </div>
        {p.sendTarget && <SendToChat chat={p.sendTarget} terminal={() => (active ? handles.current.get(active) : undefined)} onSend={p.onSend} />}
      </div>

      <Sessions root={root} repo={repo} chat={chat} chats={p.chats} pages={p.pages} blockedReason={blockedReason} canCopy={!['hq', 'claude', 'skills', 'agents', 'plugins'].includes(root) && git?.state === 'ok' && git.commits.length > 0}
        subs={subs} report={report} onOpenReport={(id) => guard(() => { setPreview(null); setReport(id) })} onSubStarted={() => guard(() => { setPreview(null); setReport(null); setTab('chats') })} onCommitFirst={commitFirst}
        onOpenChat={p.onOpenChat} onNewChat={p.onNewChat} onNew={() => { setPreview(null); setReport(null) }} />
    </div>
  )
}
