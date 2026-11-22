import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { join } from 'node:path'

const START = '@@AGENT_CONTROL_ENV_START@@'
const END = '@@AGENT_CONTROL_ENV_END@@'

/** Parse `env -0` output wrapped in markers; rc files may print noise before/after. Null if markers missing. */
export function parseMarkedEnv(out: string): Record<string, string> | null {
  const a = out.indexOf(START)
  const b = out.indexOf(END, a + 1)
  if (a < 0 || b < 0) return null
  const env: Record<string, string> = {}
  for (const kv of out.slice(a + START.length + 1, b).split('\0')) {
    const i = kv.indexOf('=')
    if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1)
  }
  return Object.keys(env).length ? env : null
}

/** Fixed, app-authored command; no user input reaches the shell. */
export function captureLoginEnv(): Promise<Record<string, string>> {
  const fallback = () => process.env as Record<string, string>
  const shell = process.env.SHELL || '/bin/zsh'
  return new Promise((resolve) => {
    const child = execFile(shell, ['-ilc', `printf '\\n${START}\\n'; env -0; printf '\\n${END}\\n'`],
      { timeout: 10_000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout) => {
        const env = err ? null : parseMarkedEnv(stdout)
        if (!env) console.error('[env] login-shell capture failed, using process.env:', err?.message ?? 'markers missing')
        resolve(env ?? fallback())
      })
    child.stdin?.end()
  })
}

export function findClaude(pathVar: string | undefined): string | null {
  for (const dir of (pathVar ?? '').split(':')) {
    if (!dir.startsWith('/')) continue
    const f = join(dir, 'claude')
    try { if (statSync(f).isFile()) { accessSync(f, constants.X_OK); return f } } catch { /* next */ }
  }
  return null
}
