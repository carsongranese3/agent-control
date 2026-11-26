import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeApp, expandPanel, launchWith, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

test('sticky scroll: header and open folder rows pin by depth, release when their subtree ends', async () => {
  h = await launchWith({
    setup: (f) => {
      const e2e = join(f.reposRoot, 'alpha', 'tests', 'e2e'); mkdirSync(e2e, { recursive: true })
      for (let i = 0; i < 60; i++) {
        writeFileSync(join(e2e, `a${String(i).padStart(2, '0')}.txt`), '')
        writeFileSync(join(f.reposRoot, 'alpha', 'tests', `z${String(i).padStart(2, '0')}.txt`), '')
      }
    }
  })
  const p = h.page
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  await p.getByRole('treeitem', { name: 'tests' }).click()
  await p.getByRole('treeitem', { name: 'e2e' }).click()
  await expect(p.getByRole('treeitem', { name: 'a59.txt' })).toBeAttached()

  const body = p.locator('.filesbody')
  const box = async (loc: ReturnType<typeof p.locator>) => (await loc.boundingBox())!
  const head = p.locator('.filesbody .ghead')
  const tests = p.getByRole('treeitem', { name: 'tests', exact: true })
  const e2e = p.getByRole('treeitem', { name: 'e2e', exact: true })
  const scrollTo = async (y: number) => { await body.evaluate((el, v) => { el.scrollTop = v }, y); await p.waitForTimeout(150) }

  // inside e2e: Files header, then tests, then e2e, stacked at 28px steps
  await scrollTo(600)
  const b = await box(body), hb = await box(head), tb = await box(tests), eb = await box(e2e)
  expect(hb.y).toBeCloseTo(b.y, 0)
  expect(tb.y).toBeCloseTo(hb.y + hb.height, 0)
  expect(eb.y).toBeCloseTo(tb.y + tb.height, 0)
  await p.screenshot({ path: join(h.tmp, 'sticky-inside.png') })

  // past e2e's subtree (inside tests' trailing files): e2e is pushed out, tests still pinned
  await scrollTo(100000)
  const tb2 = await box(tests), eb2 = await box(e2e), hb2 = await box(head)
  expect(tb2.y).toBeCloseTo(hb2.y + hb2.height, 0)
  expect(eb2.y + eb2.height).toBeLessThanOrEqual(hb2.y + hb2.height + 1)
  await p.screenshot({ path: join(h.tmp, 'sticky-past.png') })
})
