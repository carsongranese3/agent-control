import { describe, expect, it } from 'vitest'
import { parseDecisions, parseDescription, parseNext, parseRun } from '../../src/main/docs'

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

// specs/round-four.md 3
describe('parseRun', () => {
  const run = (body: string) => parseRun(`# P\n\n## Current run\n${body}\n\n## Commands\n- **Step:** not this one\n`)
  it('reads Step and Waiting on user, with and without bold markers', () => {
    expect(run('- **Step:** 4 — build: `backend-agent`\n- **Next:** x\n- **Waiting on user:** Approve the *spec*?')).toEqual({ step: '4 — build: backend-agent', waiting: 'Approve the spec?' })
    expect(run('Step: 2 spec\nWaiting on user: pick a name')).toEqual({ step: '2 spec', waiting: 'pick a name' })
    expect(run('* **Step**: 5 gate')).toEqual({ step: '5 gate', waiting: null })
  })
  it('has no waiting text for "nothing"', () => {
    for (const w of ['nothing', 'Nothing.', '"nothing"', '**nothing**']) expect(run(`- **Step:** 1\n- **Waiting on user:** ${w}`)).toEqual({ step: '1', waiting: null })
    expect(run('- **Step:** 1\n- **Waiting on user:** nothing yet, but soon')?.waiting).toBe('nothing yet, but soon')
  })
  it('caps Step at 80 characters and Waiting at 200', () => {
    const r = run(`- **Step:** ${'s'.repeat(300)}\n- **Waiting on user:** ${'w'.repeat(300)}`)!
    expect(r.step).toBe('s'.repeat(80)); expect(r.waiting).toBe('w'.repeat(200))
  })
  it('is null without the section or without a Step line', () => {
    expect(parseRun('# P\n- **Step:** 1')).toBeNull()
    expect(run('- **Next:** x\n- **Steps done:** 1, 2')).toBeNull()
    expect(run('- **Step:**\n- **Next:** x')).toBeNull()
  })
})
