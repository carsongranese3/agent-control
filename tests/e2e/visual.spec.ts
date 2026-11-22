// Screenshots for the design comparison (written to test-results/screens/). Not assertions about pixels.
import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, sleep, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

test('screenshots: board with both lanes and the open-chat view', async () => {
  const dir = 'test-results/screens'
  mkdirSync(dir, { recursive: true })
  h = await launchWith({
    setup: (f) => {
      mkdirSync(join(f.reposRoot, 'alpha', 'docs'), { recursive: true })
      writeFileSync(join(f.reposRoot, 'alpha', 'docs/decisions.md'), '- 2026-11-20 — **Electron over Tauri.** xterm.js and node-pty are Node libraries.\n- 2026-11-21 — **Design A locked.** Fleet board.\n')
      writeFileSync(join(f.reposRoot, 'alpha', 'CLAUDE.md'), '## Current run\n- **Next:** Fix gate findings, then close out\n')
    }
  })
  await h.page.setViewportSize({ width: 1280, height: 820 })
  const a = await api.start(h, 'alpha', 'Refactor the auth middleware')
  const b = await api.start(h, 'Beta', 'Write release notes')
  await api.start(h, 'gamma')
  await api.write(h, a.id, ':perm\n')
  await api.write(h, b.id, ':work\n')
  await expect(card(h, 'Refactor the auth middleware')).toContainText('Asking permission')
  await sleep(1500)
  await h.page.screenshot({ path: `${dir}/board.png` })
  await card(h, 'Refactor the auth middleware').getByRole('button').first().click()
  await expect(h.page.getByRole('complementary', { name: 'Chat details' })).toBeVisible()
  await sleep(800)
  await h.page.screenshot({ path: `${dir}/chat-view.png` })
})
