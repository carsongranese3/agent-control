// Dev server status (specs/round-four.md 8, api.md §11): what main reads from a project shell's output. Pure; index.ts owns the shells.
import type { RunState } from '../shared/types'
import { isLocalUrl } from '../shared/run'

/** What Run this repo may type into a shell: one line, no control characters, 1 to 500 chars. */
export const validCommand = (c: unknown): c is string => typeof c === 'string' && c.length >= 1 && c.length <= 500 && !/[\u0000-\u001f\u007f-\u009f]/.test(c)

const ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]/g
// Starts a word; the authority ends at the port (a path, or nothing), so `…:3000@other.host` and `…:3000.other.host` never pass.
const URL_RE = /(?<![^\s("'<\[])http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}(?:[/?#][\x21-\x7e]*)?/g
/** The first localhost address in printed text (ANSI codes stripped), or null. Never an address on another host. */
export function findLocalUrl(text: string): string | null {
  const t = text.replace(ANSI, '')
  for (const m of t.matchAll(URL_RE)) {
    const bare = !/^http:\/\/[^/?#]*[/?#]/.test(m[0])
    if (bare && !/^(?:$|[\s)"'>\],;]|\.(?:\s|$))/.test(t.slice(m.index + m[0].length))) continue
    const url = m[0].replace(/["'<>`\\].*$/, '').replace(/[.,;:)\]]+$/, '') // closing quotes and sentence punctuation aren't the address
    if (isLocalUrl(url)) return url
  }
  return null
}

// Shell integration's OSC 633 marks (resources/shell): C = a command's output starts, D = it ended.
const MARK = /\x1b\]633;([A-Z])[^\x07\x1b]*(?:\x07|\x1b\\)/g
const HELD = /\x1b(?:\](?:6(?:3(?:3(?:;[^\x07\x1b]*\x1b?)?)?)?)?)?$/ // an unfinished mark at the end of a chunk
const MAX_HELD = 8192, MAX_LINE = 4096

/** One shell's run state from its pty output, fed chunk by chunk. A shell without integration prints no marks: never running. */
export function createRunTracker(onChange: () => void) {
  let buf = '', line = '', running = false, url: string | null = null
  function text(s: string) {
    if (!running || url || !s) return
    line += s
    const cut = Math.max(line.lastIndexOf('\n'), line.lastIndexOf('\r')) // whole lines only: a chunk can end mid-address
    if (cut < 0) { line = line.slice(-MAX_LINE); return }
    url = findLocalUrl(line.slice(0, cut + 1))
    line = line.slice(cut + 1)
    if (url) onChange()
  }
  function mark(kind: string) {
    if (kind !== 'C' && kind !== 'D') return
    const was = running
    running = kind === 'C'
    const had = url
    url = null; line = ''
    if (was !== running || had) onChange()
  }
  return {
    feed(data: string) {
      buf += data
      let from = 0
      for (const m of buf.matchAll(MARK)) { text(buf.slice(from, m.index)); mark(m[1]); from = m.index + m[0].length }
      const held = buf.slice(from).match(HELD)?.[0].length ?? 0
      const keep = held <= MAX_HELD ? held : 0
      text(buf.slice(from, buf.length - keep))
      buf = keep ? buf.slice(-keep) : ''
    },
    state: (): RunState => ({ running, url })
  }
}
export type RunTracker = ReturnType<typeof createRunTracker>
