import { useEffect, useState } from 'react'
import type { AppState, Chat, Project } from '../shared/types'
import { clock, isNeeds, statusLabel, vtName, when } from './util'

const MAX_PROMPT = 100_000
const NO_CLAUDE = "`claude` isn't on your PATH. Install Claude Code, then come back to this window."

interface Props {
  projects: Project[] | null
  loadError: boolean
  appState: AppState | null
  chats: Chat[]
  lastRepo: string | null
  onOpen(id: string): void
  onEnd(id: string): void
  onDismiss(id: string): void
  onNewChat(repo: string, prompt?: string, vt?: string): Promise<boolean>
}

function useNow() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

function Card({ chat, now, onOpen, onEnd, onDismiss }: { chat: Chat; now: number } & Pick<Props, 'onEnd' | 'onDismiss'> & { onOpen(): void }) {
  const needs = isNeeds(chat)
  const c = clock(chat, now)
  return (
    <article className={`card ${needs ? 'needs' : ''}`} style={{ viewTransitionName: vtName('card', chat.id) }}>
      <button className="open" onClick={onOpen}>
        <span className="row">
          <span className="status" style={{ color: needs ? 'var(--needs)' : 'var(--working)' }}>{statusLabel(chat)}</span>
          {c && <span className="mono" style={{ color: chat.status === 'needs_you' ? 'var(--needs)' : 'var(--muted)' }}>{c}</span>}
        </span>
        <span className="title">{chat.title}</span>
        <span className="mono repo">{chat.repo}</span>
      </button>
      {chat.status === 'needs_you' && chat.message && <code className="msg">{chat.message}</code>}
      <div className="actions">
        {chat.status === 'needs_you' && <button className="btn ghost" onClick={onEnd.bind(null, chat.id)}>End</button>}
        {chat.status === 'exited' && <button className="btn ghost" onClick={onDismiss.bind(null, chat.id)}>Dismiss</button>}
        <button className={`btn ghost ${needs ? 'solid' : ''}`} aria-label={`Open ${chat.title}`} onClick={onOpen}>Open</button>
      </div>
    </article>
  )
}

function Lane({ label, color, empty, chats, now, ...h }: { label: string; color: string; empty: string; chats: Chat[]; now: number } & Pick<Props, 'onOpen' | 'onEnd' | 'onDismiss'>) {
  return (
    <section className="lane">
      <h2><span className="dot" style={{ background: color }} />{label}<span className="mono count">{chats.length}</span></h2>
      {chats.length === 0 ? <p className="muted note">{empty}</p> : (
        <div className="grid chats">
          {chats.map((c) => <Card key={c.id} chat={c} now={now} onOpen={() => h.onOpen(c.id)} onEnd={h.onEnd} onDismiss={h.onDismiss} />)}
        </div>
      )}
    </section>
  )
}

export function Board({ projects, loadError, appState, chats, lastRepo, onOpen, onEnd, onDismiss, onNewChat }: Props) {
  const now = useNow()
  const [text, setText] = useState('')
  const list = projects ?? []
  const repo = list.some((p) => p.name === lastRepo) ? lastRepo! : list[0]?.name ?? ''
  const [pick, setPick] = useState<string | null>(null)
  const selected = pick && list.some((p) => p.name === pick) ? pick : repo

  const needs = chats.filter(isNeeds).sort((a, b) => a.statusSince - b.statusSince)
  const working = chats.filter((c) => !isNeeds(c)).sort((a, b) => a.statusSince - b.statusSince)
  const noClaude = appState ? !appState.claudeFound : false
  const blocked = noClaude || list.length === 0
  const tooLong = text.trim().length > MAX_PROMPT
  const noRepos = projects !== null && list.length === 0 && !loadError
  const root = appState?.reposRoot ?? '~/dev/GitHub'

  async function submit(e?: React.FormEvent) {
    e?.preventDefault()
    if (blocked || tooLong || !selected) return
    if (await onNewChat(selected, text.trim() || undefined)) setText('')
  }

  return (
    <>
      <header className="boardhead">
        <div>
          <h1 id="board-h1" tabIndex={-1}>{needs.length === 0 ? 'Nothing needs you' : needs.length === 1 ? '1 chat needs you' : `${needs.length} chats need you`}</h1>
          <p className="sub">{chats.length === 0 ? 'No chats open' : chats.length === 1 ? '1 chat open' : `${chats.length} chats open`}</p>
        </div>
        {noClaude && <p className="banner warn" role="alert">{NO_CLAUDE.replaceAll('`', '')}</p>}
        {appState && !appState.status.on && (
          <p className="banner warn" role="status">Chat status is off{appState.status.reason ? `: ${appState.status.reason}` : ''}. Chats still work, but won't show Needs you or send notifications.</p>
        )}
        {loadError && <p className="banner warn" role="alert">Couldn't read your projects. Focus this window to try again.</p>}
        <form onSubmit={submit} className="quick">
          <label className="sr" htmlFor="quick-project">Project</label>
          <select id="quick-project" className="field" value={selected} disabled={blocked} title={noClaude ? NO_CLAUDE : undefined} onChange={(e) => setPick(e.target.value)}>
            {list.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
          </select>
          <textarea
            className="field prompt" rows={1} aria-label="First prompt" autoComplete="off" placeholder="Start a chat: what should it do?…"
            value={text} disabled={blocked} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e) }}
          />
          <button className="btn ghost solid big" type="submit" disabled={blocked || tooLong} title={noClaude ? NO_CLAUDE : undefined}>
            Start chat <span className="kbd">⏎</span>
          </button>
          {tooLong && <p className="note err" role="alert">Prompt too long (max 100,000 characters)</p>}
        </form>
      </header>

      <Lane label="Needs you" color="var(--needs)" empty="Nothing waiting on you." chats={needs} now={now} onOpen={onOpen} onEnd={onEnd} onDismiss={onDismiss} />
      <Lane label="Working" color="var(--working)" empty="No chats working." chats={working} now={now} onOpen={onOpen} onEnd={onEnd} onDismiss={onDismiss} />

      <section className="lane">
        <h2>Projects</h2>
        {projects === null && !loadError ? <p className="muted note">Loading projects…</p>
          : noRepos ? <p className="muted note">No repos found in {root}. Clone or create one, then come back to this window.</p>
          : (
            <div className="grid projs">
              {list.map((p) => {
                const d = p.docs.decisions[0]
                const n = chats.filter((c) => c.repo === p.name).length
                return (
                  <div className="proj" key={p.name} style={{ viewTransitionName: vtName('proj', p.name) }}>
                    <span className="row"><span className="pname">{p.name}</span><span className="muted small">{n || ''}</span></span>
                    {d && <span className="decision">{d.text}</span>}
                    <span className="row">
                      <span className="mono faint">{when(d)}</span>
                      <button className="btn ghost" disabled={noClaude} title={noClaude ? NO_CLAUDE : undefined} onClick={() => onNewChat(p.name, undefined, vtName('proj', p.name))}>New chat</button>
                    </span>
                  </div>
                )
              })}
            </div>
          )}
      </section>
    </>
  )
}
