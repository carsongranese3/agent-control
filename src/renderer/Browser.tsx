import { useEffect, useRef, useState } from 'react'
import { DEVICES, type BrowserEnsure, type DeviceId } from '../shared/types'

interface BTab { id: number; src: string | null; url: string; title: string; dev: Dev }  // dev: this tab's own device (§9 Devices)

interface WebviewEl extends HTMLElement { getWebContentsId(): number; loadURL(u: string): Promise<void>; goBack(): void; goForward(): void; reload(): void }
export interface OpenUrl { url: string; n: number }   // n makes a repeat of the same url a new request
export type EnsureReq = BrowserEnsure & { n: number }  // api.md §9 ensure; n makes a repeat a new request
type Dev = { id: DeviceId; landscape: boolean } | null  // null = Desktop
const DEVICE_IDS = Object.keys(DEVICES) as DeviceId[]
export interface BrowserRef { key: string; root: string; repo: string }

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
function Page({ root, repo, tab, active, style, reg, onNav, onTitle }: { root: string; repo: string; tab: BTab; active: boolean; style?: React.CSSProperties; reg(id: number, el: WebviewEl | null): void; onNav(id: number, url: string): void; onTitle(id: number, title: string): void }) {
  const el = useRef<WebviewEl>(null)
  const activeRef = useRef(active)
  activeRef.current = active
  const devRef = useRef(tab.dev)
  devRef.current = tab.dev
  const attached = useRef(false)
  const emulateNow = () => window.agentControl.browserEmulate({ root, repo, tabId: tab.id, device: devRef.current?.id ?? null, landscape: devRef.current?.landscape ?? false })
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
        window.agentControl.browserRegister({ root, repo, tabId: tab.id, webContentsId: id })
        if (activeRef.current) window.agentControl.browserActive({ root, repo, tabId: tab.id })
        attached.current = true
        if (devRef.current) emulateNow() // §9 Devices: a tab opened (or re-attached) with a device gets it once its guest exists
      } catch { /* not attached yet */ }
    }
    w.addEventListener('dom-ready', ready)
    const nav = (e: Event) => onNav(tab.id, (e as Event & { url: string }).url)
    const title = (e: Event) => onTitle(tab.id, (e as Event & { title: string }).title)
    w.addEventListener('did-navigate', nav)
    w.addEventListener('did-navigate-in-page', nav)
    w.addEventListener('page-title-updated', title)
    return () => { reg(tab.id, null); w.removeEventListener('dom-ready', ready); window.agentControl.browserUnregister({ root, repo, tabId: tab.id }); w.removeEventListener('did-navigate', nav); w.removeEventListener('did-navigate-in-page', nav); w.removeEventListener('page-title-updated', title) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // §9 Devices: this tab's device changed (picker, Rotate or browser_open); a not-yet-attached tab gets it from ready()
  useEffect(() => { if (attached.current) emulateNow() }, [tab.dev?.id, tab.dev?.landscape]) // eslint-disable-line react-hooks/exhaustive-deps
  return <webview ref={el as React.Ref<HTMLElement>} className="bview" hidden={!active} style={active ? style : undefined} src={tab.src!} partition="persist:browser" />
}

export function Browser({ root, repo, open, ensure }: { root: string; repo: string; open: OpenUrl | null; ensure: EnsureReq | null }) {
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

  // Full screen: Esc from the app (capture, so it doesn't also go Back) or from inside the page leaves it.
  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); setFull(false) } }
    window.addEventListener('keydown', onKey, true)
    const off = window.agentControl.onBrowserEscape(() => setFull(false))
    return () => { window.removeEventListener('keydown', onKey, true); off() }
  }, [full])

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
  useEffect(() => { if (active.src) window.agentControl.browserActive({ root, repo, tabId: active.id }) }, [active.id]) // eslint-disable-line react-hooks/exhaustive-deps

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
      </div>
      <form className="btoolbar" onSubmit={(e) => { e.preventDefault(); const u = normalizeUrl(text); if (u) go(u) }}>
        <button type="button" className="btn ghost" aria-label="Back" disabled={!active.src} onClick={() => wv()?.goBack()}>‹</button>
        <button type="button" className="btn ghost" aria-label="Forward" disabled={!active.src} onClick={() => wv()?.goForward()}>›</button>
        <button type="button" className="btn ghost" aria-label="Reload" disabled={!active.src} onClick={() => wv()?.reload()}>↻</button>
        <input className="field burl" aria-label="Address" placeholder="Search Google or type a URL" autoComplete="off" spellCheck={false}
          value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); e.currentTarget.blur() } }} />
        <select className="field bdev" aria-label="Device" value={dev?.id ?? ''} onChange={(e) => setDev(e.target.value ? { id: e.target.value as DeviceId, landscape: false } : null)}>
          <option value="">Desktop</option>
          {DEVICE_IDS.map((id) => <option key={id} value={id}>{DEVICES[id].name}</option>)}
        </select>
        <button type="button" className="btn ghost" aria-label="Rotate" aria-pressed={!!dev?.landscape} title="Rotate (portrait / landscape)" disabled={!dev}
          onClick={() => dev && setDev({ ...dev, landscape: !dev.landscape })}>⟲</button>
        <button type="button" className="btn ghost" aria-label={full ? 'Exit full screen' : 'Full screen'} aria-pressed={full}
          title={full ? 'Exit full screen (Esc)' : 'Full screen'} onClick={() => setFull((f) => !f)}>{full ? '⤡' : '⤢'}</button>
      </form>
      <div ref={stage} className={dev ? 'bstage dev' : 'bstage'}>
      {tabs.map((t) => t.src && (
        <Page key={t.id} root={root} repo={repo} tab={t} active={t.id === active.id} style={frame} reg={(id, el) => { el ? views.current.set(id, el) : views.current.delete(id) }}
          onNav={(id, url) => { patch(id, { url }); if (id === activeRef.current) setText(url) }} onTitle={(id, title) => patch(id, { title })} />
      ))}
      {!active.src && <p className="muted note">Enter a URL</p>}
      </div>
    </div>
  )
}

/**
 * Every project's Browser, kept mounted for the app session (webviews must never be remounted or reparented: that reloads the page).
 * The on-screen project's Browser is laid over the Workspace's Browser slot; the others sit off-viewport, never display:none (api.md §9).
 * shortcut: the slot rect is polled every frame (cheap, no layout-change event covers every move), upgrade if profiling shows cost.
 */
export function BrowserLayer({ browsers, activeKey, slot, opens, ensures }: { browsers: BrowserRef[]; activeKey: string | null; slot: React.RefObject<HTMLElement | null>; opens: Record<string, OpenUrl>; ensures: Record<string, EnsureReq> }) {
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
        <div key={b.key} className="blayer" data-parked="" ref={(d) => { d ? layers.current.set(b.key, d) : layers.current.delete(b.key) }}>
          <Browser root={b.root} repo={b.repo} open={opens[b.key] ?? null} ensure={ensures[b.key] ?? null} />
        </div>
      ))}
    </>
  )
}
