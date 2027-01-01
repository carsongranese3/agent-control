import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import hljs from 'highlight.js/lib/common'
import type { FileContent } from '../shared/types'
import { openable } from '../shared/openable'
import { ask, setUnsaved } from './Unsaved'
import { findRanges, revealRange, splitLines } from './findText'
import { pollFocused, repoPath, splitFrontmatter } from './util'

const api = window.agentControl
const MSG = {
  binary: 'Binary file, not shown.', gone: 'This file no longer exists.', unreadable: "Can't read this file.",
  outside: "Can't show this: it points outside the repo.", invalid: "Can't read this file."
} as const


const sameFile = (a: FileContent, b: FileContent) => a.state === b.state && (a.state === 'text' ? a.text === (b as typeof a).text && a.truncated === (b as typeof a).truncated : a.state !== 'image' || a.data === (b as typeof a).data)

const LANG: Record<string, string> = { tsx: 'typescript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', html: 'xml', htm: 'xml', rs: 'rust', yml: 'yaml', zsh: 'bash' }
const HIGHLIGHT_MAX = 200_000

// hljs returns HTML with the source text escaped; that is the only innerHTML in the app.
function highlighted(path: string, text: string): string | null {
  return highlightLang(path.split('.').pop()!.toLowerCase(), text)
}
function highlightLang(ext: string, text: string): string | null {
  const lang = LANG[ext] ?? ext
  if (text.length > HIGHLIGHT_MAX || !hljs.getLanguage(lang)) return null
  try { return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value } catch { return null }
}

interface MdProps { root: string; repo: string; path: string; text: string; onOpenUrl(url: string): void; onOpenFile(path: string): void; images?: boolean; send?: string }

// GitHub-style markdown: GFM plus raw HTML, sanitized with rehype-sanitize's default schema (GitHub's own allow-list:
// no scripts, styles, iframes or event handlers; only http(s)/mailto links). http(s) links open in the Browser tab,
// repo links in the preview; repo images load through readFile (confined in main), remote ones directly.
// send: its text can be sent to a chat (SendToChat.tsx), from this path.
// images=false (subagent reports: model output that may echo web pages): images show only their alt text, so nothing loads without a click.
export function GhMarkdown({ root, repo, path, text, onOpenUrl, onOpenFile, images = true, send }: MdProps) {
  const dir = path.split('/').slice(0, -1).join('/')
  const components = useMemo<Components>(() => ({
    a: ({ href, children }) => (
      <a href={href} onClick={(e) => {
        e.preventDefault()
        if (!href) return
        if (/^https?:\/\//i.test(href)) onOpenUrl(href)
        else { const f = repoPath(dir, href); if (f) onOpenFile(f) }
      }}>{children}</a>
    ),
    img: ({ node: _node, src, ...rest }) => !images ? <>{rest.alt}</> : <RepoImg root={root} repo={repo} dir={dir} src={typeof src === 'string' ? src : ''} {...rest} />, // rest keeps alt/width/height/align
    code: ({ className, children }) => {
      const lang = /language-([\w+-]+)/.exec(className ?? '')?.[1]
      const html = lang ? highlightLang(lang.toLowerCase(), String(children).replace(/\n$/, '')) : null
      return html === null ? <code className={className}>{children}</code> : <code className={className} dangerouslySetInnerHTML={{ __html: html }} />
    }
  }), [root, repo, dir, onOpenUrl, onOpenFile, images])
  const { meta, body } = useMemo(() => splitFrontmatter(text), [text])
  return (
    <div className="md" data-send={send}>
      {meta.length > 0 && (
        <table className="fm" aria-label="Frontmatter"><tbody>
          {meta.map(([k, v], i) => <tr key={i}><th scope="row">{k}</th><td>{v}</td></tr>)}
        </tbody></table>
      )}
      <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, rehypeSanitize]} components={components}>{body}</Markdown>
    </div>
  )
}

