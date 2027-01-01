import { useEffect, useState } from 'react'
import type { AppState, Chat, Project, Root } from '../shared/types'
import type { Tab } from './App'
import { Asks } from './Ask'
import { OwnCopy } from './Copies'
import { countText, useGitCounts } from './gitCounts'
import { Resumable } from './Resumable'
import { Suggested } from './Suggested'
import { canPause, endable, idleChats, laneOf, memText, statusLabel, stuckText, waitingText, type Lane } from '../shared/status'
import { ContextMeter } from './Context'
import { ago, clock, elapsed, isNeeds, LANE_COLOR, sameProject, useNow, useSettings, vtName } from './util'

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
  onNewChat(root: string, repo: string, name?: string, prompt?: string, ownCopy?: boolean): Promise<boolean>
  onOpenProject(root: string, repo: string, vt?: string): void
}

type RowProps = Pick<Props, 'onEnd' | 'onDismiss'> & { chat: Chat; now: number; page?: string; step?: string; onOpen(): void }

function Row({ chat, now, page, step, onOpen, onEnd, onDismiss }: RowProps) {
  const lane = laneOf(chat)
  const exited = chat.status === 'exited'
  const c = clock(chat, now)
  const asking = !!chat.asks?.length // the request's own Allow / Deny take the buttons' place
  const w = chat.status === 'working' ? chat.waitingOn : undefined
  return (
    <article className={`card crow ${lane === 'answer' ? 'needs' : ''}`} style={{ viewTransitionName: vtName('card', chat.id) }}>
      <button className="open who" aria-label={asking ? `Open ${chat.title}` : undefined} onClick={onOpen}>
        <span className="title">{chat.title}{chat.unseen && <span className="unseen" role="img" aria-label="not read yet" title="Not read yet" />}</span>
        <span className="mono repo">{chat.repo}</span>
        {page && <span className="mono small" style={{ color: 'var(--needs)' }} title={page}>Page waiting</span>}
        {step && <span className="muted small runstep" title={step}>{step}</span>}
      </button>
      {asking ? <Asks chat={chat} /> : (
        <>
          <div className="what">
            {(lane === 'answer' || chat.status === 'unknown') && <span className="status" style={{ color: exited ? 'var(--git-del)' : lane === 'answer' ? 'var(--needs)' : 'var(--muted)' }}>{statusLabel(chat)}</span>}
            {chat.status === 'working' && chat.compacting && <span className="status" style={{ color: 'var(--muted)' }}>{statusLabel(chat)}</span>}
            {exited && <span className="muted">Exit code {chat.exitCode ?? '?'}</span>}
            {lane === 'answer' && chat.message && <span className="said">{chat.message}</span>}
            {chat.needsReason === 'asked' && chat.lastMessage && <span className="said">{chat.lastMessage}</span>}
            {lane === 'finished' && chat.lastMessage && <span className="said muted">{chat.lastMessage}</span>}
            {chat.stuck && <span className="status stuck">{stuckText(chat.stuck, now)}</span>}
            {(chat.context !== undefined || chat.mem !== undefined) && (
              <span className="rowmeta">
                {chat.context !== undefined && <ContextMeter value={chat.context} />}
                {chat.mem !== undefined && <span className={`mono small mem ${chat.heavy ? 'heavy' : ''}`} title="Memory held by this chat and everything it started" aria-label={`${chat.heavy ? 'Heavy: using' : 'Using'} ${memText(chat.mem)} of memory`}>{lane === 'finished' && now - chat.statusSince >= 3_600_000 && `idle ${Math.floor((now - chat.statusSince) / 3_600_000)} h · `}{chat.heavy && 'Heavy · '}{memText(chat.mem)}</span>}
              </span>
            )}
            {w && <span className="mono small running" title={waitingText(w)}>{waitingText(w)} · {elapsed(w.since, now)}</span>}
            {chat.running && <span className="mono small running" title={chat.running.text} aria-label={`Running ${chat.running.text}`}>⏵ {chat.running.text} · {elapsed(chat.running.since, now)}</span>}
            {chat.subagents && <span className="mono small subs" title={`${chat.subagents.running} running, latest ${chat.subagents.type}`} aria-label={`${chat.subagents.running} subagent${chat.subagents.running > 1 ? 's' : ''} running`}>⎇ {chat.subagents.type} · {elapsed(chat.subagents.since, now)}{chat.subagents.running > 1 && ` +${chat.subagents.running - 1}`}</span>}
          </div>
          <div className="actions">
            {canPause(chat) && <button className="btn ghost" aria-label={`Pause ${chat.title}`} title="Stop its process and keep it under Pick back up" onClick={(e) => { if (e.detail < 2) void window.agentControl.pauseChat(chat.id) }}>Pause</button>}
            {chat.status === 'needs_you' && <button className="btn ghost" onClick={onEnd.bind(null, chat.id)}>End</button>}
            {exited && <button className="btn ghost" onClick={onDismiss.bind(null, chat.id)}>Dismiss</button>}
            <button className={`btn ghost ${lane === 'answer' ? 'solid' : ''}`} aria-label={`Open ${chat.title}`} onClick={onOpen}>Open</button>
          </div>
        </>
      )}
      <span className="time">{c ? <span className="mono" style={{ color: 'var(--working)' }}>{c}</span> : isNeeds(chat) && <span className="muted">{ago(chat.statusSince, now)}</span>}</span>
    </article>
  )
}

