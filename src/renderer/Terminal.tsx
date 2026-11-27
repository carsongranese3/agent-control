import { useEffect, useRef, useState } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { escapeShellPath } from './util'

const api = window.agentControl

export function Terminal({ chatId, readOnly, autoFocus, onOpenUrl, label = 'Embedded claude terminal' }: { chatId: string; readOnly: boolean; autoFocus: boolean; onOpenUrl(url: string): void; label?: string }) {
  const host = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const openUrl = useRef(onOpenUrl) // a ref, so a new callback doesn't rebuild the terminal
  openUrl.current = onOpenUrl

  useEffect(() => {
    let disposed = false
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    const term = new XTerm({
      fontFamily: '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace',
      fontSize: 13,
      scrollback: 10000,
      disableStdin: readOnly,
      cursorBlink: !reduce,
      theme: { background: '#101114', foreground: '#D6D4CE', cursor: '#D6D4CE', selectionBackground: '#3A3D46' },
      linkHandler: { activate: (_e, uri) => openUrl.current(uri) } // OSC 8 links
    })
    term.loadAddon(new WebLinksAddon((_e, uri) => openUrl.current(uri))) // plain-text http(s) URLs
    const fit = new FitAddon()
    term.loadAddon(fit)
    const cleanups: Array<() => void> = []
    termRef.current = term

    // Catch-up per docs/api.md: queue live chunks, replay scrollback, then drop overlap by `end`.
    let sbEnd: number | null = null
    const queue: Array<[string, number]> = []
    const write = (data: string, end: number) => {
      const start = end - data.length
      if (sbEnd === null || end <= sbEnd) return
      term.write(start < sbEnd ? data.slice(sbEnd - start) : data)
    }
    cleanups.push(api.onPtyData(chatId, (d, e) => (sbEnd === null ? queue.push([d, e]) : write(d, e))))

    ;(async () => {
      await document.fonts.ready // fit needs the real glyph metrics
      const sb = await api.ptyScrollback(chatId)
      if (disposed || !host.current) return
      term.open(host.current)
      fit.fit()
      api.ptyResize(chatId, term.cols, term.rows)
      term.write(sb.data)
      sbEnd = sb.end
      queue.forEach(([d, e]) => write(d, e))
      if (autoFocus && !readOnly) term.focus()
    })()

    // ⌘Esc is the keyboard-trap exit (WCAG 2.1.2); never reaches the pty.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && e.metaKey && e.key === 'Escape') {
        const h1 = document.getElementById('chat-h1') // hidden while the project Terminal tab is showing
        ;(h1?.offsetParent ? h1 : document.querySelector<HTMLElement>('.ctab[aria-selected="true"]'))?.focus()
        return false
      }
      return true
    })
    const input = term.onData((d) => !readOnly && api.ptyWrite(chatId, d))
    const size = term.onResize(({ cols, rows }) => api.ptyResize(chatId, cols, rows))
    const ro = new ResizeObserver(() => term.element && host.current!.offsetWidth > 0 && fit.fit()) // 0 width = hidden under a file preview; fitting would shrink the pty
    ro.observe(host.current!)

    return () => {
      disposed = true
      cleanups.forEach((f) => f())
      input.dispose()
      size.dispose()
      ro.disconnect()
      term.dispose()
    }
  }, [chatId, readOnly, autoFocus])

  const [over, setOver] = useState(false)
  const drop = (e: React.DragEvent) => {
    e.preventDefault()
    setOver(false)
    if (readOnly) return
    const text = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean).map(escapeShellPath).join(' ')
    if (text) { termRef.current?.paste(text + ' '); termRef.current?.focus() }
  }
  return (
    <div className="termwrap">
      <div className={over ? 'term dropping' : 'term'} role="group" aria-label={label}
        onDragOver={(e) => { if (!readOnly && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }} onDrop={drop}><div className="term-host" ref={host} /></div>
      {!readOnly && <p className="term-hint">⌘Esc to leave the terminal</p>}
    </div>
  )
}
