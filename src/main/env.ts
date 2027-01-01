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

// Set by a running Claude Code session for its own children. Inherited (e.g. the app was launched
// from inside a claude terminal), they make every chat think it's a subagent and skip transcripts.
const SESSION_VARS = ['CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'AI_AGENT', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_CHILD_NOTES_DIR', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_EXECPATH']

/** Copy of env without a parent Claude session's markers; user config like CLAUDE_CODE_USE_BEDROCK is kept. */
export function withoutClaudeSession(env: Record<string, string>): Record<string, string> {
  const out = { ...env }
  for (const k of SESSION_VARS) delete out[k]
  return out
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

/** `claude --version` output -> is it that version or later? Unreadable output: no. */
function atLeast(version: string, min: readonly number[]): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  if (!m) return false
  const v = m.slice(1).map(Number), i = v.findIndex((n, k) => n !== min[k])
  return i < 0 || v[i] > min[i]
}
/** Hook names that came after the ones every supported `claude` knows, with the version that added each (Claude Code's changelog).
 *  An older one opens a Settings Warning at every start if a settings file names a hook it doesn't know. */
const NEWER_HOOKS = [['PreCompact', [1, 0, 48]], ['PostCompact', [2, 1, 76]], ['Interrupt', [2, 1, 335]]] as const
/** `claude --version` output -> the NEWER_HOOKS it knows. */
export const newerHooks = (version: string): string[] => NEWER_HOOKS.filter(([, min]) => atLeast(version, min)).map(([name]) => name)
export const knowsInterrupt = (version: string) => newerHooks(version).includes('Interrupt')

/** Its `--version` output; '' on any error. */
export const claudeVersion = (file: string, env: Record<string, string>) => new Promise<string>((resolve) => {
  execFile(file, ['--version'], { env, timeout: 5_000 }, (e, out) => resolve(e ? '' : out)).stdin?.end()
})

/** The coding agents a new chat can run (Settings: Coding agent). `id` is also the command looked up on PATH. */
export const AGENTS = [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }, { id: 'gemini', name: 'Gemini CLI' }] as const
export type AgentId = typeof AGENTS[number]['id']
export const isAgentId = (v: unknown): v is AgentId => AGENTS.some((a) => a.id === v)
/** An alias (`opus`) or a full model id. It becomes argv, so it can never start with a dash; '' = Claude Code's own default. */
export const isModel = (v: unknown): v is string => typeof v === 'string' && /^([a-z0-9][\w.:/@[\]-]{0,199})?$/i.test(v)

export const findClaude = (pathVar: string | undefined) => findAgent('claude', pathVar)
export function findAgent(cmd: AgentId, pathVar: string | undefined): string | null {
  for (const dir of (pathVar ?? '').split(':')) {
    if (!dir.startsWith('/')) continue
    const f = join(dir, cmd)
    try { if (statSync(f).isFile()) { accessSync(f, constants.X_OK); return f } } catch { /* next */ }
  }
  return null
}
