import { useEffect, useId, useState } from 'react'

const api = window.agentControl

// The Settings page (rail gear). Each switch reads its value from main and shows what main saved.
export function Settings() {
  const [chrome, setChrome] = useState<boolean | null>(null)
  const [login, setLogin] = useState<boolean | null>(null)
  useEffect(() => { api.getChrome().then(setChrome); api.getOpenAtLogin().then(setLogin) }, [])
  return (
    <>
      <header className="boardhead">
        <h1 id="board-h1" tabIndex={-1}>Settings</h1>
      </header>
      <section className="settings">
        <Row label="Chats use Chrome" on={chrome} onChange={(v) => api.setChrome(v).then(setChrome)}
          hint="New chats use Claude in Chrome: your real Chrome, signed in as you. Off: chats use the in-app Browser tab. Chats already open keep their mode." />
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
