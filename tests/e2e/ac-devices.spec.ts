import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeApp, expandPanel, launchWith, tab, type Harness } from './helpers'

// api.md §9 Devices: the Browser's device picker emulates a phone/tablet in the guest, rotates, and Desktop clears it.
let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const seen = (hh: Harness) => hh.app.evaluate(async ({ webContents }) => {
  const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')
  return g ? g.executeJavaScript(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, ua: navigator.userAgent, touch: navigator.maxTouchPoints, mark: window.mark })`).catch(() => null) : null
})

test('device picker: iPhone viewport, UA, touch and DPR; rotate keeps the page; Desktop restores', async () => {
  h = await launchWith({
    setup: (f) => writeFileSync(join(f.reposRoot, 'alpha', 'page.html'),
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>dev</title><script>window.mark = Math.random(); window.hits = 0</script><body style="margin:0"><button style="position:fixed;left:0;right:0;bottom:0;height:50vh" onclick="hits++">tap</button></body>')
  })
  await tab(h, 'Projects')
  const p = h.page
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  await p.getByRole('tree').getByRole('treeitem', { name: 'page.html' }).click()
  await p.getByRole('button', { name: 'Open in browser' }).click()
  await expect.poll(async () => (await seen(h))?.w ?? 0, { timeout: 10000 }).toBeGreaterThan(500)
  const desk = (await seen(h))!
  expect(desk.ua).not.toContain('iPhone')
  await expect(p.getByRole('button', { name: 'Rotate' })).toBeDisabled()

  await p.getByRole('combobox', { name: 'Device' }).selectOption({ label: 'iPhone 15' })
  await expect.poll(async () => (await seen(h))?.ua ?? '', { timeout: 10000 }).toContain('iPhone')
  expect(await seen(h)).toMatchObject({ w: 393, h: 852, dpr: 3, touch: 5 })
  const frame = await p.locator('.blayer:not([data-parked]) .bview').boundingBox()
  expect(frame!.height).toBeLessThanOrEqual(await p.locator('.blayer:not([data-parked]) .bstage').evaluate((e) => e.clientHeight)) // scaled to fit

  // a real click on the scaled frame lands where it looks: bottom half hits the button, top half misses
  const clicks = async () => h.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === 'webview')!.executeJavaScript('hits'))
  await p.mouse.click(frame!.x + frame!.width / 2, frame!.y + frame!.height * 0.25)
  await p.mouse.click(frame!.x + frame!.width / 2, frame!.y + frame!.height * 0.8)
  await expect.poll(clicks).toBe(1)

  const mark = (await seen(h))!.mark
  await p.getByRole('button', { name: 'Rotate' }).click()
  await expect.poll(async () => (await seen(h))?.w).toBe(852)
  expect((await seen(h))!.mark).toBe(mark) // rotate does not reload

  await p.getByRole('combobox', { name: 'Device' }).selectOption({ label: 'Desktop' })
  await expect.poll(async () => (await seen(h))?.ua ?? 'iPhone', { timeout: 10000 }).not.toContain('iPhone')
  await expect.poll(async () => (await seen(h))?.w, { timeout: 10000 }).toBe(desk.w)
})
