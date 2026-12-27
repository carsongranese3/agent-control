import { afterEach, expect, it, vi } from 'vitest'
import { guardKeys, isStrayKey } from '../../src/renderer/util'

const k = (key: string, o = {}) => isStrayKey({ key, repeat: false, metaKey: false, ...o })
afterEach(() => { guardKeys(); vi.useRealTimers() })

it('swallows Enter for 500 ms after an automatic focus, then until a fresh press; other keys pass', () => {
  vi.useFakeTimers()
  expect(k('Enter')).toBe(false) // no guard set
  guardKeys('Enter')
  expect([k('Enter'), k('a'), k('Escape')]).toEqual([true, false, false])
  vi.advanceTimersByTime(600)
  expect(k('Enter', { repeat: true })).toBe(true) // still held
  expect(k('Enter')).toBe(false)
  expect(k('Enter', { repeat: true })).toBe(false) // a press that counted may repeat
})
it('swallows Esc too when a preview closed, never ⌘Esc; the user\'s own click lifts it', () => {
  vi.useFakeTimers()
  guardKeys('Enter', 'Escape')
  expect([k('Escape'), k('Escape', { metaKey: true })]).toEqual([true, false])
  guardKeys()
  expect([k('Escape'), k('Enter')]).toEqual([false, false])
})
