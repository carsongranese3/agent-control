import type { Chat } from '../shared/types'

/** Context meter (specs/round-four.md 10): how full a chat's context was at its last Stop. Amber from 70, red from 85. */
export function ContextMeter({ value }: { value: number }) {
  return (
    <span className="ctx mono" data-level={value >= 85 ? 'full' : value >= 70 ? 'high' : undefined} role="meter" aria-label="Context"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={`${value}% full`} title={`Context ${value}% full. Hand off before it fills.`}>
      <span className="ctxbar" aria-hidden="true"><span style={{ width: `${value}%` }} /></span>{value}%
    </span>
  )
}

/** The Context page (rail, above Settings): every open chat with its model and how full its context is, fullest first. */
export function ContextPage({ chats, onOpen }: { chats: Chat[]; onOpen(chatId: string): void }) {
  const rows = [...chats].sort((a, b) => (b.context ?? -1) - (a.context ?? -1))
  return (
    <>
      <header className="boardhead">
        <h1 id="board-h1" tabIndex={-1}>Context</h1>
      </header>
      {rows.length === 0 ? <p className="muted">No open chats.</p> : (
        <table className="settings keys ctxtable" aria-label="Context of open chats">
          <thead><tr><th>Chat</th><th>Project</th><th>Model</th><th>Context</th></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <th scope="row"><button className="ctxopen" aria-label={`Open ${c.title}`} onClick={() => onOpen(c.id)}>{c.title}</button></th>
                <td>{c.repo}</td>
                <td className="mono small">{c.model ?? <span className="muted">Not known yet</span>}</td>
                <td>{c.context !== undefined ? <ContextMeter value={c.context} /> : <span className="muted small">Not known yet</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small keys-note">Read when a chat finishes a turn. Codex and Gemini chats report nothing.</p>
    </>
  )
}
