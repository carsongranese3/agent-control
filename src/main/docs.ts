import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import type { Decision, ProjectDocs } from '../shared/types'

export const stripMd = (s: string) =>
  s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*+|__|`/g, '').replace(/\s+/g, ' ').trim()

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

export function readBytes(file: string, from: 'start' | 'end', max: number): { text: string; truncated: boolean; buf: Buffer } | null {
  try {
    const fd = openSync(file, 'r')
    try {
      const size = fstatSync(fd).size
      const len = Math.min(size, max)
      const buf = Buffer.alloc(len)
      readSync(fd, buf, 0, len, from === 'end' ? size - len : 0)
      return { text: buf.toString('utf8'), truncated: size > max, buf }
    } finally { closeSync(fd) }
  } catch { return null }
}

// Sentences about the CLAUDE.md file itself ("This file provides guidance to Claude Code…"), not the repo.
const META = /\b(this file|this document|guidance (for|to)\b|claude\.ai\/code)/i
// Split after . ! ? (plus a closing quote/paren) followed by space and a capital, so "CLAUDE.md" or "e.g. x" stay whole.
const sentences = (p: string) => p.split(/(?<=[.!?]["')\]]?)\s+(?=[A-Z"(])/)

/** What the repo is: first prose paragraph, preferring a "## What this … is" / "## Overview" section;
 *  sentences about the file itself dropped; whole sentences up to 160 chars, else cut + '…'. */
export function parseDescription(md: string): string | null {
  const sec = md.search(/^##\s+(What this\b.*|Overview|About)\s*$/im)
  const inSec = sec < 0 ? null : firstParagraph(md.slice(sec).replace(/^.*\n/, '').split(/^##\s/m)[0])
  const p = inSec ?? firstParagraph(md)
  if (!p) return null
  let out = ''
  for (const s of sentences(p)) {
    const next = out ? out + ' ' + s : s
    if (next.length > 160) break
    out = next
  }
  return out || p.slice(0, 160).replace(/\s+\S*$/, '') + '…'
}
function firstParagraph(text: string): string | null {
  let cur: string[] = []
  let fence = false
  const flush = () => {
    const p = sentences(stripMd(cur.join(' '))).filter((s) => !META.test(s)).join(' ')
    cur = []
    return p || null
  }
  for (const l of text.split('\n')) {
    const t = l.trim()
    if (/^(```|~~~)/.test(t)) { fence = !fence; if (cur.length) { const p = flush(); if (p) return p } continue }
    const prose = !fence && t !== '' && !/^(#|>|[-*+]\s|\d+[.)]\s|\||<|!\[|(-{3,}|\*{3,}|_{3,})$)/.test(t)
    if (prose) cur.push(t)
    else if (cur.length) { const p = flush(); if (p) return p }
  }
  return cur.length ? flush() : null
}

// No CLAUDE.md (or no prose in it): describe the repo from its README instead.
function readme(repoPath: string): string | null {
  const r = readBytes(join(repoPath, 'README.md'), 'start', 256 * 1024)
  return r ? parseDescription(r.text) : null
}

export function readProjectDocs(repoPath: string): ProjectDocs {
  const c = readBytes(join(repoPath, 'CLAUDE.md'), 'start', 256 * 1024)
  const d = readBytes(join(repoPath, 'docs', 'decisions.md'), 'end', 64 * 1024)
  return { next: c ? parseNext(c.text) : null, decisions: d ? parseDecisions(d.text, d.truncated) : [], description: (c && parseDescription(c.text)) ?? readme(repoPath) }
}
