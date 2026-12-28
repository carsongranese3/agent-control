import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { api, closeApp, launchWith, ROOT, sessions, sleep, stubLog, type Harness } from './helpers'

let h: Harness
test.afterEach(() => closeApp(h))

// Only the stubs: a real codex or gemini on this Mac must never be found or started.
const path = (f: { tmp: string }) => [f.tmp, join(ROOT, 'tests/fixtures'), dirname(process.execPath), '/usr/bin', '/bin'].join(':')
const settings = () => h.page.getByRole('button', { name: 'Settings' }).click()
const model = () => h.page.getByRole('combobox', { name: 'Claude model' })

test('Claude model: a new chat starts on it, an exact ID works, a bad one is refused', async () => {
  h = await launchWith({ path })
  await api.start(h, 'alpha')
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].argv).not.toContain('--model')

  await settings()
  await model().selectOption('Opus')
  await expect(model()).toHaveValue('opus')
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getNewChat())).model).toBe('opus')
  await api.start(h, 'alpha')
  await expect.poll(() => stubLog(h).length).toBe(2)
  const argv = stubLog(h)[1].argv
  expect(argv[argv.indexOf('--model') + 1]).toBe('opus')

  await model().selectOption('Exact model ID…')
  const box = h.page.getByRole('textbox', { name: 'Exact model ID' })
  await box.fill('--chrome')
  await box.press('Enter')
  await expect(h.page.getByRole('alert')).toHaveText('Not saved. Check the model ID.')
  await box.fill('claude-opus-5-6')
  await box.press('Enter')
  await expect(h.page.getByRole('alert')).toHaveCount(0)
  await h.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Chats/ }).click()
  await settings()
  await expect(box).toHaveValue('claude-opus-5-6')
})

test('Coding agent: one that is not installed is off; an installed one starts as a plain terminal', async () => {
  h = await launchWith({ path, setup: (f) => {
    writeFileSync(join(f.tmp, 'codex'), '#!/bin/sh\necho "stub codex args=$#"\nexec cat\n')
    chmodSync(join(f.tmp, 'codex'), 0o755)
  } })
  await settings()
  const agent = h.page.getByRole('combobox', { name: 'Coding agent' })
  await expect(agent).toHaveValue('claude')
  await expect(agent.getByRole('option', { name: 'Gemini CLI (not installed)' })).toBeDisabled()
  expect(await h.page.evaluate(() => window.agentControl.setAgent('gemini'))).toBe('claude')
  await model().selectOption('Opus')
  await agent.selectOption('Codex')
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getNewChat())).agent).toBe('codex')
  const c = await api.start(h, 'alpha')
  expect(c).toMatchObject({ title: 'Codex chat', status: 'unknown' })
  await expect.poll(async () => (await api.scrollback(h, c.id)).data).toContain('stub codex args=0')
  expect(stubLog(h)).toHaveLength(0)
  // a first prompt (Run checkup) is still Claude's
  await h.page.evaluate(() => window.agentControl.startChat('default', 'alpha', 'check', '/checkup'))
  await expect.poll(() => stubLog(h).length).toBe(1)
})

// The settings together with specs/top-ten.md: hand off, undo and suggestions are Claude's; an own copy works with any agent.
test('a Codex chat in its own copy: no Hand off, Send to chat or Undo, its folder is cleaned up; a first prompt is still Claude’s', async () => {
  h = await launchWith({ path, env: { AGENT_CONTROL_UNDO_MS: '500' }, setup: (f) => {
    writeFileSync(join(f.tmp, 'codex'), '#!/bin/sh\necho "stub codex in $PWD"\nexec cat\n')
    chmodSync(join(f.tmp, 'codex'), 0o755)
    const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
    for (const x of [['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'c1', '--allow-empty']]) execFileSync('git', x, { cwd: a })
  } })
  await h.page.evaluate(() => window.agentControl.setAgent('codex'))
  await h.page.evaluate(() => window.agentControl.setModel('opus'))
  await h.page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'Open alpha', exact: true }).click()
  const pane = sessions(h)
  await pane.getByRole('checkbox', { name: 'Own copy' }).check()
  await pane.getByRole('button', { name: 'New chat in alpha' }).click()
  await expect(h.page.locator('#chat-h1')).toHaveText('Codex chat')
  const c = (await api.chats(h))[0]
  const dir = join(h.reposRoot, 'alpha', c.copy!.dir)
  await expect.poll(async () => (await api.scrollback(h, c.id)).data.replace(/\s/g, '')).toContain(c.copy!.dir)
  await expect(h.page.getByRole('button', { name: 'Hand off' })).toBeDisabled()
  // without hooks the app can't tell when it is asking something, and a paste could answer that
  expect(await h.page.evaluate((id) => window.agentControl.sendToChat(id, 'hello codex'), c.id)).toBe(false)
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await expect.poll(async () => (await api.chats(h)).length).toBe(0)
  await sleep(300)
  await expect(h.page.getByRole('button', { name: /^Undo/ })).toHaveCount(0)
  await expect.poll(() => existsSync(dir)).toBe(false)

  // a first prompt is Claude's, on the chosen model, and still after `--`
  await h.page.evaluate(() => window.agentControl.startChat('default', 'alpha', 'check', 'update'))
  await expect.poll(() => stubLog(h).length).toBe(1)
  const argv = stubLog(h)[0].argv
  expect(argv[argv.indexOf('--model') + 1]).toBe('opus')
  expect(argv.slice(-2)).toEqual(['--', 'update'])
})
