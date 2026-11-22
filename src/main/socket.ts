import { chmodSync, mkdirSync, mkdtempSync, unlinkSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseWire, type Hook } from './status'

const MAX_BYTES = 1024 * 1024 // PostToolUse payloads include tool output
const MAX_SOCK_PATH = 100 // macOS limit is ~104 bytes

function listen(path: string, onMsg: (chatId: string, hook: Hook) => void): Promise<Server> {
  return new Promise((resolve, reject) => {
    try { unlinkSync(path) } catch { /* no stale socket */ }
    const server = createServer((c) => {
      const chunks: Buffer[] = []
      let n = 0
      c.setTimeout(5000, () => c.destroy())
      c.on('error', () => c.destroy())
      c.on('data', (d) => {
        n += d.length
        if (n > MAX_BYTES) { console.error('[socket] dropped: over 1 MiB'); c.destroy(); chunks.length = 0; return }
        chunks.push(d)
      })
      c.on('end', () => {
        const m = n <= MAX_BYTES ? parseWire(Buffer.concat(chunks)) : null
        if (m) onMsg(m.chatId, m.hook); else if (n <= MAX_BYTES) console.error('[socket] dropped: malformed message')
        c.end()
      })
    })
    server.once('error', reject)
    server.listen(path, () => { chmodSync(path, 0o600); resolve(server) })
  })
}

/** Binds in the 0700 data dir, falling back to a short tmp path. Rejects if both fail. */
export async function startSocket(dataDir: string, onMsg: (chatId: string, hook: Hook) => void, forceFail = false) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  chmodSync(dataDir, 0o700)
  if (forceFail) throw new Error('socket bind disabled for test')
  let path = join(dataDir, 'ac.sock')
  if (Buffer.byteLength(path) > MAX_SOCK_PATH) path = join(mkdtempSync(join(tmpdir(), 'agent-control-')), 'ac.sock')
  return { server: await listen(path, onMsg), path }
}
