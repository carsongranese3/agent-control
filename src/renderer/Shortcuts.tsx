import { useLayoutEffect, useRef } from 'react'
import { guardKeys, wakeField } from './util'

// Every key the app takes for itself; the rest go to claude.
const KEYS: [string, string, string][] = [
  ['⌘K', 'Search chats, projects, pages, skills, agents, plugins and settings', 'Anywhere'],
  ['⌘J', 'Open the next chat that needs an answer, then the next finished one not read yet, in any project', 'Anywhere'],
  ['⌘P', 'Go to a file of this project', 'In a project or chat'],
  ['⌘/', 'Show this list', 'Anywhere but a Browser-tab page'],
  ['⌘Z', 'Bring back the chat you just ended', 'While the Undo bar shows'],
  ['Esc', 'Close a menu, then the file preview, then go back', 'Outside a terminal'],
  ['⌘Esc', 'Leave the terminal', 'In a chat or terminal'],
  ['⌘F', 'Find', 'In a chat or terminal'],
  ['⌘F', 'Find in the file (Enter and ⇧Enter move between matches)', 'In the file preview'],
  ['⌘↑ ⌘↓', 'Jump between prompts', 'In a project terminal'],
  ['⌘Enter', 'Commit', 'In Source control'],
  ['↑ ↓', 'Move between rows', 'In Source control'],
  ['⌘S', 'Save the file', 'While editing a file'],
  ['⌘↓', 'Open the file or folder', 'In the file tree'],
  ['Enter', 'Rename', 'In the file tree'],
  ['⌘⌫', 'Move to the Trash', 'In the file tree'],
  ['⌘X ⌘C ⌘V', 'Cut, copy and paste files', 'In the file tree'],
  ['⌘←', 'Close every folder', 'In the file tree'],
  ['Esc', 'Leave full screen', 'In the Browser tab'],
]

/** The ⌘/ popup: mounted while open. */
export function Shortcuts({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null)
  // Layout effect: close() must run while the dialog is still in the page, so it hands focus back.
  useLayoutEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => {
      d.close()
      if (document.activeElement?.id === 'chat-term') guardKeys('Enter', 'Escape') // a held key must not carry on into claude
      else wakeField()
    }
  }, [])
  return (
    // Esc closes the dialog natively; it must not also reach the window's own Esc handlers (Back, close preview).
    <dialog ref={ref} className="search keysdlg" aria-label="Keyboard shortcuts" {...{ closedby: 'any' }}
      onKeyDown={(e) => { if (e.key === 'Escape') e.nativeEvent.stopPropagation() }}
      onCancel={(e) => { e.preventDefault(); onClose() }} onClose={(e) => { if (!e.currentTarget.open) onClose() }}>
      <div className="sresults">
        <table className="tb">
          <thead><tr><th>Key</th><th>What it does</th><th>Where</th></tr></thead>
          <tbody>
            {KEYS.map(([key, what, where]) => (
              <tr key={key + where}><th scope="row">{key.split(' ').map((k) => <kbd key={k} className="kbd">{k}</kbd>)}</th><td>{what}</td><td className="muted small">{where}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small pad">Every other key in a chat goes to Claude.</p>
    </dialog>
  )
}
