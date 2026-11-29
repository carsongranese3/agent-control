import { expect, test } from '@playwright/test'
import { api, card, closeApp, launchWith, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

test('running line on the board card during :bash, gone after; Commands panel lists newest first with ✓/✗ and plain-text output', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'cmds')
  const w = card(h, 'cmds')
  await api.write(h, c.id, ':bash 2500 sleep-ish\n')
  await expect(w.locator('.running')).toHaveAttribute('aria-label', 'Running stub sleep-ish')
  await expect(w.locator('.running')).toContainText(/^⏵ stub sleep-ish · \d+:\d\d$/)
  await expect(w.locator('.running')).toHaveCount(0, { timeout: 6000 })
  await api.write(h, c.id, ':bashfail false-cmd\n')
  await api.write(h, c.id, ':bash 0 echo <b>x</b>\n')
  await w.getByRole('button', { name: /cmds/ }).first().click() // open the chat view
  const panel = h.page.getByRole('region', { name: 'Commands' })
  const toggle = panel.getByRole('button', { name: /^Commands/ })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toContainText('3')
  await toggle.click()
  const rows = panel.getByRole('listitem')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('✓') // newest first: echo, false-cmd, sleep-ish
  await expect(rows.nth(0)).toContainText('echo <b>x</b>')
  await expect(rows.nth(1)).toContainText('✗')
  await expect(rows.nth(2)).toContainText('✓')
  await panel.getByRole('button', { name: 'sleep-ish', exact: true }).click()
  await expect(panel.locator('pre')).toHaveText('ran sleep-ish')
  await panel.getByRole('button', { name: 'false-cmd', exact: true }).click()
  await expect(panel.locator('pre').nth(0)).toHaveText('No output')
  await panel.getByRole('button', { name: 'echo <b>x</b>', exact: true }).click()
  await expect(panel.locator('pre').nth(0)).toHaveText('ran echo <b>x</b>')
  await expect(panel.locator('pre b')).toHaveCount(0)
  await h.page.screenshot({ path: '/private/tmp/claude-501/-Users-carsongranese-dev-GitHub-agent-control/b32776ce-2604-4a5c-aebf-77e5d7db5e04/scratchpad/cmds.png' })
})

test('Stop clears a running command', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'cmds2')
  await api.write(h, c.id, ':bash 20000 long\n')
  await expect(card(h, 'cmds2').locator('.running')).toHaveCount(1)
  await api.write(h, c.id, ':stop\n')
  await expect(card(h, 'cmds2').locator('.running')).toHaveCount(0)
  const list = await h.page.evaluate((id) => window.agentControl.chatCommands(id), c.id)
  expect(list).toEqual([]) // an unfinished command is dropped, not shown as running forever
})
