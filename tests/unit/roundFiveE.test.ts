import { describe, expect, it } from 'vitest'
import { createCaller, formatNetwork, pushNet, Registry, SYSTEM_PROMPT, SYSTEM_PROMPT_CHROME, TOOLS, validateArgs, type NetRow } from '../../src/main/mcp'
import { ABORTED, loadReason } from '../../src/shared/loadError'

// specs/round-five.md E: the pure parts of the load-failure wording, browser_network, browser_wait and run_status.
const caller = (wc: object | null, runState = () => ({ running: false, url: null as string | null })) => {
  const registry = new Registry()
  if (wc) registry.register('b1', 'default', 'alpha', 1, wc as never)
  let ensured = 0
  const c = createCaller({ registry, ensure() { ensured++ }, chatRef: () => ({ root: 'default', repo: 'alpha', browserId: 'b1' }), shells: () => [], runState, askTerminal: async () => true, suggest: () => null, handOff: async () => null })
  return { c, ensured: () => ensured }
}
const said = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text

describe('E1 load failure wording', () => {
  it('puts the common Chromium errors in plain words, else the error text', () => {
    expect(loadReason(-102, 'ERR_CONNECTION_REFUSED')).toBe('connection refused')
    expect(loadReason(-105, 'ERR_NAME_NOT_RESOLVED')).toBe('name not found')
    expect(loadReason(-7, '')).toBe('timed out')
    expect(loadReason(-118, 'ERR_CONNECTION_TIMED_OUT')).toBe('timed out')
    expect(loadReason(-106, 'ERR_INTERNET_DISCONNECTED')).toBe('no internet')
    expect(loadReason(-501, 'ERR_INSECURE_RESPONSE')).toBe('ERR_INSECURE_RESPONSE')
    expect(loadReason(-501, '')).toBe('error -501')
    expect(loadReason(-501, 'a\nb' + 'x'.repeat(500))).toHaveLength(200)
    expect(ABORTED).toBe(-3)
  })
})

describe('E2 browser_network', () => {
  const row = (i: number, status: number | string = 200): NetRow => ({ method: 'GET', url: `http://x.test/${i}`, status, type: 'xhr', ms: 12.4 })
  it('keeps the last 200, oldest first, and cuts the URL to 300 chars', () => {
    const buf: NetRow[] = []
    for (let i = 0; i < 205; i++) pushNet(buf, row(i))
    expect(buf).toHaveLength(200)
    expect(buf[0].url).toBe('http://x.test/5')
    expect(buf[199].url).toBe('http://x.test/204')
    pushNet(buf, { ...row(0), url: 'http://x.test/' + 'a'.repeat(500) })
    expect(buf[199].url).toHaveLength(300)
    expect(formatNetwork(buf).split('\n')[0]).toBe('GET 200 xhr 12ms http://x.test/6')
  })
  it('failedOnly keeps failures and statuses 400 and up', () => {
    const buf: NetRow[] = []
    for (const s of [200, 404, 'net::ERR_CONNECTION_REFUSED', 304, 500]) pushNet(buf, row(1, s))
    expect(formatNetwork(buf, true).split('\n').map((l) => l.split(' ')[1])).toEqual(['404', 'net::ERR_CONNECTION_REFUSED', '500'])
    expect(formatNetwork([])).toBe('No requests.')
    expect(formatNetwork([row(1)], true)).toBe('No failed requests.')
  })
  it('holds only method, url, status, type and ms', () => {
    const buf: NetRow[] = []
    pushNet(buf, { ...row(1), requestHeaders: { cookie: 'secret' } } as never)
    expect(Object.keys(buf[0]).sort()).toEqual(['method', 'ms', 'status', 'type', 'url'])
  })
})

