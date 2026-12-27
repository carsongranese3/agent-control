import { useState } from 'react'
import type { AppState, Chat, Project, Root } from '../shared/types'
import type { Tab } from './App'
import { Asks } from './Ask'
import { Resumable } from './Resumable'
import { clock, elapsed, isFinished, isNeeds, sameProject, statusLabel, useNow, vtName } from './util'

const NO_CLAUDE = "`claude` isn't on your PATH. Install Claude Code, then come back to this window."

interface Props {
  tab: Tab
  projects: Project[] | null
  loadError: boolean
  appState: AppState | null
  chats: Chat[]
  roots: Root[]
  selRoot: string
  lastProj: { root: string; name: string } | null
  pages: Record<string, string>  // chat id -> a page the chat opened, waiting for you to open the chat
  onOpen(id: string): void
  onEnd(id: string): void
  onDismiss(id: string): void
  onNewChat(root: string, repo: string, name?: string): Promise<boolean>
  onOpenProject(root: string, repo: string, vt?: string): void
}

function Card({ chat, now, page, onOpen, onEnd, onDismiss }: { chat: Chat; now: number; page?: string } & Pick<Props, 'onEnd' | 'onDismiss'> & { onOpen(): void }) {
  const needs = isNeeds(chat)
  const fin = isFinished(chat)
  const c = clock(chat, now)
  return (
    <article className={`card ${needs && !fin ? 'needs' : ''}`} style={{ viewTransitionName: vtName('card', chat.id) }}>
      <button className="open" onClick={onOpen}>
        <span className="row">
          <span className="status" style={{ color: fin ? 'var(--done)' : needs ? 'var(--needs)' : 'var(--working)' }}>{statusLabel(chat)}</span>
          {c && <span className="mono" style={{ color: chat.status === 'needs_you' ? 'var(--needs)' : 'var(--muted)' }}>{c}</span>}
        </span>
        <span className="title">{chat.title}</span>
        <span className="mono repo">{chat.repo}</span>
        {chat.running && <span className="mono small running" title={chat.running.text} aria-label={`Running ${chat.running.text}`}>⏵ {chat.running.text} · {elapsed(chat.running.since, now)}</span>}
        {chat.subagents && <span className="mono small subs" title={`${chat.subagents.running} running, latest ${chat.subagents.type}`} aria-label={`${chat.subagents.running} subagent${chat.subagents.running > 1 ? 's' : ''} running`}>⎇ {chat.subagents.type} · {elapsed(chat.subagents.since, now)}{chat.subagents.running > 1 && ` +${chat.subagents.running - 1}`}</span>}
        {page && <span className="mono small" style={{ color: 'var(--needs)' }} title={page}>Page waiting</span>}
      </button>
      {chat.status === 'needs_you' && chat.message && <code className="msg">{chat.message}</code>}
      <Asks chat={chat} />
      <div className="actions">
        {chat.status === 'needs_you' && <button className="btn ghost" onClick={onEnd.bind(null, chat.id)}>End</button>}
        {chat.status === 'exited' && <button className="btn ghost" onClick={onDismiss.bind(null, chat.id)}>Dismiss</button>}
        <button className={`btn ghost ${needs ? 'solid' : ''}`} aria-label={`Open ${chat.title}`} onClick={onOpen}>Open</button>
      </div>
    </article>
  )
}

function Lane({ label, color, empty, chats, now, ...h }: { label: string; color: string; empty: string; chats: Chat[]; now: number } & Pick<Props, 'onOpen' | 'onEnd' | 'onDismiss' | 'pages'>) {
  return (
    <section className="lane">
      <h2><span className="dot" style={{ background: color }} />{label}<span className="mono count">{chats.length}</span></h2>
      {chats.length === 0 ? <p className="muted note">{empty}</p> : (
        <div className="grid chats">
          {chats.map((c) => <Card key={c.id} chat={c} now={now} page={h.pages[c.id]} onOpen={() => h.onOpen(c.id)} onEnd={h.onEnd} onDismiss={h.onDismiss} />)}
        </div>
      )}
    </section>
  )
}

