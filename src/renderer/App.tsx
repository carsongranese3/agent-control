import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { AppState, Chat, Project, Root } from '../shared/types'
import { Sidebar } from './Sidebar'
import { Workspace } from './Workspace'
import { Board } from './Board'
import { GitHub } from './GitHub'
import { Entry } from './Entry'
import { Settings } from './Settings'
import { UsagePage } from './Usage'
import { Shortcuts } from './Shortcuts'
import { Search } from './Search'
import { UndoBar } from './UndoBar'
import { chatFocusId, go, guardKeys, nextChat, nextNeedsYou, vtName } from './util'
import type { SendFrom } from './SendToChat'
import { laneOf } from '../shared/status'
import { AskDialog, guard, isUnsaved, useUnsaved } from './Unsaved'
import { BrowserLayer, type BrowserRef, type EnsureReq, type OpenUrl } from './Browser'

const api = window.agentControl
// The three-pane view; `prev` is where Back goes (null = the tab's board/grid).
interface ProjView { kind: 'project'; root: string; repo: string; vt?: string; file?: string; prev: View }
interface ChatV { kind: 'chat'; chatId: string; vt?: string; prev: View }
type View = ProjView | ChatV | null
export type Tab = 'chats' | 'projects' | 'github' | 'hq' | 'skills' | 'agents' | 'plugins' | 'usage' | 'settings'

