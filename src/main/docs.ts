import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import type { Decision, ProjectDocs } from '../shared/types'

export const stripMd = (s: string) =>
  s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim()

export function parseNext(claudeMd: string): string | null {
  const start = claudeMd.search(/^##\s+Current run\s*$/m)
  if (start < 0) return null
  const rest = claudeMd.slice(start).replace(/^.*\n/, '')
  const section = rest.split(/^##\s/m)[0]
  const m = section.match(/^\s*(?:[-*]\s+)?\*{0,2}Next:?\*{0,2}:?\s*(.+)$/im)
  return m ? stripMd(m[1]) || null : null
}

/** Last 3 `- ` list lines, newest first. `truncated`: the text began mid-file, so line 1 may be partial. */
export function parseDecisions(text: string, truncated = false): Decision[] {
  const lines = text.split('\n')
  if (truncated) lines.shift()
  return lines
    .filter((l) => l.startsWith('- '))
    .slice(-3)
    .reverse()
    .map((l) => {
      const body = l.slice(2).trim()
      const m = body.match(/^(\d{4}-\d{2}-\d{2})\s*[—–-]*\s*(.*)$/)
      return { date: m ? m[1] : null, text: stripMd(m ? m[2] : body) }
    })
}

function readBytes(file: string, from: 'start' | 'end', max: number): { text: string; truncated: boolean } | null {
  try {
    const fd = openSync(file, 'r')
    try {
      const size = fstatSync(fd).size
      const len = Math.min(size, max)
      const buf = Buffer.alloc(len)
      readSync(fd, buf, 0, len, from === 'end' ? size - len : 0)
      return { text: buf.toString('utf8'), truncated: size > max }
    } finally { closeSync(fd) }
  } catch { return null }
}

export function readProjectDocs(repoPath: string): ProjectDocs {
  const c = readBytes(join(repoPath, 'CLAUDE.md'), 'start', 256 * 1024)
  const d = readBytes(join(repoPath, 'docs', 'decisions.md'), 'end', 64 * 1024)
  return { next: c ? parseNext(c.text) : null, decisions: d ? parseDecisions(d.text, d.truncated) : [] }
}