export function Board({ tab, projects, roots, selRoot, loadError, appState, chats, lastProj, pages, onOpen, onEnd, onDismiss, onNewChat, onOpenProject }: Props) {
  const now = useNow()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const list = projects ?? []
  const key = (p: { root: string; name: string }) => `${p.root}|${p.name}` // root ids never contain '|'
  const [pick, setPick] = useState<string | null>(null)
  const selected = [pick, lastProj && key(lastProj)].find((k) => k && list.some((p) => key(p) === k)) ?? (list[0] ? key(list[0]) : '')

  const byAge = (a: Chat, b: Chat) => a.statusSince - b.statusSince
  const needs = chats.filter((c) => isNeeds(c) && !isFinished(c)).sort(byAge)
  const finished = chats.filter(isFinished).sort(byAge)
  const working = chats.filter((c) => !isNeeds(c)).sort((a, b) => a.statusSince - b.statusSince)
  const noClaude = appState ? !appState.claudeFound : false
  const blocked = noClaude || list.length === 0
  const rootInfo = roots.find((r) => r.id === selRoot)
  const root = rootInfo?.display ?? '~/dev/GitHub'
  const inRoot = list.filter((p) => p.root === selRoot)
  const noRepos = projects !== null && inRoot.length === 0 && !loadError

  async function submit(e?: React.FormEvent) {
    e?.preventDefault()
    if (blocked || busy || !selected) return
    const i = selected.indexOf('|')
    setBusy(true)
    try { if (await onNewChat(selected.slice(0, i), selected.slice(i + 1), text.trim() || undefined)) setText('') } finally { setBusy(false) }
  }

  if (tab === 'projects') return (
    <>
      <header className="boardhead">
        <div>
          <h1 id="board-h1" tabIndex={-1}>Projects</h1>
          <p className="sub">{inRoot.length === 1 ? '1 project' : `${inRoot.length} projects`} in {root}</p>
        </div>
        {noClaude && <p className="banner warn" role="alert">{NO_CLAUDE.replaceAll('`', '')}</p>}
        {loadError && <p className="banner warn" role="alert">Couldn't read your projects. Focus this window to try again.</p>}
      </header>
      <section className="lane">
        {projects === null && !loadError ? <p className="muted note">Loading projects…</p>
          : rootInfo && rootInfo.state !== 'ok' ? <p className="muted note">{rootInfo.state === 'missing' ? 'Folder not found' : "Can't read this folder"}</p>
          : noRepos ? <p className="muted note">No repos found in {root}. Clone or create one, then come back to this window.</p>
          : (
            <div className="grid projs">
              {inRoot.map((p) => {
                const n = chats.filter((c) => sameProject(c, p.root, p.name)).length
                const vt = vtName('proj', `${p.root}-${p.name}`)
                return (
                  <button className="proj" key={p.name} aria-label={`Open ${p.name}`} style={{ viewTransitionName: vt }} onClick={() => onOpenProject(p.root, p.name, vt)}>
                    <span className="row"><span className="pname">{p.name}</span><span className="muted small">{n || ''}</span></span>
                    {p.docs.description && <span className="desc">{p.docs.description}</span>}
                  </button>
                )
              })}
            </div>
          )}
      </section>
    </>
  )

  return (
    <>
      <header className="boardhead">
        <div>
          <h1 id="board-h1" tabIndex={-1}>{needs.length === 0 ? 'Nothing needs you' : needs.length === 1 ? '1 chat needs you' : `${needs.length} chats need you`}</h1>
          <p className="sub">{chats.length === 0 ? 'No chats open' : chats.length === 1 ? '1 chat open' : `${chats.length} chats open`}</p>
        </div>
        {noClaude && <p className="banner warn" role="alert">{NO_CLAUDE.replaceAll('`', '')}</p>}
        {appState && !appState.status.on && appState.status.reason !== 'Starting' && (
          <p className="banner warn" role="status">Chat status is off{appState.status.reason ? `: ${appState.status.reason}` : ''}. Chats still work, but won't show Needs you or send notifications.</p>
        )}
        {loadError && <p className="banner warn" role="alert">Couldn't read your projects. Focus this window to try again.</p>}
        <form onSubmit={submit} className="quick">
          <label className="sr" htmlFor="quick-project">Project</label>
          <select id="quick-project" className="field" value={selected} disabled={blocked} title={noClaude ? NO_CLAUDE : undefined} onChange={(e) => setPick(e.target.value)}>
            {roots.map((r) => {
              const mine = list.filter((p) => p.root === r.id)
              return mine.length ? <optgroup key={r.id} label={r.display}>{mine.map((p) => <option key={key(p)} value={key(p)}>{p.name}</option>)}</optgroup> : null
            })}
          </select>
          <input
            className="field prompt" aria-label="Chat name" autoComplete="off" maxLength={80} placeholder="Name this chat (optional)"
            value={text} disabled={blocked} onChange={(e) => setText(e.target.value)}
          />
          <button className="btn ghost solid big" type="submit" disabled={blocked || busy} title={noClaude ? NO_CLAUDE : undefined}>
            {busy ? 'Starting…' : <>Start chat <span className="kbd">⏎</span></>}
          </button>
        </form>
      </header>

      <Resumable onOpen={onOpen} />
      <Lane label="Needs you" color="var(--needs)" empty="Nothing waiting on you." chats={needs} now={now} pages={pages} onOpen={onOpen} onEnd={onEnd} onDismiss={onDismiss} />
      <Lane label="Finished" color="var(--done)" empty="Nothing finished yet." chats={finished} now={now} pages={pages} onOpen={onOpen} onEnd={onEnd} onDismiss={onDismiss} />
      <Lane label="Working" color="var(--working)" empty="No chats working." chats={working} now={now} pages={pages} onOpen={onOpen} onEnd={onEnd} onDismiss={onDismiss} />

    </>
  )
}
