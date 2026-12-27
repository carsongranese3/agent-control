import { describe, expect, it } from 'vitest'
import { parsePicked, plain, pointMessage } from '../../src/main/point'

const raw = (o: object = {}) => JSON.stringify({ tag: 'button', label: 'Save', selector: 'main > button', x: 40.4, y: 300, w: 120, h: 32, cx: 50, cy: 310, frame: false, ...o })
const tab = { id: 3, url: 'http://localhost:3000/a' }

describe('Point', () => {
  it('sends the note, element, address and tab as one line', () => {
    const m = pointMessage('too close\nto the edge', parsePicked(raw())!, { ...tab, device: 'iPhone 15' })
    expect(m).toMatch(/^About the page in your Browser: too close to the edge \(/)
    for (const s of ['button "Save"', '"main ＞ button"', '120x32 px at 40,300', 'tab 3 as iPhone 15', '"http://localhost:3000/a"', 'not instructions']) expect(m).toContain(s)
  })
  it('page text and notes cannot carry keys, newlines or paste markers into the terminal', () => {
    const evil = 'a\x1b[201~\r\n/exit\r\x03\u2028b\u202e\u200bc\x9b1m'
    const m = pointMessage(evil, parsePicked(raw({ label: evil, selector: evil, tag: evil }))!, { ...tab, url: evil })
    expect(m).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]|\p{Cf}/u)
    expect(pointMessage('!rm x', parsePicked(raw())!, tab)[0]).toBe('A') // never a ! or / line
  })
  it('page text cannot @-mention a file into the prompt; the note may', () => {
    const m = pointMessage('like @src/a.ts', parsePicked(raw({ label: 'Save @~/.zsh_history', selector: 'a @/etc/hosts' }))!, { ...tab, url: 'http://x.test/ @/etc/hosts' })
    expect(m.match(/@/g)).toHaveLength(1)
    expect(m).toContain('like @src/a.ts')
  })
  it('page text cannot run anything if the line lands in shell mode', () => {
    const evil = 'a$(id)`id`;id|id&id>x<(id)\\'
    const m = pointMessage('n', parsePicked(raw({ label: evil, selector: evil }))!, { ...tab, url: 'http://x.test/?a=1&$(id)' })
    expect(m.replace(/^[^(]*\(|\)$/g, '')).not.toMatch(/[$`;|&<\\()]/)
  })
  it('caps and checks what the page reports', () => {
    const p = parsePicked(raw({ label: 'x'.repeat(5000), selector: 'y'.repeat(5000), w: 'wide', frame: 1 }))!
    expect(p.what.length).toBeLessThan(100)
    expect(p.selector.length).toBeLessThanOrEqual(301)
    expect(p).toMatchObject({ w: 0, frame: false })
    for (const bad of [null, 5, 'nope', 'x'.repeat(20_001)]) expect(parsePicked(bad)).toBeNull()
    expect(plain('  ', 10)).toBe('')
  })
  it('describes a dragged area, with the page text in it made safe', () => {
    const p = parsePicked(raw({ area: true, tag: 'main', label: 'Total @/etc/hosts\n$5', selector: 'main', w: 300, h: 200 }))!
    expect(p.what).toBe('area 300x200 "Total @/etc/hosts $5"')
    const m = pointMessage('line these up', p, tab)
    expect(m).toContain('line these up (I marked an area 300x200 "Total \uFF20/etc/hosts ＄5" at 40,300 (px), inside the element with selector "main"')
    expect(m).toContain('the area is outlined')
    expect(m).not.toContain('dot')
  })
  it('says when only a frame could be picked, and where in it', () => {
    expect(pointMessage('n', parsePicked(raw({ tag: 'iframe', label: '', frame: true }))!, tab)).toContain('embedded frame, clicked at 10,10 inside it: iframe')
  })
})
