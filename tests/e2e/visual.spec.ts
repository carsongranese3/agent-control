// Screenshots for the design comparison (written to test-results/screens/). Not assertions about pixels.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, expandPanel, launchWith, sleep, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

test('screenshots: the board, the Context page and the open-chat view', async () => {
  const dir = 'test-results/screens'
  mkdirSync(dir, { recursive: true })
  h = await launchWith({
    setup: (f) => {
      mkdirSync(join(f.reposRoot, 'alpha', 'docs'), { recursive: true })
      writeFileSync(join(f.reposRoot, 'alpha', 'docs/decisions.md'), '- 2026-11-20 — **Electron over Tauri.** xterm.js and node-pty are Node libraries.\n- 2026-11-21 — **Design A locked.** Fleet board.\n')
      const beta = join(f.reposRoot, 'Beta')
      const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...a], { cwd: beta })
      mkdirSync(join(beta, 'src'), { recursive: true })
      for (const [n, t] of [['README.md', '# Beta\n'], ['CHANGELOG.md', '## 1.3\n'], ['package.json', '{ "name": "beta", "version": "1.3.0" }\n'], ['src/index.ts', 'export const version = "1.3.0"\n']]) writeFileSync(join(beta, n), t)
      git('init', '-q'); git('add', '.'); git('commit', '-qm', 'Release 1.3')
      writeFileSync(join(beta, 'CHANGELOG.md'), '## 1.4\n\n- Faster sign-in\n\n## 1.3\n')
      writeFileSync(join(beta, 'RELEASE_NOTES.md'), '# 1.4\n')
      writeFileSync(join(f.reposRoot, 'alpha', 'CLAUDE.md'), '## Current run\n- **Next:** Fix gate findings, then close out\n')
    }
  })
  await h.page.setViewportSize({ width: 1280, height: 820 })
  const say = (id: string, line: string) => api.write(h, id, line + '\n')
  const ctx = async (id: string, usage: string, n: number) => { await say(id, `:usage ${usage}`); await expect.poll(async () => (await api.chats(h)).find((c) => c.id === id)?.context).toBe(n) }
  const a = await api.start(h, 'alpha', 'Refactor the auth middleware')
  const b = await api.start(h, 'Beta', 'Write release notes')
  const c = await api.start(h, 'gamma', 'Fix the flaky login test')
  const d = await api.start(h, 'alpha', 'Update the README')
  await api.start(h, 'gamma')
  await ctx(a.id, '150000 - claude-opus-5-6', 75)
  await ctx(b.id, '90000 - claude-sonnet-5-6', 45)
  await ctx(c.id, '176000 - claude-opus-5-6', 88)
  await ctx(d.id, '310000 1000000 claude-fable-5-2[1m]', 31)
  for (const x of [a, b, d]) await say(x.id, ':work')
  await say(a.id, ':askfor ' + JSON.stringify({ tool_use_id: 'shot', tool_input: { command: 'npm run migrate', description: 'Run the database migration' } }))
  await say(b.id, ':bash 100 git log --oneline v1.3..HEAD')
  await say(b.id, ':bash 600000 npm test')
  await say(d.id, ':subbg qa-agent')
  await expect(card(h, 'Refactor the auth middleware').getByRole('button', { name: /Allow/ })).toBeVisible()
  await sleep(1500)
  await h.page.screenshot({ path: `${dir}/board.png` })
  await say(b.id, ':print ' + JSON.stringify('\x1b[2J\x1b[3J\x1b[H> Write the release notes for v1.4\r\n\r\nLooking at what changed since v1.3.\r\n\r\n  git log --oneline v1.3..HEAD\r\n  14 commits\r\n\r\nRunning the tests before I write anything.\r\n\r\n  npm test\r\n'))
  await card(h, 'Write release notes').getByRole('button', { name: 'Open Write release notes' }).click()
  await expect(h.page.getByRole('complementary', { name: 'Sessions' })).toBeVisible()
  await expandPanel(h, 'Files')
  await expandPanel(h, 'Source control')
  await h.page.getByRole('button', { name: /^Commands/ }).click()
  await sleep(800)
  await h.page.screenshot({ path: `${dir}/chat-view.png` })
  await h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Context' }).click()
  await expect(h.page.getByRole('table', { name: 'Context of open chats' })).toBeVisible()
  await sleep(800)
  await h.page.screenshot({ path: `${dir}/context.png` })
})
