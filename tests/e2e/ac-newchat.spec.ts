import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, startUI, stubLog, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const h1 = () => h.page.getByRole('heading', { level: 1 })
const term = () => h.page.getByRole('group', { name: 'Embedded claude terminal' })
const termInput = () => h.page.locator('.xterm-helper-textarea')

test('AC5 quick start: argv, cwd, title and terminal', async () => {
  h = await launchWith({})
  await startUI(h, 'alpha', 'fix it')
  await expect.poll(() => stubLog(h).length).toBe(1)
  const [l] = stubLog(h)
  expect(l.cwd).toBe(`${h.reposRoot}/alpha`)
  expect(l.argv[0]).toBe('--settings')
  expect(l.argv[1].startsWith(h.userData)).toBe(true)
  expect(l.argv.slice(2)).toEqual(['--', 'fix it'])
  await expect(h1()).toHaveText('fix it')
  await expect(term()).toContainText('stub claude ready')
  await expect(h.page.getByRole('textbox', { name: 'First prompt' })).toHaveCount(0) // moved to the chat view
})

test('AC5b the quick-start field clears after a successful start', async () => {
  h = await launchWith({})
  await startUI(h, 'alpha', 'clear me')
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await expect(h.page.getByRole('textbox', { name: 'First prompt' })).toHaveValue('')
})

for (const [name, text] of [['empty', ''], ['whitespace', '   \n  ']] as const) {
  test(`AC6 ${name} prompt: no prompt argument, title "New chat"`, async () => {
    h = await launchWith({})
    await startUI(h, 'alpha', text)
    await expect.poll(() => stubLog(h).length).toBe(1)
    const [l] = stubLog(h)
    expect(l.argv).toHaveLength(2)
    expect(l.argv[0]).toBe('--settings')
    expect(l.argv).not.toContain('--')
    await expect(h1()).toHaveText('New chat')
  })
}

test('AC7 shell metacharacters arrive as exactly one argv element; no shell ran', async () => {
  h = await launchWith({})
  // Deviation from the spec text: the backtick payload is `touch <canary>` instead of `rm -rf ~`, so a shell bug cannot hurt the user.
  const c1 = join(h.tmp, 'canary-backtick'), c2 = join(h.tmp, 'canary-subst')
  const line1 = `say "hi" && echo $(whoami) \`touch ${c1}\` $(touch ${c2}); touch ${c1}2`
  await h.page.getByRole('combobox', { name: 'Project' }).selectOption('alpha')
  const ta = h.page.getByRole('textbox', { name: 'First prompt' })
  await ta.fill(line1)
  await ta.press('Shift+Enter')
  await ta.pressSequentially('line two')
  await ta.press('Enter')
  await expect.poll(() => stubLog(h).length).toBe(1)
  const [l] = stubLog(h)
  expect(l.argv.slice(2)).toEqual(['--', `${line1}\nline two`])
  await expect(h1()).toHaveText(`${line1} line two`.slice(0, 80) + '…')
  await new Promise((r) => setTimeout(r, 500))
  expect([c1, c2, c1 + '2'].some(existsSync)).toBe(false)
  expect(stubLog(h)).toHaveLength(1)
})

test('AC8 a prompt starting with --help is the positional prompt after --', async () => {
  h = await launchWith({})
  await startUI(h, 'alpha', '--help me')
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].argv.slice(2)).toEqual(['--', '--help me'])
})

