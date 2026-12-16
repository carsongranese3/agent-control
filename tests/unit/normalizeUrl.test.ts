import { expect, test } from 'vitest'
import { normalizeUrl } from '../../src/renderer/Browser'

test('URLs load, localhost gets http, anything else searches Google, other schemes are refused', () => {
  expect(normalizeUrl('https://a.com/x')).toBe('https://a.com/x')
  expect(normalizeUrl('example.com')).toBe('https://example.com')
  expect(normalizeUrl('localhost:3000')).toBe('http://localhost:3000')
  expect(normalizeUrl('localhost')).toBe('http://localhost')
  expect(normalizeUrl('react hooks')).toBe('https://www.google.com/search?q=react%20hooks')
  expect(normalizeUrl('electron')).toBe('https://www.google.com/search?q=electron')
  expect(normalizeUrl('what is a.b & c?')).toBe('https://www.google.com/search?q=what%20is%20a.b%20%26%20c%3F')
  expect(normalizeUrl('file:///etc/passwd')).toBeNull()
  expect(normalizeUrl('  ')).toBeNull()
})
