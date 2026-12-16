import { describe, expect, it } from 'vitest'
import { cap, checkRequest, handleRpc, matchToken, TOOLS, validateArgs } from '../../src/main/mcp'

const tok = 'a'.repeat(64)
const tokens: Array<[string, string]> = [['chat1', tok], ['chat2', 'b'.repeat(64)]]
const H = (o: Record<string, string> = {}) => ({ host: '127.0.0.1:5000', authorization: `Bearer ${tok}`, ...o })
const call = async (n: string) => ({ content: [{ type: 'text' as const, text: 'ran ' + n }] })
const rpc = (o: unknown) => handleRpc(JSON.stringify(o), '1.2.3', call)

describe('request checks', () => {
  it('matches the right chat by token, nothing else', () => {
    expect(matchToken(`Bearer ${tok}`, tokens)).toBe('chat1')
    expect(matchToken(`Bearer ${'c'.repeat(64)}`, tokens)).toBeNull()
    expect(matchToken('Bearer short', tokens)).toBeNull()
    expect(matchToken(undefined, tokens)).toBeNull()
  })
  it('routes and rejects as §9 says', () => {
    expect(checkRequest('POST', '/mcp', H(), 5000, tokens)).toEqual({ chatId: 'chat1' })
    expect(checkRequest('POST', '/x', H(), 5000, tokens)).toEqual({ status: 404 })
    expect(checkRequest('GET', '/mcp', H(), 5000, tokens)).toEqual({ status: 405 })
    expect(checkRequest('DELETE', '/mcp', H(), 5000, tokens)).toEqual({ status: 405 })
    expect(checkRequest('POST', '/mcp', H({ origin: 'http://evil' }), 5000, tokens)).toEqual({ status: 403 })
    expect(checkRequest('POST', '/mcp', H({ host: 'evil.com:5000' }), 5000, tokens)).toEqual({ status: 403 })
    expect(checkRequest('POST', '/mcp', H({ authorization: 'Bearer nope' }), 5000, tokens)).toEqual({ status: 401 })
  })
})

describe('JSON-RPC', () => {
  it('initialize negotiates the protocol version', async () => {
    const r = (await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })) as any
    expect(r.json.result).toMatchObject({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'agent-control', version: '1.2.3' } })
    const d = (await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999' } })) as any
    expect(d.json.result.protocolVersion).toBe('2025-06-18')
  })
  it('lists the 9 tools; notifications get 202; unknown method, batch and bad JSON are protocol errors', async () => {
    expect(((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as any).json.result.tools).toHaveLength(9)
    expect(TOOLS.every((t) => t.inputSchema.additionalProperties === false)).toBe(true)
    expect(await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).toEqual({ status: 202 })
    expect(((await rpc({ jsonrpc: '2.0', id: 1, method: 'nope' })) as any).json.error.code).toBe(-32601)
    expect(((await rpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }])) as any).json.error.code).toBe(-32600)
    expect(((await handleRpc('{', 'v', call)) as any).json.error.code).toBe(-32700)
  })
  it('tools/call validates arguments (-32602) then calls', async () => {
    const c = (params: unknown) => rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params }) as Promise<any>
    expect((await c({ name: 'browser_tabs' })).json.result.content[0].text).toBe('ran browser_tabs')
    for (const bad of [{ name: 'nope' }, { name: 'browser_open', arguments: {} }, { name: 'browser_open', arguments: { url: 1 } },
      { name: 'browser_tabs', arguments: { tabId: 1 } }, { name: 'browser_read', arguments: { tabId: 0 } }, { name: 'browser_read', arguments: 5 },
      { name: 'browser_click', arguments: {} }, { name: 'browser_click', arguments: { ref: 'e1', selector: 'a' } }]) {
      expect((await c(bad)).json.error.code, JSON.stringify(bad)).toBe(-32602)
    }
  })
})

describe('validateArgs and caps', () => {
  it('enforces lengths and types', () => {
    expect(validateArgs('browser_open', { url: 'x'.repeat(4097) })).not.toBeNull()
    expect(validateArgs('browser_click', { selector: 'x'.repeat(1001) })).not.toBeNull()
    expect(validateArgs('browser_click', { selector: 'a', tabId: 3 })).toBeNull()
    expect(validateArgs('browser_open', { url: 'https://a.test', device: 'iphone15', landscape: true })).toBeNull()
    expect(validateArgs('browser_open', { url: 'https://a.test', device: 'desktop' })).toBeNull()
    expect(validateArgs('browser_open', { url: 'https://a.test', device: 'nokia' })).toBe('Invalid device')
    expect(validateArgs('browser_open', { url: 'https://a.test', device: '__proto__' })).toBe('Invalid device')
    expect(validateArgs('browser_open', { url: 'https://a.test', landscape: 'yes' })).toBe('Invalid landscape')
    expect(validateArgs('browser_type', { ref: 'e1', text: 'hi', submit: 'yes' })).not.toBeNull()
    expect(validateArgs('browser_eval', { script: '1', extra: 1 })).not.toBeNull()
  })
  it('cap truncates at 20,000', () => {
    expect(cap('x'.repeat(20000))).toHaveLength(20000)
    expect(cap('x'.repeat(20001)).endsWith('[truncated]')).toBe(true)
  })
})

import { createCaller, formatRead, parsePage, Registry } from '../../src/main/mcp'
describe('page-controlled results', () => {
  it('parsePage rejects non-strings and oversized strings', () => {
    expect(() => parsePage({ a: 1 })).toThrow()
    expect(() => parsePage('x'.repeat(1_000_001))).toThrow()
    expect(parsePage('{"a":1}')).toEqual({ a: 1 })
  })
  it('formatRead validates and caps', () => {
    expect(() => formatRead({ text: 1, elements: [] })).toThrow()
    expect(() => formatRead({ text: 'x', elements: 'no' })).toThrow()
    const els = Array.from({ length: 500 }, () => ({ ref: 'e1', tag: 7, type: null, label: 'L'.repeat(500), extra: {} }))
    const out = formatRead({ url: 1, title: 'T', text: 'hi', elements: els })
    expect(out.split('\n').filter((l) => l.startsWith('[e')).length).toBe(200)
    expect(out).not.toContain('L'.repeat(101))
  })
})
describe('caller', () => {
  it('caps 4 in-flight calls per chat and rejects an unknown tabId for browser_open', async () => {
    const registry = new Registry()
    const fake = { id: 1, isDestroyed: () => false, once() {}, executeJavaScript: () => new Promise(() => {}) } as never
    registry.register('default', 'alpha', 1, fake)
    const c = createCaller({ registry, ensure() {}, chatRef: () => ({ root: 'default', repo: 'alpha' }) })
    expect((await c('c1', 'browser_open', { url: 'http://x.test/', tabId: 9 })).content[0]).toMatchObject({ text: 'No such tab 9.' })
    const stuck = [1, 2, 3, 4].map(() => c('c1', 'browser_eval', { script: '1' }))
    expect((await c('c1', 'browser_eval', { script: '1' })).content[0]).toMatchObject({ text: 'Too many browser tool calls at once.' })
    expect((await c('c2', 'browser_open', { url: 'http://x.test/', tabId: 9 })).isError).toBe(true) // other chats unaffected
    void stuck
  })
})
