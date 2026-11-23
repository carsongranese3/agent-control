import { useEffect, useState } from 'react'
import Markdown from 'react-markdown'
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

export function Preview({ root, repo, path, onClose }: { root: string; repo: string; path: string; onClose(): void }) {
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
        <button className="btn ghost" onClick={onClose}>Close preview <span className="kbd">esc</span></button>
      </div>
      {!file ? <p className="muted note">Loading…</p>
        : file.state !== 'text' ? <p className="muted note">{MSG[file.state]}</p>
        : (
          <>
            {/\.(md|markdown)$/i.test(path)
              ? <div className="md"><Markdown components={components}>{file.text}</Markdown></div>
              : <pre className="code">{file.text}</pre>}
            {file.truncated && <p className="muted note">Showing the first 256 KB of this file.</p>}
          </>
        )}
    </div>
  )
}
