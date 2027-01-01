import { useEffect, useId, useState } from 'react'
import type { NewChatSettings, Settings as Saved } from '../shared/types'
import { useSettings } from './util'

const api = window.agentControl

// Aliases follow the latest version; an exact ID stays on one.
const MODELS = [['', "Claude Code's default"], ['opus', 'Opus'], ['fable', 'Fable'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']] as const

// Group id, title, then each row's label and one-line hint. The search box matches against these; Search.tsx lists the labels.
const GROUPS = [
  ['new-chats', 'New chats', {
    'Coding agent': 'What New chat starts.',
    'Claude model': 'Change one chat with /model.',
    'Start in its own copy': 'New chats begin with Own copy ticked.',
    'Chats use Chrome': 'Your real Chrome instead of the Browser tab.',
    'New subagent box': 'An agent picker and task box in the Sessions pane.'
  }],
  ['alerts', 'Alerts', {
    'Tell me when a chat needs an answer': 'A macOS notification for a question or a permission request.',
    'Tell me when a chat finishes': 'A macOS notification.',
    'Tell me when a chat crashes': 'A macOS notification.',
    'Tell me when a chat may be stuck': 'A macOS notification. The chat is still marked stuck.',
    'Tell me when a chat is heavy on memory': 'A macOS notification. The chat is still marked Heavy.',
    'Tell me when a plan limit is nearly used': 'A macOS notification at 80% and at 95% of the 5-hour or the weekly limit.',
    'Notification sound': 'Play the macOS sound with each one.',
    'Mark a chat stuck after': 'A Working chat that has gone quiet.',
    'Keep the Mac awake': 'While any chat is Working.'
  }],
  ['look', 'Look', {
    'Terminal text size': 'Chats and project terminals.',
    'Open the app on': 'The page shown at launch.',
    'Show browsers Claude opens': 'Bring a page a chat opens on screen.',
    'Open at login': 'Start in the menu bar when you log in.'
  }],
  ['folders', 'Folders', { HQ: '', Claude: '', Skills: '', Agents: '', Plugins: '' }]
] as const

type Label = { [G in (typeof GROUPS)[number] as G[0]]: keyof G[2] }[(typeof GROUPS)[number][0]]

export interface Folder { id: string; name: string; display: string; there: boolean; isDefault: boolean }

// The Settings page (rail gear). Each control reads its value from main and shows what main saved.
export function Settings({ folders, onFolder, onShortcuts }: { folders: Folder[]; onFolder(id: string, reset?: boolean): void; onShortcuts(): void }) {
  const [chrome, setChrome] = useState<boolean | null>(null)
  const [login, setLogin] = useState<boolean | null>(null)
  const [show, setShow] = useState<boolean | null>(null)
  const [newSub, setNewSub] = useState<boolean | null>(null)
  useEffect(() => { api.getChrome().then(setChrome); api.getOpenAtLogin().then(setLogin); api.getShowBrowser().then(setShow); api.getNewSubagent().then(setNewSub) }, [])
  const [saved, setSaved] = useSettings()
  const save = <K extends keyof Saved>(k: K, v: Saved[K]) => { void api.setSetting(k, v).then(setSaved) }
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()

  const toggle = (on: boolean | null | undefined, onChange: (v: boolean) => void) => (id: string, hint: string) =>
    <input id={id} type="checkbox" role="switch" className="switch" aria-describedby={hint} checked={!!on} disabled={on == null} onChange={(e) => onChange(e.target.checked)} />
  const select = <K extends 'stuckMinutes' | 'termFontSize' | 'startTab'>(key: K, options: [Saved[K], string][]) => (id: string, hint: string) => (
    <select id={id} className="field" aria-describedby={hint} value={saved?.[key] ?? ''} disabled={!saved}
      onChange={(e) => save(key, options.find(([v]) => String(v) === e.target.value)![0])}>
      {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
    </select>
  )
  const folder = (name: string) => () => {
    const f = folders.find((x) => x.name === name)
    return f && (
      <div className="folder">
        <span className="mono small muted" title={f.display}>{f.there ? f.display : 'Not found'}</span>
        <button className="btn ghost" aria-label={`Choose folder for ${name}`} onClick={() => onFolder(f.id)}>Choose…</button>
        {!f.isDefault && <button className="btn ghost" aria-label={`Use default for ${name}`} onClick={() => onFolder(f.id, true)}>Use default</button>}
      </div>
    )
  }

  const controls: Record<Exclude<Label, 'Coding agent' | 'Claude model'>, (id: string, hint: string) => React.ReactNode> = {
    'Start in its own copy': toggle(saved?.ownCopy, (v) => save('ownCopy', v)),
    'Chats use Chrome': toggle(chrome, (v) => api.setChrome(v).then(setChrome)),
    'New subagent box': toggle(newSub, (v) => api.setNewSubagent(v).then(setNewSub)),
    'Tell me when a chat needs an answer': toggle(saved?.answerNotice, (v) => save('answerNotice', v)),
    'Tell me when a chat finishes': toggle(saved?.finishNotice, (v) => save('finishNotice', v)),
    'Tell me when a chat crashes': toggle(saved?.crashNotice, (v) => save('crashNotice', v)),
    'Tell me when a chat may be stuck': toggle(saved?.stuckNotice, (v) => save('stuckNotice', v)),
    'Tell me when a chat is heavy on memory': toggle(saved?.heavyNotice, (v) => save('heavyNotice', v)),
    'Tell me when a plan limit is nearly used': toggle(saved?.limitNotice, (v) => save('limitNotice', v)),
    'Notification sound': toggle(saved?.sound, (v) => save('sound', v)),
    'Mark a chat stuck after': select('stuckMinutes', [[10, '10 minutes'], [20, '20 minutes'], [30, '30 minutes'], [0, 'Never']]),
    'Keep the Mac awake': toggle(saved?.keepAwake, (v) => save('keepAwake', v)),
    'Terminal text size': select('termFontSize', [[12, '12'], [13, '13'], [14, '14'], [15, '15'], [16, '16']]),
    'Open the app on': select('startTab', [['chats', 'Chats'], ['projects', 'Projects']]),
    'Show browsers Claude opens': toggle(show, (v) => api.setShowBrowser(v).then(setShow)),
    'Open at login': toggle(login, (v) => api.setOpenAtLogin(v).then(setLogin)),
    HQ: folder('HQ'), Claude: folder('Claude'), Skills: folder('Skills'), Agents: folder('Agents'), Plugins: folder('Plugins')
  }
  const agents = useNewChat()

  const groups = GROUPS.map(([id, title, rows]) => {
    const all = Object.entries(rows) as [Label, string][]
    const hits = new Set(all.filter(([label, hint]) => !q || `${title}\n${label}\n${hint}`.toLowerCase().includes(q)).map(([label]) => label))
    return { id, title, all, hits }
  })
  const jump = (e: React.MouseEvent, id: string) => {
    e.preventDefault()
    document.getElementById(id)?.scrollIntoView()
    document.getElementById(`${id}-h`)?.focus({ preventScroll: true })
  }
  return (
    <>
      <header className="boardhead">
        <h1 id="board-h1" tabIndex={-1}>Settings</h1>
      </header>
      <div className="two">
        <div>
          <input className="field find" type="search" aria-label="Find a setting" placeholder="Find a setting" spellCheck={false} autoComplete="off"
            value={query} onChange={(e) => setQuery(e.target.value)} />
          <nav className="jump" aria-label="Jump to">
            {groups.map((g) => <a key={g.id} href={`#${g.id}`} hidden={!g.hits.size} onClick={(e) => jump(e, g.id)}>{g.title}</a>)}
          </nav>
          <button className="keysbtn" onClick={onShortcuts}>Keyboard shortcuts <kbd className="kbd">⌘/</kbd></button>
        </div>
        <div className="settings">
          {/* hidden, not removed: an open Exact model ID box keeps its text while searching */}
          {groups.map((g) => (
            <section key={g.id} id={g.id} className="lane" hidden={!g.hits.size}>
              <h2 id={`${g.id}-h`} tabIndex={-1}>{g.title}</h2>
              <div className="box">
                {g.all.map(([label, hint]) => (
                  <Row key={label} label={label} hint={hint} hidden={!g.hits.has(label)}>
                    {label === 'Coding agent' ? agents.agent : label === 'Claude model' ? agents.model : controls[label]}
                  </Row>
                ))}
              </div>
            </section>
          ))}
          {groups.every((g) => !g.hits.size) && <p className="muted note" role="status">No setting matches.</p>}
        </div>
      </div>
    </>
  )
}

function Row({ label, hint, hidden, children }: { label: string; hint: string; hidden: boolean; children(id: string, hintId: string): React.ReactNode }) {
  const id = useId()
  return (
    <div className="setrow" hidden={hidden}>
      <div>
        {/* a folder row's buttons name themselves */}
        {hint ? <label htmlFor={id} className="setname">{label}</label> : <span className="setname">{label}</span>}
        {hint && <p id={`${id}-hint`} className="muted small">{hint}</p>}
      </div>
      {children(id, `${id}-hint`)}
    </div>
  )
}

/** The two controls for what New chat starts. */
function useNewChat() {
  const badId = useId()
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
  return {
    agent: (id: string, hint: string) => (
      <select id={id} className="field" aria-describedby={hint} value={s?.agent ?? ''} disabled={!s}
        onChange={(e) => api.setAgent(e.target.value).then((agent) => setS((o) => o && { ...o, agent }))}>
        {s?.agents.map((a) => <option key={a.id} value={a.id} disabled={!a.found}>{a.name}{a.found ? '' : ' (not installed)'}</option>)}
      </select>
    ),
    model: (id: string, hint: string) => (
      <div className="setmodel">
        <select id={id} className="field" aria-describedby={hint} value={exact ? 'exact' : s?.model ?? ''} disabled={!s}
          onChange={(e) => { if (e.target.value === 'exact') setExact(true); else saveModel(e.target.value) }}>
          {MODELS.map(([m, name]) => <option key={m} value={m}>{name}</option>)}
          <option value="exact">Exact model ID…</option>
        </select>
        {exact && <input className="field" aria-label="Exact model ID" placeholder="claude-opus-5-6" spellCheck={false} defaultValue={s?.model}
          aria-invalid={bad} aria-describedby={bad ? badId : undefined}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} onBlur={(e) => saveModel(e.target.value.trim())} />}
        {bad && <p id={badId} role="alert" className="err small">Not saved. Check the model ID.</p>}
      </div>
    )
  }
}
