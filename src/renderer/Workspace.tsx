import { useEffect, useMemo, useState } from 'react'
import type { Chat, Project, Root } from '../shared/types'
import { BackButton, ChatView } from './ChatView'
import { SubagentPane, SubagentReport, useSubagents } from './Subagents'
import { Terminal } from './Terminal'
import type { OpenUrl } from './Browser'
import { FileTree } from './FileTree'
import { Chevron, GitPanel, useGit } from './GitPanel'
import { GhMarkdown, Preview } from './Preview'
import { clock, go, isNeeds, runCommand, sameProject, statusLabel, useNow, vtName } from './util'

const api = window.agentControl
type CentreTab = 'project' | 'chats' | 'terminal' | 'browser'
const TABS: Array<[CentreTab, string]> = [['project', 'Project'], ['chats', 'Chats'], ['terminal', 'Terminal'], ['browser', 'Browser']]
const NO_CLAUDE = "claude isn't on your PATH. Install Claude Code, then come back to this window."

interface Props {
  root: string
  repo: string
  chat?: Chat                    // set when a chat is in the centre
  fresh: boolean
  vt?: string
  rootInfo?: Root
  project?: Project
  projects: Project[]
  chats: Chat[]
  noClaude: boolean
  backLabel: string
  initialPreview?: string        // file shown in the Preview pane on open
  browserUrl?: OpenUrl | null    // a page one of this project's chats opened (api.md §3)
  browserSlot: React.RefObject<HTMLDivElement | null>  // where the App-level Browser is laid over (hidden unless the Browser tab shows)
  onBrowserOpen(url: string): void
  revealBrowser?: boolean        // Settings: Show browsers Claude opens; a chat opened a page here, so show the Browser tab
  onRevealed(): void
  onBack(): void
  onEnd(): void
  onOpenChat(id: string): void
  onNewChat(root: string, repo: string, name?: string): Promise<boolean>
}

function Sessions({ root, repo, chat, chats, blockedReason, subs, report, onOpenChat, onNewChat, onNew, onOpenReport, onSubStarted }: Pick<Props, 'root' | 'repo' | 'chat' | 'chats' | 'onOpenChat' | 'onNewChat'> & {
  blockedReason: string | null; subs: ReturnType<typeof useSubagents>; report: string | null; onNew(): void; onOpenReport(id: string): void; onSubStarted(): void }) {
  const now = useNow()
  const [text, setText] = useState('')
  const mine = chats.filter((c) => sameProject(c, root, repo))

  async function submit(e?: React.FormEvent) {
    e?.preventDefault()
    if (blockedReason) return
    onNew()
    if (await onNewChat(root, repo, text.trim() || undefined)) setText('')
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
                onClick={() => { onNew(); onOpenChat(c.id) }}>
                <span className="dot" style={{ background: isNeeds(c) ? 'var(--needs)' : 'var(--working)' }} />
                <span className="grow stitle">{c.title}</span>
                <span className="muted small">{statusLabel(c)}</span>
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
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
        <button className="btn ghost solid" type="submit" aria-label={`New chat in ${repo}`} disabled={!!blockedReason} title={blockedReason ?? undefined}>New chat</button>
      </form>
      </section>
      <SubagentPane chat={chat} list={subs} now={now} selected={report} blockedReason={blockedReason} onOpen={onOpenReport} onStarted={onSubStarted} />
    </aside>
  )
}

