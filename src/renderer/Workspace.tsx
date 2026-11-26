import { useEffect, useMemo, useState } from 'react'
import type { Chat, Project, Root } from '../shared/types'
import { BackButton, ChatView } from './ChatView'
import { Browser, type OpenUrl } from './Browser'
import { FileTree } from './FileTree'
import { Chevron, GitPanel, useGit } from './GitPanel'
import { GhMarkdown, Preview } from './Preview'
import { clock, go, isNeeds, sameProject, statusLabel, useNow, vtName } from './util'

const api = window.agentControl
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
  onBack(): void
  onEnd(): void
  onOpenChat(id: string): void
  onNewChat(root: string, repo: string, name?: string): Promise<boolean>
}

function Sessions({ root, repo, chat, chats, blockedReason, onOpenChat, onNewChat, onNew }: Pick<Props, 'root' | 'repo' | 'chat' | 'chats' | 'onOpenChat' | 'onNewChat'> & { blockedReason: string | null; onNew(): void }) {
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
    </aside>
  )
}

export function Workspace(p: Props) {
  const { root, repo, chat } = p
  const [readme, setReadme] = useState<{ path: string; text: string } | null | undefined>(undefined) // undefined = loading, null = none
  const [preview, setPreview] = useState<string | null>(p.initialPreview ?? null)
  const [tab, setTab] = useState<'main' | 'browser'>('main')
  const [filesOpen, setFilesOpen] = useState(false)
  const [openUrl, setOpenUrl] = useState<OpenUrl | null>(null)
  const { git, refresh } = useGit(root, repo)
  const gitStatus = useMemo(() => git?.state === 'ok' ? Object.fromEntries(git.changes.map((c) => [c.path, c.status])) : {}, [git])
  const openFile = (f: string) => go(() => setPreview(f), null)
  const openInBrowser = (url: string) => { setPreview(null); setTab('browser'); setOpenUrl((o) => ({ url, n: (o?.n ?? 0) + 1 })) }
  useEffect(() => { if (p.browserUrl) openInBrowser(p.browserUrl.url) }, [p.browserUrl]) // eslint-disable-line react-hooks/exhaustive-deps

  // Refetch whenever the project list refreshes (mount + window focus).
  useEffect(() => {
    let live = true
    const text = (f: string) => api.readFile(root, repo, f).then((r) => r.state === 'text' ? { path: f, text: r.text } : null, () => null)
    text('README.md').then((t) => t ?? text('CLAUDE.md')).then((t) => live && setReadme(t))
    return () => { live = false }
  }, [root, repo, p.projects])

  const closePreview = () => {
    const was = preview
    go(() => setPreview(null), was ? 'ti:' + was : null)
  }
  useEffect(() => {
    if (!preview) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as Element).closest?.('.xterm')) closePreview() }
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
          {([['main', chat ? chat.title : 'Project'], ['browser', 'Browser']] as const).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className="ctab" onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
        {preview && <Preview root={root} repo={repo} path={preview} onClose={closePreview} onOpenInBrowser={openInBrowser} onOpenFile={openFile} />}
        <div hidden={tab !== 'browser' || !!preview} className="centre-body"><Browser open={openUrl} /></div>
        <div hidden={tab !== 'main' || !!preview} className="centre-body">
          {chat ? (
            <ChatView key={chat.id} chat={chat} fresh={p.fresh} vt={p.vt} backLabel={p.backLabel} onBack={p.onBack} onEnd={p.onEnd}
              onOpenUrl={(u) => { if (/^https?:\/\//i.test(u)) openInBrowser(u) }} />
          ) : (
            <div className="chatview">
              <div className="toprow"><BackButton label={p.backLabel} onClick={p.onBack} /></div>
              <div className="card headcard" style={{ viewTransitionName: p.vt ?? vtName('proj', `${root}-${repo}`) }}>
                <h1 id="project-h1" tabIndex={-1}>{repo}</h1>
                <span className="pills"><span className="pill">{p.rootInfo?.display ?? 'root removed'}</span></span>
              </div>
              {readme === undefined ? null : readme === null ? <p className="muted note">No README.md or CLAUDE.md in this project.</p>
                : <GhMarkdown root={root} repo={repo} path={readme.path} text={readme.text} onOpenUrl={openInBrowser} onOpenFile={openFile} />}
            </div>
          )}
        </div>
      </div>

      <Sessions root={root} repo={repo} chat={chat} chats={p.chats} blockedReason={blockedReason}
        onOpenChat={p.onOpenChat} onNewChat={p.onNewChat} onNew={() => setPreview(null)} />
    </div>
  )
}
