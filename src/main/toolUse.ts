// What a tool call other than Bash touches (specs/round-five.md C3, C4): a subagent's `doing` line and the chat's Files edited list.
// Hook input is untrusted: every shown text goes through visible(), every listed path through confine(). In memory only.
import { isAbsolute, relative, resolve } from 'node:path'
import type { ChatFile, ChatSubagent } from '../shared/types'
import { visible } from './asks'
import { confine, isHidden } from './repos'
import type { Hook } from './status'

const DOING_MAX = 120, MAX_FILES = 200

/** `path` relative to `dir` when it is inside it, by its text alone (no disk access); null = outside, or the folder itself. */
function relIn(dir: string, path: string): string | null {
  const r = relative(dir, resolve(dir, path))
  return r && r !== '..' && !r.startsWith('../') && !isAbsolute(r) ? r : null
}

/** `Read src/x.ts`, `Grep "foo"`, `WebFetch example.com`, else the tool's name. A hidden name (api.md §5) is never shown: the tool's name alone. */
export function doingText(h: Hook, dir: string): string {
  const path = h.path === undefined ? undefined : relIn(dir, h.path) ?? h.path
  const what = path === undefined ? h.arg : path.split('/').some(isHidden) ? undefined : path
  return visible(`${h.toolName}${what ? ` ${what}` : ''}`.replace(/\s+/g, ' ')).slice(0, DOING_MAX)
}

/** ChatSubagent.doing: a running subagent's latest tool call (its PreToolUse); a Bash call clears it, since its command shows instead. True if the list changed. */
export function applyDoing(list: ChatSubagent[], h: Hook, dir: string, now: number): boolean {
  if (h.event !== 'PreToolUse' || !h.agentId || !h.toolName) return false
  const a = list.find((x) => x.id === h.agentId && x.state === 'running')
  if (!a) return false
  if (h.toolName === 'Bash') { const had = !!a.doing; delete a.doing; return had }
  a.doing = { text: doingText(h, dir), since: now }
  return true
}

/** The Files edited list, newest first: one successful edit (Hook.edited) of a file inside `dir`, the chat's folder as a real path.
 *  Left out: a path outside it or leading out through a link, a hidden name, a file that is gone. True if the list changed. */
export function applyFile(files: ChatFile[], h: Hook, dir: string, now: number): boolean {
  const rel = h.edited && h.path ? relIn(dir, h.path) : null
  const c = rel === null ? undefined : confine(dir, rel, false)
  if (!c?.ok) return false
  const path = relative(dir, c.real)
  // shortcut: a file whose name holds control, bidi or invisible characters is left out (the path is both shown and opened, so it can't be rewritten), list it with an escaped label if such files matter
  if (!path || visible(path) !== path) return false
  const i = files.findIndex((f) => f.path === path)
  const count = (i >= 0 ? files.splice(i, 1)[0].count : 0) + 1
  files.unshift({ path, at: now, count, ...(h.agentId && { agent: visible(h.agentType ?? 'subagent') }) })
  if (files.length > MAX_FILES) files.length = MAX_FILES
  return true
}
