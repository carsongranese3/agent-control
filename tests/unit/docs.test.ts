import { describe, expect, it } from 'vitest'
import { parseDecisions, parseDescription, parseNext } from '../../src/main/docs'

describe('parseNext', () => {
  it('reads the first line after Next: in ## Current run', () => {
    expect(parseNext('# P\n\n## Current run\n> note\n- **Step:** 1\n- **Next:** Ship `it`\n  more\n- **Done:** x\n')).toBe('Ship it')
  })
  it('is null without the section or the line', () => {
    expect(parseNext('# P\n- **Next:** x')).toBeNull()
    expect(parseNext('## Current run\n- **Done:** x\n## Other\n- **Next:** y')).toBeNull()
  })
})

describe('parseDecisions', () => {
  const md = ['# Decisions', '', '- 2026-11-01 — **A.** one', '- 2026-11-02 — two', '- 2026-11-03 — three', '- no date [link](http://x)'].join('\n')
  it('returns the last 3, newest first, markers stripped', () => {
    expect(parseDecisions(md)).toEqual([
      { date: null, text: 'no date link' },
      { date: '2026-11-03', text: 'three' },
      { date: '2026-11-02', text: 'two' }
    ])
  })
  it('strips markdown from text and drops a partial first line when truncated', () => {
    expect(parseDecisions('- 2026-11-21 — **X.** Y.')[0]).toEqual({ date: '2026-11-21', text: 'X. Y.' })
    expect(parseDecisions('- partial\n- 2026-11-02 — ok', true)).toEqual([{ date: '2026-11-02', text: 'ok' }])
  })
  it('is empty for no list lines', () => expect(parseDecisions('')).toEqual([]))
})

describe('parseDescription', () => {
  it('prefers the first paragraph under "## What this app is"', () => {
    const md = '# P\n\nIntro line.\n\n## What this app is\n> quote\nA **personal** app for [chats](http://x)\nacross repos.\n\nSecond.\n## Next\nx'
    expect(parseDescription(md)).toBe('A personal app for chats across repos.')
  })
  it('falls back to the first prose paragraph, skipping headings, lists, fences, badges', () => {
    expect(parseDescription('# T\n\n![b](x)\n\n```\ncode\n```\n\n- item\n\nReal text.\n')).toBe('Real text.')
  })
  it('cuts at 160 chars with an ellipsis', () => {
    const d = parseDescription('word '.repeat(60))!
    expect(d.length).toBeLessThanOrEqual(161)
    expect(d.endsWith('…')).toBe(true)
  })
  it('reads "## What this is" and skips sentences about the file itself', () => {
    const md = '# CLAUDE.md\n\nThis file provides guidance to Claude Code (claude.ai/code) when working here.\n\n## What this is\n\nA baseball app. This file only covers the shared bits.\n'
    expect(parseDescription(md)).toBe('A baseball app.')
    expect(parseDescription('# C\n\nGuidance for working in this repository.\n\nA recipe app.\n')).toBe('A recipe app.')
  })
  it('keeps whole sentences within 160 chars', () => {
    expect(parseDescription('Short one. Long ' + 'x'.repeat(170) + '.')).toBe('Short one.')
  })
  it('is null without prose', () => {
    expect(parseDescription('')).toBeNull()
    expect(parseDescription('# T\n\n- a\n- b\n')).toBeNull()
  })
})

describe('readProjectDocs description', () => {
  it('falls back to README.md when CLAUDE.md is missing or has no prose', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { readProjectDocs } = await import('../../src/main/docs')
    const dir = mkdtempSync(join(tmpdir(), 'ac-docs-'))
    writeFileSync(join(dir, 'README.md'), '# R\n\nA robot soccer labeler.\n')
    expect(readProjectDocs(dir).description).toBe('A robot soccer labeler.')
    writeFileSync(join(dir, 'CLAUDE.md'), '# C\n\n- only a list\n')
    expect(readProjectDocs(dir).description).toBe('A robot soccer labeler.')
    writeFileSync(join(dir, 'CLAUDE.md'), '# C\n\nThe real app.\n')
    expect(readProjectDocs(dir).description).toBe('The real app.')
  })
})
