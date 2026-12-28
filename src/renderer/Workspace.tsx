import { useEffect, useMemo, useRef, useState } from 'react'
import type { Chat, Project, Result, Root, TerminalInfo } from '../shared/types'
import { BackButton, ChatView } from './ChatView'
import { SubagentPane, SubagentReport, useSubagents } from './Subagents'
import { Terminal, type TermHandle } from './Terminal'
import type { OpenUrl } from './Browser'
import { FileTree } from './FileTree'
import { CopyDiff, Diff } from './Diff'
import { KeptCopies, OwnCopy } from './Copies'
import { changeId, Chevron, GitPanel, useGit } from './GitPanel'
import { GhMarkdown, Preview } from './Preview'
import { guard } from './Unsaved'
import { Suggested } from './Suggested'
import { SendToChat, type SendFrom } from './SendToChat'
import { chatFocusId, clock, go, guardKeys, isNeeds, LANE_COLOR, runCommand, sameProject, useNow, vtName } from './util'
import { laneOf, statusLabel } from '../shared/status'

const api = window.agentControl
type CentreTab = 'project' | 'chats' | 'terminal' | 'browser'
const TABS: Array<[CentreTab, string]> = [['project', 'Project'], ['chats', 'Chats'], ['terminal', 'Terminal'], ['browser', 'Browser']]
const COPY = 'copy:' // a `report` of this form is that copy's diff: both cover the centre and close alike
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
  land?: string                  // opened from HQ's file tree: Files starts open, focus on this row ('' = the first)
  onArea(repo: string, land: string): void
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
  onOpenChat(id: string): void
  onNewChat(root: string, repo: string, name?: string, prompt?: string, ownCopy?: boolean): Promise<boolean>
  sendTarget?: Chat              // Send to chat: the open chat, else the one last opened here
  onSend(chatId: string, text: string, from: SendFrom | undefined, sent: () => void): void
}

