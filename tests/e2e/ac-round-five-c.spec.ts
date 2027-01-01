// Round five, group C (specs/round-five.md C1-C4): the live context meter, Compacting, what a subagent is doing, Files edited.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })
const chat = async (id: string) => (await api.chats(h)).find((c) => c.id === id)
const say = (id: string, line: string) => api.write(h, id, line + '\n')
const hook = (id: string, event: string, fields: Record<string, unknown>) => say(id, `:hook ${event} ${JSON.stringify(fields)}`)
const openChat = (title: string) => card(h, title).getByRole('button', { name: new RegExp(title) }).first().click()
const hooksFile = () => JSON.parse(readFileSync(join(h.userData, 'hooks-settings.json'), 'utf8')).hooks

test('C1 a status line report moves the context meter during the turn; null or a string changes nothing', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'live meter')
  expect((await chat(c.id))?.context).toBeUndefined()
  await say(c.id, `:statusline ${JSON.stringify({ context_window: { used_percentage: 42.6 } })}`)
  await expect.poll(async () => (await chat(c.id))?.context).toBe(43)
  expect((await chat(c.id))?.status).toBe('working') // before the turn ends
  await expect(card(h, 'live meter').getByRole('meter', { name: 'Context' })).toHaveText('43%')
  await say(c.id, `:statusline ${JSON.stringify({ context_window: { used_percentage: null } })}`)
  await say(c.id, `:statusline ${JSON.stringify({ context_window: { used_percentage: '90' } })}`)
  await say(c.id, `:statusline ${JSON.stringify({ context_window: { used_percentage: 71 } })}`) // a marker: the two before it were read and ignored
  await expect.poll(async () => (await chat(c.id))?.context).toBe(71)
  await openChat('live meter')
  await expect(h.page.locator('.headcard').getByRole('meter', { name: 'Context' })).toHaveText('71%')
})

test('C2 PreCompact labels a Working chat Compacting on its row and header; PostCompact brings Working back', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'squeezing')
  expect(Object.keys(hooksFile())).toEqual(expect.arrayContaining(['PreCompact', 'PostCompact', 'Interrupt']))
  await hook(c.id, 'PreCompact', { trigger: 'auto', custom_instructions: null })
  await expect.poll(async () => (await chat(c.id))?.compacting).toBe(true)
  expect((await chat(c.id))?.status).toBe('working')
  await expect(card(h, 'squeezing')).toContainText('Compacting')
  await openChat('squeezing')
  await expect(h.page.locator('.headcard .pills').first()).toContainText('Compacting')
  await hook(c.id, 'PostCompact', { trigger: 'auto', compact_summary: 'short' })
  await expect.poll(async () => { const x = await chat(c.id); return x && 'compacting' in x }).toBe(false)
  await expect(h.page.locator('.headcard .pills').first()).toContainText('Working')
  await expect(h.page.locator('.headcard .pills').first()).not.toContainText('Compacting')
  // without a PostCompact, the turn's end clears it too
  await hook(c.id, 'PreCompact', { trigger: 'manual' })
  await expect.poll(async () => (await chat(c.id))?.compacting).toBe(true)
  await say(c.id, ':stop')
  await expect.poll(async () => (await chat(c.id))?.needsReason).toBe('finished')
  expect((await chat(c.id))?.compacting).toBeUndefined()
})

test('C2 an older claude gets no compact hooks it does not know, and chats still work', async () => {
  h = await launchWith({ env: { STUB_VERSION: '2.1.75' } }) // PostCompact came in 2.1.76, Interrupt in 2.1.335
  await expect.poll(async () => (await h.page.evaluate(() => window.agentControl.getAppState())).status.on).toBe(true)
  const c = await api.startWorking(h, 'alpha', 'old claude') // waits for the claude version check
  const names = Object.keys(hooksFile())
  expect(names).toContain('PreCompact')
  expect(names).not.toContain('PostCompact')
  expect(names).not.toContain('Interrupt')
  await say(c.id, ':stop')
  await expect.poll(async () => (await chat(c.id))?.needsReason).toBe('finished')
})

