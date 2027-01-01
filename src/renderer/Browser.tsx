import { useEffect, useRef, useState } from 'react'
import { ABORTED, loadReason } from '../shared/loadError'
import { DEVICES, type BrowserEnsure, type Chat, type DeviceId } from '../shared/types'

interface BTab { id: number; src: string | null; url: string; title: string; dev: Dev; fail?: Fail | null }  // dev: this tab's own device (§9 Devices); fail: its page didn't load (round five E1)
interface Fail { url: string; reason: string }

interface WebviewEl extends HTMLElement { getWebContentsId(): number; loadURL(u: string): Promise<void>; goBack(): void; goForward(): void; reload(): void }
export interface OpenUrl { url: string; n: number }   // n makes a repeat of the same url a new request
export type EnsureReq = BrowserEnsure & { n: number }  // api.md §9 ensure; n makes a repeat a new request
type Dev = { id: DeviceId; landscape: boolean } | null  // null = Desktop
const DEVICE_IDS = Object.keys(DEVICES) as DeviceId[]
export interface BrowserRef { id: string; root: string; repo: string; chatId: string | null; exited?: boolean }  // chatId null = the project Browser, until a chat takes it over; exited: that chat failed

/** "localhost:3000" -> http://localhost:3000, "example.com" -> https://example.com, anything else (spaces, no dot) -> a Google search; other schemes are refused. */
export function normalizeUrl(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  if (/^(https?|agent-file):\/\//i.test(s)) return s
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null
  if (/\s/.test(s) || !/^(localhost|127\.0\.0\.1)(:|\/|$)|\./i.test(s)) return `https://www.google.com/search?q=${encodeURIComponent(s)}`
  return (/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(s) ? 'http://' : 'https://') + s
}

const host = (u: string) => { try { return new URL(u).host } catch { return '' } }
const tabName = (t: BTab) => t.title || host(t.url) || 'New tab'

/** One tab's page. Stays mounted (hidden) while another tab is active, so its page keeps running. */
function Page({ browserId, root, repo, tab, active, style, reg, onNav, onFail, onTitle }: { browserId: string; root: string; repo: string; tab: BTab; active: boolean; style?: React.CSSProperties; reg(id: number, el: WebviewEl | null): void; onNav(id: number, url: string): void; onFail(id: number, f: Fail): void; onTitle(id: number, title: string): void }) {
  const el = useRef<WebviewEl>(null)
  const activeRef = useRef(active)
  activeRef.current = active
  const devRef = useRef(tab.dev)
  devRef.current = tab.dev
  const attached = useRef(false)
  const emulateNow = () => window.agentControl.browserEmulate({ browserId, tabId: tab.id, device: devRef.current?.id ?? null, landscape: devRef.current?.landscape ?? false })
  useEffect(() => {
    const w = el.current!
    reg(tab.id, w)
    // api.md §9: report the guest once it is attached (again if its webContents id changes).
    let sent = -1
    const ready = () => {
      try {
        const id = w.getWebContentsId()
        if (id === sent) return
        sent = id
        window.agentControl.browserRegister({ browserId, root, repo, tabId: tab.id, webContentsId: id })
        if (activeRef.current) window.agentControl.browserActive({ browserId, tabId: tab.id })
        attached.current = true
        if (devRef.current) emulateNow() // §9 Devices: a tab opened (or re-attached) with a device gets it once its guest exists
      } catch { /* not attached yet */ }
    }
    w.addEventListener('dom-ready', ready)
    const nav = (e: Event) => onNav(tab.id, (e as Event & { url: string }).url)
    const title = (e: Event) => onTitle(tab.id, (e as Event & { title: string }).title)
    // Round five E1: a main-frame load that failed (a cancelled one is not a failure). The error page never fires did-navigate, so the next good load clears it there.
    const failed = (e: Event) => {
      const f = e as Event & { errorCode: number; errorDescription: string; validatedURL: string; isMainFrame: boolean }
      if (!f.isMainFrame || f.errorCode === ABORTED) return
      ready() // a first load that fails must still register, so browser_open can answer
      onFail(tab.id, { url: String(f.validatedURL), reason: loadReason(f.errorCode, f.errorDescription) })
    }
    w.addEventListener('did-fail-load', failed)
    w.addEventListener('did-navigate', nav)
    w.addEventListener('did-navigate-in-page', nav)
    w.addEventListener('page-title-updated', title)
    return () => { reg(tab.id, null); w.removeEventListener('dom-ready', ready); window.agentControl.browserUnregister({ browserId, tabId: tab.id }); w.removeEventListener('did-fail-load', failed); w.removeEventListener('did-navigate', nav); w.removeEventListener('did-navigate-in-page', nav); w.removeEventListener('page-title-updated', title) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // §9 Devices: this tab's device changed (picker, Rotate or browser_open); a not-yet-attached tab gets it from ready()
  useEffect(() => { if (attached.current) emulateNow() }, [tab.dev?.id, tab.dev?.landscape]) // eslint-disable-line react-hooks/exhaustive-deps
  return <webview ref={el as React.Ref<HTMLElement>} className="bview" hidden={!active} style={active ? style : undefined} src={tab.src!} partition="persist:browser" />
}

export function Browser({ id: browserId, root, repo, chat, shown, open, ensure }: { id: string; root: string; repo: string; chat: Chat | undefined; shown: boolean; open: OpenUrl | null; ensure: EnsureReq | null }) {
  const views = useRef(new Map<number, WebviewEl>())
  const nextId = useRef(2)
  const [tabs, setTabs] = useState<BTab[]>([{ id: 1, src: null, url: '', title: '', dev: null }])
  const [activeId, setActiveId] = useState(1)
  const [text, setText] = useState('')
  const [full, setFull] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState({ w: 0, h: 0 })
  const active = tabs.find((t) => t.id === activeId) ?? tabs[0]
  const patch = (id: number, p: Partial<BTab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)))
  const wv = () => views.current.get(activeRef.current) // looked up at use: a new tab registers its webview after render
  const activeRef = useRef(active.id)
  activeRef.current = active.id

  // Point (specs/chat-browser.md B): 'pick' while the user chooses an element or area, then what they picked, then a note held behind a permission prompt.
  const [point, setPoint] = useState<{ tabId: number; step: 'pick' | 'note' | 'held'; what: string } | null>(null)
  const [note, setNote] = useState('')
  const [pointErr, setPointErr] = useState(false)
  const pointBtn = useRef<HTMLButtonElement>(null)
  const picks = useRef(0)
  const noPoint = !chat ? 'Open a chat first' : chat.status === 'exited' ? 'This chat exited' : chat.status === 'unknown' ? "Chat status is off, so the app can't tell when it's safe to type" : !active.src ? 'Open a page first' : null
  const startPoint = async () => {
    const tabId = active.id, n = ++picks.current
    setPointErr(false); setNote('')
    setPoint({ tabId, step: 'pick', what: '' })
    const r = await window.agentControl.browserPoint({ browserId, tabId }).catch(() => null)
    if (n === picks.current) setPoint(r && { tabId, step: 'note', what: r.what })
  }
  const endPoint = () => {
    picks.current++
    if (point && point.step !== 'held') window.agentControl.browserPointCancel({ browserId, tabId: point.tabId })
    setPoint(null)
  }
  const sendNote = async () => {
    if (!point || !note.trim()) return
    const n = ++picks.current // a second Enter finds the note already sent
    const r = await window.agentControl.browserPointSend({ browserId, tabId: point.tabId }, note).catch(() => 'failed' as const)
    if (n !== picks.current) return
    if (r === 'failed') return setPointErr(true)
    setPoint(r === 'held' ? { ...point, step: 'held' } : null)
    pointBtn.current?.focus()
  }
  // Another tab or a gone page: over. Out of sight, choosing ends, but a note being written waits. A held note is sent once the prompt is answered.
  useEffect(() => { if (point && point.step !== 'held' && (noPoint || point.tabId !== active.id || (!shown && point.step === 'pick'))) endPoint() }, [shown, noPoint, active.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (point?.step === 'held' && !chat?.noTyping) setPoint(null) }, [point, chat?.noTyping])
  useEffect(() => { if (!shown) setFull(false) }, [shown])

  // Esc from the app (capture, so it doesn't also go Back) or from inside the page ends Point first, then leaves full screen.
  const pointing = !!point && point.step !== 'held'
  useEffect(() => {
    if (!shown || (!full && !pointing)) return // out of sight, Esc belongs to the chat's terminal
    const esc = () => { if (pointing) { endPoint(); pointBtn.current?.focus() } else setFull(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog:modal')) { e.stopImmediatePropagation(); esc() } } // a dialog over it (⌘K) takes its own Esc
    window.addEventListener('keydown', onKey, true)
    const off = window.agentControl.onBrowserEscape(esc)
    return () => { window.removeEventListener('keydown', onKey, true); off() }
  }, [full, point, shown]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setText(active.url), [active.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // §9 Devices: the frame is the device's CSS size, scaled down to fit the pane; main emulates each tab's own device (Page).
  useEffect(() => {
    const el = stage.current!
    const ro = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const dev = active.dev
  const setDev = (d: Dev) => patch(active.id, { dev: d })
  let frame: React.CSSProperties | undefined
  if (dev) {
    const d = DEVICES[dev.id]
    const [w, h] = dev.landscape ? [d.h, d.w] : [d.w, d.h]
    const scale = Math.min(1, (room.w - 24) / w, (room.h - 24) / h)
    frame = { flex: 'none', width: w, height: h, transform: `scale(${scale > 0 ? scale : 1})`, borderRadius: d.platform === 'iPad' ? 24 : 44, borderWidth: 2 }
  }

  const select = (id: number) => setActiveId(id)
  const add = (url?: string, dev: Dev = null) => {
    const id = nextId.current++
    setTabs((ts) => [...ts, { id, src: url ?? null, url: url ?? '', title: '', dev }])
    setActiveId(id)
    if (url) setText(url)
  }
  const close = (id: number) => {
    const i = tabs.findIndex((t) => t.id === id)
    const rest = tabs.filter((t) => t.id !== id)
    if (!rest.length) { const n = nextId.current++; setTabs([{ id: n, src: null, url: '', title: '', dev: null }]); setActiveId(n); return }
    setTabs(rest)
    if (id === active.id) setActiveId(rest[Math.min(i, rest.length - 1)].id)
  }
  const go = (url: string) => {
    setText(url)
    if (!active.src) patch(active.id, { src: url, url })
    else wv()?.loadURL(url).catch(() => {}) // a load error page is shown by the webview itself
  }
  useEffect(() => {
    if (!open) return
    const same = tabs.find((t) => t.url === open.url)
    if (same) { select(same.id); setText(same.url); try { views.current.get(same.id)?.reload() } catch { /* not attached yet */ } }
    else if (!tabs[0].src && tabs.length === 1) { patch(tabs[0].id, { src: open.url, url: open.url }); setText(open.url) }
    else add(open.url)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  // api.md §9 ensure: open a url in a given / new / the active tab, or just make sure a tab with a page exists. Never switches the view.
  useEffect(() => {
    if (!ensure) return
    const { url, newTab, tabId, device, landscape } = ensure
    // browser_open's device (validated in main): 'desktop', a DEVICES key, or absent = keep; landscape alone rotates a device tab
    const want = (cur: Dev): Dev => device === undefined ? (cur && landscape !== undefined ? { ...cur, landscape } : cur)
      : device === 'desktop' ? null : { id: device, landscape: !!landscape }
    const nav = (t: BTab, u: string) => {
      select(t.id); setText(u)
      patch(t.id, { dev: want(t.dev) })
      if (!t.src) patch(t.id, { src: u, url: u })
      else views.current.get(t.id)?.loadURL(u).catch(() => {})
    }
    if (!url) { if (!tabs.some((t) => t.src)) patch(active.id, { src: 'about:blank' }); return }
    const target = tabs.find((t) => t.id === tabId)
    if (target) nav(target, url)
    else if (newTab && tabs.some((t) => t.src)) add(url, want(null))
    else nav(active, url)
  }, [ensure]) // eslint-disable-line react-hooks/exhaustive-deps

  // api.md §9: tell main which tab is selected (Page also sends it right after its first register).
  useEffect(() => { if (active.src) window.agentControl.browserActive({ browserId, tabId: active.id }) }, [active.id]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={full ? 'browser full' : 'browser'}>
      <div className="btabs" role="tablist" aria-label="Browser tabs">
        {tabs.map((t) => (
          <div key={t.id} className="btab" data-active={t.id === active.id}>
            <button role="tab" className="btab-name" aria-selected={t.id === active.id} onClick={() => select(t.id)}>{tabName(t)}</button>
            <button type="button" className="btab-x" aria-label={`Close ${tabName(t)}`} onClick={() => close(t.id)}>×</button>
          </div>
        ))}
        <button type="button" className="btn ghost btab-new" aria-label="New tab" onClick={() => add()}>+</button>
        {chat && <span className="bchat muted small" title={`This Browser belongs to ${chat.title}`}>{chat.title}</span>}
      </div>
      <form className="btoolbar" onSubmit={(e) => { e.preventDefault(); const u = normalizeUrl(text); if (u) go(u) }}>
        <button type="button" className="btn ghost" aria-label="Back" disabled={!active.src} onClick={() => wv()?.goBack()}>‹</button>
        <button type="button" className="btn ghost" aria-label="Forward" disabled={!active.src} onClick={() => wv()?.goForward()}>›</button>
        <button type="button" className="btn ghost" aria-label="Reload" disabled={!active.src} onClick={() => wv()?.reload()}>↻</button>
        <input className="field burl" aria-label="Address" placeholder="Search Google or type a URL" autoComplete="off" spellCheck={false}
          value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); e.currentTarget.blur() } }} />
        <button ref={pointBtn} type="button" className="btn ghost bpoint-btn" aria-pressed={pointing} disabled={!!noPoint}
          title={noPoint ?? 'Click something on the page, or drag over an area, and tell Claude what to change'} onClick={() => (pointing ? endPoint() : startPoint())}>Point</button>
        <select className="field bdev" aria-label="Device" value={dev?.id ?? ''} onChange={(e) => setDev(e.target.value ? { id: e.target.value as DeviceId, landscape: false } : null)}>
          <option value="">Desktop</option>
          {DEVICE_IDS.map((id) => <option key={id} value={id}>{DEVICES[id].name}</option>)}
        </select>
        <button type="button" className="btn ghost" aria-label="Rotate" aria-pressed={!!dev?.landscape} title="Rotate (portrait / landscape)" disabled={!dev}
          onClick={() => dev && setDev({ ...dev, landscape: !dev.landscape })}>⟲</button>
        <button type="button" className="btn ghost" aria-label={full ? 'Exit full screen' : 'Full screen'} aria-pressed={full}
          title={full ? 'Exit full screen (Esc)' : 'Full screen'} onClick={() => setFull((f) => !f)}>{full ? '⤡' : '⤢'}</button>
      </form>
      {point && (
        <form className="bpoint" aria-label="Point" onSubmit={(e) => { e.preventDefault(); sendNote() }}>
          {point.step === 'pick' ? <span className="muted small grow" role="status">Click what you want to change, or drag over an area. Esc cancels.</span>
            : point.step === 'held' ? <span className="muted small grow" role="status">Your note goes to {chat?.title} once you've answered what it's asking.</span>
            : <>
              <span className="mono small bwhat" title={point.what}>{point.what}</span>
              <input className="field grow" aria-label="What should change?" placeholder="What should change?" autoFocus autoComplete="off" maxLength={2000}
                value={note} onChange={(e) => { setNote(e.target.value); setPointErr(false) }}
                onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault() }} />
              <button type="submit" className="btn ghost solid" disabled={!note.trim()}>Send</button>
              {pointErr && <span className="small" role="alert">Couldn't send it. Point again.</span>}
            </>}
        </form>
      )}
      <div ref={stage} className={dev ? 'bstage dev' : 'bstage'}>
      {tabs.map((t) => t.src && (
        <Page key={t.id} browserId={browserId} root={root} repo={repo} tab={t} active={t.id === active.id} style={frame} reg={(id, el) => { el ? views.current.set(id, el) : views.current.delete(id) }}
          onNav={(id, url) => { patch(id, { url, fail: null }); if (id === activeRef.current) setText(url) }} onFail={(id, fail) => patch(id, { fail })} onTitle={(id, title) => patch(id, { title })} />
      ))}
      {!active.src && <p className="muted note">Enter a URL</p>}
      {active.src && active.fail && (
        <div className="bfail" role="alert">
          <p className="bfail-title">Couldn't reach {host(active.fail.url) || 'the page'}</p>
          <p className="muted small">{active.fail.reason}</p>
          <button type="button" className="btn ghost solid" onClick={() => { const u = active.fail!.url; if (/^(https?|agent-file):/i.test(u)) wv()?.loadURL(u).catch(() => {}) }}>Retry</button>
        </div>
      )}
      </div>
    </div>
  )
}

/**
 * Every chat's Browser, and that of each project without a chat, kept mounted (webviews must never be remounted or reparented: that reloads the page).
 * The one on screen is laid over the Workspace's Browser slot; the others sit off-viewport, never display:none (api.md §9).
 * shortcut: the slot rect is polled every frame (cheap, no layout-change event covers every move), upgrade if profiling shows cost.
 */
export function BrowserLayer({ browsers, chats, visible, activeKey, slot, opens, ensures }: { browsers: BrowserRef[]; chats: Chat[]; visible: boolean; activeKey: string | null; slot: React.RefObject<HTMLElement | null>; opens: Record<string, OpenUrl>; ensures: Record<string, EnsureReq> }) {
  const layers = useRef(new Map<string, HTMLDivElement>())
  const last = useRef('')
  useEffect(() => {
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const el = slot.current
      const r = el && el.isConnected && !el.hidden ? el.getBoundingClientRect() : null
      const sig = `${activeKey}|${r && `${r.left},${r.top},${r.width},${r.height}`}|${layers.current.size}`
      if (sig === last.current) return
      last.current = sig
      layers.current.forEach((d, key) => {
        if (r && key === activeKey) Object.assign(d.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` })
        else { d.style.left = d.style.top = ''; d.toggleAttribute('data-parked', true); d.inert = true; return }
        d.removeAttribute('data-parked'); d.inert = false
      })
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [activeKey, slot])
  return (
    <>
      {browsers.map((b) => (
        <div key={b.id} className="blayer" data-parked="" ref={(d) => { d ? layers.current.set(b.id, d) : layers.current.delete(b.id) }}>
          <Browser id={b.id} root={b.root} repo={b.repo} chat={chats.find((c) => c.browserId === b.id)} shown={visible && b.id === activeKey} open={opens[b.id] ?? null} ensure={ensures[b.id] ?? null} />
        </div>
      ))}
    </>
  )
}
