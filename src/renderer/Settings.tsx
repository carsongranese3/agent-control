import { useEffect, useId, useState } from 'react'
import type { NewChatSettings } from '../shared/types'

const api = window.agentControl

// Aliases follow the latest version; an exact ID stays on one.
const MODELS = [['', "Claude Code's default"], ['opus', 'Opus'], ['fable', 'Fable'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']] as const

// Every key the app takes for itself; the rest go to claude. Shown on the Settings page, which ⌘/ opens here.
const KEYS: [string, string, string][] = [
  ['⌘K', 'Search chats, projects, pages, skills, agents, plugins and settings', 'Anywhere'],
  ['⌘J', 'Open the next chat that needs an answer, in any project', 'Anywhere'],
  ['⌘/', 'Show this list', 'Anywhere but a Browser-tab page'],
  ['⌘Z', 'Bring back the chat you just ended', 'While the Undo bar shows'],
  ['Esc', 'Close a menu, then the file preview, then go back', 'Outside a terminal'],
  ['⌘Esc', 'Leave the terminal', 'In a chat or terminal'],
  ['⌘F', 'Find', 'In a chat or terminal'],
  ['⌘↑ ⌘↓', 'Jump between prompts', 'In a project terminal'],
  ['⌘Enter', 'Commit', 'In Source control'],
  ['⌘S', 'Save the file', 'While editing a file'],
  ['Esc', 'Leave full screen', 'In the Browser tab'],
]

// The Settings page (rail gear). Each control reads its value from main and shows what main saved.
export function Settings() {
  const [chrome, setChrome] = useState<boolean | null>(null)
  const [login, setLogin] = useState<boolean | null>(null)
  const [show, setShow] = useState<boolean | null>(null)
  const [newSub, setNewSub] = useState<boolean | null>(null)
  useEffect(() => { api.getChrome().then(setChrome); api.getOpenAtLogin().then(setLogin); api.getShowBrowser().then(setShow); api.getNewSubagent().then(setNewSub) }, [])
  return (
    <>
      <header className="boardhead">
        <h1 id="board-h1" tabIndex={-1}>Settings</h1>
      </header>
      <section className="settings">
        <NewChat />
        <Row label="Chats use Chrome" on={chrome} onChange={(v) => api.setChrome(v).then(setChrome)}
          hint="New chats use Claude in Chrome: your real Chrome, signed in as you. Off: chats use the in-app Browser tab. Chats already open keep their mode." />
        <Row label="Show browsers Claude opens" on={show} onChange={(v) => api.setShowBrowser(v).then(setShow)}
          hint="On: a page a chat opens brings its project's Browser tab on screen, and Playwright runs in a visible window. Off: both stay hidden. Agents read it as AGENT_CONTROL_SHOW_BROWSER (new chats)." />
        <Row label="New subagent box" on={newSub} onChange={(v) => api.setNewSubagent(v).then(setNewSub)}
          hint="On: the Sessions pane has an agent picker and task box to start a subagent in the open chat yourself. Off: the box is hidden and chats start subagents on their own. The subagent list stays." />
        <Row label="Open at login" on={login} onChange={(v) => api.setOpenAtLogin(v).then(setLogin)}
          hint="Start Agent Control in the menu bar when you log in to your Mac." />
      </section>
      <h2 id="keys-h2" tabIndex={-1} className="keys-h">Keyboard shortcuts</h2>
      <table className="settings keys">
        <thead><tr><th>Key</th><th>What it does</th><th>Where</th></tr></thead>
        <tbody>
          {KEYS.map(([key, what, where]) => (
            <tr key={key + where}><th scope="row">{key.split(' ').map((k) => <kbd key={k} className="kbd">{k}</kbd>)}</th><td>{what}</td><td className="muted small">{where}</td></tr>
          ))}
        </tbody>
      </table>
      <p className="muted small keys-note">Every other key in a chat goes to Claude.</p>
    </>
  )
}

function NewChat() {
  const id = useId()
  const [s, setS] = useState<NewChatSettings | null>(null)
  const [exact, setExact] = useState(false) // the ID box is open
  const [bad, setBad] = useState(false)
  useEffect(() => { api.getNewChat().then((v) => { setS(v); setExact(!MODELS.some(([m]) => m === v.model)) }) }, [])
  const saveModel = async (v: string) => {
    const model = await api.setModel(v)
    setS((o) => o && { ...o, model })
    setBad(model !== v)
    if (model === v) setExact(!MODELS.some(([m]) => m === v))
  }
  return (
    <>
      <div className="setrow">
        <div>
          <label htmlFor={`${id}-agent`} className="setname">Coding agent</label>
          <p id={`${id}-agent-hint`} className="muted small">What New chat starts. Codex and Gemini run as a plain terminal: no status, browser tools or Resume.</p>
        </div>
        <select id={`${id}-agent`} className="field" aria-describedby={`${id}-agent-hint`} value={s?.agent ?? ''} disabled={!s}
          onChange={(e) => api.setAgent(e.target.value).then((agent) => setS((o) => o && { ...o, agent }))}>
          {s?.agents.map((a) => <option key={a.id} value={a.id} disabled={!a.found}>{a.name}{a.found ? '' : ' (not installed)'}</option>)}
        </select>
      </div>
      <div className="setrow">
        <div>
          <label htmlFor={`${id}-model`} className="setname">Claude model</label>
          <p id={`${id}-model-hint`} className="muted small">New Claude chats start on it. Change one chat with /model.</p>
        </div>
        <div className="setmodel">
          <select id={`${id}-model`} className="field" aria-describedby={`${id}-model-hint`} value={exact ? 'exact' : s?.model ?? ''} disabled={!s}
            onChange={(e) => { if (e.target.value === 'exact') setExact(true); else saveModel(e.target.value) }}>
            {MODELS.map(([m, name]) => <option key={m} value={m}>{name}</option>)}
            <option value="exact">Exact model ID…</option>
          </select>
          {exact && <input className="field" aria-label="Exact model ID" placeholder="claude-opus-5-6" spellCheck={false} defaultValue={s?.model}
            aria-invalid={bad} aria-describedby={bad ? `${id}-bad` : undefined}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} onBlur={(e) => saveModel(e.target.value.trim())} />}
          {bad && <p id={`${id}-bad`} role="alert" className="err small">Not saved. Check the model ID.</p>}
        </div>
      </div>
    </>
  )
}

function Row({ label, hint, on, onChange }: { label: string; hint: string; on: boolean | null; onChange: (v: boolean) => void }) {
  const id = useId()
  return (
    <div className="setrow">
      <div>
        <label htmlFor={id} className="setname">{label}</label>
        <p id={`${id}-hint`} className="muted small">{hint}</p>
      </div>
      <input id={id} type="checkbox" role="switch" className="switch" aria-describedby={`${id}-hint`}
        checked={!!on} disabled={on === null} onChange={(e) => onChange(e.target.checked)} />
    </div>
  )
}
