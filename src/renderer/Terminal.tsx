import { useEffect, useRef, useState } from 'react'
import { Terminal as XTerm, type IMarker } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'
import { escapeShellPath, guardKeys, inCopy, isStrayKey } from './util'

const api = window.agentControl
const NO_GPU = new URLSearchParams(location.search).has('nogpu') // set by main only under test (e2e reads DOM rows)

/** What the project Terminal tab's toolbar drives on the focused pane. */
export interface TermHandle {
  find(): void; copyLastOutput(): Promise<boolean>
  selection(): { text: string; x: number; y: number } | null   // null while hidden; x, y: just under its last row, in the window
  clearSelection(): void
}

interface Cmd { prompt: IMarker; out?: IMarker; end?: IMarker; exit?: number }

// OSC 633 values escape `\` as `\\` and other bytes as `\xNN` (resources/shell).
const unescape633 = (s: string) => s.replace(/\\(\\|x([0-9a-fA-F]{2}))/g, (_m, a, h) => (h ? String.fromCharCode(parseInt(h, 16)) : a))
// A token that may be a file path: has a `/` or a short extension, optional `:line[:col]` or `(line,col)`. Main decides (resolveTerminalLink).
const PATHISH = /(?<![\w/.:@-])(?:\.{0,2}\/)?[\w@+-][\w@.+-]*(?:\/[\w@.+-]+)*(?::\d+(?::\d+)?|\(\d+(?:, ?\d+)?\))?/g
const looksLikePath = (t: string) => { const p = t.replace(/(:\d+)+$|\(.*\)$/, ''); return p.includes('/') || /\.[A-Za-z][\w]{0,7}$/.test(p) }

