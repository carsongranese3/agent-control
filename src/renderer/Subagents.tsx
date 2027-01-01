import { useEffect, useState } from 'react'
import type { Chat, ChatSubagent } from '../shared/types'
import { Chevron } from './GitPanel'
import { GhMarkdown } from './Preview'
import { inCopy, elapsed, useNow } from './util'

const api = window.agentControl
const MARK = { running: '⏵', done: '✓', stopped: '■' } as const
const BUILT_IN = ['general-purpose', 'Explore', 'Plan'] // Claude Code's own subagent types

/** The open chat's subagents, oldest first; refetched on chats:subagentsChanged. */
export function useSubagents(chatId: string | undefined): ChatSubagent[] {
  const [list, setList] = useState<ChatSubagent[]>([])
  useEffect(() => {
    setList([])
    if (!chatId) return
    let live = true
    const load = () => api.chatSubagents(chatId).then((l) => live && setList(l)).catch(() => {})
    load()
    const off = api.onChatSubagentsChanged((id) => { if (id === chatId) load() })
    return () => { live = false; off() }
  }, [chatId])
  return list
}

const rowLabel = (a: ChatSubagent) => `${a.type}${a.description ? `: ${a.description}` : ''}, ${a.state}`

/** Bottom half of the Sessions pane: the open chat's subagents, and New subagent (typed into that chat). */
export function SubagentPane({ chat, list, now, selected, blockedReason, onOpen, onStarted }: {
  chat: Chat | undefined; list: ChatSubagent[]; now: number; selected: string | null; blockedReason: string | null
  onOpen(id: string): void; onStarted(): void
}) {
  const [agents, setAgents] = useState<string[]>(BUILT_IN)
  const [agent, setAgent] = useState(BUILT_IN[0])
  const [task, setTask] = useState('')
  const [manual, setManual] = useState(false) // Settings: New subagent box
  const [showDone, setShowDone] = useState(false) // Finished starts closed for each chat
  useEffect(() => setShowDone(false), [chat?.id])
  useEffect(() => { api.getNewSubagent().then(setManual).catch(() => {}) }, [])
  useEffect(() => { // only agents this chat can run: the user's ~/.claude/agents and its repo's .claude/agents
    setAgents(BUILT_IN)
    if (!chat?.id) return
    let live = true
    api.chatAgents(chat.id).then((l) => live && setAgents([...new Set([...BUILT_IN, ...l])])).catch(() => {})
    return () => { live = false }
  }, [chat?.id])
  if (!agents.includes(agent)) setAgent(BUILT_IN[0])
  // A permission prompt would take the typed text and Enter as its answer.
  const off = !chat ? 'Open a chat first' : chat.status === 'exited' ? 'This chat exited'
    : chat.noTyping ? "Answer what it's asking first" : blockedReason

  const newest = [...list].reverse()
  const running = newest.filter((a) => a.state === 'running'), finished = newest.filter((a) => a.state !== 'running')
  const row = (a: ChatSubagent) => (
    <button key={a.id} className="srow" aria-label={rowLabel(a)} aria-current={selected === a.id ? 'true' : undefined} onClick={() => onOpen(a.id)}>
      <span className={`cmark ${a.state === 'running' ? 'run' : a.state === 'done' ? 'ok' : 'stop'}`} aria-hidden="true">{MARK[a.state]}</span>
      <span className="grow stitle">{a.type}</span>
      <span className="mono muted small">{elapsed(a.startedAt, a.endedAt ?? now)}</span>
      {a.description && <span className="sdesc muted small">{a.description}</span>}
      {a.state === 'running' && (a.running ?? a.doing) && <span className="sdesc mono muted small" title={(a.running ?? a.doing)!.text}>⏵ {(a.running ?? a.doing)!.text}</span>}
    </button>
  )

  function submit(e?: React.FormEvent) {
    e?.preventDefault()
    // Control characters (ESC, paste markers) never reach the TUI: only what reads as text is typed.
    const plain = (x: string) => x.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim()
    const t = plain(task), a = plain(agent)
    if (off || !chat || !t || !a || !agents.includes(agent)) return
    api.ptyWrite(chat.id, `Use the ${a} agent to: ${t}`)
    // Enter on its own write: in one chunk Claude Code may take it as part of a paste, not as submit.
    setTimeout(() => api.ptyWrite(chat.id, '\r'), 120)
    setTask('')
    onStarted()
  }

  return (
    <section className="shalf" aria-label="Subagents">
      <h2>{chat ? `Subagents in ${chat.title}` : 'Subagents'}</h2>
      {!chat ? <p className="muted small">Open a chat to see its subagents.</p>
        : list.length === 0 ? <p className="muted small">No subagents yet.</p> : (
          <>
            {running.length > 0 && <>
              <h3 className="gsec"><span className="glabel">Running<span className="gcount">{running.length}</span></span></h3>
              <div className="slist">{running.map(row)}</div>
            </>}
            {finished.length > 0 && <>
              <h3 className="gsec"><button aria-expanded={showDone} onClick={() => setShowDone(!showDone)}><Chevron open={showDone} />Finished<span className="gcount">{finished.length}</span></button></h3>
              {showDone && <div className="slist">{finished.map(row)}</div>}
            </>}
          </>
        )}
      {manual && <form onSubmit={submit} className="newchat">
        <label className="sr" htmlFor="ws-agent">Agent</label>
        <select id="ws-agent" className="field" value={agent} disabled={!!off} title={off ?? undefined} onChange={(e) => setAgent(e.target.value)}>
          {agents.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <label className="sr" htmlFor="ws-task">Subagent task</label>
        <textarea id="ws-task" className="field prompt" rows={2} placeholder="What should it do?" autoComplete="off" maxLength={2000}
          value={task} disabled={!!off} title={off ?? undefined} onChange={(e) => setTask(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
            else if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); e.currentTarget.blur() } // keep the text: Esc only leaves the field
          }} />
        <button className="btn ghost solid" type="submit" aria-label={chat ? `New subagent in ${chat.title}` : 'New subagent'}
          disabled={!!off || !task.trim()} title={off ?? undefined}>New subagent</button>
      </form>}
    </section>
  )
}

