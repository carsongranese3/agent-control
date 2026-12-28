import { expect, test } from '@playwright/test'
import { chmodSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { api, closeApp, launchWith, ROOT, stubLog, type Harness } from './helpers'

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
  await h.page.getByRole('button', { name: 'Chats', exact: true }).click()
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
