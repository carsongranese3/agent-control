import { useEffect, useState } from 'react'
import type { Chat, Project, ProjectDocs } from '../shared/types'
import { Terminal } from './Terminal'
import { statusLabel, vtName } from './util'

const api = window.agentControl

interface Props {
  chat: Chat
  projects: Project[]
  fresh: boolean
  vt?: string
  onBack(): void
  onEnd(): void
}

export function ChatView({ chat, projects, fresh, vt, onBack, onEnd }: Props) {
  const [docs, setDocs] = useState<ProjectDocs | null>(null)
  // Refetch whenever the project list refreshes (mount + window focus).
  useEffect(() => {
    let live = true
    api.getProjectDocs(chat.repo).then((d) => live && setDocs(d)).catch(() => live && setDocs(null))
    return () => { live = false }
  }, [chat.repo, projects])

  const exited = chat.status === 'exited'
  const showDocs = docs && (docs.next || docs.decisions.length > 0)

  return (
    <div className="chatview">
      <div className="toprow">
        <button className="btn ghost" onClick={onBack}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          All chats <span className="kbd">esc</span>
        </button>
        <button className="btn ghost" onClick={onEnd}>{exited ? 'Dismiss' : 'End chat'}</button>
      </div>
      <div className={`card headcard ${exited || chat.status === 'needs_you' ? 'needs' : ''}`} style={{ viewTransitionName: vt ?? vtName('card', chat.id) }}>
        <h1 id="chat-h1" tabIndex={-1}>{chat.title}</h1>
        <span className="pills"><span className="pill">{chat.repo}</span><span className="pill">{statusLabel(chat)}</span></span>
      </div>
      {exited && <p className="banner" role="status">This chat exited (code {chat.exitCode ?? '?'}).</p>}
      <div className="chatbody">
        <Terminal chatId={chat.id} readOnly={exited} autoFocus={fresh} />
        {showDocs && (
          <aside aria-label="Chat details" className="side">
            <h2>Where the project stands</h2>
            {docs.next && <p className="next"><span className="muted">Next, from CLAUDE.md:</span><br />{docs.next}</p>}
            {docs.decisions.map((d, i) => <p className="dec" key={i}>{d.text}</p>)}
          </aside>
        )}
      </div>
    </div>
  )
}
