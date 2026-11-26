import type { Chat } from '../shared/types'
import { Terminal } from './Terminal'
import { statusLabel, vtName } from './util'

interface Props {
  chat: Chat
  fresh: boolean
  vt?: string
  backLabel: string
  onBack(): void
  onEnd(): void
  onOpenUrl(url: string): void
}

export function BackButton({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <button className="btn ghost" onClick={onClick}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
      {label} <span className="kbd">esc</span>
    </button>
  )
}

export function ChatView({ chat, fresh, vt, backLabel, onBack, onEnd, onOpenUrl }: Props) {
  const exited = chat.status === 'exited'
  return (
    <div className="chatview">
      <div className="toprow">
        <BackButton label={backLabel} onClick={onBack} />
        <button className="btn ghost" onClick={onEnd}>{exited ? 'Dismiss' : 'End chat'}</button>
      </div>
      <div className={`card headcard ${exited || chat.status === 'needs_you' ? 'needs' : ''}`} style={{ viewTransitionName: vt ?? vtName('card', chat.id) }}>
        <h1 id="chat-h1" tabIndex={-1}>{chat.title}</h1>
        <span className="pills"><span className="pill">{chat.repo}</span><span className="pill">{statusLabel(chat)}</span></span>
      </div>
      {exited && <p className="banner" role="status">This chat exited (code {chat.exitCode ?? '?'}).</p>}
      <div className="chatbody">
        <Terminal chatId={chat.id} readOnly={exited} autoFocus={fresh} onOpenUrl={onOpenUrl} />
      </div>
    </div>
  )
}