function RepoImg({ root, repo, dir, src, ...rest }: { root: string; repo: string; dir: string; src: string } & React.ImgHTMLAttributes<HTMLImageElement>) {
  const remote = /^https?:\/\//i.test(src)
  const [url, setUrl] = useState<string | null>(remote ? src : null)
  useEffect(() => {
    if (remote) { setUrl(src); return }
    setUrl(null)
    const f = repoPath(dir, src)
    if (!f) return
    let live = true
    api.readFile(root, repo, f).then((r) => { if (live && r.state === 'image') setUrl(`data:${r.mime};base64,${r.data}`) }).catch(() => {})
    return () => { live = false }
  }, [root, repo, dir, src, remote])
  return url ? <img src={url} {...rest} /> : <>{rest.alt}</>
}

// `back`: the view's Back button, kept on screen while a preview covers the Project pane (a Skills/Agents/Plugins card opens with one).
export function Preview({ root, repo, path, line, back, onClose, onOpenInBrowser, onOpenFile }: { root: string; repo: string; path: string; line?: number; back?: ReactNode; onClose(): void; onOpenInBrowser(url: string): void; onOpenFile(path: string): void }) {
  const [file, setFile] = useState<FileContent | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<string | null>(null) // null until the first edit; survives Preview <-> Edit
  const [err, setErr] = useState<string | null>(null)
  const canEdit = file?.state === 'text' && !file.truncated
  const text = file?.state === 'text' ? draft ?? file.text : ''
  const dirty = file?.state === 'text' && draft !== null && draft !== file.text
  const dirtyNow = useRef(dirty)
  dirtyNow.current = dirty
  const saving = useRef(false)
  const reload = async () => { setFile(await api.readFile(root, repo, path).catch(() => ({ state: 'unreadable' as const }))); setDraft(null); setErr(null) }
  /** True once the edits are on disk. */
  const save = async (): Promise<boolean> => {
    if (file?.state !== 'text' || !dirty) return true
    if (saving.current) return false
    saving.current = true
    try {
      let r = await api.writeFile(root, repo, path, draft!, file.text)
      if (!r.ok && r.conflict) {
        const a = await ask(`${path.split('/').pop()} changed on disk while you were editing.`, ['Reload', 'Overwrite'])
        if (a === 'Reload') await reload()
        if (a !== 'Overwrite') return false
        r = await api.writeFile(root, repo, path, draft!)
      }
      if (r.ok) { setErr(null); setFile({ ...file, text: draft! }) } else setErr(r.message)
      return r.ok
    } catch { setErr("Can't save this file."); return false } finally { saving.current = false }
  }
  useLayoutEffect(() => setUnsaved(dirty ? { path, save, discard: () => setDraft(null) } : null))

  // Find (⌘F, specs/round-five.md D2): matches are painted with the CSS Custom Highlight API, so the page's own elements stay as they are.
  const [find, setFind] = useState({ open: false, q: '' })
  const [hit, setHit] = useState({ at: 0, count: 0 })
  const box = useRef<HTMLDivElement>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const ranges = useRef<Range[]>([])
  const canFind = file?.state === 'text' && !(editing && canEdit)
  const finding = find.open && canFind
  const live = useRef({ canFind, finding })
  live.current = { canFind, finding }
  const show = (at: number) => {
    const r = ranges.current[at]
    setHit({ at, count: ranges.current.length })
    if (!r) return void CSS.highlights.delete('find-at')
    const h = new Highlight(r)
    h.priority = 1 // over the other matches
    CSS.highlights.set('find-at', h)
    revealRange(r)
  }
  const step = (by: 1 | -1) => { const n = ranges.current.length; if (n) show((hit.at + by + n) % n) }
  const closeFind = () => setFind((f) => ({ ...f, open: false }))
  useEffect(() => {
    const el = finding ? box.current?.querySelector('pre.code, .md') : null
    ranges.current = el ? findRanges(el, find.q) : []
    if (ranges.current.length) CSS.highlights.set('find', new Highlight(...ranges.current)); else CSS.highlights.delete('find')
    show(0)
    return () => { CSS.highlights.delete('find'); CSS.highlights.delete('find-at') }
  }, [finding, find.q, file]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Capture phase, so Esc closes the find bar before the preview. A terminal on screen keeps its own ⌘F and Esc; so do a menu and a dialog.
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as Element).closest?.('.xterm')?.checkVisibility() || document.querySelector('dialog:modal, [role="menu"]')) return
      if (e.key === 'f' && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        if (!live.current.canFind) return
        e.preventDefault()
        e.stopPropagation()
        setFind((f) => ({ ...f, open: true }))
        requestAnimationFrame(() => findInput.current?.select())
      } else if (e.key === 'Escape' && live.current.finding) {
        e.preventDefault()
        e.stopPropagation()
        closeFind()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  useLayoutEffect(() => () => setUnsaved(null), [])
  useEffect(() => {
    let live = true
    setFile(null)
    setEditing(false); setDraft(null); setErr(null)
    api.readFile(root, repo, path).then((f) => live && setFile(f)).catch(() => live && setFile({ state: 'unreadable' }))
    // A clean preview follows the file on disk; unsaved edits stay, and Save warns if it changed.
    // shortcut: re-reads the whole file each time (up to 10 MB for an image); use a stat or fs.watch call if that shows.
    const stop = pollFocused(() => {
      if (dirtyNow.current) return
      api.readFile(root, repo, path).then((f) => {
        if (!live || dirtyNow.current) return
        setFile((o) => (o && sameFile(o, f) ? o : f))
        setDraft(null)
      }).catch(() => {})
    })
    return () => { live = false; stop() }
  }, [root, repo, path])

  return (
    <div className="preview" data-preview data-unsaved={dirty || undefined} ref={box}>
      <div className="toprow">
        <span className="pactions">{back}<span className="mono ppath" style={{ alignSelf: 'center' }}>{path}</span></span>
        <span className="pactions">
          {/\.html?$/i.test(path) && (
            <button className="btn ghost" onClick={() => api.fileUrl(root, repo, path).then((u) => u && onOpenInBrowser(u))}>Open in browser</button>
          )}
          {canEdit && (editing
            ? <button className="btn ghost" onClick={() => setEditing(false)}>Preview</button>
            : <button className="btn ghost" aria-label="Edit file" title="Edit file" onClick={() => setEditing(true)}>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true"><path d="M11 2.5l2.5 2.5L5.5 13 2.5 13.5 3 10.5z" /></svg>
              </button>)}
          {editing && canEdit && <button className="btn ghost" disabled={!dirty} onClick={save}>Save</button>}
          {dirty && <span className="muted unsaved">• unsaved</span>}
          <button className="btn ghost" onClick={onClose}>Close preview <span className="kbd">esc</span></button>
        </span>
      </div>
      {err && <p className="gerr" role="alert">{err}</p>}
      {finding && (
        <search className="findbar pfind" aria-label="Find in file">
          <input ref={findInput} className="field" aria-label="Find" placeholder="Find…" autoFocus value={find.q} spellCheck={false}
            onChange={(e) => setFind({ open: true, q: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) } }} />
          <span className="fcount small" role="status">{!find.q ? '' : hit.count === 0 ? 'No results' : `${hit.at + 1} of ${hit.count}`}</span>
          <button type="button" className="fbtn" aria-label="Previous match" title="Previous match (⇧Enter)" onClick={() => step(-1)}>↑</button>
          <button type="button" className="fbtn" aria-label="Next match" title="Next match (Enter)" onClick={() => step(1)}>↓</button>
          <button type="button" className="fbtn" aria-label="Close find" title="Close (Esc)" onClick={closeFind}>×</button>
        </search>
      )}
      {!file ? <p className="muted note">Loading…</p>
        : file.state === 'image' ? <div className="pimgwrap"><img className="pimg" alt={path} src={`data:${file.mime};base64,${file.data}`} /></div>
        : file.state !== 'text' ? (
          <p className="muted note">{MSG[file.state]}{file.state === 'binary' && openable(path) && <> <OpenButton root={root} repo={repo} path={path} /></>}</p>
        )
        : (
          editing && canEdit ? (
            <textarea className="code editor" data-send={path} aria-label="File contents" spellCheck={false} value={text} autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); e.currentTarget.blur() } // keep unsaved edits: Esc only leaves the field
                else if (e.key === 's' && e.metaKey) { e.preventDefault(); save() }
              }} />
          ) : (
          <>
            {/\.(md|markdown)$/i.test(path)
              ? <GhMarkdown root={root} repo={repo} path={path} send={path} text={text} onOpenUrl={onOpenInBrowser} onOpenFile={onOpenFile} />
              : <CodeBlock path={path} text={text} line={line} />}
            {file.truncated && <p className="muted note">Showing the first 256 KB of this file.</p>}
          </>
        ))}
    </div>
  )
}

