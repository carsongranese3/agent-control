import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, startUI, stubLog, tab, type Harness, newChatIn, cardNewChat, sleep } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const h1 = () => h.page.getByRole('heading', { level: 1 })
const term = () => h.page.getByRole('group', { name: 'Embedded claude terminal' })
const termInput = () => h.page.locator('.xterm-helper-textarea')

test('AC5 quick start: argv has --settings first then the MCP flags, cwd, title is the name and terminal', async () => {
  h = await launchWith({})
  await startUI(h, 'alpha', 'fix it')
  await expect.poll(() => stubLog(h).length).toBe(1)
  const [l] = stubLog(h)
  expect(l.cwd).toBe(`${h.reposRoot}/alpha`)
  expect(l.argv).toHaveLength(8)
  expect(l.argv[0]).toBe('--settings')
  expect(l.argv[1].startsWith(h.userData)).toBe(true)
  await expect(h1()).toHaveText('fix it')
  await expect(term()).toContainText('stub claude ready')
  await expect(h.page.getByRole('button', { name: /Start chat/ })).toHaveCount(0) // quick-start is on the board only
})

test('AC5b the quick-start field clears after a successful start', async () => {
  h = await launchWith({})
  await startUI(h, 'alpha', 'clear me')
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await expect(h.page.getByRole('textbox', { name: 'Chat name' })).toHaveValue('')
})

for (const [label, text] of [['empty', ''], ['whitespace', '   ']] as const) {
  test(`AC6 ${label} name: title "New chat", no extra argv`, async () => {
    h = await launchWith({})
    await startUI(h, 'alpha', text)
    await expect.poll(() => stubLog(h).length).toBe(1)
    const [l] = stubLog(h)
    expect(l.argv).toHaveLength(8)
    expect(l.argv[0]).toBe('--settings')
    expect(l.argv).not.toContain('--')
    await expect(h1()).toHaveText('New chat')
  })
}

test('AC7 metacharacters and a leading dash are just title text; argv gets no extra element; no shell ran', async () => {
  h = await launchWith({})
  const c1 = join(h.tmp, 'canary-backtick'), c2 = join(h.tmp, 'canary-subst')
  const name = `--x "hi" && $(touch ${c2}) \`touch ${c1}\`;`.slice(0, 80)
  await startUI(h, 'alpha', name)
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].argv).toHaveLength(8)
  await expect(h1()).toHaveText(name)
  await new Promise((r) => setTimeout(r, 500))
  expect([c1, c2].some(existsSync)).toBe(false)
})

test('AC8 a name starting with --help is only the title; nothing is passed to claude', async () => {
  h = await launchWith({})
  await startUI(h, 'alpha', '--help me')
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].argv.slice(8)).toEqual([])
  await expect(h1()).toHaveText('--help me')
})

test('AC9 the input caps at 80 chars; main truncates a longer name with an ellipsis; NUL / non-string are INVALID_ARGUMENT', async () => {
  h = await launchWith({})
  await h.page.getByRole('combobox', { name: 'Project' }).selectOption('alpha')
  const ta = h.page.getByRole('textbox', { name: 'Chat name' })
  await ta.fill('y'.repeat(100))
  await expect(ta).toHaveValue('y'.repeat(80))
  const r = await h.page.evaluate(() => window.agentControl.startChat('default', 'alpha', 'z'.repeat(81)))
  expect(r.ok && r.value.title).toBe('z'.repeat(80) + '…')
  const sp = await h.page.evaluate(() => window.agentControl.startChat('default', 'alpha', '  a \n  b\t c  '))
  expect(sp.ok && sp.value.title).toBe('a b c')
  expect(await h.page.evaluate(() => window.agentControl.startChat('default', 'alpha', 'a\0b'))).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
  expect(await h.page.evaluate(() => window.agentControl.startChat('default', 'alpha', 42 as unknown as string))).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } })
  await expect.poll(() => stubLog(h).length).toBe(2)
  for (const l of stubLog(h)) expect(l.argv).toHaveLength(8)
})

test('AC10 sidebar row and project-card New chat start a chat in gamma', async () => {
  h = await launchWith({})
  await newChatIn(h, 'gamma')
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].cwd).toBe(`${h.reposRoot}/gamma`)
  expect(stubLog(h)[0].argv).toHaveLength(8)
  await expect(h1()).toHaveText('New chat')
  await expect(h.page.locator('.pill', { hasText: 'gamma' })).toBeVisible()
  await tab(h, 'Projects')
  await cardNewChat(h, 'gamma')
  await expect.poll(() => stubLog(h).length).toBe(2)
  expect(stubLog(h)[1].cwd).toBe(`${h.reposRoot}/gamma`)
  expect(stubLog(h)[1].argv).toHaveLength(8)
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
    const r = await h.page.evaluate((x) => window.agentControl.startChat('default', x), b)
    expect(r.ok, b).toBe(false)
    codes[b] = r.ok ? '' : r.error.code
  }
  expect(codes['../../etc']).toBe('INVALID_REPO')
  expect(codes['/etc']).toBe('INVALID_REPO')
  expect(codes['escape']).toBe('INVALID_REPO')
  expect(codes['notes']).toBe('REPO_GONE')
  for (const v of [null, 5, {}, ['alpha']]) {
    expect(await h.page.evaluate((x) => window.agentControl.startChat('default', x as never), v)).toMatchObject({ ok: false })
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
    await sleep(600) // Enter is ignored for 500 ms after the automatic focus (v1 Q5)
    await h.page.keyboard.press('Enter')
    await expect(term()).toContainText(`echo: ${word}`)
  }
  await startUI(h, 'alpha', 'go')
  await typeAndCheck('viaquick')
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await newChatIn(h, 'Beta')
  await typeAndCheck('viasidebar')
  await tab(h, 'Projects')
  await cardNewChat(h, 'gamma')
  await typeAndCheck('viacard')
  // so does an existing chat opened from the board (Q5, changed 2026-12-26)
  await tab(h, 'Chats')
  await card(h, 'go').getByRole('button', { name: /go/ }).first().click()
  await typeAndCheck('viaboard')
})
