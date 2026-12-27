import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppState, Chat, Project, Root } from '../shared/types'
import { Sidebar } from './Sidebar'
import { Workspace } from './Workspace'
import { Board } from './Board'
import { GitHub } from './GitHub'
import { Entry } from './Entry'
import { Settings } from './Settings'
import { chatFocusId, go, guardKeys } from './util'
import { AskDialog, guard, isUnsaved, useUnsaved } from './Unsaved'
import { BrowserLayer, type BrowserRef, type EnsureReq, type OpenUrl } from './Browser'

const api = window.agentControl
// The three-pane view; `prev` is where Back goes (null = the tab's board/grid).
interface ProjView { kind: 'project'; root: string; repo: string; vt?: string; file?: string; prev: View }
interface ChatV { kind: 'chat'; chatId: string; vt?: string; prev: View }
type View = ProjView | ChatV | null
export type Tab = 'chats' | 'projects' | 'github' | 'hq' | 'skills' | 'agents' | 'plugins' | 'settings'

const TABS: [Tab, string, string][] = [
  ['chats', 'Chats', 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
  ['projects', 'Projects', 'M3 6.5A1.5 1.5 0 014.5 5H9l2 2h8.5A1.5 1.5 0 0121 8.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5z']
]
const GEAR_ICON = 'M12.22 2h-.44a2 2 0 00-2 2v.18a2 2 0 01-1 1.73l-.43.25a2 2 0 01-2 0l-.15-.08a2 2 0 00-2.73.73l-.22.38a2 2 0 00.73 2.73l.15.1a2 2 0 011 1.72v.51a2 2 0 01-1 1.74l-.15.09a2 2 0 00-.73 2.73l.22.38a2 2 0 002.73.73l.15-.08a2 2 0 012 0l.43.25a2 2 0 011 1.73V20a2 2 0 002 2h.44a2 2 0 002-2v-.18a2 2 0 011-1.73l.43-.25a2 2 0 012 0l.15.08a2 2 0 002.73-.73l.22-.39a2 2 0 00-.73-2.73l-.15-.08a2 2 0 01-1-1.74v-.5a2 2 0 011-1.74l.15-.09a2 2 0 00.73-2.73l-.22-.38a2 2 0 00-2.73-.73l-.15.08a2 2 0 01-2 0l-.43-.25a2 2 0 01-1-1.73V4a2 2 0 00-2-2zM15 12a3 3 0 11-6 0 3 3 0 016 0z'
const GITHUB_ICON = 'M8.5 6a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM8.5 18a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM20.5 9a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM6 8.5v7M18 11.5c0 3-3 4-9.5 5.5'

// Rail entries (AppState.entries, docs/api.md §2): each opens its folder in the project view; right-click picks the folder.
const ENTRY: Record<string, [string, string]> = {
  hq: ['HQ', 'M3 11l9-7 9 7M5 9.5V20h14V9.5M10 20v-6h4v6'],
  claude: ['Claude', 'M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4'],
  skills: ['Skills', 'M12 3l2.6 5.6 6 .6-4.5 4 1.3 6L12 16.2 6.6 19.2l1.3-6-4.5-4 6-.6z'],
  agents: ['Agents', 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3 3 0 010 6M18 14c2 .7 3 2.8 3 6M12 8a3.2 3.2 0 11-6.4 0 3.2 3.2 0 016.4 0z'],
  plugins: ['Plugins', 'M9 3v4M15 3v4M7 7h10v4a5 5 0 01-10 0zM12 16v5']
}
const isListed = (t: Tab) => t === 'hq' || t === 'skills' || t === 'agents' || t === 'plugins' // entries with a card page
const isEntry = (root?: string) => !!root && Object.hasOwn(ENTRY, root)
const icon = (d: string) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>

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
  const [entryMenu, setEntryMenu] = useState<{ x: number; y: number; entry: Root } | null>(null)
  const [team, setTeam] = useState<string | null>(null) // the drilled-into Agents team or GitHub list; reset by every rail click
  const [selRoot, setSelRoot] = useState('default')
  const [pages, setPages] = useState<Record<string, string>>({}) // chat id -> page it opened, not yet shown
  const [wsUrl, setWsUrl] = useState<(OpenUrl & { key: string }) | null>(null)
  // One Browser per project, created on first use and kept until quit (api.md §9).
  const [browsers, setBrowsers] = useState<BrowserRef[]>([])
  const [opens, setOpens] = useState<Record<string, OpenUrl>>({})
  const [ensures, setEnsures] = useState<Record<string, EnsureReq>>({})
  const [reveal, setReveal] = useState<string | null>(null) // project key whose Browser tab should come on screen (Settings: Show browsers)
  const [toShow, setToShow] = useState<{ root: string; repo: string } | null>(null) // that project, waiting for unsaved edits to clear
  const unsaved = useUnsaved()
  const slot = useRef<HTMLDivElement | null>(null)
  const addBrowser = (root: string, repo: string) => setBrowsers((b) => b.some((x) => x.key === `${root}/${repo}`) ? b : [...b, { key: `${root}/${repo}`, root, repo }])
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
      api.onBrowserOpen(({ chatId, url, show }) => {
        setPages((p) => ({ ...p, [chatId]: url }))
        const c = chatsRef.current.find((x) => x.id === chatId)
        if (show && c) setToShow({ root: c.root, repo: c.repo })
      }),
      api.onOpenChat((id) => guard(() =>
        id && chatsRef.current.some((c) => c.id === id)
          ? go(() => setView({ kind: 'chat', chatId: id, prev: null }), null)
          : go(() => { setView(null); setTab('chats') }, 'board-h1')))
    ]
    api.listChats().then(setChats)
    return () => { window.removeEventListener('focus', load); offs.forEach((f) => f()) }
  }, [load])

  // Every open sets a new view object: type straight away (v1 Q5). A terminal that is still mounting focuses itself.
  useEffect(() => {
    if (view?.kind !== 'chat') return
    const t = setTimeout(() => { // after Workspace has brought the chat forward
      document.getElementById(chatFocusId(chatsRef.current.find((c) => c.id === view.chatId)))?.focus()
      guardKeys('Enter')
    })
    return () => clearTimeout(t)
  }, [view])

  // The open chat vanished (self-exit 0, ended elsewhere): back to its project view (spec §11).
  useEffect(() => {
    if (view?.kind === 'chat' && !chats.some((c) => c.id === view.chatId)) {
      setView(view.prev)
      setTimeout(() => document.getElementById(view.prev ? 'project-h1' : 'board-h1')?.focus())
    }
  }, [chats, view])

  const back = useCallback(() => {
    if (!view) return
    guard(() => go(() => setView(view.prev), view.prev ? (view.prev.kind === 'project' ? 'project-h1' : 'chat-h1') : 'board-h1'))
  }, [view])
  // A rail item's page.
  const openTab = (t: Tab) => guard(() => go(() => { setView(null); setTab(t); setTeam(null) }, 'board-h1'))

  // Esc goes Back only from outside the terminal (inside, claude uses it to interrupt).
  // An open preview or context menu takes the Esc first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as Element).closest?.('.xterm')) return
      if (document.querySelector('[data-preview], [role="menu"]')) return
      if (view) back()
      else if ((tab === 'agents' || tab === 'github') && team) setTeam(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view, back, tab, team])

  useEffect(() => {
    if (!entryMenu) return
    const close = () => setEntryMenu(null)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('click', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key) }
  }, [entryMenu])

  const setEntryFolder = (id: string, reset?: boolean) => (wsRoot === id ? guard : (f: () => void) => f())(() => pickEntryFolder(id, reset))
  async function pickEntryFolder(id: string, reset?: boolean) {
    setError(null)
    setEntryMenu(null)
    const r = await api.setEntryFolder(id, reset)
    if (!r.ok) {
      const { code, message } = r.error
      if (code !== 'CANCELLED') setError(code === 'ROOT_FORBIDDEN' ? "Can't use / or your home folder." : code === 'ROOT_UNREADABLE' ? "Can't read that folder." : `Couldn't save the folder: ${message}`)
      return
    }
    if (wsRoot === id) setView(null) // its file tree and docs belong to the old folder
    load()
  }

  async function newChat(root: string, repo: string, name?: string, prompt?: string) {
    setError(null)
    setLastProj({ root, name: repo })
    const r = await api.startChat(root, repo, name, prompt)
    if (!r.ok) {
      setError(r.error.code === 'REPO_GONE' ? 'That repo is gone.' : r.error.message)
      return false
    }
    const chat = r.value
    // Back from a new chat goes to the project view it was started from, if any.
    const prev = view?.kind === 'project' ? view : view?.kind === 'chat' ? view.prev : null
    go(() => {
      setChats((cs) => (cs.some((c) => c.id === chat.id) ? cs : [...cs, chat]))
      setView({ kind: 'chat', chatId: chat.id, prev })
    }, null)
    return true
  }

  const end = (id: string) => { api.endChat(id) }
  const dismiss = (id: string) => { api.dismissChat(id) }
  const openFromBoard = (chatId: string) => go(() => setView({ kind: 'chat', chatId, prev: null }), null)
  const openFromWs = (chatId: string) =>
    go(() => setView({ kind: 'chat', chatId, prev: view?.kind === 'chat' ? view.prev : view }), null)
  // Settings: Show browsers Claude opens. Brings that project on screen (unless it already is) and its Browser tab up,
  // once no preview has unsaved edits it would close.
  useEffect(() => {
    if (!toShow || unsaved) return
    const { root, repo } = toShow
    const key = `${root}/${repo}`
    setView((v) => {
      const c = v?.kind === 'chat' ? chatsRef.current.find((x) => x.id === v.chatId) : undefined
      const cur = v?.kind === 'project' ? `${v.root}/${v.repo}` : c ? `${c.root}/${c.repo}` : null
      return cur === key ? v : { kind: 'project', root, repo, prev: null }
    })
    setReveal(key)
    setToShow(null)
  }, [toShow, unsaved])
  const openProject = (root: string, repo: string, vt?: string, file?: string) =>
    guard(() => go(() => setView({ kind: 'project', root, repo, vt, file, prev: null }), 'project-h1'))

  const noSb = tab === 'github' || tab === 'settings' || isListed(tab)
  const roots = appState?.roots ?? []
  const entries = appState?.entries ?? []
  const sel = roots.some((r) => r.id === selRoot) ? selRoot : 'default'
  const noClaude = appState ? !appState.claudeFound : false
  const current = view?.kind === 'chat' ? chats.find((c) => c.id === view.chatId) : undefined
  // The open chat vanished under unsaved edits: stay in its project (same Workspace, so the preview stays mounted).
  const lastChat = useRef(current)
  if (current) lastChat.current = current
  else if (view?.kind === 'chat' && lastChat.current?.id === view.chatId && isUnsaved()) {
    setView(view.prev ?? { kind: 'project', root: lastChat.current.root, repo: lastChat.current.repo, prev: null })
  }
  const wsRoot = view?.kind === 'project' ? view.root : current?.root
  const wsRepo = view?.kind === 'project' ? view.repo : current?.repo

  useEffect(() => { if (wsRoot !== undefined && wsRepo !== undefined) addBrowser(wsRoot, wsRepo) }, [wsRoot, wsRepo]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => api.onBrowserEnsure((m) => {
    const key = `${m.root}/${m.repo}`
    addBrowser(m.root, m.repo)
    setEnsures((e) => ({ ...e, [key]: { ...m, n: (e[key]?.n ?? 0) + 1 } }))
    if (m.show) setToShow({ root: m.root, repo: m.repo })
  }), [])
  const openUrl = (url: string) => wsKey && setOpens((o) => ({ ...o, [wsKey]: { url, n: (o[wsKey]?.n ?? 0) + 1 } }))

  // A page a chat opened shows in its project's Browser tab once that project is on screen; until then the card says Page waiting.
  const wsKey = wsRoot !== undefined && wsRepo !== undefined ? `${wsRoot}/${wsRepo}` : null
  useEffect(() => {
    if (!view) return setWsUrl(null)
    if (unsaved) return // the page would close the preview: it waits
    const ids = Object.keys(pages).filter((id) => chats.some((c) => c.id === id && wsKey === `${c.root}/${c.repo}`))
    if (!ids.length || !wsKey) return
    setWsUrl((o) => ({ key: wsKey, url: pages[ids[ids.length - 1]], n: (o?.n ?? 0) + 1 }))
    setPages((p) => Object.fromEntries(Object.entries(p).filter(([id]) => !ids.includes(id))))
  }, [pages, chats, view, wsKey, unsaved])
  // An ended chat's page is dropped.
  useEffect(() => setPages((p) => { const k = Object.keys(p).filter((id) => chats.some((c) => c.id === id)); return k.length === Object.keys(p).length ? p : Object.fromEntries(k.map((id) => [id, p[id]])) }), [chats])
  // Where `back` goes: the project view the chat was opened from, else the tab's page.
  const backLabel = view?.prev?.kind === 'project' ? view.prev.repo : tab === 'hq' ? 'HQ' : tab === 'github' ? 'GitHub' : tab === 'settings' ? 'Settings' : `All ${tab}`

  return (
    <div className="shell">
      <nav aria-label="Sections" className="rail">
        {TABS.map(([t, name, d]) => (
          <button key={t} className="rail-item" aria-current={tab === t && !isEntry(wsRoot) ? 'page' : undefined}
            onClick={() => openTab(t)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>{name}
          </button>
        ))}
        {entries.filter((e) => isEntry(e.id)).map((e) => {
          const [name, d] = ENTRY[e.id]
          const there = projects?.some((p) => p.root === e.id)
          // A missing folder: clicking picks one. Right-click (or the context-menu key) always offers Choose folder / Use default.
          return (
            <button key={e.id} className="rail-item" aria-label={there ? `Open ${name}` : `Choose ${name} folder`}
              title={there ? `${e.display} (right-click to change)` : `No folder at ${e.display}. Click to choose one.`}
              aria-current={(isEntry(wsRoot) ? wsRoot === e.id : tab === e.id) ? 'page' : undefined} aria-haspopup="menu"
              onClick={() => !there ? setEntryFolder(e.id) : isListed(e.id as Tab) ? openTab(e.id as Tab) : openProject(e.id, name)}
              onContextMenu={(ev) => { ev.preventDefault(); setEntryMenu({ x: ev.clientX || 64, y: ev.clientY, entry: e }) }}>
              {icon(d)}{name}
            </button>
          )
        })}
        <button className="rail-item" aria-current={tab === 'github' && !isEntry(wsRoot) ? 'page' : undefined}
          onClick={() => openTab('github')}>{icon(GITHUB_ICON)}GitHub</button>
        <button className="rail-item rail-end" aria-current={tab === 'settings' && !isEntry(wsRoot) ? 'page' : undefined}
          onClick={() => openTab('settings')}>{icon(GEAR_ICON)}Settings</button>
      </nav>
      {entryMenu && (
        <div role="menu" aria-label={`${ENTRY[entryMenu.entry.id][0]} folder`} className="ctxmenu" style={{ left: entryMenu.x, top: entryMenu.y }}>
          <p className="muted small mono pad menupath" title={entryMenu.entry.display}>{entryMenu.entry.display}</p>
          <button role="menuitem" autoFocus onClick={() => setEntryFolder(entryMenu.entry.id)}>Choose folder…</button>
          <button role="menuitem" disabled={entryMenu.entry.isDefault} onClick={() => setEntryFolder(entryMenu.entry.id, true)}>Use default</button>
        </div>
      )}

      <Sidebar tab={tab} hidden={!!view || !sbOpen || noSb} roots={roots} projects={projects ?? []} chats={chats}
        selRoot={sel} onSelRoot={setSelRoot} onOpenProject={(r, n) => openProject(r, n)} onRootsChanged={load} />
      {!view && (
        <button className={`sbtoggle${sbOpen && !noSb ? '' : ' closed'}`} aria-label="Toggle sidebar" aria-expanded={sbOpen}
          aria-disabled={noSb || undefined} title={sbOpen ? 'Hide sidebar' : 'Show sidebar'} onClick={() => !noSb && setSbOpen((o) => !o)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
        </button>
      )}

      <main className={view ? 'wide' : undefined}>
        {error && <p className="banner warn" role="alert">{error}</p>}
        {view && wsRoot !== undefined && wsRepo !== undefined ? (
          <Workspace
            key={`${wsRoot}/${wsRepo}`} root={wsRoot} repo={wsRepo} chat={current} opened={view}
            vt={view.vt} initialPreview={view.kind === 'project' ? view.file : undefined}
            browserUrl={wsUrl?.key === wsKey ? wsUrl : null} browserSlot={slot} onBrowserOpen={openUrl}
            revealBrowser={reveal === wsKey} onRevealed={() => setReveal(null)}
            rootInfo={isEntry(wsRoot) ? entries.find((e) => e.id === wsRoot) : roots.find((r) => r.id === wsRoot)} project={projects?.find((p) => p.root === wsRoot && p.name === wsRepo)}
            projects={projects ?? []} chats={chats} noClaude={noClaude} backLabel={backLabel}
            onBack={back} onOpenChat={openFromWs} onNewChat={newChat}
            onEnd={() => { if (current) guard(() => { go(() => setView(null), 'board-h1'); current.status === 'exited' ? dismiss(current.id) : end(current.id) }) }}
          />
        ) : isListed(tab) ? (
          <Entry key={tab} id={tab} name={ENTRY[tab][0]} display={entries.find((e) => e.id === tab)?.display ?? ''} projects={projects} team={team} onTeam={(t) => go(() => setTeam(t), 'board-h1')}
            onAllFiles={() => openProject(tab, ENTRY[tab][0])} onOpen={(f) => openProject(tab, ENTRY[tab][0], undefined, f ?? undefined)}
            onCheckup={() => newChat('hq', 'HQ', 'Checkup', '/checkup')} />
        ) : tab === 'settings' ? (
          <Settings />
        ) : tab !== 'github' && (
          <Board tab={tab} projects={projects} roots={roots} selRoot={sel} loadError={loadError} appState={appState} chats={chats} lastProj={lastProj} pages={pages}
            onOpen={openFromBoard} onEnd={end} onDismiss={dismiss} onNewChat={newChat} onOpenProject={openProject} />
        )}
        {/* Always mounted so clone state survives tab switches; it renders nothing unless shown. */}
        <GitHub active={tab === 'github' && !isEntry(wsRoot)} show={tab === 'github' && !view} rootDisplay={roots.find((r) => r.id === 'default')?.display ?? '~/dev/GitHub'}
          list={tab === 'github' ? team : null} onList={(l) => go(() => setTeam(l), 'board-h1')}
          onOpenProject={(repo, vt) => openProject('default', repo, vt)} onCloned={load} />
      </main>
      <BrowserLayer browsers={browsers} activeKey={wsKey} slot={slot} opens={opens} ensures={ensures} />
      <AskDialog />
    </div>
  )
}