/** Open in default app (specs/round-five.md D3): main opens only documents and media, whatever is asked. */
function OpenButton({ root, repo, path }: { root: string; repo: string; path: string }) {
  const [failed, setFailed] = useState(false)
  return <>
    <button className="btn ghost" onClick={() => api.openEntry(root, repo, path).then((ok) => setFailed(!ok), () => setFailed(true))}>Open in default app</button>
    {failed && <span role="alert"> Couldn't open this file.</span>}
  </>
}

function CodeBlock({ path, text, line }: { path: string; text: string; line?: number }) {
  const html = useMemo(() => highlighted(path, text), [path, text])
  // One element per line, numbered by a CSS counter: the numbers are not text, so they are never selected or copied.
  // Each keeps its line break, so the text under <pre> is the file's text as before.
  const lines = useMemo(() => {
    const parts = html === null ? text.split('\n') : splitLines(html)
    const last = parts.length - 1
    return (parts[last] === '' && last > 0 ? parts.slice(0, last) : parts).map((l, i) => {
      const s = i < last ? l + '\n' : l
      return html === null ? <span className="ln" key={i}>{s}</span> : <span className="ln" key={i} dangerouslySetInnerHTML={{ __html: s }} />
    })
  }, [html, text])
  const pre = useRef<HTMLPreElement>(null)
  const [mark, setMark] = useState<{ top: number; height: number } | null>(null)
  // A terminal file link's :line (api.md §2 Terminal): find that line's text with a Range (lines wrap), mark it and scroll to it.
  useLayoutEffect(() => {
    setMark(null)
    const el = pre.current
    if (!el || !line || line < 1) return
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let seen = 1, started = line === 1, done = false
    if (started) range.setStart(el, 0)
    for (let n = walk.nextNode(); n && !done; n = walk.nextNode()) {
      const t = n.textContent ?? ''
      for (let i = 0; i < t.length && !done; i++) {
        if (t[i] !== '\n') continue
        if (started) { range.setEnd(n, i); done = true }
        else if (++seen === line) { range.setStart(n, i + 1); started = true }
      }
      if (started && !done) range.setEnd(n, t.length) // the line runs on into the next text node
    }
    if (!started) return
    const rects = [...range.getClientRects()]
    const box = el.getBoundingClientRect()
    const top = (rects[0]?.top ?? range.getBoundingClientRect().top) - box.top + el.scrollTop
    const bottom = rects.length ? Math.max(...rects.map((r) => r.bottom)) - box.top + el.scrollTop : top + 18
    setMark({ top, height: Math.max(bottom - top, 18) })
  }, [html, text, line])
  const markEl = useRef<HTMLSpanElement>(null)
  useEffect(() => { markEl.current?.scrollIntoView({ block: 'center' }) }, [mark])
  return (
    <pre className="code lined" data-send={path} ref={pre} style={{ position: 'relative' }}>
      {mark && <span ref={markEl} className="codeline" aria-hidden="true" style={{ top: mark.top, height: mark.height }} />}
      <code>{lines}</code>
    </pre>
  )
}
