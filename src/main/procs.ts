import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { parsePs, shellTrees } from './status'

const run = promisify(execFile)

/** Background shells under a chat's claude pid: shells not in `baseline` whose subtree has no listening TCP socket (a dev server). Any error: none. */
export async function backgroundShells(root: number, baseline: ReadonlySet<number>): Promise<number[]> {
  try {
    const ps = await run('/bin/ps', ['-A', '-o', 'pid=,ppid=,command='], { maxBuffer: 8 * 1024 * 1024 })
    const cands = shellTrees(parsePs(ps.stdout), root, baseline)
    if (!cands.length) return []
    let listening = new Set<number>()
    try {
      const all = [...new Set(cands.flatMap((c) => c.tree))].join(',')
      const l = await run('/usr/sbin/lsof', ['-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-p', all, '-F', 'p'])
      listening = new Set(l.stdout.split('\n').filter((x) => x[0] === 'p').map((x) => +x.slice(1)))
    } catch (e) { // lsof exits 1 when nothing listens; its stdout is still valid
      const out = (e as { stdout?: string }).stdout ?? ''
      listening = new Set(out.split('\n').filter((x) => x[0] === 'p').map((x) => +x.slice(1)))
    }
    return cands.filter((c) => !c.tree.some((p) => listening.has(p))).map((c) => c.pid)
  } catch { return [] }
}
