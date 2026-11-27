import { useEffect, useRef, useState } from 'react'

interface BTab { id: number; src: string | null; url: string; title: string }

interface WebviewEl extends HTMLElement { loadURL(u: string): Promise<void>; goBack(): void; goForward(): void; reload(): void }
export interface OpenUrl { url: string; n: number }   // n makes a repeat of the same url a new request

/** "localhost:3000" -> http://localhost:3000, "example.com" -> https://example.com; other schemes are refused. */
export function normalizeUrl(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  if (/^(https?|agent-file):\/\//i.test(s)) return s
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null
  return (/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(s) ? 'http://' : 'https://') + s
}

const host = (u: string) => { try { return new URL(u).host } catch { return '' } }
const tabName = (t: BTab) => t.title || host(t.url) || 'New tab'

/** One tab's page. Stays mounted (hidden) while another tab is active, so its page keeps running. */
function Page({ tab, active, reg, onNav, onTitle }: { tab: BTab; active: boolean; reg(id: number, el: WebviewEl | null): void; onNav(id: number, url: string): void; onTitle(id: number, title: string): void }) {
  const el = useRef<WebviewEl>(null)
  useEffect(() => {
    const w = el.current!
    reg(tab.id, w)
    const nav = (e: Event) => onNav(tab.id, (e as Event & { url: string }).url)
    const title = (e: Event) => onTitle(tab.id, (e as Event & { title: string }).title)
    w.addEventListener('did-navigate', nav)
    w.addEventListener('did-navigate-in-page', nav)
    w.addEventListener('page-title-updated', title)
    return () => { reg(tab.id, null); w.removeEventListener('did-navigate', nav); w.removeEventListener('did-navigate-in-page', nav); w.removeEventListener('page-title-updated', title) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return <webview ref={el as React.Ref<HTMLElement>} className="bview" hidden={!active} src={tab.src!} partition="persist:browser" />
}

export function Browser({ open }: { open: OpenUrl | null }) {
  const views = useRef(new Map<number, WebviewEl>())
  const nextId = useRef(1)
  const [tabs, setTabs] = useState<BTab[]>([{ id: 0, src: null, url: '', title: '' }])
  const [activeId, setActiveId] = useState(0)
  const [text, setText] = useState('')
  const [full, setFull] = useState(false)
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

  const select = (id: number) => setActiveId(id)
  const add = (url?: string) => {
    const id = nextId.current++
    setTabs((ts) => [...ts, { id, src: url ?? null, url: url ?? '', title: '' }])
    setActiveId(id)
    if (url) setText(url)
  }
  const close = (id: number) => {
    const i = tabs.findIndex((t) => t.id === id)
    const rest = tabs.filter((t) => t.id !== id)
    if (!rest.length) { const n = nextId.current++; setTabs([{ id: n, src: null, url: '', title: '' }]); setActiveId(n); return }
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
        <input className="field burl" aria-label="Address" placeholder="localhost:3000 or example.com" autoComplete="off" spellCheck={false}
          value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); e.currentTarget.blur() } }} />
        <button type="button" className="btn ghost" aria-label={full ? 'Exit full screen' : 'Full screen'} aria-pressed={full}
          title={full ? 'Exit full screen (Esc)' : 'Full screen'} onClick={() => setFull((f) => !f)}>{full ? '⤡' : '⤢'}</button>
      </form>
      {tabs.map((t) => t.src && (
        <Page key={t.id} tab={t} active={t.id === active.id} reg={(id, el) => { el ? views.current.set(id, el) : views.current.delete(id) }}
          onNav={(id, url) => { patch(id, { url }); if (id === activeRef.current) setText(url) }} onTitle={(id, title) => patch(id, { title })} />
      ))}
      {!active.src && <p className="muted note">Enter a URL</p>}
    </div>
  )
}
