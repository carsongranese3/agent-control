// Send to chat (api.md §10): what the renderer's selection becomes in the chat's terminal.
export const SEND_MAX = 20_000

/** One bracketed paste, never submitted: `path:line-endLine` on its own line when known, then the text. null = refuse. */
export function pasteOf(text: unknown, from?: unknown): string | null {
  if (typeof text !== 'string' || text.length > SEND_MAX) return null
  // No ESC (or its C1 twins) survives, so the text can't close the paste early; no \r, so nothing is submitted.
  const body = text.replace(/\r\n?/g, '\n').replace(/(?![\n\t])\p{Cc}/gu, '')
  if (!body.trim()) return null
  let head = ''
  if (from !== undefined) {
    const { path, line, endLine } = (from ?? {}) as Record<string, unknown>
    if (typeof path !== 'string' || !path || path.length > 4096 || /[\p{Cc}\u2028\u2029]/u.test(path) || path.split('/').some((s) => !s || s === '.' || s === '..')) return null
    const n = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1
    if (line !== undefined && !n(line)) return null
    if (endLine !== undefined && (!n(line) || !n(endLine) || endLine < line)) return null
    head = (/^\w/.test(path) ? '' : './') + path + (line === undefined ? '' : `:${line}`) + (endLine === undefined || endLine === line ? '' : `-${endLine}`) + '\n'
  }
  // Pasted first, `!…` turns on Claude Code's shell mode and `/…` is a command (also after blanks): the user's Enter would run it.
  if (!head && /^\s*[!/#&]/.test(body)) head = 'Selected:\n'
  return `\x1b[200~${head}${body}\x1b[201~`
}
