// The Graph's lanes (specs/source-control-vscode.md B2, B4). The lane assignment and the drawing are a port of
// VS Code's src/vs/workbench/contrib/scm/browser/scmHistory.ts (MIT, © Microsoft Corporation), kept close to it on purpose.
import type { GitCommit } from '../shared/types'

export const LANE_W = 11, ROW_H = 22
export const REF = 'var(--g-ref)', REMOTE = 'var(--g-remote)' // the branch's lane, its upstream's
const LANES = ['#FFB000', '#DC267F', '#994F00', '#40B0A6', '#B66DFF'] // scmGraph.foreground1..5, taken in turn
export const INCOMING = 'incoming', OUTGOING = 'outgoing' // the two made-up rows' hashes

export interface Lane { id: string; color: string } // id = the commit this lane runs down to
export interface GraphRow { commit: GitCommit; kind: 'node' | 'HEAD' | 'incoming' | 'outgoing'; input: Lane[]; output: Lane[] }
export interface GraphTips { branch: string | null; upstream: string | null; head: string | null; upstreamHead: string | null; mergeBase: string | null }

const lastIndex = <T,>(a: T[], f: (x: T) => boolean) => { for (let i = a.length - 1; i >= 0; i--) if (f(a[i])) return i; return -1 }
const made =(hash: string, parent: string, subject: string, author: string | null): GitCommit => ({ hash, parents: [parent], subject, author: author ?? '', date: '', refs: [] })

/** Commits, newest first and each before its parents, as rows with the lanes entering and leaving each one. Pure. */
export function graphRows(commits: GitCommit[], t: GraphTips): GraphRow[] {
  const label = (c: GitCommit) => {
    for (const r of c.refs) { const n = r.replace(/^HEAD -> /, ''); if (n === t.branch) return REF; if (n === t.upstream) return REMOTE }
    return undefined
  }
  const byHash = new Map(commits.map((c) => [c.hash, c]))
  let turn = -1
  const rows: GraphRow[] = []
  for (const c of commits) {
    const input = (rows.at(-1)?.output ?? []).map((l) => ({ ...l }))
    const output: Lane[] = []
    let first = false
    if (c.parents.length) for (const l of input) {
      if (l.id !== c.hash) { output.push({ ...l }); continue }
      if (!first) { output.push({ id: c.parents[0], color: label(c) ?? l.color }); first = true }
    }
    for (let i = first ? 1 : 0; i < c.parents.length; i++) {
      let color = i === 0 ? label(c) : output.find((l) => l.id === c.parents[i])?.color
      if (!color && i > 0) { const p = byHash.get(c.parents[i]); color = p && label(p) }
      if (!color) { turn = (turn + 1) % LANES.length; color = LANES[turn] }
      output.push({ id: c.parents[i], color })
    }
    rows.push({ commit: c, kind: c.hash === t.head ? 'HEAD' : 'node', input, output })
  }
  if (!t.mergeBase || t.head === t.upstreamHead) return rows
  const base = t.mergeBase
  // Incoming Changes: above the commit both share, on the upstream's lane (left out until that commit is loaded)
  if (t.upstreamHead && t.upstreamHead !== base) {
    const before = lastIndex(rows, (r) => r.output.some((l) => l.id === base)), after = rows.findIndex((r) => r.commit.hash === base)
    const merged = before !== -1 && rows[before].commit.parents.length === 2 && rows[before].commit.parents.includes(base) // already merged in: VS Code shows no row
    if (before !== -1 && after !== -1 && !merged) {
      const point = (l: Lane) => (l.id === base && l.color === REMOTE ? { ...l, id: INCOMING } : l)
      rows[before] = { ...rows[before], input: rows[before].input.map(point), output: rows[before].output.map(point) }
      rows.splice(after, 0, { commit: made(INCOMING, base, 'Incoming Changes', t.upstream), kind: 'incoming', input: rows[before].output.map((l) => ({ ...l })), output: rows[after].input.map((l) => ({ ...l })) })
    }
  }
  // Outgoing Changes: above HEAD
  if (t.head && t.head !== base) {
    const at = rows.findIndex((r) => r.kind === 'HEAD')
    if (at !== -1) {
      const input = rows[at].input.slice()
      rows.splice(at, 0, { commit: made(OUTGOING, t.head, 'Outgoing Changes', t.branch), kind: 'outgoing', input, output: [...input, { id: t.head, color: REF }] })
      rows[at + 1].input.push({ id: t.head, color: REF })
    }
  }
  return rows
}

export interface GraphArt {
  width: number
  index: number                                      // the lane the row's circle sits in
  paths: { d: string; color: string }[]
  circles: { r: number; w: number; fill?: string; dashed?: string }[]   // drawn in order at the circle's lane; no fill = the background's
}

/** One row's drawing. Pure. */
export function graphArt(row: GraphRow): GraphArt {
  const { commit, input, output } = row
  const W = LANE_W, H = ROW_H, R = 5, x = (i: number) => W * (i + 1)
  const at = input.findIndex((l) => l.id === commit.hash)
  const index = at !== -1 ? at : input.length
  const color = index < output.length ? output[index].color : index < input.length ? input[index].color : REF
  const paths: GraphArt['paths'] = []
  let out = 0
  for (let i = 0; i < input.length; i++) {
    const c = input[i].color
    if (input[i].id === commit.hash) {
      if (i !== index) paths.push({ color: c, d: `M ${x(i)} 0 A ${W} ${W} 0 0 1 ${W * i} ${W} H ${x(index)}` }) // a second lane ending at this commit
      else out++
    } else if (out < output.length && input[i].id === output[out].id) {
      paths.push({ color: c, d: i === out ? `M ${x(i)} 0 V ${H}` // straight down
        : `M ${x(i)} 0 V 6 A ${R} ${R} 0 0 1 ${x(i) - R} ${H / 2} H ${x(out) + R} A ${R} ${R} 0 0 0 ${x(out)} ${H / 2 + R} V ${H}` }) // shifts left
      out++
    }
  }
  for (let i = 1; i < commit.parents.length; i++) { // a merge's other parents
    const p = lastIndex(output, (l) => l.id === commit.parents[i])
    if (p !== -1) paths.push({ color: output[p].color, d: `M ${W * p} ${H / 2} A ${W} ${W} 0 0 1 ${x(p)} ${H} M ${W * p} ${H / 2} H ${x(index)}` })
  }
  if (at !== -1) paths.push({ color: input[at].color, d: `M ${x(index)} 0 V ${H / 2}` })
  if (commit.parents.length) paths.push({ color, d: `M ${x(index)} ${H / 2} V ${H}` })
  const circles: GraphArt['circles'] = row.kind === 'HEAD' ? [{ r: 7, w: 2, fill: color }, { r: 2, w: 4 }]
    : row.kind !== 'node' ? [{ r: 7, w: 2, fill: color }, { r: 5, w: 3 }, { r: 5, w: 1, dashed: color }]
    : commit.parents.length > 1 ? [{ r: 6, w: 2, fill: color }, { r: 3, w: 2, fill: color }]
    : [{ r: 5, w: 2, fill: color }]
  return { width: W * (Math.max(input.length, output.length, 1) + 1), index, paths, circles }
}
