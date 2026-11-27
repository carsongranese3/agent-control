import { expect, test } from 'vitest'
import { escapeShellPath } from '../../src/renderer/util'

test('escapes spaces, unicode spaces and shell specials; leaves plain paths alone', () => {
  expect(escapeShellPath('/Users/me/a-b_c.png')).toBe('/Users/me/a-b_c.png')
  expect(escapeShellPath('/Users/me/Screenshot 2026-11-27 at 9.41.02 AM.png')).toBe('/Users/me/Screenshot\\ 2026-11-27\\ at\\ 9.41.02\\ AM.png')
  expect(escapeShellPath("/t/it's (1) & $x;.png")).toBe("/t/it\\'s\\ \\(1\\)\\ \\&\\ \\$x\\;.png")
  expect(escapeShellPath('/t/café.png')).toBe('/t/café.png')
})

test('drops control characters so a filename cannot end a bracketed paste or send ^C', () => {
  expect(escapeShellPath('/t/a\x1b[201~b\n\x03.png')).toBe('/t/a\\[201~b.png')
})

test('leaves decomposed accents (macOS NFD names) unescaped', () => {
  expect(escapeShellPath('/t/cafe\u0301.png')).toBe('/t/cafe\u0301.png')
})
