import { describe, expect, it } from 'vitest'
import { reviewAge } from '../../src/renderer/util'

describe('reviewAge', () => {
  const now = new Date(2026, 11, 21, 23, 30)
  it('labels and flags Due after 14 days', () => {
    expect(reviewAge('never', now)).toEqual({ label: 'Never reviewed', due: true })
    expect(reviewAge('2026-12-21', now)).toEqual({ label: 'Reviewed today', due: false })
    expect(reviewAge('2026-12-20', now)).toEqual({ label: 'Reviewed yesterday', due: false })
    expect(reviewAge('2026-12-07', now)).toEqual({ label: 'Reviewed 14 days ago', due: false })
    expect(reviewAge('2026-12-06', now)).toEqual({ label: 'Reviewed 15 days ago', due: true })
  })
  it('gives nothing for a missing or odd value', () => {
    expect(reviewAge(null, now)).toBeNull()
    expect(reviewAge(undefined, now)).toBeNull()
    expect(reviewAge('soon', now)).toBeNull()
  })
})