test("C3 a subagent's row shows its latest tool call; a Bash command wins; nothing once it ends", async () => {
  h = await launchWith({})
  const repo = join(h.reposRoot, 'alpha')
  const c = await api.startWorking(h, 'alpha', 'delegating')
  const subs = () => h.page.evaluate((id) => window.agentControl.chatSubagents(id), c.id)
  const sub = { agent_id: 's1', agent_type: 'qa-agent' }
  await hook(c.id, 'SubagentStart', sub)
  await hook(c.id, 'PreToolUse', { ...sub, tool_name: 'Read', tool_input: { file_path: join(repo, 'src/x.ts') } })
  await expect.poll(async () => (await subs())[0]?.doing?.text).toBe('Read src/x.ts')
  await openChat('delegating')
  const row = h.page.getByRole('region', { name: 'Subagents' }).getByRole('button', { name: 'qa-agent, running' })
  await expect(row).toContainText('⏵ Read src/x.ts')
  await hook(c.id, 'PreToolUse', { ...sub, tool_name: 'Grep', tool_input: { pattern: 'foo' } })
  await expect(row).toContainText('⏵ Grep "foo"')
  await hook(c.id, 'PreToolUse', { ...sub, tool_name: 'WebFetch', tool_input: { url: 'https://example.com/docs?q=1' } })
  await expect(row).toContainText('⏵ WebFetch example.com')
  await hook(c.id, 'PreToolUse', { ...sub, tool_name: 'Read', tool_input: { file_path: join(repo, '.env') } })
  await expect(row).toContainText(/⏵ Read$/) // a hidden name is never shown
  await hook(c.id, 'PreToolUse', { ...sub, tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'npm test' } })
  await expect(row).toContainText('⏵ npm test')
  expect((await subs())[0].doing).toBeUndefined()
  await hook(c.id, 'PreToolUse', { ...sub, tool_name: 'Edit', tool_input: { file_path: join(repo, 'src/y.tsx') } })
  await expect(row).toContainText('⏵ npm test') // still in the Bash command
  await hook(c.id, 'SubagentStop', sub)
  await expect.poll(async () => (await subs())[0]?.state).toBe('done')
  expect((await subs())[0].doing).toBeUndefined()
})

test('C4 Files edited: one row per file with its count, newest first; outside, hidden and failed edits left out; a row opens the diff, else the file', async () => {
  h = await launchWith({
    env: GIT_ENV,
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main')
      writeFileSync(join(a, 'a.txt'), 'one\n'); writeFileSync(join(a, 'b.txt'), 'same\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
      writeFileSync(join(a, '.env'), 'KEY=1\n')
    }
  })
  const repo = join(h.reposRoot, 'alpha')
  expect(await h.page.evaluate(() => window.agentControl.chatFiles('00000000-0000-4000-8000-000000000000'))).toEqual([]) // unknown chat
  const c = await api.startWorking(h, 'alpha', 'editing')
  const files = () => h.page.evaluate((id) => window.agentControl.chatFiles(id), c.id)
  const edit = (file: string, extra: Record<string, unknown> = {}, event = 'PostToolUse') => hook(c.id, event, { tool_name: 'Edit', tool_input: { file_path: file }, tool_response: { filePath: file }, ...extra })
  writeFileSync(join(repo, 'a.txt'), 'two\n') // what the chat's edit did; b.txt is "edited" back to the same text
  await edit(join(repo, 'a.txt'))
  await edit(join(repo, 'b.txt'), { agent_id: 's1', agent_type: 'frontend-agent', tool_name: 'Write' })
  await edit(join(repo, 'a.txt'))
  await edit(join(repo, '.env'))
  await edit(join(h.tmp, 'stub.log')) // outside the chat's folder
  await edit(join(repo, 'b.txt'), { error: 'String to replace not found' }, 'PostToolUseFailure')
  await edit(join(repo, 'b.txt'), { tool_name: 'Read' })
  await hook(c.id, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: join(repo, 'marker') } }) // the lines before it were all taken
  await expect.poll(async () => (await files()).map((f) => [f.path, f.count, f.agent])).toEqual([['a.txt', 2, undefined], ['b.txt', 1, 'frontend-agent']])

  await openChat('editing')
  const panel = h.page.getByRole('region', { name: 'Files edited' })
  const toggle = panel.getByRole('button', { name: /^Files edited/ })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toContainText('2')
  await toggle.click()
  const rows = panel.getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText('a.txt'); await expect(rows.nth(0)).toContainText('2 edits')
  await expect(rows.nth(1)).toContainText('b.txt'); await expect(rows.nth(1)).toContainText('1 edit'); await expect(rows.nth(1).locator('.pill.tag')).toHaveText('frontend-agent')
  await panel.getByRole('button', { name: 'a.txt, 2 edits' }).click() // Source control lists it: its diff
  await expect(h.page.getByRole('region', { name: 'Diff of a.txt' })).toBeVisible()
  await h.page.keyboard.press('Escape')
  await expect(h.page.locator('[data-preview]')).toHaveCount(0)
  await panel.getByRole('button', { name: 'b.txt, 1 edit, by frontend-agent' }).click() // unchanged: the file itself
  await expect(h.page.locator('.ppath')).toHaveText('b.txt')
  await expect(h.page.locator('[data-preview]')).toContainText('same')
})
