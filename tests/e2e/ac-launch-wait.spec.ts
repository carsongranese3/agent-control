import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, closeApp, launchWith, type Harness } from './helpers'

// A login shell that logs its start, then answers only once the test writes `go`.
const slowShell = (h?: { path: string }) => ({
  setup: (f: { tmp: string }) => {
    const sh = join(f.tmp, 'slow-shell')
    writeFileSync(sh, `#!/bin/sh\necho x >> "${f.tmp}/shells"\nwhile [ ! -e "${f.tmp}/go" ]; do sleep 0.05; done\nexec /bin/sh -c "$2"\n`, { mode: 0o755 })
    process.env.SHELL = sh // launchWith passes process.env on
  },
  env: { AGENT_CONTROL_SHELL_ENV: 'capture' },
  ...(h && { path: () => h.path })
})
const shells = (h: Harness) => existsSync(join(h.tmp, 'shells')) ? readFileSync(join(h.tmp, 'shells'), 'utf8').trim().split('\n').length : 0
const answer = (h: Harness) => writeFileSync(join(h.tmp, 'go'), '')

const realShell = process.env.SHELL
test.afterEach(() => { process.env.SHELL = realShell })

test('while the login shell loads: no warnings, one shell, and an early Start chat waits and starts one chat', async () => {
  const h = await launchWith(slowShell())
  try {
    const start = h.page.getByRole('button', { name: /^Start chat/ })
    await expect(start).toBeEnabled()
    await expect(h.page.getByText(/isn't on your PATH/)).toHaveCount(0)
    await expect(h.page.getByText(/Chat status is off/)).toHaveCount(0)
    await h.page.evaluate(() => window.dispatchEvent(new Event('focus'))) // a refresh rechecks claude
    await start.click()
    await expect(h.page.getByRole('button', { name: 'Starting…' })).toBeDisabled()
    await h.page.getByRole('textbox', { name: 'Chat name' }).press('Enter') // a second go, by keyboard
    expect(await api.chats(h)).toHaveLength(0)
    await expect.poll(() => shells(h)).toBe(1) // it writes its line a moment after it starts
    answer(h)
    await expect(h.page.locator('.xterm-rows')).toContainText('stub claude ready')
    const chats = await api.chats(h)
    expect(chats).toHaveLength(1)
    expect(chats[0].status).toBe('needs_you') // hooks were ready: status is on for it
    expect(shells(h)).toBe(1)
  } finally { answer(h); await closeApp(h) }
})

test('claude really missing: the warning shows once the login shell has answered', async () => {
  const h = await launchWith(slowShell({ path: '/usr/bin:/bin' }))
  try {
    const start = h.page.getByRole('button', { name: /^Start chat/ })
    await expect(start).toBeEnabled()
    answer(h)
    await expect(h.page.getByText(/isn't on your PATH/)).toBeVisible()
    await expect(start).toBeDisabled()
  } finally { answer(h); await closeApp(h) }
})
