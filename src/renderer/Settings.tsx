import { useEffect, useId, useState } from 'react'

const api = window.agentControl

// The Settings page (rail gear). Each switch reads its value from main and shows what main saved.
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
        <Row label="Chats use Chrome" on={chrome} onChange={(v) => api.setChrome(v).then(setChrome)}
          hint="New chats use Claude in Chrome: your real Chrome, signed in as you. Off: chats use the in-app Browser tab. Chats already open keep their mode." />
        <Row label="Show browsers Claude opens" on={show} onChange={(v) => api.setShowBrowser(v).then(setShow)}
          hint="On: a page a chat opens brings its project's Browser tab on screen, and Playwright runs in a visible window. Off: both stay hidden. Agents read it as AGENT_CONTROL_SHOW_BROWSER (new chats)." />
        <Row label="New subagent box" on={newSub} onChange={(v) => api.setNewSubagent(v).then(setNewSub)}
          hint="On: the Sessions pane has an agent picker and task box to start a subagent in the open chat yourself. Off: the box is hidden and chats start subagents on their own. The subagent list stays." />
        <Row label="Open at login" on={login} onChange={(v) => api.setOpenAtLogin(v).then(setLogin)}
          hint="Start Agent Control in the menu bar when you log in to your Mac." />
      </section>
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
