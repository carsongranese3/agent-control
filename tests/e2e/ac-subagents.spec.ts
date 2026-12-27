import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { api, card, closeApp, launchWith, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

test('board line while a subagent runs; Sessions pane lists them, the centre shows its command then its sanitized report; New subagent types into the chat', async () => {
  h = await launchWith({ setup: (f) => { // the chat's repo has its own agents folder: one real agent, two that aren't
    const d = join(f.reposRoot, 'alpha', '.claude', 'agents', 'team')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'rev-agent.md'), '---\nname: rev-agent\ndescription: reviews\n---\n')
    writeFileSync(join(d, 'CLAUDE.md'), '# team notes')
    writeFileSync(join(f.reposRoot, 'alpha', 'a.ts'), 'const one = 1\nconst two = 2\n')
    writeFileSync(join(d, 'half.md'), '---\nname: half\n---\n')
  } })
  const c = await api.startWorking(h, 'alpha', 'subs')
  const w = card(h, 'subs')
  await api.write(h, c.id, `:sub qa-agent 3000 ## Verdict\\n**GO** <script>window.pwned=1</script><img src=x onerror="window.pwned=1"> ![leak-alt](https://example.invalid/x.png) [the file](./a.ts:2) [abs](${join(h.reposRoot, 'alpha', 'a.ts')})\n`)
  await expect(w.locator('.subs')).toHaveAttribute('aria-label', '1 subagent running')
  await expect(w.locator('.subs')).toContainText(/^⎇ qa-agent · \d+:\d\d$/)
  await api.write(h, c.id, ':subbg Explore\n')
  await expect(w.locator('.subs')).toHaveAttribute('aria-label', '2 subagents running')
  await expect(w.locator('.subs')).toContainText(/^⎇ Explore · \d+:\d\d \+1$/)

  await w.getByRole('button', { name: /subs/ }).first().click()
  const pane = h.page.getByRole('region', { name: 'Subagents' })
  await expect(pane.getByRole('heading', { level: 2 })).toHaveText('Subagents in subs')
  await expect(pane.getByRole('heading', { level: 3 })).toHaveText(['Running2']) // Finished appears only once one finishes
  const qa = pane.getByRole('button', { name: 'qa-agent: stub qa-agent task, running' })
  await expect(pane.getByRole('button', { name: 'Explore: stub Explore task, running' })).toBeVisible()
  await qa.click() // running: the centre shows what it runs now
  const rep = h.page.getByRole('region', { name: 'Subagent report' })
  await expect(rep).toContainText(/⏵ run tests · \d+:\d\d/)
  await expect(qa).toHaveAttribute('aria-current', 'true')

  // the subagent's command is tagged in Commands
  await rep.getByRole('button', { name: /^Close/ }).click()
  await expect(rep).toHaveCount(0)
  await expect(h.page.locator('.xterm-helper-textarea')).toBeFocused()
  const cmds = h.page.getByRole('region', { name: 'Commands' })
  await cmds.getByRole('button', { name: /^Commands/ }).click()
  await expect(cmds.locator('.pill.tag')).toHaveText(['Explore', 'qa-agent']) // newest first

  // a finished subagent moves out of Running into Finished, closed until opened
  const finished = pane.getByRole('button', { name: /^Finished/ })
  await expect(finished).toHaveAttribute('aria-expanded', 'false', { timeout: 6000 })
  await expect(pane.getByRole('heading', { level: 3 })).toHaveText(['Running1', /Finished1$/])
  const done = pane.getByRole('button', { name: 'qa-agent: stub qa-agent task, done' })
  await expect(done).toHaveCount(0)
  await finished.click()
  await expect(finished).toHaveAttribute('aria-expanded', 'true')
  await expect(done).toBeVisible()
  const summary = () => h.page.evaluate((id) => window.agentControl.listChats().then((l) => l.find((x) => x.id === id)?.subagents), c.id)
  await expect.poll(async () => (await summary())?.running).toBe(1)
  await done.click()
  await expect(rep.getByRole('heading', { name: 'Verdict' })).toBeVisible()
  await expect(rep.locator('strong').last()).toHaveText('GO')
  await expect(rep.locator('script')).toHaveCount(0)
  await expect(rep.locator('img')).toHaveCount(0) // reports never load images (security review: exfiltration by URL)
  await expect(rep).toContainText('leak-alt')
  expect(await h.page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined()
  for (const link of ['the file', 'abs']) { // file links open the preview over the report
    await rep.getByRole('link', { name: link }).click()
    await expect(h.page.locator('.preview pre.code')).toContainText('const two = 2')
    await h.page.keyboard.press('Escape')
    await expect(rep.getByRole('heading', { name: 'Verdict' })).toBeVisible()
  }
  await h.page.keyboard.press('Escape')
  await expect(rep).toHaveCount(0)

  // New subagent types the request into the open chat and shows its terminal
  const task = pane.getByRole('textbox', { name: 'Subagent task' })
  const pick = pane.getByRole('combobox', { name: 'Agent' })
  await expect(pick.locator('option')).toHaveText(['general-purpose', 'Explore', 'Plan', 'rev-agent']) // CLAUDE.md / no-description files are not agents
  await pick.selectOption('Plan')
  await task.fill('check the  spec\nfor gaps')
  await pane.getByRole('button', { name: 'New subagent in subs' }).click()
  await expect(task).toHaveValue('')
  await expect(h.page.locator('.chatbody .xterm-rows')).toContainText('echo: Use the Plan agent to: check the spec for gaps')

  await api.write(h, c.id, ':perm\n') // a permission prompt would swallow the typed request
  await expect(pane.getByRole('textbox', { name: 'Subagent task' })).toBeDisabled()
  await api.write(h, c.id, ':exit 3\n') // the background one is marked stopped; New subagent turns off
  await expect(pane.getByRole('button', { name: 'Explore: stub Explore task, stopped' })).toBeVisible() // Finished stays open
  await expect(pane.getByRole('heading', { level: 3 })).toHaveText([/Finished2$/])
  await expect(pane.getByRole('button', { name: 'New subagent in subs' })).toBeDisabled()
  await expect.poll(summary).toBeUndefined()
})

test('Settings New subagent box off hides the New subagent form; the subagent list stays', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'subs')
  await api.write(h, c.id, ':sub qa-agent 30000 done\n')
  await h.page.getByRole('button', { name: 'Settings' }).click()
  const sw = h.page.getByRole('switch', { name: 'New subagent box' })
  await expect(sw).toBeChecked()
  await sw.click()
  await expect(sw).not.toBeChecked()
  expect(await h.page.evaluate(() => window.agentControl.getNewSubagent())).toBe(false)
  expect(await h.page.evaluate(() => (window.agentControl.setNewSubagent as any)('yes'))).toBe(false) // non-boolean ignored
  await h.page.getByRole('button', { name: 'Chats', exact: true }).click()
  await card(h, 'subs').getByRole('button', { name: /subs/ }).first().click()
  const pane = h.page.getByRole('region', { name: 'Subagents' })
  await expect(pane.getByRole('button', { name: /^qa-agent: .*, running$/ })).toBeVisible()
  await expect(pane.getByRole('textbox', { name: 'Subagent task' })).toHaveCount(0)
  await expect(pane.getByRole('button', { name: /^New subagent/ })).toHaveCount(0)
})
