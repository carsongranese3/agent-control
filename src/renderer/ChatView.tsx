import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { Chat, ChatCommand } from '../shared/types'
import { Terminal } from './Terminal'
import { Chevron } from './GitPanel'
import { laneOf, statusLabel, waitingText } from '../shared/status'
import { elapsed, useNow, vtName } from './util'

interface Props {
  chat: Chat
  vt?: string
  backLabel: string
  onBack(): void
  onEnd(): void
  onOpenUrl(url: string): void
  onOpenFile?(path: string, line?: number): void  // a file path the terminal printed (api.md §2 Terminal)
  actions?: ReactNode   // shown just left of End chat (Run this repo)
}

// `esc: false` where Esc does something else first (the file preview closes on it).
export function BackButton({ label, onClick, esc = true }: { label: string; onClick(): void; esc?: boolean }) {
  return (
    <button className="btn ghost" onClick={onClick}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
      {label}{esc && <> <span className="kbd">esc</span></>}
    </button>
  )
}

const api = window.agentControl

function CommandRow({ c, now }: { c: ChatCommand; now: number }) {
  const [open, setOpen] = useState(false)
  const running = c.ok === undefined
  const dur = c.background ? 'background' : elapsed(c.startedAt, c.endedAt ?? now)
  return (
    <li>
      <button className="gchange cmd" aria-expanded={open} aria-label={c.command} title={c.command} onClick={() => setOpen(!open)}>
        <span className={`cmark ${running ? 'run' : c.ok ? 'ok' : 'bad'}`} aria-hidden="true">{running ? '⏵' : c.ok ? '✓' : '✗'}</span>
        <span className="cname">{c.description || c.command}</span>
        {c.agent && <span className="pill tag">{c.agent}</span>}
        {c.description && <span className="gdir mono">{c.command}</span>}
        <span className="tstat">{dur}</span>
      </button>
      {open && <pre className="msg cout">{c.output || 'No output'}</pre>}
    </li>
  )
}

function Commands({ chatId }: { chatId: string }) {
  const [list, setList] = useState<ChatCommand[]>([])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let live = true
    const load = () => api.chatCommands(chatId).then((l) => live && setList(l)).catch(() => {})
    setList([])
    load()
    const off = api.onChatCommandsChanged((id) => { if (id === chatId) load() })
    return () => { live = false; off() }
  }, [chatId])
  const now = useNow() // shortcut: ticks while mounted, even when closed; fine for one 1s timer
  return (
    <section className="cmds" aria-label="Commands">
      <h2 className="ghead"><button aria-expanded={open} onClick={() => setOpen(!open)}><Chevron open={open} />Commands<span className="gcount">{list.length}</span></button></h2>
      {open && (list.length === 0
        ? <p className="muted small gpad">No commands yet.</p>
        : <ul className="gchanges cmdlist">{[...list].reverse().map((c) => <CommandRow key={c.id} c={c} now={now} />)}</ul>)}
    </section>
  )
}

export function ChatView({ chat, vt, backLabel, onBack, onEnd, onOpenUrl, onOpenFile, actions }: Props) {
  const exited = chat.status === 'exited'
  const project = useMemo(() => ({ root: chat.root, repo: chat.repo }), [chat.root, chat.repo])
  return (
    <div className="chatview">
      <div className="toprow">
        <BackButton label={backLabel} onClick={onBack} />
        <span className="pactions">{actions}<button className="btn ghost" onClick={(e) => { if (e.detail < 2) onEnd() /* a double-click must not end the next chat too */ }}>{exited ? 'Dismiss' : 'End chat'}</button></span>
      </div>
      <div className={`card headcard ${laneOf(chat) === 'answer' ? 'needs' : ''}`} style={{ viewTransitionName: vt ?? vtName('card', chat.id) }}>
        <h1 id="chat-h1" tabIndex={-1}>{chat.title}</h1>
        <span className="pills"><span className="pill">{chat.repo}</span><span className="pill">{chat.status === 'working' && chat.waitingOn ? waitingText(chat.waitingOn) : statusLabel(chat)}</span></span>
      </div>
      {exited && <p className="banner" role="status">This chat exited (code {chat.exitCode ?? '?'}).</p>}
      <Commands chatId={chat.id} />
      <div className="chatbody">
        <Terminal chatId={chat.id} readOnly={exited} autoFocus inputId="chat-term" onOpenUrl={onOpenUrl} onOpenFile={onOpenFile} project={project} />
      </div>
    </div>
  )
}
