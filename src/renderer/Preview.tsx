import { useEffect, useMemo, useState } from 'react'
import Markdown from 'react-markdown'
import hljs from 'highlight.js/lib/common'
import type { FileContent } from '../shared/types'

const api = window.agentControl
const MSG = {
  binary: 'Binary file, not shown.', gone: 'This file no longer exists.', unreadable: "Can't read this file.",
  outside: "Can't show this: it points outside the repo.", invalid: "Can't read this file."
} as const

// Text only: react-markdown without rehype-raw shows raw HTML as text; links and images are inert.
const components = {
  a: ({ children }: { children?: React.ReactNode }) => <span className="lnk">{children}</span>,
  img: ({ alt }: { alt?: string }) => <>{alt}</>
}

const LANG: Record<string, string> = { tsx: 'typescript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', html: 'xml', htm: 'xml', rs: 'rust', yml: 'yaml', zsh: 'bash' }
const HIGHLIGHT_MAX = 200_000

// hljs returns HTML with the source text escaped; that is the only innerHTML in the app.
function highlighted(path: string, text: string): string | null {
  const ext = path.split('.').pop()!.toLowerCase()
  const lang = LANG[ext] ?? ext
  if (text.length > HIGHLIGHT_MAX || !hljs.getLanguage(lang)) return null
  try { return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value } catch { return null }
}

export function Preview({ root, repo, path, onClose, onOpenInBrowser }: { root: string; repo: string; path: string; onClose(): void; onOpenInBrowser(url: string): void }) {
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
              ? <div className="md"><Markdown components={components}>{file.text}</Markdown></div>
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
