import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, Chat, Project, Root } from '../shared/types'
import { Sidebar } from './Sidebar'
import { Workspace } from './Workspace'
import { Board } from './Board'
import { go } from './util'

const api = window.agentControl
// The three-pane view; `prev` is where Back goes (null = the tab's board/grid).
interface ProjView { kind: 'project'; root: string; repo: string; vt?: string; prev: View }
interface ChatV { kind: 'chat'; chatId: string; fresh: boolean; vt?: string; prev: View }
type View = ProjView | ChatV | null
export type Tab = 'chats' | 'projects'
// The Claude entry (~/.claude) is not a configured root; main serves it under this reserved id (docs/api.md §1).
const CLAUDE_ROOT: Root = { id: 'claude', path: '', display: '~/.claude', isDefault: true, state: 'ok' }

const TABS: [Tab, string, string][] = [
  ['chats', 'Chats', 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
  ['projects', 'Projects', 'M3 6.5A1.5 1.5 0 014.5 5H9l2 2h8.5A1.5 1.5 0 0121 8.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5z']
]

const CLAUDE_ICON = 'M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4'
const RAIL = [
  ['Skills', 'M12 3l2.6 5.6 6 .6-4.5 4 1.3 6L12 16.2 6.6 19.2l1.3-6-4.5-4 6-.6z'],
  ['Agents', 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3 3 0 010 6M18 14c2 .7 3 2.8 3 6M12 8a3.2 3.2 0 11-6.4 0 3.2 3.2 0 016.4 0z'],
  ['Plugins', 'M9 3v4M15 3v4M7 7h10v4a5 5 0 01-10 0zM12 16v5'],
  ['GitHub', 'M8.5 6a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM8.5 18a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM20.5 9a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM6 8.5v7M18 11.5c0 3-3 4-9.5 5.5']
]

export default function App() {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [appState, setAppState] = useState<AppState | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [chats, setChats] = useState<Chat[]>([])
  const [view, setView] = useState<View>(null)
  const [tab, setTab] = useState<Tab>('chats')
  const [error, setError] = useState<string | null>(null)
  const [lastProj, setLastProj] = useState<{ root: string; name: string } | null>(null)
  const [sbOpen, setSbOpen] = useState(true)
  const [selRoot, setSelRoot] = useState('default')
  const chatsRef = useRef(chats)
  chatsRef.current = chats

  const load = useCallback(() => {
    api.refresh()
      .then((r) => { setProjects(r.projects); setAppState(r.appState); setLoadError(false) })
      .catch(() => setLoadError(true))
  }, [])

  useEffect(() => {
    load()
    window.addEventListener('focus', load)
    // Subscribe first, then snapshot, so no change is missed (docs/api.md).
    const offs = [
      api.onChatsChanged(setChats),
      api.onAppStateChanged(setAppState),
      api.onOpenChat((id) =>
        id && chatsRef.current.some((c) => c.id === id)
          ? go(() => setView({ kind: 'chat', chatId: id, fresh: false, prev: null }), 'chat-h1')
          : go(() => { setView(null); setTab('chats') }, 'board-h1'))
    ]
    api.listChats().then(setChats)
    return () => { window.removeEventListener('focus', load); offs.forEach((f) => f()) }
  }, [load])

  const viewedChat = view?.kind === 'chat' ? view.chatId : null
  useEffect(() => api.setViewedChat(viewedChat), [viewedChat])

  // The open chat vanished (self-exit 0, ended elsewhere): back to its project view (spec §11).
  useEffect(() => {
    if (view?.kind === 'chat' && !chats.some((c) => c.id === view.chatId)) {
      setView(view.prev)
      setTimeout(() => document.getElementById(view.prev ? 'project-h1' : 'board-h1')?.focus())
    }
  }, [chats, view])

  const back = useCallback(() => {
    if (!view) return
    go(() => setView(view.prev), view.prev ? (view.prev.kind === 'project' ? 'project-h1' : 'chat-h1') : 'board-h1')
  }, [view])

  // Esc goes Back only from outside the terminal (inside, claude uses it to interrupt).
  // An open preview or context menu takes the Esc first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !view || (e.target as Element).closest?.('.xterm')) return
      if (document.querySelector('[data-preview], [role="menu"]')) return
      back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view, back])

  async function newChat(root: string, repo: string, name?: string) {
    setError(null)
    setLastProj({ root, name: repo })
    const r = await api.startChat(root, repo, name)
    if (!r.ok) {
      setError(r.error.code === 'REPO_GONE' ? 'That repo is gone.' : r.error.message)
      return false
    }
    const chat = r.value
    // Back from a new chat goes to the project view it was started from, if any.
    const prev = view?.kind === 'project' ? view : view?.kind === 'chat' ? view.prev : null
    go(() => {
      setChats((cs) => (cs.some((c) => c.id === chat.id) ? cs : [...cs, chat]))
      setView({ kind: 'chat', chatId: chat.id, fresh: true, prev })
    }, null)
    return true
  }

  const end = (id: string) => { api.endChat(id) }
  const dismiss = (id: string) => { api.dismissChat(id) }
  const openFromBoard = (chatId: string) => go(() => setView({ kind: 'chat', chatId, fresh: false, prev: null }), 'chat-h1')
  const openFromWs = (chatId: string) =>
    go(() => setView({ kind: 'chat', chatId, fresh: false, prev: view?.kind === 'chat' ? view.prev : view }), 'chat-h1')
  const openProject = (root: string, repo: string, vt?: string) =>
    go(() => setView({ kind: 'project', root, repo, vt, prev: null }), 'project-h1')

  const roots = appState?.roots ?? []
  const sel = roots.some((r) => r.id === selRoot) ? selRoot : 'default'
  const noClaude = appState ? !appState.claudeFound : false
  const current = view?.kind === 'chat' ? chats.find((c) => c.id === view.chatId) : undefined
  const wsRoot = view?.kind === 'project' ? view.root : current?.root
  const wsRepo = view?.kind === 'project' ? view.repo : current?.repo
  const backLabel = view?.prev?.kind === 'project' ? view.prev.repo : tab === 'projects' && view?.kind === 'project' ? 'All projects' : 'All chats'

  return (
    <div className="shell">
      <nav aria-label="Sections" className="rail">
        {TABS.map(([t, name, d]) => (
          <button key={t} className="rail-item" aria-current={tab === t && wsRoot !== 'claude' ? 'page' : undefined}
            onClick={() => go(() => { setView(null); setTab(t) }, 'board-h1')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>{name}
          </button>
        ))}
        {projects?.some((p) => p.root === 'claude') && (
          <button className="rail-item" aria-label="Open Claude" title="~/.claude" aria-current={wsRoot === 'claude' ? 'page' : undefined}
            onClick={() => openProject('claude', 'Claude')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d={CLAUDE_ICON} /></svg>Claude
          </button>
        )}
        {RAIL.map(([name, d]) => (
          <button key={name} className="rail-item" aria-disabled="true" tabIndex={-1} title="Coming later" onClick={(e) => e.preventDefault()}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d={d} /></svg>{name}
          </button>
        ))}
      </nav>

      <Sidebar tab={tab} hidden={!!view || !sbOpen} roots={roots} projects={projects ?? []} chats={chats}
        selRoot={sel} onSelRoot={setSelRoot} onOpenProject={(r, n) => openProject(r, n)} onRootsChanged={load} />
      {!view && (
        <button className={`sbtoggle${sbOpen ? '' : ' closed'}`} aria-label="Toggle sidebar" aria-expanded={sbOpen}
          title={sbOpen ? 'Hide sidebar' : 'Show sidebar'} onClick={() => setSbOpen((o) => !o)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
        </button>
      )}

      <main className={view ? 'wide' : undefined}>
        {error && <p className="banner warn" role="alert">{error}</p>}
        {view && wsRoot !== undefined && wsRepo !== undefined ? (
          <Workspace
            key={`${wsRoot}/${wsRepo}`} root={wsRoot} repo={wsRepo} chat={current}
            fresh={view.kind === 'chat' && view.fresh} vt={view.vt}
            rootInfo={wsRoot === 'claude' ? CLAUDE_ROOT : roots.find((r) => r.id === wsRoot)} project={projects?.find((p) => p.root === wsRoot && p.name === wsRepo)}
            projects={projects ?? []} chats={chats} noClaude={noClaude} backLabel={backLabel}
            onBack={back} onOpenChat={openFromWs} onNewChat={newChat}
            onEnd={() => { if (current) { go(() => setView(null), 'board-h1'); current.status === 'exited' ? dismiss(current.id) : end(current.id) } }}
          />
        ) : (
          <Board tab={tab} projects={projects} roots={roots} selRoot={sel} loadError={loadError} appState={appState} chats={chats} lastProj={lastProj}
            onOpen={openFromBoard} onEnd={end} onDismiss={dismiss} onNewChat={newChat} onOpenProject={openProject} />
        )}
      </main>
    </div>
  )
}