function Sessions({ root, repo, chat, chats, pages, blockedReason, canCopy, subs, report, onOpenChat, onNewChat, onNew, onOpenReport, onSubStarted }: Pick<Props, 'root' | 'repo' | 'chat' | 'chats' | 'pages' | 'onOpenChat' | 'onNewChat'> & {
  blockedReason: string | null; canCopy: boolean; subs: ReturnType<typeof useSubagents>; report: string | null; onNew(): void; onOpenReport(id: string): void; onSubStarted(): void }) {
  const now = useNow()
  const [text, setText] = useState('')
  const [copy, setCopy] = useState(false)
  const mine = chats.filter((c) => sameProject(c, root, repo))

  function submit(e?: React.FormEvent) {
    e?.preventDefault()
    if (blockedReason) return
    guard(async () => {
      onNew()
      if (await onNewChat(root, repo, text.trim() || undefined, undefined, copy && canCopy)) { setText(''); setCopy(false) }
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
      <KeptCopies root={root} repo={repo} onChanges={(id) => onOpenReport(COPY + id)} />
      <Suggested project={{ root, repo }} onOpen={(id) => guard(() => { onNew(); onOpenChat(id) })} />
      </section>
      <SubagentPane chat={chat} list={subs} now={now} selected={report} blockedReason={blockedReason} onOpen={onOpenReport} onStarted={onSubStarted} />
    </aside>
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
  const project = useMemo(() => ({ root, repo }), [root, repo])
  // Project terminals (api.md §2 Terminal): several shells, split into side-by-side groups. null = not loaded yet.
  const [terms, setTerms] = useState<TerminalInfo[] | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [termErr, setTermErr] = useState<string | null>(null)
  const [hasOutput, setHasOutput] = useState<Record<string, boolean>>({})
  const handles = useRef(new Map<string, TermHandle>())
  const loadTerms = (pick?: string) => api.listTerminals(root, repo).then((l) => {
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
    startShell(() => api.openTerminal(root, repo)) // the first shell, or the live ones again after a remount
  }, [tab, terms, root, repo]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => api.onTerminalExited(() => { setTermErr(null); loadTerms() }), [root, repo]) // eslint-disable-line react-hooks/exhaustive-deps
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
  const [filesOpen, setFilesOpen] = useState(p.land !== undefined)
  const { git, refresh } = useGit(root, repo)
  const gitStatus = useMemo(() => git?.state === 'ok' ? Object.fromEntries(git.changes.map((c) => [c.path, c.status])) : {}, [git])
  const [diffOf, setDiffOf] = useState<'staged' | 'unstaged' | null>(null) // `preview` shows as this diff, not as a file
  const byKey = useRef(false) // the preview was opened from the file tree or Changes by keyboard: closing returns to that row
  const showFile = (f: string, line?: number, fromTreeKey = false) => { byKey.current = fromTreeKey; go(() => { setPreview(f); setPreviewLine(line); setDiffOf(null) }, null) }
  const openFile = (f: string, line?: number, fromTreeKey = false) => f === preview && !diffOf ? setPreviewLine(line) : guard(() => { setReport(null); showFile(f, line, fromTreeKey) })
  const openDiff = (f: string, staged: boolean, fromKey: boolean) => guard(() => {
    byKey.current = fromKey
    go(() => { setReport(null); setPreview(f); setDiffOf(staged ? 'staged' : 'unstaged') }, null)
  })
  const [run, setRun] = useState<string | null | undefined>(undefined) // undefined = loading, null = no start command found
  const runRepo = () => guard(async () => {
    if (!run) return
    setPreview(null); setReport(null); setTab('terminal')
    const id = await startShell(() => api.openTerminal(root, repo)) // the first shell; a fresh one if none is alive
    if (id) api.ptyWrite(id, run + '\r') // the pty buffers it until the shell reads
  })
  const openInBrowser = (url: string) => guard(() => { setPreview(null); setReport(null); setTab('browser'); p.onBrowserOpen(url) })
  const runBtn = (
    <button className="btn ghost" aria-label={`Run ${repo}`} disabled={!p.project || !run} onClick={runRepo}
      title={run || (run === null || !p.project ? "Couldn't tell how to run this repo." : undefined)}>Run this repo</button>
  )
  // A subagent's status or report in the centre (opened from the Sessions pane); dropped when the chat changes.
  const subs = useSubagents(chat?.id)
  const [report, setReport] = useState<string | null>(null)
  const [reportOf, setReportOf] = useState(chat?.id)
  if (reportOf !== chat?.id) { setReportOf(chat?.id); setReport(null) }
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

  const closePreview = () => guard(() => go(() => setPreview(null), chat && tab === 'chats' && !byKey.current ? chatFocusId(chat) : preview ? diffOf ? changeId(preview, diffOf === 'staged') : 'ti:' + preview : null))
  const closeReport = () => go(() => setReport(null), chatFocusId(chat)) // a no-op focus while another tab hides the chat
  useEffect(() => {
    if (!preview && !report) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as Element).closest?.('.xterm')) { e.preventDefault() /* or this same Esc closes the question it opens */; if (preview) closePreview(); else closeReport() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const blockedReason = p.noClaude ? NO_CLAUDE : !p.project ? 'That repo is gone' : null

  return (
    <div className="ws">
      <div className={`pane files${filesOpen ? '' : ' shut'}`}>
        <div className="filesbody"><div>
          <h2 className="ghead"><button aria-expanded={filesOpen} onClick={() => setFilesOpen(!filesOpen)}><Chevron open={filesOpen} />Files</button></h2>
          {/* hidden, not unmounted, so expanded folders survive a collapse */}
          <div hidden={!filesOpen}>
            {!p.rootInfo ? <p className="muted small">This project's root was removed.</p>
              : <FileTree root={root} repo={repo} startFile={p.initialPreview} land={p.land} onArea={p.onArea} selected={preview} gitStatus={gitStatus} onOpenFile={(f, key) => openFile(f, undefined, key)} />}
          </div>
        </div></div>
        {p.rootInfo && !(root === 'hq' && repo !== 'HQ') /* an area is a folder of HQ's repo */ && <GitPanel root={root} repo={repo} git={git} refresh={refresh} onOpenDiff={openDiff} />}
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
        {report && !report.startsWith(COPY) && chat && !preview && <SubagentReport chat={chat} a={subs.find((x) => x.id === report)} onClose={closeReport} onOpenFile={showFile}
          onOpenUrl={(u) => { if (/^https?:\/\//i.test(u)) openInBrowser(u) }} />}
        {preview && diffOf && <Diff key={`${diffOf}:${preview}`} root={root} repo={repo} path={preview} staged={diffOf === 'staged'} git={git} back={<BackButton label={p.backLabel} onClick={p.onBack} esc={false} />} onClose={closePreview} onOpenFile={openFile} />}
        {preview && !diffOf && <Preview root={root} repo={repo} path={preview} line={previewLine} back={<BackButton label={p.backLabel} onClick={p.onBack} esc={false} />} onClose={closePreview} onOpenInBrowser={openInBrowser} onOpenFile={openFile} />}
        <div ref={p.browserSlot} hidden={!browserOn} className="centre-body" />
        <div hidden={tab !== 'terminal' || !!preview || !!report} className="centre-body">
          {terms && terms.length > 0 ? (
            <div className="tview">
              <div className="ttools" role="toolbar" aria-label="Terminal actions">
                <button className="btn ghost" onClick={() => startShell(() => api.newTerminal(root, repo))}>New terminal</button>
                <button className="btn ghost" disabled={!active} onClick={() => startShell(() => api.newTerminal(root, repo, active ?? undefined))}>Split terminal</button>
                <button className="btn ghost" disabled={!active} title="⌘F" onClick={() => active && handles.current.get(active)?.find()}>Find</button>
                <button className="btn ghost" disabled={!active || !hasOutput[active]} onClick={copyLast}>Copy last command output</button>
                <button className="btn ghost" disabled={!active} onClick={() => active && api.killTerminal(active)}>Kill terminal</button>
                <span className="muted small" role="status">{copyNote || termErr}</span>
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
          ) : terms ? <p className="muted note">The shell exited. <button className="btn ghost" onClick={() => startShell(() => api.newTerminal(root, repo))}>New terminal</button></p>
            : termErr ? <p className="muted note">{termErr}</p> : null}
        </div>
        <div hidden={tab !== 'chats' || !!preview || !!report} className="centre-body">
          {chat && (
            <ChatView key={chat.id} chat={chat} vt={p.vt} backLabel={p.backLabel} onBack={p.onBack} onEnd={p.onEnd} actions={runBtn} onOpenFile={openFile} onCopyChanges={() => chat.copy && setReport(COPY + chat.copy.id)}
              onOpenUrl={(u) => { if (/^https?:\/\//i.test(u)) openInBrowser(u) }} />
          )}
        </div>
        <div hidden={tab !== 'project' || !!preview || !!report} className="centre-body">
          <div className="chatview">
            <div className="toprow"><BackButton label={p.backLabel} onClick={p.onBack} /><span className="pactions">{runBtn}</span></div>
            <div className="card headcard" style={{ viewTransitionName: chat ? undefined : p.vt ?? vtName('proj', `${root}-${repo}`) }}>
              <h1 id="project-h1" tabIndex={-1}>{repo}</h1>
              <span className="pills"><span className="pill">{p.rootInfo?.display ?? 'root removed'}</span></span>
            </div>
            {readme === undefined ? null : readme === null ? <p className="muted note">No README.md or CLAUDE.md in this project.</p>
              : readmeEl}
          </div>
        </div>
        {p.sendTarget && <SendToChat chat={p.sendTarget} terminal={() => (active ? handles.current.get(active) : undefined)} onSend={p.onSend} />}
      </div>

      <Sessions root={root} repo={repo} chat={chat} chats={p.chats} pages={p.pages} blockedReason={blockedReason} canCopy={!['hq', 'claude', 'skills', 'agents', 'plugins'].includes(root) && git?.state === 'ok' && git.commits.length > 0}
        subs={subs} report={report} onOpenReport={(id) => guard(() => { setPreview(null); setReport(id) })} onSubStarted={() => guard(() => { setPreview(null); setReport(null); setTab('chats') })}
        onOpenChat={p.onOpenChat} onNewChat={p.onNewChat} onNew={() => { setPreview(null); setReport(null) }} />
    </div>
  )
}
