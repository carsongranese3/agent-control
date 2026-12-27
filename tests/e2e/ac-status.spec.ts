import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { api, card, closeApp, launchWith, sleep, T, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const h1 = () => h.page.getByRole('heading', { level: 1 })
const open = (title: string) => card(h, title).getByRole('button', { name: new RegExp(title) }).first()
const lane = (name: string) => h.page.locator('section.lane').filter({ has: h.page.getByRole('heading', { level: 2, name }) })

test('AC18 working clock ticks; :perm moves to Needs an answer within 1s with label, message and waiting clock', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'status test')
  const w = card(h, 'status test')
  await expect(lane('Working')).toContainText('status test')
  const read = async () => ((await w.innerText()).match(/\b(\d+):(\d\d)\b/) ?? [])[0]
  const t0 = await read()
  expect(t0).toMatch(/^0:0\d$/)
  await expect.poll(read, { timeout: 4000 }).not.toBe(t0)
  await api.write(h, c.id, ':perm\n')
  await expect(lane('Needs an answer').locator('article').filter({ hasText: 'status test' })).toBeVisible({ timeout: 1000 })
  const n = card(h, 'status test')
  await expect(n).toContainText('Needs permission')
  await expect(n).toContainText('Claude needs your permission to use Bash')
  await expect(n).not.toContainText(/waiting|\d:\d\d/) // no clock while Needs you (V2-AC1)
  await expect(h1()).toHaveText('1 chat needs an answer')
  await expect(h.page.getByRole('button', { name: 'Open alpha', exact: true }).locator('.dot')).toHaveCSS('background-color', 'rgb(242, 184, 75)')
})

test('AC19 :work -> Working; :stop -> Finished; :idle right after :stop keeps the clock and adds no notification', async () => {
  h = await launchWith({})
  const c = await api.start(h, 'alpha', 'flow')
  await api.write(h, c.id, ':perm\n')
  await expect(card(h, 'flow')).toContainText('Needs permission')
  await api.write(h, c.id, ':work\n')
  await expect(lane('Working')).toContainText('flow')
  await expect(h1()).toHaveText('Nothing needs an answer')
  await api.write(h, c.id, ':stop\n')
  await expect(lane('Finished')).toContainText('flow')
  const before = (await api.chats(h))[0]
  const notesBefore = (await T(h)).notifications.length
  await sleep(1100)
  await api.write(h, c.id, ':idle\n')
  await sleep(800) // hook round trip
  const after = (await api.chats(h))[0]
  expect(after.statusSince, 'clock must not reset on Stop then idle_prompt').toBe(before.statusSince)
  expect((await T(h)).notifications.length).toBe(notesBefore)
  expect(after.status).toBe('needs_you')
})

test('AC20 one notification on entering Needs an answer; its click shows a hidden window and opens that chat', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'notify me')
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await T(h)).notifications.length).toBe(1)
  const t = await T(h)
  expect(t.notifications[0]).toMatchObject({ title: 'alpha needs an answer', chatId: c.id, body: 'Needs permission: notify me' })
  await api.write(h, c.id, ':perm\n') // same status again: no second notification
  await sleep(700)
  expect((await T(h)).notifications).toHaveLength(1)
  await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
  expect(await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(false)
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.notifications[0].click())
  expect(await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true)
  await expect(h1()).toHaveText('notify me')
  await expect(h.page.locator('.xterm-helper-textarea')).toBeFocused()
})

test('AC20b clicking a notification for a chat that no longer exists opens the board', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'gone soon')
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await T(h)).notifications.length).toBe(1)
  await open('gone soon').click()
  await expect(h1()).toHaveText('gone soon')
  await h.page.evaluate((i) => window.agentControl.endChat(i), c.id)
  await expect(h.page.locator('#board-h1')).toBeFocused()
  expect((await T(h)).notifications[0].withdrawn).toBe(true)
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.notifications[0].click())
  await expect(h.page.locator('#board-h1')).toBeVisible()
})

test('AC21 a new chat starts in Not started: not counted, no notification', async () => {
  h = await launchWith({})
  await api.start(h, 'alpha')
  await expect(lane('Not started')).toContainText('New chat')
  await sleep(500)
  expect((await T(h)).notifications).toHaveLength(0)
  expect((await T(h)).trayTitle).toBe('')
  await expect(h1()).toHaveText('Nothing needs an answer')
})

test('AC21a no notification when that chat is open AND the window is focused; one on the board or when hidden (Q4)', async () => {
  h = await launchWith({})
  const focus = () => h.app.evaluate(async ({ app, BrowserWindow }) => {
    // The one test that takes real focus (the window stays invisible); activation lands a moment later.
    const w = BrowserWindow.getAllWindows()[0]; app.focus({ steal: true }); w.show(); w.focus()
    for (let i = 0; i < 20 && !w.isFocused(); i++) await new Promise((r) => setTimeout(r, 50))
    return w.isFocused()
  })
  const c = await api.start(h, 'alpha', 'q4')
  await open('q4').click()
  await expect(h1()).toHaveText('q4')
  test.skip(!(await focus()), 'window cannot take focus in this environment')
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await api.chats(h))[0].status).toBe('needs_you')
  await sleep(500)
  expect((await T(h)).notifications, 'viewed + focused: suppressed').toHaveLength(0)
  // the chat is open, but its terminal is covered by another centre tab -> notification, and the Chats tab says so
  await api.write(h, c.id, ':work\n')
  await expect.poll(async () => (await api.chats(h))[0].status).toBe('working')
  await h.page.getByRole('tab', { name: 'Project', exact: true }).click()
  await expect(h.page.getByRole('tab', { name: 'Chats', exact: true })).toBeVisible()
  await sleep(200) // setViewed lands
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await T(h)).notifications.length).toBe(1)
  await expect(h.page.getByRole('tab', { name: /^Chats needs an answer$/ })).toHaveAttribute('aria-selected', 'false')
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.notifications[0].click()) // brings the terminal up
  await expect(h.page.getByRole('tab', { name: /^Chats/ })).toHaveAttribute('aria-selected', 'true')
  // board showing -> notification
  await api.write(h, c.id, ':work\n')
  await expect.poll(async () => (await api.chats(h))[0].status).toBe('working')
  await h.page.getByRole('button', { name: /All chats/ }).click()
  await expect(h.page.locator('#board-h1')).toBeVisible() // the view change (and its setViewed) lands before the next write
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await T(h)).notifications.length).toBe(2)
  // chat view open but window hidden -> notification
  await api.write(h, c.id, ':work\n')
  await expect.poll(async () => (await api.chats(h))[0].status).toBe('working')
  await open('q4').click()
  await expect(h1()).toHaveText('q4')
  await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await T(h)).notifications.length).toBe(3)
})