/** Text of buffer rows [from, to), wrapped rows joined; zsh's end-of-line mark (an inverse `%`/`#` it draws before precmd sends D) is dropped. */
function lines(term: XTerm, from: number, to: number) {
  const b = term.buffer.active
  const rows: Array<{ y: number; text: string; wrapped: boolean }> = []
  for (let y = from; y < to; y++) {
    const l = b.getLine(y)
    if (!l) break
    rows.push({ y, text: l.translateToString(true), wrapped: y > from && l.isWrapped })
  }
  const last = [...rows].reverse().find((r) => r.text.trim())
  const l = last && b.getLine(last.y)
  for (let x = (last?.text.length ?? 0) - 1; l && x >= 0; x--) { // only the output's last row can hold the mark
    const c = l.getCell(x)
    if (!c?.getChars().trim()) continue
    if (c.isInverse() && /^[%#]$/.test(c.getChars())) last!.text = l.translateToString(true, 0, x)
    break
  }
  return rows.map((r, i) => (i && !r.wrapped ? '\n' : '') + r.text).join('').replace(/\s+$/, '')
}

export function Terminal({ chatId, readOnly, autoFocus, onOpenUrl, onOpenFile, project, onHandle, onCommands, inputId, label = 'Embedded claude terminal' }: {
  chatId: string; readOnly: boolean; autoFocus: boolean; onOpenUrl(url: string): void; label?: string
  inputId?: string                               // DOM id of the input, so callers can focus it (util.ts chatFocusId); set only for chats, which also get the stray-key guard
  project?: { root: string; repo: string; dir?: string; copy?: string }   // enables file links (api.md §2 Terminal); copy, dir = the chat's own copy and its folder
  onOpenFile?(path: string, line?: number): void
  onHandle?(h: TermHandle | null): void
  onCommands?(finished: number): void            // shell integration: finished commands so far
}) {
  const host = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const cb = useRef({ onOpenUrl, onOpenFile, onHandle, onCommands }) // refs, so new callbacks don't rebuild the terminal
  cb.current = { onOpenUrl, onOpenFile, onHandle, onCommands }
  const [find, setFind] = useState<{ open: boolean; q: string; caseSensitive: boolean; regex: boolean; wholeWord: boolean }>({ open: false, q: '', caseSensitive: false, regex: false, wholeWord: false })
  const [hits, setHits] = useState<{ index: number; count: number } | null>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let disposed = false
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    const term = new XTerm({
      fontFamily: '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace',
      fontSize: 13,
      scrollback: 10000,
      disableStdin: readOnly,
      cursorBlink: !reduce,
      allowProposedApi: true, // unicode11's activeVersion
      theme: { background: '#101114', foreground: '#D6D4CE', cursor: '#D6D4CE', selectionBackground: '#3A3D46' },
      linkHandler: { activate: (_e, uri) => cb.current.onOpenUrl(uri) } // OSC 8 links
    })
    term.loadAddon(new WebLinksAddon((_e, uri) => cb.current.onOpenUrl(uri))) // plain-text http(s) URLs
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    const search = new SearchAddon()
    term.loadAddon(search)
    searchRef.current = search
    const cleanups: Array<() => void> = []
    termRef.current = term
    cleanups.push(search.onDidChangeResults((r) => setHits({ index: r.resultIndex, count: r.resultCount })).dispose)

    // Shell integration (OSC 633, resources/shell): command marks, cwd for file links.
    const cmds: Cmd[] = []
    let cwd: string | undefined
    const copyOutput = async (c: Cmd | undefined) => {
      if (!c?.out || !c.end || c.out.line < 0 || c.end.line < 0) return false
      const text = c.end.line > c.out.line ? lines(term, c.out.line, c.end.line) : '' // D on C's row: the command printed nothing
      if (!text) return false // keep the clipboard; the caller says "Nothing to copy"
      await navigator.clipboard.writeText(text)
      return true
    }
    const finished = () => cmds.filter((c) => c.end).length
    term.parser.registerOscHandler(633, (data) => {
      const [kind, ...rest] = data.split(';')
      const arg = rest.join(';')
      const last = cmds[cmds.length - 1]
      if (kind === 'A') cmds.push({ prompt: term.registerMarker(0) })
      else if (kind === 'C' && last) last.out = term.registerMarker(0)
      else if (kind === 'P' && arg.startsWith('Cwd=')) cwd = unescape633(arg.slice(4))
      else if (kind === 'D' && last?.out && !last.end) {
        last.end = term.registerMarker(0)
        last.exit = Number(arg) || 0
        const ok = last.exit === 0
        const deco = term.registerDecoration({ marker: last.prompt, width: 1 })
        deco?.onRender((el) => {
          el.className = `cmd-mark ${ok ? 'ok' : 'fail'}`
          el.textContent = ok ? '✓' : '✗'
          el.title = `Exit code ${last.exit}. Click to copy its output.`
          el.onclick = () => { copyOutput(last).then((ok) => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500) } }, () => {}) }
        })
        cb.current.onCommands?.(finished())
      }
      return true
    })
    const jump = (dir: -1 | 1) => {
      const top = term.buffer.active.viewportY
      const ys = cmds.map((c) => c.prompt.line).filter((y) => y >= 0)
      const y = dir < 0 ? ys.filter((v) => v < top).pop() : ys.find((v) => v > top)
      if (y === undefined) { if (dir > 0) term.scrollToBottom() } else term.scrollToLine(y)
    }

    // File links: candidates on the hovered line, confirmed by main (confined to the project).
    const known = new Map<string, Promise<Awaited<ReturnType<typeof api.resolveTerminalLink>>>>()
    if (project) cleanups.push(term.registerLinkProvider({
      provideLinks(y, done) {
        const text = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? ''
        const found = [...text.matchAll(PATHISH)].filter((m) => looksLikePath(m[0])).slice(0, 20)
        if (!found.length) return done(undefined)
        Promise.all(found.map((m) => {
          const k = `${cwd ?? ''}\0${m[0]}`
          if (!known.has(k)) { if (known.size > 500) known.clear(); known.set(k, api.resolveTerminalLink(project.root, project.repo, m[0], cwd, project.copy).catch(() => null)) }
          return known.get(k)!.then((r) => r && {
            range: { start: { x: m.index! + 1, y }, end: { x: m.index! + m[0].length, y } }, text: m[0],
            activate: () => cb.current.onOpenFile?.(inCopy(project.dir, r.path), r.line) // main answers inside the copy
          })
        })).then((ls) => { const ok = ls.filter((l) => !!l); done(ok.length ? ok : undefined) })
      }
    }).dispose)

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
      const [sb, saved] = await Promise.all([api.ptyScrollback(chatId), api.getSettings().catch(() => null)])
      if (disposed || !host.current) return
      if (saved) term.options.fontSize = saved.termFontSize
      term.open(host.current)
      if (inputId) term.textarea!.id = inputId
      if (!NO_GPU) try { // GPU renderer; on failure or a lost context xterm falls back to its DOM renderer
        const gl = new WebglAddon()
        gl.onContextLoss(() => gl.dispose())
        term.loadAddon(gl)
      } catch { /* no WebGL2 */ }
      fit.fit()
      api.ptyResize(chatId, term.cols, term.rows)
      term.write(sb.data)
      sbEnd = sb.end
      queue.forEach(([d, e]) => write(d, e))
      if (autoFocus && !readOnly && !document.activeElement?.matches('input, textarea:not(.xterm-helper-textarea)')) { term.focus(); if (inputId) guardKeys('Enter') } // never steal a field the user is typing in
    })()

    const openFind = () => { setFind((f) => ({ ...f, open: true })); requestAnimationFrame(() => findInput.current?.select()) }
    cb.current.onHandle?.({
      find: openFind, copyLastOutput: () => copyOutput([...cmds].reverse().find((c) => c.end)),
      selection: () => {
        const at = term.getSelectionPosition(), box = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect()
        if (!at || !box?.width) return null
        return { text: term.getSelection(), x: box.left + (at.start.y === at.end.y ? at.start.x * box.width / term.cols : 0), y: box.top + (at.end.y - term.buffer.active.viewportY + 1) * box.height / term.rows }
      },
      clearSelection: () => term.clearSelection()
    })
    // xterm draws its own selection: announce it as the page does, for Send to chat (project terminals only).
    if (onHandle) cleanups.push(term.onSelectionChange(() => host.current?.dispatchEvent(new Event('selectionchange', { bubbles: true }))).dispose)
    term.attachCustomKeyEventHandler((e) => {
      if (inputId && e.type === 'keydown' && isStrayKey(e)) { e.preventDefault(); return false } // preventDefault: no keypress either
      if (e.type !== 'keydown' || !e.metaKey) return true
      // ⌘Esc is the keyboard-trap exit (WCAG 2.1.2); never reaches the pty.
      if (e.key === 'Escape') {
        const h1 = document.getElementById('chat-h1') // hidden while the project Terminal tab is showing
        ;(h1?.offsetParent ? h1 : document.querySelector<HTMLElement>('.ctab[aria-selected="true"]'))?.focus()
        return false
      }
      if (e.key === 'f' && !e.shiftKey && !e.altKey) { e.preventDefault(); openFind(); return false }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && cmds.length) { e.preventDefault(); jump(e.key === 'ArrowUp' ? -1 : 1); return false }
      return true
    })
    const input = term.onData((d) => !readOnly && api.ptyWrite(chatId, d))
    const size = term.onResize(({ cols, rows }) => api.ptyResize(chatId, cols, rows))
    const offSize = api.onSettingsChanged((s) => {
      term.options.fontSize = s.termFontSize
      if (term.element && host.current?.offsetWidth) fit.fit() // hidden ones re-fit when the observer sees them again
    })
    cleanups.push(offSize)
    const ro = new ResizeObserver(() => term.element && host.current?.offsetWidth && fit.fit()) // 0 width = hidden under a file preview; fitting would shrink the pty
    ro.observe(host.current!)

    return () => {
      disposed = true
      cb.current.onHandle?.(null)
      cleanups.forEach((f) => f())
      input.dispose()
      size.dispose()
      ro.disconnect()
      term.dispose()
      searchRef.current = null
    }
  }, [chatId, readOnly, autoFocus, project?.root, project?.repo, project?.dir, project?.copy]) // eslint-disable-line react-hooks/exhaustive-deps

  // Find (api.md §2 Terminal): incremental, highlights every match.
  const opts = (): ISearchOptions => ({ caseSensitive: find.caseSensitive, regex: find.regex, wholeWord: find.wholeWord,
    decorations: { matchBackground: '#3A3D46', matchOverviewRuler: '#8E8E98', activeMatchBackground: '#8A6A1F', activeMatchColorOverviewRuler: '#F2B84B' } })
  const run = (dir: 1 | -1, incremental = false) => {
    const s = searchRef.current
    if (!s) return
    if (!find.q) { s.clearDecorations(); setHits(null); return }
    try { if (dir > 0) s.findNext(find.q, { ...opts(), incremental }); else s.findPrevious(find.q, opts()) } catch { setHits({ index: -1, count: 0 }) } // a bad regex
  }
  useEffect(() => { if (find.open) run(1, true) }, [find.q, find.caseSensitive, find.regex, find.wholeWord]) // eslint-disable-line react-hooks/exhaustive-deps
  const closeFind = () => {
    searchRef.current?.clearDecorations()
    setFind((f) => ({ ...f, open: false }))
    setHits(null)
    termRef.current?.focus()
  }
  const toggle = (k: 'caseSensitive' | 'regex' | 'wholeWord', text: string, name: string) => (
    <button type="button" className="fbtn" aria-pressed={find[k]} aria-label={name} title={name} onClick={() => setFind((f) => ({ ...f, [k]: !f[k] }))}>{text}</button>
  )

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
      <div className={over ? 'term dropping' : 'term'} role="group" aria-label={label} onMouseDownCapture={() => inputId && guardKeys()}
        onDragOver={(e) => { if (!readOnly && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }} onDrop={drop}>
        <div className="term-host" ref={host} />
        {find.open && (
          <search className="findbar" aria-label="Find in terminal" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeFind() } }}>
            <input ref={findInput} className="field" aria-label="Find" placeholder="Find…" autoFocus value={find.q} spellCheck={false}
              onChange={(e) => setFind((f) => ({ ...f, q: e.target.value }))}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); run(e.shiftKey ? -1 : 1) } }} />
            {toggle('caseSensitive', 'Aa', 'Match case')}
            {toggle('wholeWord', 'ab', 'Match whole word')}
            {toggle('regex', '.*', 'Use regular expression')}
            <span className="fcount small" role="status">{!find.q || !hits ? '' : hits.count === 0 ? 'No results' : hits.index < 0 ? `${hits.count}+ results` : `${hits.index + 1} of ${hits.count}`}</span>
            <button type="button" className="fbtn" aria-label="Previous match" title="Previous match (⇧Enter)" onClick={() => run(-1)}>↑</button>
            <button type="button" className="fbtn" aria-label="Next match" title="Next match (Enter)" onClick={() => run(1)}>↓</button>
            <button type="button" className="fbtn" aria-label="Close find" title="Close (Esc)" onClick={closeFind}>×</button>
          </search>
        )}
      </div>
      {!readOnly && <p className="term-hint" aria-live="polite">⌘Esc to leave the terminal · ⌘F find{copied ? ' · Copied' : ''}</p>}
    </div>
  )
}