const TABS: [Tab, string, string][] = [
  ['chats', 'Chats', 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
  ['projects', 'Projects', 'M3 6.5A1.5 1.5 0 014.5 5H9l2 2h8.5A1.5 1.5 0 0121 8.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5z']
]
const GEAR_ICON = 'M12.22 2h-.44a2 2 0 00-2 2v.18a2 2 0 01-1 1.73l-.43.25a2 2 0 01-2 0l-.15-.08a2 2 0 00-2.73.73l-.22.38a2 2 0 00.73 2.73l.15.1a2 2 0 011 1.72v.51a2 2 0 01-1 1.74l-.15.09a2 2 0 00-.73 2.73l.22.38a2 2 0 002.73.73l.15-.08a2 2 0 012 0l.43.25a2 2 0 011 1.73V20a2 2 0 002 2h.44a2 2 0 002-2v-.18a2 2 0 011-1.73l.43-.25a2 2 0 012 0l.15.08a2 2 0 002.73-.73l.22-.39a2 2 0 00-.73-2.73l-.15-.08a2 2 0 01-1-1.74v-.5a2 2 0 011-1.74l.15-.09a2 2 0 00.73-2.73l-.22-.38a2 2 0 00-2.73-.73l-.15.08a2 2 0 01-2 0l-.43-.25a2 2 0 01-1-1.73V4a2 2 0 00-2-2zM15 12a3 3 0 11-6 0 3 3 0 016 0z'
const USAGE_ICON = 'M4 20V10M10 20V4M16 20v-7M22 20H2'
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
  const [booted, setBooted] = useState(false) // nothing shows until the start tab is read, so the other one never flashes
  const [keys, setKeys] = useState(false) // the ⌘/ shortcuts popup
  const [error, setError] = useState<string | null>(null)
  const [lastProj, setLastProj] = useState<{ root: string; name: string } | null>(null)
  const [sbOpen, setSbOpen] = useState(true)
  const [entryMenu, setEntryMenu] = useState<{ x: number; y: number; entry: Root } | null>(null)
  const [team, setTeam] = useState<string | null>(null) // the drilled-into Agents team or GitHub list; reset by every rail click
  const [selRoot, setSelRoot] = useState('default')
  const [pages, setPages] = useState<Record<string, string>>({}) // chat id -> page it opened, not yet shown
  const [wsUrl, setWsUrl] = useState<(OpenUrl & { key: string }) | null>(null) // key = the Browser it is for
  // One Browser per chat, kept until the chat goes, and one for a project without chats, which its next chat takes over (api.md §9).
  const [browsers, setBrowsers] = useState<BrowserRef[]>([])
  const [opens, setOpens] = useState<Record<string, OpenUrl>>({})
  const [ensures, setEnsures] = useState<Record<string, EnsureReq>>({})
  const [browserOn, setBrowserOn] = useState(false) // the Workspace is showing its Browser tab
  const [reveal, setReveal] = useState<string | null>(null) // Browser that should come on screen (Settings: Show browsers)
  const [toShow, setToShow] = useState<string | null>(null) // the chat it belongs to, waiting for unsaved edits to clear
  const unsaved = useUnsaved()
  const [note, setNote] = useState('') // a short status that goes by itself
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flash = (text: string) => { setNote(text); clearTimeout(noteTimer.current); noteTimer.current = setTimeout(() => setNote(''), 2500) }
  const slot = useRef<HTMLDivElement | null>(null)
  const addBrowser = (b: BrowserRef) => setBrowsers((l) => l.some((x) => x.id === b.id) ? l : [...l, b])
  const lastOpen = useRef<Record<string, string>>({}) // project key -> the chat last opened there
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
        if (show) setToShow(chatId)
      }),
      api.onOpenChat((id) => guard(() =>
        id && chatsRef.current.some((c) => c.id === id)
          ? go(() => setView({ kind: 'chat', chatId: id, prev: null }), null)
          : go(() => { setView(null); setTab('chats') }, 'board-h1')))
    ]
    api.getSettings().then((s) => { if (s.startTab === 'projects') setTab('projects') }).catch(() => {}).finally(() => {
      setBooted(true)
      api.listChats().then((l) => { setChats(l); document.documentElement.dataset.ready = '' }) // e2e waits for this: a chat started earlier would be missed
    })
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

  // Hand off: the fresh chat takes the old one's place, and its header card, only if that one was on screen.
  const viewRef = useRef(view)
  viewRef.current = view
  useEffect(() => api.onHandedOff(({ from, chat }) => {
    const v = viewRef.current
    if (v?.kind !== 'chat' || v.chatId !== from) return
    guard(() => go(() => {
      setChats((cs) => (cs.some((c) => c.id === chat.id) ? cs : [...cs, chat]))
      setView({ kind: 'chat', chatId: chat.id, vt: vtName('card', from), prev: v.prev })
    }, null))
  }), [])

  // The open chat vanished (self-exit 0, ended elsewhere): back to its project view (spec §11).
  useEffect(() => {
    if (view?.kind === 'chat' && !chats.some((c) => c.id === view.chatId)) {
      setView((v) => (v === view ? view.prev : v)) // a view set since (End chat) wins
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

  const starting = useRef(false) // right after launch a start waits for the login shell; a second click must not start a second chat
  async function newChat(root: string, repo: string, name?: string, prompt?: string, ownCopy?: boolean) {
    if (starting.current) return false
    starting.current = true
    try { return await startNew(root, repo, name, prompt, ownCopy) } finally { starting.current = false }
  }
  async function startNew(root: string, repo: string, name?: string, prompt?: string, ownCopy?: boolean) {
    setError(null)
    setLastProj({ root, name: repo })
    const r = await api.startChat(root, repo, name, prompt, browsers.find((b) => !b.chatId && b.root === root && b.repo === repo)?.id, ownCopy || undefined)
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
  // End chat or Dismiss from the chat view: on to the project's next chat, else the Chats board.
  const endOpen = (open: Chat, pause = false) => guard(() => {
    const ended = chatsRef.current.find((c) => c.id === open.id) ?? open // it may have changed while the question was up
    const next = nextChat(chatsRef.current, ended)
    go(() => {
      if (next) setView({ kind: 'chat', chatId: next.id, prev: null })
      else { setView(null); setTab('chats'); setTeam(null) }
      // Ended only now, so chats:changed can't arrive before the view has left this chat.
      if (pause) void api.pauseChat(ended.id) // refused (it went back to work meanwhile): it simply stays open
      else (ended.status === 'exited' ? dismiss : end)(ended.id)
    }, next ? null : 'board-h1')
  })
  const openFromBoard = (chatId: string) => go(() => setView({ kind: 'chat', chatId, prev: null }), null)
  const openFromWs = (chatId: string) =>
    go(() => setView({ kind: 'chat', chatId, prev: view?.kind === 'chat' ? view.prev : view }), null)
  // ⌘J and ⌘/, taken like ⌘K (Search.tsx): in the capture phase, so xterm never sees the key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === '/') { // the shortcuts popup
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) setKeys((open) => !open && !document.querySelector('dialog:modal'))
        return
      }
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'j') return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat || document.querySelector('dialog:modal')) return
      const next = nextNeedsYou(chatsRef.current, view?.kind === 'chat' ? view.chatId : undefined)
      if (next) guard(() => openFromBoard(next.id))
      else flash('Nothing else needs you')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [view])
  const sending = useRef(false) // a double-click must not paste twice
  // Send to chat: nothing is sent if unsaved edits are kept; the opened chat covers the source, so its preview or report closes.
  const sendTo = (chatId: string, text: string, from: SendFrom | undefined, sent: () => void) => guard(async () => {
    if (sending.current) return
    sending.current = true
    const ok = await api.sendToChat(chatId, text, from).catch(() => false)
    sending.current = false
    if (!ok) return flash("That chat can't take text right now")
    sent()
    openFromWs(chatId)
  })
  const openProject = (root: string, repo: string, vt?: string, file?: string) =>
    guard(() => go(() => setView({ kind: 'project', root, repo, vt, file, prev: null }), 'project-h1'))

  // ⌘K: a Workspace takes its file and centre tab only when it mounts, so the one already on screen is remounted.
  const openFound = (root: string, repo: string, file?: string) => {
    const open = () => openProject(root, repo, undefined, file)
    if (wsKey !== `${root}/${repo}`) return open()
    guard(() => { flushSync(() => setView(null)); open() })
  }
  // ⌘K's New chat (round five D4): started the way the Sessions pane starts one, Settings' Start in its own copy included (a repo without a commit can't have one).
  const newChatFound = (root: string, repo: string) => guard(async () => {
    const own = !!(await api.getSettings().catch(() => null))?.ownCopy && await api.gitStatus(root, repo).then((g) => g.state === 'ok' && g.commits.length > 0, () => false)
    void newChat(root, repo, undefined, undefined, own)
  })
  // A rail entry: its card page, or its project view; a missing folder asks for one.
  const openRail = (e: Root, open: (root: string, repo: string) => void) =>
    !projects?.some((p) => p.root === e.id) ? void setEntryFolder(e.id) : isListed(e.id as Tab) ? openTab(e.id as Tab) : open(e.id, ENTRY[e.id][0])

  const noSb = tab === 'github' || tab === 'settings' || tab === 'usage' || isListed(tab)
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

  const wsKey = wsRoot !== undefined && wsRepo !== undefined ? `${wsRoot}/${wsRepo}` : null
  if (current && wsKey) lastOpen.current[wsKey] = current.id
  // Whose Browser is on screen: the open chat's, else (project view) the chat last opened there, else the newest; without chats, the project's own.
  const mine = chats.filter((c) => c.root === wsRoot && c.repo === wsRepo)
  const shownChat = current ?? mine.find((c) => wsKey && c.id === lastOpen.current[wsKey]) ?? mine[mine.length - 1]
  const shownBrowser = !wsKey ? null : shownChat ? shownChat.browserId : browsers.find((b) => !b.chatId && b.root === wsRoot && b.repo === wsRepo)?.id ?? null
  useEffect(() => {
    if (wsRoot === undefined || wsRepo === undefined) return
    if (shownChat) addBrowser({ id: shownChat.browserId, root: wsRoot, repo: wsRepo, chatId: shownChat.id })
    else if (!shownBrowser) addBrowser({ id: crypto.randomUUID(), root: wsRoot, repo: wsRepo, chatId: null })
  }, [wsRoot, wsRepo, shownChat?.id, shownBrowser]) // eslint-disable-line react-hooks/exhaustive-deps
  // A chat takes its Browser over when it starts, and its pages go when it does; but the project's only chat, dismissed after it failed, gives it back.
  useEffect(() => setBrowsers((l) => {
    const next = l.map((b) => {
      const c = chats.find((x) => x.browserId === b.id)
      if (c) return b.chatId === c.id && !!b.exited === (c.status === 'exited') ? b : { ...b, chatId: c.id, exited: c.status === 'exited' }
      return b.exited && !chats.some((x) => x.root === b.root && x.repo === b.repo) ? { ...b, chatId: null, exited: false } : b
    }).filter((b) => !b.chatId || chats.some((c) => c.id === b.chatId))
    return next.length === l.length && next.every((b, i) => b === l[i]) ? l : next
  }), [chats, browsers])
  useEffect(() => api.onBrowserEnsure((m) => {
    const c = chatsRef.current.find((x) => x.browserId === m.browserId)
    if (!c) return // ended meanwhile
    addBrowser({ id: m.browserId, root: c.root, repo: c.repo, chatId: c.id })
    setEnsures((e) => ({ ...e, [m.browserId]: { ...m, n: (e[m.browserId]?.n ?? 0) + 1 } }))
    if (m.show) setToShow(c.id)
  }), [])
  const openUrl = (url: string) => shownBrowser && setOpens((o) => ({ ...o, [shownBrowser]: { url, n: (o[shownBrowser]?.n ?? 0) + 1 } }))
  // Settings: Show browsers Claude opens. Brings that chat on screen (unless its Browser's view already is) and its Browser tab up,
  // once no preview has unsaved edits it would close.
  useEffect(() => {
    if (!toShow || unsaved) return
    const c = chats.find((x) => x.id === toShow)
    setToShow(null)
    if (!c) return
    if (!view || shownChat?.id !== c.id) setView({ kind: 'chat', chatId: c.id, prev: null })
    setReveal(c.browserId)
  }, [toShow, unsaved]) // eslint-disable-line react-hooks/exhaustive-deps

  // A page a chat opened shows in its Browser tab once that Browser is the one on screen; until then the chat says Page waiting.
  useEffect(() => {
    if (!view) return setWsUrl(null)
    if (unsaved) return // the page would close the preview: it waits
    if (!shownChat || !pages[shownChat.id]) return
    setWsUrl((o) => ({ key: shownChat.browserId, url: pages[shownChat.id], n: (o?.n ?? 0) + 1 }))
    setPages(({ [shownChat.id]: _, ...rest }) => rest)
  }, [pages, chats, view, shownChat?.id, unsaved]) // eslint-disable-line react-hooks/exhaustive-deps
  // An ended chat's page is dropped.
  useEffect(() => setPages((p) => { const k = Object.keys(p).filter((id) => chats.some((c) => c.id === id)); return k.length === Object.keys(p).length ? p : Object.fromEntries(k.map((id) => [id, p[id]])) }), [chats])
  // Where `back` goes: the project view the chat was opened from, else the tab's page.
  const answers = chats.filter((c) => laneOf(c) === 'answer').length // the board's first group
  const backLabel = view?.prev?.kind === 'project' ? view.prev.repo : tab === 'hq' ? 'HQ' : tab === 'github' ? 'GitHub' : tab === 'settings' ? 'Settings' : tab === 'usage' ? 'Usage' : `All ${tab}`

  return booted && (
    <div className="shell">
      <nav aria-label="Sections" className="rail">
        {TABS.map(([t, name, d]) => (
          <button key={t} className="rail-item" aria-current={tab === t && !isEntry(wsRoot) ? 'page' : undefined}
            aria-label={t === 'chats' && answers ? `Chats, ${answers} ${answers === 1 ? 'needs' : 'need'} an answer` : undefined} onClick={() => openTab(t)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>{name}
            {t === 'chats' && answers > 0 && <span className="rail-count" aria-hidden="true">{answers}</span>}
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
              onClick={() => openRail(e, openProject)}
              onContextMenu={(ev) => { ev.preventDefault(); setEntryMenu({ x: ev.clientX || 64, y: ev.clientY, entry: e }) }}>
              {icon(d)}{name}
            </button>
          )
        })}
        <button className="rail-item" aria-current={tab === 'github' && !isEntry(wsRoot) ? 'page' : undefined}
          onClick={() => openTab('github')}>{icon(GITHUB_ICON)}GitHub</button>
        <button className="rail-item rail-end" aria-current={tab === 'usage' && !isEntry(wsRoot) ? 'page' : undefined}
          onClick={() => openTab('usage')}>{icon(USAGE_ICON)}Usage</button>
        <button className="rail-item" aria-current={tab === 'settings' && !isEntry(wsRoot) ? 'page' : undefined}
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
            browserUrl={wsUrl && wsUrl.key === shownBrowser ? wsUrl : null} onBrowserUrlShown={() => setWsUrl(null)} pages={pages} browserSlot={slot} onBrowserOpen={openUrl}
            onBrowserShown={setBrowserOn} revealBrowser={!!reveal && reveal === shownBrowser} onRevealed={() => setReveal(null)}
            rootInfo={isEntry(wsRoot) ? entries.find((e) => e.id === wsRoot) : roots.find((r) => r.id === wsRoot)} project={projects?.find((p) => p.root === wsRoot && (p.name === wsRepo || wsRoot === 'hq'))}
            projects={projects ?? []} chats={chats} noClaude={noClaude} backLabel={backLabel}
            onBack={back} onOpenChat={openFromWs} onOpenProject={(r, n) => openProject(r, n)} onNewChat={newChat}
            sendTarget={current ?? mine.find((c) => wsKey && c.id === lastOpen.current[wsKey])} onSend={sendTo}
            onEnd={() => { if (current) endOpen(current) }} onPause={() => { if (current) endOpen(current, true) }}
          />
        ) : isListed(tab) ? (
          <Entry key={tab} id={tab} name={ENTRY[tab][0]} display={entries.find((e) => e.id === tab)?.display ?? ''} projects={projects} team={team} onTeam={(t) => go(() => setTeam(t), 'board-h1')}
            onAllFiles={() => openProject(tab, ENTRY[tab][0])} onOpen={(f, name) => tab === 'hq' ? openProject('hq', f?.split('/')[0] ?? name, undefined, f ? 'CLAUDE.md' : undefined) : openProject(tab, ENTRY[tab][0], undefined, f ?? undefined)}
            onCheckup={() => newChat('hq', 'HQ', 'Checkup', '/checkup')}
            roots={roots} noClaude={noClaude} onRun={(root, repo, prompt) => void newChat(root, repo, undefined, prompt)} />
        ) : tab === 'settings' ? (
          <Settings onFolder={setEntryFolder} onShortcuts={() => setKeys(true)}
            folders={Object.entries(ENTRY).flatMap(([id, [name]]) => {
              const e = entries.find((x) => x.id === id)
              return e ? [{ id, name, display: e.display, isDefault: e.isDefault, there: !!projects?.some((p) => p.root === id) }] : []
            })} />
        ) : tab === 'usage' ? (
          <UsagePage chats={chats} onOpen={openFromBoard} />
        ) : tab !== 'github' && (
          <Board tab={tab} projects={projects} roots={roots} selRoot={sel} loadError={loadError} appState={appState} chats={chats} lastProj={lastProj} pages={pages}
            onOpen={openFromBoard} onEnd={end} onDismiss={dismiss} onNewChat={newChat} onOpenProject={openProject} />
        )}
        {/* Always mounted so clone state survives tab switches; it renders nothing unless shown. */}
        <GitHub active={tab === 'github' && !isEntry(wsRoot)} show={tab === 'github' && !view} rootDisplay={roots.find((r) => r.id === 'default')?.display ?? '~/dev/GitHub'}
          list={tab === 'github' ? team : null} onList={(l) => go(() => setTeam(l), 'board-h1')}
          onOpenProject={(repo, vt) => openProject('default', repo, vt)} onCloned={load} />
      </main>
      <BrowserLayer browsers={browsers} chats={chats} visible={browserOn} activeKey={shownBrowser} slot={slot} opens={opens} ensures={ensures} />
      <Search chats={chats} projects={projects ?? []} roots={roots} noClaude={noClaude} onNewChat={newChatFound} onProject={openFound} onSettings={() => openTab('settings')} onShortcuts={() => setKeys(true)}
        onChat={(id) => guard(() => openFromWs(id))} onItem={(id, name, file) => openFound(id, name, file ?? undefined)}
        pages={[
          ...TABS.map(([t, name]) => ({ name, open: () => openTab(t) })),
          ...entries.filter((e) => isEntry(e.id)).map((e) => ({ name: ENTRY[e.id][0], open: () => openRail(e, openFound) })),
          { name: 'GitHub', open: () => openTab('github') },
          { name: 'Usage', open: () => openTab('usage') },
          { name: 'Settings', open: () => openTab('settings') }
        ]} />
      <UndoBar onOpen={(id) => guard(() => openFromWs(id))} />
      {note && <p className="banner flash" role="status">{note}</p>}
      {keys && <Shortcuts onClose={() => setKeys(false)} />}
      <AskDialog />
    </div>
  )
}