export function Workspace(p: Props) {
  const { root, repo, chat } = p
  const [readme, setReadme] = useState<{ path: string; text: string } | null | undefined>(undefined) // undefined = loading, null = none
  const [preview, setPreview] = useState<string | null>(p.initialPreview ?? null)
  const [tab, setTab] = useState<CentreTab>(chat ? 'chats' : 'project')
  // Opening a chat shows the Chats tab; leaving it (Back, ended) falls back to Project. Set during render so focus lands right.
  const [shown, setShown] = useState(chat?.id)
  if (shown !== chat?.id) { setShown(chat?.id); setTab((t) => (chat ? 'chats' : t === 'chats' ? 'project' : t)) }
  const mine = p.chats.filter((c) => sameProject(c, root, repo))
  const [term, setTerm] = useState<{ id: string } | { error: string } | 'exited' | null>(null)
  useEffect(() => {
    if (tab !== 'terminal' || term) return
    let live = true
    api.openTerminal(root, repo).then((r) => live && setTerm(r.ok ? r.value : { error: r.error.message }), () => live && setTerm({ error: "Couldn't start a shell." }))
    return () => { live = false }
  }, [tab, term, root, repo])
  const termId = term && typeof term === 'object' && 'id' in term ? term.id : null
  useEffect(() => api.onTerminalExited((id) => { if (id === termId) setTerm('exited') }), [termId])
  const [filesOpen, setFilesOpen] = useState(false)
  const { git, refresh } = useGit(root, repo)
  const gitStatus = useMemo(() => git?.state === 'ok' ? Object.fromEntries(git.changes.map((c) => [c.path, c.status])) : {}, [git])
  const openFile = (f: string) => go(() => { setReport(null); setPreview(f) }, null)
  const [run, setRun] = useState<string | null | undefined>(undefined) // undefined = loading, null = no start command found
  const [pendingRun, setPendingRun] = useState<string | null>(null)
  const runRepo = () => {
    if (!run) return
    setPreview(null); setReport(null); setTab('terminal')
    if (term === 'exited' || (term && 'error' in term)) setTerm(null) // start a fresh shell
    setPendingRun(run)
  }
  // Typed once the project shell exists; the pty buffers it until the shell reads.
  useEffect(() => {
    if (!pendingRun) return
    if (termId) { api.ptyWrite(termId, pendingRun + '\r'); setPendingRun(null) }
    else if (term && typeof term === 'object' && 'error' in term) setPendingRun(null) // the shell failed: don't run it later by surprise
  }, [termId, term, pendingRun])
  const openInBrowser = (url: string) => { setPreview(null); setReport(null); setTab('browser'); p.onBrowserOpen(url) }
  const runBtn = (
    <button className="btn ghost" aria-label={`Run ${repo}`} disabled={!p.project || !run} onClick={runRepo}
      title={run || (run === null || !p.project ? "Couldn't tell how to run this repo." : undefined)}>Run this repo</button>
  )
  // A subagent's status or report in the centre (opened from the Sessions pane); dropped when the chat changes.
  const subs = useSubagents(chat?.id)
  const [report, setReport] = useState<string | null>(null)
  const [reportOf, setReportOf] = useState(chat?.id)
  if (reportOf !== chat?.id) { setReportOf(chat?.id); setReport(null) }
  useEffect(() => { if (p.browserUrl) openInBrowser(p.browserUrl.url) }, [p.browserUrl]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (p.revealBrowser) { setPreview(null); setTab('browser'); p.onRevealed() } }, [p.revealBrowser]) // eslint-disable-line react-hooks/exhaustive-deps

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

  const closePreview = () => {
    const was = preview
    go(() => setPreview(null), was ? 'ti:' + was : null)
  }
  useEffect(() => {
    if (!preview && !report) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as Element).closest?.('.xterm')) { if (preview) closePreview(); else setReport(null) } }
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
              : <FileTree root={root} repo={repo} selected={preview} gitStatus={gitStatus} onOpenFile={openFile} />}
          </div>
        </div></div>
        {p.rootInfo && <GitPanel root={root} repo={repo} git={git} refresh={refresh} onOpenFile={openFile} />}
      </div>

      <div className="pane centre">
        <div role="tablist" aria-label="Centre view" className="ctabs">
          {TABS.filter(([id]) => id !== 'chats' || chat || mine.length > 0).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className="ctab"
              onClick={() => { setPreview(null); setReport(null); if (id === 'chats' && !chat) p.onOpenChat(mine[mine.length - 1].id); else setTab(id) }}>{label}</button>
          ))}
        </div>
        {report && chat && !preview && <SubagentReport chat={chat} a={subs.find((x) => x.id === report)} onClose={() => setReport(null)}
          onOpenUrl={(u) => { if (/^https?:\/\//i.test(u)) openInBrowser(u) }} />}
        {preview && <Preview root={root} repo={repo} path={preview} back={<BackButton label={p.backLabel} onClick={p.onBack} esc={false} />} onClose={closePreview} onOpenInBrowser={openInBrowser} onOpenFile={openFile} />}
        <div ref={p.browserSlot} hidden={tab !== 'browser' || !!preview || !!report} className="centre-body" />
        <div hidden={tab !== 'terminal' || !!preview || !!report} className="centre-body">
          {termId ? <Terminal key={termId} chatId={termId} readOnly={false} autoFocus label={`Terminal in ${repo}`} onOpenUrl={(u) => { if (/^https?:\/\//i.test(u)) openInBrowser(u) }} />
            : term === 'exited' ? <p className="muted note">The shell exited. <button className="btn ghost" onClick={() => setTerm(null)}>New terminal</button></p>
            : term && typeof term === 'object' && 'error' in term ? <p className="muted note">{term.error}</p> : null}
        </div>
        <div hidden={tab !== 'chats' || !!preview || !!report} className="centre-body">
          {chat && (
            <ChatView key={chat.id} chat={chat} fresh={p.fresh} vt={p.vt} backLabel={p.backLabel} onBack={p.onBack} onEnd={p.onEnd} actions={runBtn}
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
              : <GhMarkdown root={root} repo={repo} path={readme.path} text={readme.text} onOpenUrl={openInBrowser} onOpenFile={openFile} />}
          </div>
        </div>
      </div>

      <Sessions root={root} repo={repo} chat={chat} chats={p.chats} blockedReason={blockedReason}
        subs={subs} report={report} onOpenReport={(id) => { setPreview(null); setReport(id) }} onSubStarted={() => { setPreview(null); setReport(null); setTab('chats') }}
        onOpenChat={p.onOpenChat} onNewChat={p.onNewChat} onNew={() => { setPreview(null); setReport(null) }} />
    </div>
  )
}