/** Centre view for one subagent: what it's running now, or its final report. Images never load (security review 2026-12-16). */
export function SubagentReport({ chat, a, onClose, onOpenUrl, onOpenFile }: { chat: Chat; a: ChatSubagent | undefined; onClose(): void; onOpenUrl(url: string): void; onOpenFile(path: string, line?: number): void }) {
  const now = useNow()
  // Agents link files as src/a.ts, src/a.ts:12 or by absolute path (GhMarkdown drops the leading /); main resolves and confines them like a terminal link.
  const openLink = async (f: string) => {
    const l = await api.resolveTerminalLink(chat.root, chat.repo, inCopy(chat.copy?.dir, f)) ?? await api.resolveTerminalLink(chat.root, chat.repo, `/${f}`)
    onOpenFile(l?.path ?? inCopy(chat.copy?.dir, f), l?.line)
  }
  return (
    <div className="preview" data-preview aria-label="Subagent report" role="region">
      <div className="toprow">
        <span className="pactions">
          <span className="ppath">{a ? <><strong>{a.type}</strong>{a.description && <span className="muted"> · {a.description}</span>}</> : 'Subagent'}</span>
        </span>
        <span className="pactions">
          {a && <span className="pill">{a.state === 'running' ? `${a.background ? 'background · ' : ''}${elapsed(a.startedAt, now)}` : `${a.state} · ${elapsed(a.startedAt, a.endedAt ?? now)}`}</span>}
          <button className="btn ghost" onClick={onClose}>Close <span className="kbd">esc</span></button>
        </span>
      </div>
      <div className="pbody" data-send="">
        {!a ? <p className="muted note">This subagent is no longer listed.</p>
          : a.state === 'running' ? <>
            <p className="mono">{a.running ?? a.doing ? `⏵ ${(a.running ?? a.doing)!.text} · ${elapsed((a.running ?? a.doing)!.since, now)}` : 'Working…'}</p>
            <p className="muted small">Its report shows here when it finishes.</p>
          </>
          : a.report ? <GhMarkdown root={chat.root} repo={chat.repo} path="" text={a.report} onOpenUrl={onOpenUrl} onOpenFile={openLink} images={false} />
          : <p className="muted note">{a.state === 'stopped' ? chat.status === 'exited' ? 'Stopped when the chat exited.' : 'Interrupted.' : 'No report.'}</p>}
      </div>
    </div>
  )
}