const LANES: [Lane, string][] = [['answer', 'Needs an answer'], ['finished', 'Finished'], ['working', 'Working'], ['new', 'Not started']]

export function Board({ tab, projects, roots, selRoot, loadError, appState, chats, lastProj, pages, onOpen, onEnd, onDismiss, onNewChat, onOpenProject }: Props) {
  const now = useNow()
  const gitCount = useGitCounts(tab === 'projects')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [picked, setCopy] = useState<boolean | null>(null) // null = not touched: Settings: Start in its own copy
  const [copyable, setCopyable] = useState('') // the selected project, once git says it can have a copy
  const [saved] = useSettings()
  const list = projects ?? []
  const key = (p: { root: string; name: string }) => `${p.root}|${p.name}` // root ids never contain '|'
  const [pick, setPick] = useState<string | null>(null)
  const selected = [pick, lastProj && key(lastProj)].find((k) => k && list.some((p) => key(p) === k)) ?? (list[0] ? key(list[0]) : '')

  const lanes = LANES.map(([lane, label]) => ({ lane, label, list: chats.filter((c) => laneOf(c) === lane).sort((x, y) => x.statusSince - y.statusSince) }))
  const needs = lanes[0].list.length
  // a project's run stage belongs on a chat row only when that chat is the project's one open chat
  const stepOf = (c: Chat) => chats.filter((x) => sameProject(x, c.root, c.repo)).length === 1 ? list.find((p) => p.root === c.root && p.name === c.repo)?.docs.run?.step : undefined
  const noClaude = appState ? !appState.claudeFound : false
  // the memory line (round five B2, B3): the chats with a sample; no chat is on screen while the board is
  const held = chats.filter((c) => c.mem !== undefined), heldText = memText(held.reduce((n, c) => n + c.mem!, 0))
  const low = !!appState?.lowMemory, idle = low ? idleChats(chats, now, null).length : 0
  const toEnd = endable(chats) // End all (round five F1)
  const blocked = noClaude || list.length === 0
  const rootInfo = roots.find((r) => r.id === selRoot)
  const root = rootInfo?.display ?? '~/dev/GitHub'
  const inRoot = list.filter((p) => p.root === selRoot)
  const noRepos = projects !== null && inRoot.length === 0 && !loadError

  const ownCopy = !!saved?.ownCopy
  useEffect(() => { // only to preselect: a repo without a commit would refuse the start
    const [r, n] = selected.split('|')
    if (!ownCopy || !roots.some((x) => x.id === r)) return
    void window.agentControl.gitStatus(r, n).then((g) => { if (g.state === 'ok' && g.commits.length) setCopyable(selected) })
  }, [ownCopy, selected]) // eslint-disable-line react-hooks/exhaustive-deps
  const copy = picked ?? (ownCopy && copyable === selected)

  async function submit(e?: React.FormEvent) {
    e?.preventDefault()
    if (blocked || busy || !selected) return
    const i = selected.indexOf('|')
    setBusy(true)
    try {
      let own = copy
      if (picked === null && ownCopy && !own) { // pressed before the preselect check above answered
        const g = await window.agentControl.gitStatus(selected.slice(0, i), selected.slice(i + 1))
        own = g.state === 'ok' && g.commits.length > 0
      }
      if (await onNewChat(selected.slice(0, i), selected.slice(i + 1), text.trim() || undefined, undefined, own)) { setText(''); setCopy(null) }
    } finally { setBusy(false) }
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
                const git = countText(gitCount(p.root, p.name))
                return (
                  <button className="proj" key={p.name} aria-label={`Open ${p.name}`} aria-description={git || undefined} style={{ viewTransitionName: vt }} onClick={() => onOpenProject(p.root, p.name, vt)}>
                    <span className="row"><span className="pname">{p.name}</span><span className="muted small">{n || ''}</span></span>
                    {p.docs.description && <span className="desc">{p.docs.description}</span>}
                    {p.docs.run && <span className="small"><span className="muted">Run: </span>{p.docs.run.step}</span>}
                    {p.docs.run?.waiting && <span className="small" style={{ color: 'var(--needs)' }}>Waiting on you: {p.docs.run.waiting}</span>}
                    {git && <span className="muted small gitcount">{git}</span>}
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
        <div className="chathead">
          <h1 id="board-h1" tabIndex={-1}>{needs === 0 ? 'Nothing needs an answer' : needs === 1 ? '1 chat needs an answer' : `${needs} chats need an answer`}</h1>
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
            <OwnCopy on={copy} onChange={setCopy} disabled={blocked} />
            <button className="btn ghost solid" type="submit" disabled={blocked || busy} title={noClaude ? NO_CLAUDE : undefined}>
              {busy ? 'Starting…' : 'Start chat'}
            </button>
          </form>
        </div>
        {noClaude && <p className="banner warn" role="alert">{NO_CLAUDE.replaceAll('`', '')}</p>}
        {appState && !appState.status.on && appState.status.reason !== 'Starting' && (
          <p className="banner warn" role="status">Chat status is off{appState.status.reason ? `: ${appState.status.reason}` : ''}. Chats still work, but won't show who needs an answer or send notifications.</p>
        )}
        {loadError && <p className="banner warn" role="alert">Couldn't read your projects. Focus this window to try again.</p>}
      </header>

      {chats.length === 0 && <p className="muted note">No chats open.</p>}
      {held.length > 0 && (
        <div className={`memline ${low ? 'low' : ''}`}>
          <span className="mono small" role="status">{low ? `macOS is short of memory · ${held.length} ${held.length === 1 ? 'chat holds' : 'chats hold'} ${heldText}` : `${held.length} ${held.length === 1 ? 'chat' : 'chats'} · ${heldText}`}</span>
          {idle > 0 && <button className="btn ghost" title="Stop the process of each chat that has been Finished or waiting on a question for 10 minutes, and keep them under Pick back up" onClick={(e) => { if (e.detail < 2) void window.agentControl.pauseIdle() }}>Pause {idle} idle {idle === 1 ? 'chat' : 'chats'}</button>}
        </div>
      )}
      {lanes.filter((l) => l.list.length > 0).map(({ lane, label, list }) => (
        <section className="lane" key={lane}>
          <h2><span className="dot" style={{ background: LANE_COLOR[lane] }} />{label}<span className="mono count">{list.length}</span>
            {/* pressed on the board, so the board stays; each chat joins the Undo bar */}
            {lane === 'finished' && toEnd.length > 1 && <button className="btn ghost endall" title={`End the ${toEnd.length} Finished chats. Undo brings them back.`} onClick={(e) => { if (e.detail < 2) toEnd.forEach((c) => onEnd(c.id)) }}>End all</button>}
          </h2>
          <div className={`rows ${lane === 'answer' ? 'needs' : ''}`}>
            {list.map((c) => <Row key={c.id} chat={c} now={now} page={pages[c.id]} step={stepOf(c)} onOpen={() => onOpen(c.id)} onEnd={onEnd} onDismiss={onDismiss} />)}
          </div>
        </section>
      ))}
      <Suggested onOpen={onOpen} />
      <Resumable onOpen={onOpen} />
    </>
  )
}
