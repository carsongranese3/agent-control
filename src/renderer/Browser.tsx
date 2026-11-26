import { useEffect, useRef, useState } from 'react'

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

export function Browser({ open }: { open: OpenUrl | null }) {
  const wv = useRef<WebviewEl>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [full, setFull] = useState(false)

  // Full screen: Esc from the app (capture, so it doesn't also go Back) or from inside the page leaves it.
  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); setFull(false) } }
    window.addEventListener('keydown', onKey, true)
    const off = window.agentControl.onBrowserEscape(() => setFull(false))
    return () => { window.removeEventListener('keydown', onKey, true); off() }
  }, [full])

  const go = (url: string) => {
    setText(url)
    if (!src) setSrc(url)
    else wv.current?.loadURL(url).catch(() => {}) // a load error page is shown by the webview itself
  }
  useEffect(() => { if (open) go(open.url) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = wv.current
    if (!el) return
    const onNav = (e: Event) => setText((e as Event & { url: string }).url)
    el.addEventListener('did-navigate', onNav)
    el.addEventListener('did-navigate-in-page', onNav)
    return () => { el.removeEventListener('did-navigate', onNav); el.removeEventListener('did-navigate-in-page', onNav) }
  }, [src])

  return (
    <div className={full ? 'browser full' : 'browser'}>
      <form className="btoolbar" onSubmit={(e) => { e.preventDefault(); const u = normalizeUrl(text); if (u) go(u) }}>
        <button type="button" className="btn ghost" aria-label="Back" disabled={!src} onClick={() => wv.current?.goBack()}>‹</button>
        <button type="button" className="btn ghost" aria-label="Forward" disabled={!src} onClick={() => wv.current?.goForward()}>›</button>
        <button type="button" className="btn ghost" aria-label="Reload" disabled={!src} onClick={() => wv.current?.reload()}>↻</button>
        <input className="field burl" aria-label="Address" placeholder="localhost:3000 or example.com" autoComplete="off" spellCheck={false}
          value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); e.currentTarget.blur() } }} />
        <button type="button" className="btn ghost" aria-label={full ? 'Exit full screen' : 'Full screen'} aria-pressed={full}
          title={full ? 'Exit full screen (Esc)' : 'Full screen'} onClick={() => setFull((f) => !f)}>{full ? '⤡' : '⤢'}</button>
      </form>
      {src ? <webview ref={wv as React.Ref<HTMLElement>} className="bview" src={src} partition="persist:browser" />
        : <p className="muted note">Enter a URL</p>}
    </div>
  )
}