describe('E3 browser_wait and hover', () => {
  it('takes exactly one of text and selector, and at most 20,000 ms', () => {
    expect(validateArgs('browser_wait', {})).toBe('Give exactly one of text or selector')
    expect(validateArgs('browser_wait', { text: 'a', selector: 'b' })).toBe('Give exactly one of text or selector')
    expect(validateArgs('browser_wait', { text: 'a' })).toBeNull()
    expect(validateArgs('browser_wait', { selector: '#a', gone: true, timeoutMs: 20000, tabId: 1 })).toBeNull()
    expect(validateArgs('browser_wait', { text: 'a', timeoutMs: 20001 })).toBe('Invalid timeoutMs')
    expect(validateArgs('browser_wait', { text: 'a', timeoutMs: 0 })).toBe('Invalid timeoutMs')
    expect(validateArgs('browser_wait', { text: 'a', code: 'x' })).toBe('Unknown argument code')
    expect(validateArgs('browser_click', { ref: 'e1', hover: true })).toBeNull()
    expect(validateArgs('browser_click', { ref: 'e1', hover: 'yes' })).toBe('Invalid hover')
  })
  const page = (answers: Array<string | Error>) => {
    const codes: string[] = []
    return { codes, wc: { id: 7, isDestroyed: () => false, once() {}, executeJavaScript: async (code: string) => { codes.push(code); const a = answers[Math.min(codes.length, answers.length) - 1]; if (a instanceof Error) throw a; return a } } }
  }
  it('answers found once the page says so, asking again after a miss or a navigation', async () => {
    const p = page(['{"hit":false}', new Error('navigating'), '{"hit":true}'])
    expect(said(await caller(p.wc).c('c1', 'browser_wait', { text: 'Done "now"' }))).toBe('found')
    expect(p.codes).toHaveLength(3)
    expect(p.codes[0]).toContain(JSON.stringify({ text: 'Done "now"' })) // as data
  })
  it('times out, waits for gone, and reports a bad selector', async () => {
    const r = await caller(page(['{"hit":false}']).wc).c('c1', 'browser_wait', { selector: '#x', timeoutMs: 250 })
    expect(said(r)).toBe('timed out after 250 ms')
    expect(r.isError).toBeUndefined()
    expect(said(await caller(page(['{"hit":true}', '{"hit":false}']).wc).c('c1', 'browser_wait', { selector: '#x', gone: true }))).toBe('found')
    const bad = await caller(page(['{"error":"Invalid selector ((."}']).wc).c('c1', 'browser_wait', { selector: '((' })
    expect(bad).toMatchObject({ isError: true, content: [{ text: 'Invalid selector ((.' }] })
  })
  it('a page that never answers still times out', async () => {
    const wc = { id: 8, isDestroyed: () => false, once() {}, executeJavaScript: () => new Promise(() => {}) }
    expect(said(await caller(wc).c('c1', 'browser_wait', { text: 'x', timeoutMs: 150 }))).toBe('timed out after 150 ms')
  })
  it('hover moves the pointer and sends no button event', async () => {
    const sent: string[] = []
    const wc = { id: 9, isDestroyed: () => false, once() {}, executeJavaScript: async () => '{"x":10,"y":20}', sendInputEvent: (e: { type: string }) => sent.push(e.type) }
    expect(said(await caller(wc).c('c1', 'browser_click', { selector: '#a', hover: true }))).toBe('Hovered #a')
    expect(sent).toEqual(['mouseMove'])
    expect(said(await caller(wc).c('c1', 'browser_click', { selector: '#a' }))).toBe('Clicked #a')
    expect(sent).toEqual(['mouseMove', 'mouseMove', 'mouseDown', 'mouseUp'])
  })
})

describe('E4 run_status', () => {
  it('answers only running and url, for the chat the token picked, without a Browser', async () => {
    const asked: string[] = []
    const idle = caller(null, () => ({ running: false, url: null }))
    expect(said(await idle.c('c1', 'run_status', {}))).toBe('{"running":false,"url":null}')
    expect(idle.ensured()).toBe(0)
    const up = caller(null, ((id: string) => { asked.push(id); return { running: true, url: 'http://localhost:5173/lab?token=SECRET', command: 'npm run dev' } }) as never)
    expect(said(await up.c('c9', 'run_status', {}))).toBe('{"running":true,"url":"http://localhost:5173/lab?token=…"}') // a sign-in token in the address never reaches the chat
    expect(asked).toEqual(['c9'])
    expect(validateArgs('run_status', { root: 'x' })).toBe('Unknown argument root')
  })
  it('is listed, and named in both system prompts', () => {
    expect(TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(['browser_network', 'browser_wait', 'run_status']))
    expect(SYSTEM_PROMPT).toContain('run_status')
    expect(SYSTEM_PROMPT_CHROME).toContain('run_status')
  })
})

describe('redactUrl (security review, round five L2)', () => {
  it('keeps the address and the names of query fields, never their values, the fragment or a password', async () => {
    const { redactUrl } = await import('../../src/main/mcp')
    expect(redactUrl('https://user:pw@x.test/cb?code=SECRET&state=abc#token=zzz')).toBe('https://x.test/cb?code=…&state=…#…')
    expect(redactUrl('http://127.0.0.1:5173/missing')).toBe('http://127.0.0.1:5173/missing')
    expect(redactUrl('not a url?x=1')).toBe('not a url')
    expect(redactUrl('data:text/html,<b>secret</b>')).toBe('data:…')
    expect(redactUrl('blob:https://x.test/1234')).toBe('blob:…')
    expect(redactUrl('agent-file://abc123/docs/a.html?x=1')).toBe('agent-file://abc123/docs/a.html')
  })
})
