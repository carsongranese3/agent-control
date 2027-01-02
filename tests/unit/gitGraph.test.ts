import { describe, expect, it } from 'vitest'
import { graphArt, graphRows, INCOMING, OUTGOING, REF, REMOTE } from '../../src/renderer/gitGraph'
import type { GitCommit } from '../../src/shared/types'

const c = (hash: string, parents: string[], refs: string[] = []): GitCommit => ({ hash, parents, refs, subject: hash, author: 'a', date: '' })
const none = { branch: 'main', upstream: null, head: null, upstreamHead: null, mergeBase: null }

describe('graphRows', () => {
  it('keeps a straight history in one lane, in the branch colour', () => {
    const rows = graphRows([c('c', ['b'], ['HEAD -> main']), c('b', ['a']), c('a', [])], { ...none, head: 'c' })
    expect(rows.map((r) => r.kind)).toEqual(['HEAD', 'node', 'node'])
    expect(rows.map((r) => r.output)).toEqual([[{ id: 'b', color: REF }], [{ id: 'a', color: REF }], []])
    expect(rows.map((r) => graphArt(r).index)).toEqual([0, 0, 0])
    expect(graphArt(rows[0]).circles).toHaveLength(2) // HEAD: a ring
    expect(graphArt(rows[2]).paths).toEqual([{ color: REF, d: 'M 11 0 V 11' }]) // the first commit: a line in, none out
  })

  it('gives a merge a second lane that joins back at the shared parent', () => {
    const rows = graphRows([c('m', ['a', 'b'], ['HEAD -> main']), c('b', ['base']), c('a', ['base']), c('base', [])], { ...none, head: 'm' })
    expect(rows[0].output.map((l) => l.id)).toEqual(['a', 'b'])
    expect(rows[0].output[1].color).toBe('#FFB000') // the first of the five lane colours
    expect(graphArt(rows[1]).index).toBe(1) // b sits in the second lane
    expect(rows[2].output.map((l) => l.id)).toEqual(['base', 'base'])
    expect(graphArt(rows[3]).paths.some((p) => p.d.startsWith('M 22 0 A'))).toBe(true) // the second lane curves into base
    expect(graphArt(rows[0]).width).toBe(33)
  })

  it('adds Outgoing above HEAD and Incoming above the shared commit', () => {
    const commits = [c('l', ['base'], ['HEAD -> main']), c('r', ['base'], ['origin/main']), c('base', [])]
    const rows = graphRows(commits, { branch: 'main', upstream: 'origin/main', head: 'l', upstreamHead: 'r', mergeBase: 'base' })
    expect(rows.map((r) => r.commit.hash)).toEqual([OUTGOING, 'l', 'r', INCOMING, 'base'])
    expect(rows.find((r) => r.kind === 'incoming')!.commit.author).toBe('origin/main')
    expect(rows[2].output.find((l) => l.id === INCOMING)?.color).toBe(REMOTE)
    expect(graphArt(rows[0]).circles).toHaveLength(3) // dashed ring
  })

  it('adds neither when the branch and its upstream are the same commit', () => {
    const rows = graphRows([c('a', [], ['HEAD -> main', 'origin/main'])], { branch: 'main', upstream: 'origin/main', head: 'a', upstreamHead: 'a', mergeBase: 'a' })
    expect(rows).toHaveLength(1)
  })
})
