import { describe, expect, it } from 'vitest'
import { createRunTracker, findLocalUrl, validCommand } from '../../src/main/run'
import { isLocalUrl } from '../../src/shared/run'

const C = '\x1b]633;C\x07', D = '\x1b]633;D;0\x07'
function tracker() {
  let changes = 0
  const t = createRunTracker(() => { changes++ })
  return { t, changes: () => changes }
}

describe('validCommand', () => {
  it('one line of 1 to 500 chars without control characters', () => {
    expect(validCommand('npm run dev')).toBe(true)
    expect(validCommand('[ -d node_modules ] || npm install && npm run dev')).toBe(true)
    expect(validCommand('x'.repeat(500))).toBe(true)
    for (const bad of ['', 'x'.repeat(501), 'a\nb', 'a\rb', 'a\x03', 'a\x1b[31m', 'a\tb', 'a\x7f', 'a\u0085b', 5, null, undefined, ['ls']]) expect(validCommand(bad)).toBe(false)
  })
})

describe('findLocalUrl', () => {
  it('finds localhost and 127.0.0.1 addresses, colour codes stripped', () => {
    expect(findLocalUrl('  ➜  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n')).toBe('http://localhost:5173/')
    expect(findLocalUrl('- Local: http://127.0.0.1:3000\n')).toBe('http://127.0.0.1:3000')
    expect(findLocalUrl('Listening on http://localhost:8080.\n')).toBe('http://localhost:8080')
    expect(findLocalUrl('see (http://localhost:8080/app?x=1#top), ok')).toBe('http://localhost:8080/app?x=1#top')
    expect(findLocalUrl('open "http://localhost:4000/a" now')).toBe('http://localhost:4000/a')
    expect(findLocalUrl('Network: http://192.168.1.5:5173/\nLocal: http://localhost:5173/\n')).toBe('http://localhost:5173/')
  })
  it('never an address on another host, another scheme, or without a port', () => {
    for (const bad of [
      'http://example.com:3000/', 'http://192.168.1.5:5173/', 'http://0.0.0.0:3000/', 'http://[::1]:3000/', 'https://localhost:3000/', 'http://localhost/', 'http://localhost',
      'http://localhost:3000@evil.com/', 'http://localhost:3000.evil.com/', 'http://localhost:3000:x@evil.com/', 'http://localhost:300000/', 'http://localhost.evil.com:3000/',
      'http://evil.com/?u=http://localhost:3000/', 'xhttp://localhost:3000/', 'http://127.0.0.1.evil.com:80/', 'http://localhost:3000\\@evil.com'
    ]) expect(findLocalUrl(bad + '\n'), bad).toBe(null)
  })
  it('isLocalUrl is a full match', () => {
    expect(isLocalUrl('http://localhost:3000')).toBe(true)
    expect(isLocalUrl('http://127.0.0.1:8000/a/b?c=d')).toBe(true)
    for (const bad of ['http://localhost:3000 x', ' http://localhost:3000', 'http://localhost:3000@evil.com', 'http://evil.com:3000', 'https://localhost:3000', 'javascript:alert(1)', 'http://localhost:3000/\n', null, 5]) expect(isLocalUrl(bad)).toBe(false)
  })
})

describe('createRunTracker', () => {
  it('running between the command-start and command-end marks', () => {
    const { t, changes } = tracker()
    expect(t.state()).toEqual({ running: false, url: null })
    t.feed('\x1b]633;A\x07% \x1b]633;B\x07npm run dev\r\n\x1b]633;E;npm run dev\x07' + C)
    expect(t.state().running).toBe(true)
    expect(changes()).toBe(1)
    t.feed('ready\r\n')
    expect(changes()).toBe(1)
    t.feed('^C\r\n\x1b]633;D;130\x07\x1b]633;P;Cwd=/x\x07')
    expect(t.state()).toEqual({ running: false, url: null })
    expect(changes()).toBe(2)
  })
  it('a mark split over chunks, and the ESC \\ terminator', () => {
    const { t } = tracker()
    for (const part of ['out\x1b', ']63', '3;C', '\x07more']) t.feed(part)
    expect(t.state().running).toBe(true)
    t.feed('\x1b]633;D;0\x1b'); expect(t.state().running).toBe(true)
    t.feed('\\'); expect(t.state().running).toBe(false)
  })
  it('a shell without integration is never running; other escapes are not marks', () => {
    const { t, changes } = tracker()
    t.feed('$ npm run dev\r\n\x1b[32mready\x1b[0m http://localhost:3000/\r\n\x1b]0;title\x07\x1b]633;C')
    expect(t.state()).toEqual({ running: false, url: null })
    expect(changes()).toBe(0)
  })
  it('the first localhost address printed since the command started, also split over chunks', () => {
    const { t, changes } = tracker()
    t.feed('http://localhost:1111/\r\n' + C) // printed before the command: not its address
    expect(t.state().url).toBe(null)
    t.feed('Network: http://10.0.0.2:5173/\r\nLocal: http://local')
    expect(t.state().url).toBe(null)
    t.feed('host:51')
    expect(t.state().url).toBe(null) // a line still being printed
    t.feed('73/\r\nLocal: http://localhost:9999/\r\n')
    expect(t.state()).toEqual({ running: true, url: 'http://localhost:5173/' })
    expect(changes()).toBe(2)
    t.feed(D + C)
    expect(t.state()).toEqual({ running: true, url: null }) // a new command starts clean
  })
})
