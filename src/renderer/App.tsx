import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, Chat, Project } from '../shared/types'
import { Board } from './Board'
import { ChatView } from './ChatView'
import { go, isNeeds, vtName } from './util'

const api = window.agentControl
type View = { chatId: string; fresh: boolean; vt?: string } | null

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
  const [error, setError] = useState<string | null>(null)
  const [lastRepo, setLastRepo] = useState<string | null>(null)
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
          ? go(() => setView({ chatId: id, fresh: false }), 'chat-h1')
          : go(() => setView(null), 'board-h1'))
    ]
    api.listChats().then(setChats)
    return () => { window.removeEventListener('focus', load); offs.forEach((f) => f()) }
  }, [load])

  useEffect(() => api.setViewedChat(view?.chatId ?? null), [view?.chatId])

  // The open chat vanished (self-exit 0, ended elsewhere): back to the board.
  useEffect(() => {
    if (view && !chats.some((c) => c.id === view.chatId)) {
      setView(null)
      setTimeout(() => document.getElementById('board-h1')?.focus())
    }
  }, [chats, view])

  const back = useCallback(() => go(() => setView(null), 'board-h1'), [])

  // Esc goes Back only from outside the terminal; inside, claude uses it to interrupt.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && view && !(e.target as Element).closest?.('.xterm')) back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view, back])

  async function newChat(repo: string, prompt?: string, vt?: string) {
    setError(null)
    setLastRepo(repo)
    const r = await api.startChat(repo, prompt)
    if (!r.ok) {
      setError(r.error.code === 'REPO_GONE' ? 'That repo is gone.' : r.error.message)
      return false
    }
    const chat = r.value
    go(() => {
      setChats((cs) => (cs.some((c) => c.id === chat.id) ? cs : [...cs, chat]))
      setView({ chatId: chat.id, fresh: true, vt })
    }, null)
    return true
  }

  const end = (id: string) => { api.endChat(id) }
  const dismiss = (id: string) => { api.dismissChat(id) }
  const open = (chatId: string) => go(() => setView({ chatId, fresh: false }), 'chat-h1')
  const current = view && chats.find((c) => c.id === view.chatId)
  const noClaude = appState ? !appState.claudeFound : false
  const needsDot = (name: string) => chats.some((c) => c.repo === name && isNeeds(c))

  return (
    <div className="shell">
      <nav aria-label="Sections" className="rail">
        <button className="rail-item" aria-current="page" onClick={back}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>Chats
        </button>
        {RAIL.map(([name, d]) => (
          <button key={name} className="rail-item" aria-disabled="true" tabIndex={-1} title="Coming later" onClick={(e) => e.preventDefault()}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d={d} /></svg>{name}
          </button>
        ))}
      </nav>

      <aside aria-label="Projects" className="sidebar">
        <p className="root">{appState?.reposRoot ?? '~/dev/GitHub'}</p>
        {projects?.length === 0 && <p className="muted small pad">No repos found in {appState?.reposRoot ?? '~/dev/GitHub'}</p>}
        {projects?.map((p) => {
          const n = chats.filter((c) => c.repo === p.name)
          const color = needsDot(p.name) ? 'var(--needs)' : n.length ? 'var(--working)' : '#3A3D46'
          return (
            <button key={p.name} className="repo" aria-label={`New chat in ${p.name}`} disabled={noClaude}
              title={noClaude ? "claude isn't on your PATH" : undefined} onClick={() => newChat(p.name)}>
              <span className={`dot ${n.length && !needsDot(p.name) ? 'pulse' : ''}`} style={{ background: color }} />
              <span className="grow">{p.name}</span>
              <span className="mono muted small">{n.length || ''}</span>
            </button>
          )
        })}
      </aside>

      <main>
        {error && <p className="banner warn" role="alert">{error}</p>}
        {current && view ? (
          <ChatView
            key={current.id} chat={current} projects={projects ?? []} fresh={view.fresh} vt={view.vt ?? vtName('card', current.id)}
            onBack={back}
            onEnd={() => { go(() => setView(null), 'board-h1'); current.status === 'exited' ? dismiss(current.id) : end(current.id) }}
          />
        ) : (
          <Board projects={projects} loadError={loadError} appState={appState} chats={chats} lastRepo={lastRepo}
            onOpen={open} onEnd={end} onDismiss={dismiss} onNewChat={newChat} />
        )}
      </main>
    </div>
  )
}