test('AC9 20,000-char prompt intact; 100,001 chars disables Start chat with the note', async () => {
  h = await launchWith({})
  const big = 'x'.repeat(19_990) + ' end-mark'
  await startUI(h, 'alpha', big)
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].argv.at(-1)).toBe(big)
  expect(stubLog(h)[0].argv.at(-2)).toBe('--')
  await h.page.getByRole('button', { name: /All chats/ }).click()
  const ta = h.page.getByRole('textbox', { name: 'First prompt' })
  await ta.fill('y'.repeat(100_001))
  await expect(h.page.getByRole('button', { name: /Start chat/ })).toBeDisabled()
  await expect(h.page.getByText('Prompt too long (max 100,000 characters)')).toBeVisible()
  await ta.press('Enter')
  await new Promise((r) => setTimeout(r, 300))
  expect(stubLog(h)).toHaveLength(1)
  await ta.fill('y'.repeat(100_000))
  await expect(h.page.getByRole('button', { name: /Start chat/ })).toBeEnabled()
  // main enforces the same cap independently of the UI
  expect(await h.page.evaluate(() => window.agentControl.startChat('alpha', 'z'.repeat(100_001)))).toMatchObject({ ok: false, error: { code: 'PROMPT_TOO_LONG' } })
  expect(await h.page.evaluate(() => window.agentControl.startChat('alpha', 'a\0b'))).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
  expect(await h.page.evaluate(() => window.agentControl.startChat('alpha', 42 as unknown as string))).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
  expect(stubLog(h)).toHaveLength(1)
})

test('AC10 sidebar row and project-card New chat start a prompt-less chat in gamma', async () => {
  h = await launchWith({})
  await h.page.getByRole('button', { name: 'New chat in gamma' }).click()
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].cwd).toBe(`${h.reposRoot}/gamma`)
  expect(stubLog(h)[0].argv).toHaveLength(2)
  await expect(h1()).toHaveText('New chat')
  await expect(h.page.locator('.pill', { hasText: 'gamma' })).toBeVisible()
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await h.page.locator('.proj').filter({ hasText: 'gamma' }).getByRole('button', { name: 'New chat' }).click()
  await expect.poll(() => stubLog(h).length).toBe(2)
  expect(stubLog(h)[1].cwd).toBe(`${h.reposRoot}/gamma`)
  expect(stubLog(h)[1].argv).toHaveLength(2)
  await expect(h1()).toHaveText('New chat')
})

test('AC11 the renderer cannot start a chat outside the repos root', async () => {
  h = await launchWith({
    setup: (f) => {
      mkdirSync(join(f.tmp, 'outside', '.git'), { recursive: true })
      symlinkSync(join(f.tmp, 'outside'), join(f.reposRoot, 'escape'))
    }
  })
  const bad = ['../../etc', '..', '.', '/etc', '/', '', 'a/b', 'a\\b', '.hidden', 'alpha/../Beta', 'escape', 'notes', 'nope']
  const codes: Record<string, string> = {}
  for (const b of bad) {
    const r = await h.page.evaluate((x) => window.agentControl.startChat(x), b)
    expect(r.ok, b).toBe(false)
    codes[b] = r.ok ? '' : r.error.code
  }
  expect(codes['../../etc']).toBe('INVALID_REPO')
  expect(codes['/etc']).toBe('INVALID_REPO')
  expect(codes['escape']).toBe('INVALID_REPO')
  expect(codes['notes']).toBe('REPO_GONE')
  for (const v of [null, 5, {}, ['alpha']]) {
    expect(await h.page.evaluate((x) => window.agentControl.startChat(x as never), v)).toMatchObject({ ok: false })
  }
  expect(stubLog(h)).toHaveLength(0)
  expect(await api.chats(h)).toHaveLength(0)
  await expect(h.page.getByRole('button', { name: 'New chat in escape' })).toHaveCount(0) // escaping symlink is not a project
})

test('AC21b every new-chat entry point focuses the terminal and keys reach the stub', async () => {
  h = await launchWith({})
  const typeAndCheck = async (word: string) => {
    await expect(termInput()).toBeFocused()
    await h.page.keyboard.type(word)
    await h.page.keyboard.press('Enter')
    await expect(term()).toContainText(`echo: ${word}`)
  }
  await startUI(h, 'alpha', 'go')
  await typeAndCheck('viaquick')
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await h.page.getByRole('button', { name: 'New chat in Beta' }).click()
  await typeAndCheck('viasidebar')
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await h.page.locator('.proj').filter({ hasText: 'gamma' }).getByRole('button', { name: 'New chat' }).click()
  await typeAndCheck('viacard')
  // an existing chat opened from the board focuses the h1, not the terminal (Q5)
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await card(h, 'go').getByRole('button', { name: /go/ }).first().click()
  await expect(h.page.locator('#chat-h1')).toBeFocused()
})
