import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { Chat, ChatCommand, ChatFile } from '../shared/types'
import { CopyBar } from './Copies'
import { Terminal } from './Terminal'
import { Chevron } from './GitPanel'
import { canPause, laneOf, statusLabel, stuckText, waitingText } from '../shared/status'
import { ContextMeter } from './Context'
import { elapsed, useNow, vtName } from './util'

interface Props {
  chat: Chat
  vt?: string
  backLabel: string
  onBack(): void
  onEnd(): void
  onPause(): void       // Pause: like End chat, but it goes to the board's resume list
  onOpenUrl(url: string): void
  onOpenFile?(path: string, line?: number): void  // a file path the terminal printed (api.md §2 Terminal)
  onOpenEdited(path: string): void  // a row of Files edited: a path in the chat's folder
  onCopyChanges(): void // its own copy's diff
  onSetUp(): void       // Set up typed the install command: show the copy's Terminal
  onCommitFirst(): void // Merge was blocked by the repo's own uncommitted files: show the repo's Source control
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

/** Files edited (specs/round-five.md C4): the files this chat's edits changed, newest first. A row opens its diff, or the file when git lists no change. */
function FilesEdited({ chatId, onOpen }: { chatId: string; onOpen(path: string): void }) {
  const [list, setList] = useState<ChatFile[]>([])
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let live = true
    const load = () => api.chatFiles(chatId).then((l) => live && setList(l)).catch(() => {})
    setList([])
    load()
    const off = api.onChatFilesChanged((id) => { if (id === chatId) load() })
    return () => { live = false; off() }
  }, [chatId])
  return (
    <section className="cmds" aria-label="Files edited">
      <h2 className="ghead"><button aria-expanded={open} onClick={() => setOpen(!open)}><Chevron open={open} />Files edited<span className="gcount">{list.length}</span></button></h2>
      {open && (list.length === 0
        ? <p className="muted small gpad">No files edited yet.</p>
        : <ul className="gchanges cmdlist">{list.map((f) => {
          const at = f.path.lastIndexOf('/'), edits = f.count === 1 ? '1 edit' : `${f.count} edits`
          return (
            <li key={f.path}>
              <button className="gchange cmd" aria-label={`${f.path}, ${edits}${f.agent ? `, by ${f.agent}` : ''}`} title={f.path} onClick={() => onOpen(f.path)}>
                <span className="gname">{f.path.slice(at + 1)}</span>
                <span className="gdir mono">{f.path.slice(0, Math.max(at, 0))}</span>
                {f.agent && <span className="pill tag">{f.agent}</span>}
                <span className="tstat">{edits}</span>
              </button>
            </li>
          )
        })}</ul>)}
    </section>
  )
}

const StuckPill = ({ stuck }: { stuck: NonNullable<Chat['stuck']> }) => <span className="pill stuck">{stuckText(stuck, useNow())}</span>

/** Hand off (specs/top-ten.md 10): Claude writes a summary, main starts a fresh chat from it and ends this one. */
function HandOff({ chat }: { chat: Chat }) {
  const [failed, setFailed] = useState(false)
  const why = chat.status === 'unknown' ? 'Chat status is off' : chat.status === 'working' ? 'Claude is still working' : chat.noTyping ? 'Answer Claude first' : chat.needsReason === 'new' ? 'Nothing to hand off yet' : undefined
  return (
    <button className="btn ghost" disabled={!chat.handingOff && !!why} aria-disabled={!!chat.handingOff /* not disabled: that would drop the keyboard focus */} title={chat.handingOff ? 'Claude is writing its summary' : why ?? (failed ? "This chat can't be handed off right now" : 'Start a fresh chat from a summary of this one')}
      onClick={async (e) => { if (e.detail < 2 && !chat.handingOff) setFailed(!(await api.handOff(chat.id).catch(() => false))) }}>{chat.handingOff ? 'Handing off…' : failed && !why ? "Can't hand off now" : 'Hand off'}</button>
  )
}

export function ChatView({ chat, vt, backLabel, onBack, onEnd, onPause, onOpenUrl, onOpenFile, onOpenEdited, onCopyChanges, onSetUp, onCommitFirst, actions }: Props) {
  const exited = chat.status === 'exited'
  const [from, setFrom] = useState(vt) // the card (or handed-off chat) it opened out of; then its own name, so Back finds its row
  useEffect(() => { const t = setTimeout(() => setFrom(undefined), 600); return () => clearTimeout(t) }, [])
  const project = useMemo(() => ({ root: chat.root, repo: chat.repo, dir: chat.copy?.dir, copy: chat.copy?.id }), [chat.root, chat.repo, chat.copy?.dir, chat.copy?.id])
  return (
    <div className="chatview">
      <div className="toprow">
        <BackButton label={backLabel} onClick={onBack} />
        <span className="pactions">{actions}{!exited && <HandOff chat={chat} />}{canPause(chat) && <button className="btn ghost" title="Stop its process and keep it under Pick back up" onClick={(e) => { if (e.detail < 2) onPause() }}>Pause</button>}<button className="btn ghost" onClick={(e) => { if (e.detail < 2) onEnd() /* a double-click must not end the next chat too */ }}>{exited ? 'Dismiss' : 'End chat'}</button></span>
      </div>
      <div className={`card headcard ${laneOf(chat) === 'answer' ? 'needs' : ''}`} style={{ viewTransitionName: from ?? vtName('card', chat.id) }}>
        <h1 id="chat-h1" tabIndex={-1}>{chat.title}</h1>
        <span className="pills"><span className="pill">{chat.repo}</span><span className="pill">{chat.status === 'working' && chat.waitingOn ? waitingText(chat.waitingOn) : statusLabel(chat)}</span>{chat.stuck && <StuckPill stuck={chat.stuck} />}{chat.context !== undefined && <ContextMeter value={chat.context} />}</span>
        {chat.copy && <CopyBar chat={chat} onChanges={onCopyChanges} onSetUp={onSetUp} onCommitFirst={onCommitFirst} />}
      </div>
      {exited && <p className="banner" role="status">This chat exited (code {chat.exitCode ?? '?'}).</p>}
      <Commands chatId={chat.id} />
      <FilesEdited chatId={chat.id} onOpen={onOpenEdited} />
      <div className="chatbody">
        <Terminal chatId={chat.id} readOnly={exited} autoFocus inputId="chat-term" onOpenUrl={onOpenUrl} onOpenFile={onOpenFile} project={project} />
      </div>
    </div>
  )
}
