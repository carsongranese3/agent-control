import { useEffect, useMemo, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import hljs from 'highlight.js/lib/common'
import type { FileContent } from '../shared/types'
import { repoPath } from './util'

const api = window.agentControl
const MSG = {
  binary: 'Binary file, not shown.', gone: 'This file no longer exists.', unreadable: "Can't read this file.",
  outside: "Can't show this: it points outside the repo.", invalid: "Can't read this file."
} as const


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

interface MdProps { root: string; repo: string; path: string; text: string; onOpenUrl(url: string): void; onOpenFile(path: string): void }

// GitHub-style markdown: GFM plus raw HTML, sanitized with rehype-sanitize's default schema (GitHub's own allow-list:
// no scripts, styles, iframes or event handlers; only http(s)/mailto links). http(s) links open in the Browser tab,
// repo links in the preview; repo images load through readFile (confined in main), remote ones directly.
export function GhMarkdown({ root, repo, path, text, onOpenUrl, onOpenFile }: MdProps) {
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
    img: ({ node: _node, src, ...rest }) => <RepoImg root={root} repo={repo} dir={dir} src={typeof src === 'string' ? src : ''} {...rest} />, // rest keeps alt/width/height/align
    code: ({ className, children }) => {
      const lang = /language-([\w+-]+)/.exec(className ?? '')?.[1]
      const html = lang ? highlightLang(lang.toLowerCase(), String(children).replace(/\n$/, '')) : null
      return html === null ? <code className={className}>{children}</code> : <code className={className} dangerouslySetInnerHTML={{ __html: html }} />
    }
  }), [root, repo, dir, onOpenUrl, onOpenFile])
  return <div className="md"><Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, rehypeSanitize]} components={components}>{text}</Markdown></div>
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

export function Preview({ root, repo, path, onClose, onOpenInBrowser, onOpenFile }: { root: string; repo: string; path: string; onClose(): void; onOpenInBrowser(url: string): void; onOpenFile(path: string): void }) {
  const [file, setFile] = useState<FileContent | null>(null)
  useEffect(() => {
    let live = true
    setFile(null)
    api.readFile(root, repo, path).then((f) => live && setFile(f)).catch(() => live && setFile({ state: 'unreadable' }))
    return () => { live = false }
  }, [root, repo, path])

  return (
    <div className="preview" data-preview>
      <div className="toprow">
        <span className="mono ppath">{path}</span>
        <span className="pactions">
          {/\.html?$/i.test(path) && (
            <button className="btn ghost" onClick={() => api.fileUrl(root, repo, path).then((u) => u && onOpenInBrowser(u))}>Open in browser</button>
          )}
          <button className="btn ghost" onClick={onClose}>Close preview <span className="kbd">esc</span></button>
        </span>
      </div>
      {!file ? <p className="muted note">Loading…</p>
        : file.state === 'image' ? <div className="pimgwrap"><img className="pimg" alt={path} src={`data:${file.mime};base64,${file.data}`} /></div>
        : file.state !== 'text' ? <p className="muted note">{MSG[file.state]}</p>
        : (
          <>
            {/\.(md|markdown)$/i.test(path)
              ? <GhMarkdown root={root} repo={repo} path={path} text={file.text} onOpenUrl={onOpenInBrowser} onOpenFile={onOpenFile} />
              : <CodeBlock path={path} text={file.text} />}
            {file.truncated && <p className="muted note">Showing the first 256 KB of this file.</p>}
          </>
        )}
    </div>
  )
}

function CodeBlock({ path, text }: { path: string; text: string }) {
  const html = useMemo(() => highlighted(path, text), [path, text])
  return <pre className="code">{html === null ? text : <code dangerouslySetInnerHTML={{ __html: html }} />}</pre>
}
