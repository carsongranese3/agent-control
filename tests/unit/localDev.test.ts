import { describe, expect, it } from 'vitest'
import { isLocalDev } from '../../src/main/localDev'

describe('isLocalDev', () => {
  it('accepts local dev servers', () => {
    for (const u of ['http://localhost:5173/', 'http://127.0.0.1:8080/x', 'https://[::1]:3000', 'http://localhost']) expect(isLocalDev(u)).toBe(true)
  })
  it('refuses everything else', () => {
    for (const u of ['https://example.com', 'http://localhost.evil.com', 'http://evil.com/?localhost', 'agent-file://abc/x.html', 'file:///etc', 'http://user@evil.com', '', 'not a url'])
      expect(isLocalDev(u)).toBe(false)
  })
})