test('Esc interrupt: the chat leaves Working at once, with no notification', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'esc')
  await api.write(h, c.id, ':esc\n')
  await expect(lane('Finished')).toContainText('esc')
  await sleep(500)
  expect((await T(h)).notifications).toHaveLength(0)
})

test('Back is labelled by where it goes: a notification from another tab, and Claude opened from Settings', async () => {
  h = await launchWith({ setup: (f) => mkdirSync(join(f.tmp, 'claude-home')) })
  const c = await api.startWorking(h, 'alpha', 'elsewhere')
  await tab(h, 'Projects')
  await api.write(h, c.id, ':perm\n')
  await expect.poll(async () => (await T(h)).notifications.length).toBe(1)
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.notifications[0].click())
  await expect(h1()).toHaveText('elsewhere')
  await h.page.getByRole('button', { name: /^All projects/ }).click()
  await expect(h1()).toHaveText('Projects')
  await h.page.getByRole('button', { name: 'Settings' }).click()
  await h.page.getByRole('button', { name: 'Open Claude' }).click()
  await h.page.getByRole('main').getByRole('button', { name: /^Settings/ }).click()
  await expect(h1()).toHaveText('Settings')
})

test('AC22 tray title counts Needs an answer and Finished and is empty at 0', async () => {
  h = await launchWith({})
  expect((await T(h)).trayTitle).toBe('')
  const a = await api.startWorking(h, 'alpha', 'one')
  const b = await api.startWorking(h, 'Beta', 'two')
  await api.write(h, a.id, ':perm\n')
  await expect.poll(async () => (await T(h)).trayTitle).toBe('1')
  await api.write(h, b.id, ':stop\n')
  await expect.poll(async () => (await T(h)).trayTitle).toBe('2')
  await api.write(h, a.id, ':work\n')
  await api.write(h, b.id, ':work\n')
  await expect.poll(async () => (await T(h)).trayTitle).toBe('')
})

// AC23: forged messages straight at the app's socket
const send = (path: string, payload: Buffer | string) => new Promise<void>((resolve) => {
  const s = createConnection(path)
  s.on('error', () => resolve())
  s.on('close', () => resolve())
  s.on('connect', () => { s.write(payload, () => s.end()) })
})

test('AC23 forged socket messages change no status (control: a well-formed one does)', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'forge')
  const sock = `${h.userData}/ac.sock`
  const evt = (e: string, extra: object = {}) => JSON.stringify({ hook_event_name: e, ...extra })
  const status = async () => (await api.chats(h))[0].status
  const forged: Array<[string, Buffer | string]> = [
    ['unknown chat id', `00000000-0000-4000-8000-000000000000\n${evt('Stop')}`],
    ['not a uuid', `not-a-uuid\n${evt('Stop')}`],
    ['no newline / no id line', evt('Stop')],
    ['bad JSON', `${c.id}\n{"hook_event_name": "Stop"`],
    ['JSON array', `${c.id}\n[1,2]`],
    ['event off the allowlist', `${c.id}\n${evt('SessionStart')}`],
    ['SubagentStop', `${c.id}\n${evt('SubagentStop')}`],
    ['missing event', `${c.id}\n{}`],
    ['over 1 MiB', Buffer.from(`${c.id}\n${evt('Stop', { pad: 'x'.repeat(1024 * 1024 + 10) })}`)],
    ['unlisted notification type', `${c.id}\n${evt('Notification', { notification_type: 'auth_success' })}`]
  ]
  for (const [, p] of forged) await send(sock, p)
  await sleep(600)
  expect(await status()).toBe('working')
  expect((await T(h)).notifications).toHaveLength(0)
  // control
  await send(sock, `${c.id}\n${evt('Stop')}`)
  await expect.poll(status).toBe('needs_you')
  await send(sock, `${c.id}\n${evt('UserPromptSubmit')}`)
  await expect.poll(status).toBe('working')
  // a hook for an ended chat is dropped
  await h.page.evaluate((i) => window.agentControl.endChat(i), c.id)
  await send(sock, `${c.id}\n${evt('Stop')}`)
  await sleep(300)
  expect(await api.chats(h)).toHaveLength(0)
})

test('unnamed chat takes the session title after :title; a named chat keeps its name', async () => {
  h = await launchWith({})
  const u = await api.start(h, 'alpha')
  const n = await api.start(h, 'alpha', 'my name')
  await expect(card(h, 'New chat')).toBeVisible()
  await api.write(h, n.id, ':title Other\n')
  await api.write(h, u.id, ':title Fix login bug\n')
  await expect(card(h, 'Fix login bug')).toBeVisible()
  await sleep(500)
  expect((await api.chats(h)).map((c) => c.title).sort()).toEqual(['Fix login bug', 'my name'])
})
