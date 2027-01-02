import { expect, test } from '@playwright/test'
import { mkdirSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { alive, api, card, closeApp, launchWith, refocus, sleep, startUI, stubLog, sessions, T, ROOT, tab, type Harness, newChatIn } from './helpers'

let h: Harness
test.afterEach(async () => { await closeApp(h) })

const h1 = () => h.page.getByRole('heading', { level: 1 })
const term = () => h.page.getByRole('group', { name: 'Embedded claude terminal' })
const open = (title: string | RegExp) => card(h, title).getByRole('button', { name: title }).first()
const gone = async (pid: number) => { for (let i = 0; i < 30; i++) { if (!alive(pid)) return true; await sleep(100) } return false }
const winVisible = () => h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())

test('AC24 End on a Needs an answer row kills the pty, removes the card, drops counts and withdraws the notification', async () => {
  h = await launchWith({})
  const c = await api.startWorking(h, 'alpha', 'end me')
  await api.write(h, c.id, ':perm\n')
  await expect(card(h, 'end me')).toContainText('Needs permission')
  await expect.poll(async () => (await T(h)).trayTitle).toBe('1')
  const pid = (await T(h)).pids[c.id]
  expect(alive(pid)).toBe(true)
  await card(h, 'end me').getByRole('button', { name: 'End', exact: true }).click()
  expect(await gone(pid)).toBe(true)
  await expect(card(h, 'end me')).toHaveCount(0)
  await expect(h.page.getByText('No chats open')).toBeVisible()
  await expect(h1()).toHaveText('Nothing needs an answer')
  await expect(h.page.getByRole('button', { name: 'Open alpha', exact: true })).toHaveText('alpha')
  await expect.poll(async () => (await T(h)).trayTitle).toBe('')
  expect((await T(h)).notifications[0].withdrawn).toBe(true)
})

test('AC24b End chat in the view does the same and returns to the board with focus on the h1', async () => {
  h = await launchWith({})
  const c = await api.start(h, 'alpha', 'end in view')
  const pid = (await T(h)).pids[c.id]
  await open('end in view').click()
  await h.page.getByRole('button', { name: 'End chat' }).click()
  await expect(h.page.locator('#board-h1')).toBeFocused()
  expect(await gone(pid)).toBe(true)
  expect(await api.chats(h)).toHaveLength(0)
  await expect(h.page.getByText('No chats open')).toBeVisible()
})

test('AC25 :exit 0 removes the chat and leaves the view; :exit 3 keeps an Exited card, notifies, read-only scrollback, Dismiss', async () => {
  h = await launchWith({})
  const z = await api.start(h, 'alpha', 'zero')
  await open('zero').click()
  await expect(h1()).toHaveText('zero')
  await api.write(h, z.id, ':exit 0\n')
  await expect(h.page.locator('#board-h1')).toBeFocused()
  expect(await api.chats(h)).toHaveLength(0)

  const c = await api.start(h, 'alpha', 'three')
  await api.write(h, c.id, ':exit 3\n')
  await expect(card(h, 'three')).toContainText('CrashedExit code 3')
  await expect(h1()).toHaveText('1 chat needs an answer')
  await expect.poll(async () => (await T(h)).notifications.map((n) => n.title)).toEqual(['alpha chat crashed'])
  await expect.poll(async () => (await T(h)).trayTitle).toBe('1')
  await open('three').click()
  await expect(h1()).toHaveText('three')
  await expect(h.page.getByText('This chat exited (code 3).')).toBeVisible()
  await expect(term()).toContainText('stub claude ready')
  await term().click()
  await h.page.keyboard.type('nope')
  await sleep(300)
  expect((await api.scrollback(h, c.id)).data).not.toContain('echo: nope')
  await h.page.getByRole('button', { name: 'Dismiss' }).click()
  await expect(h.page.locator('#board-h1')).toBeFocused()
  expect(await api.chats(h)).toHaveLength(0)
  const d = await api.start(h, 'alpha', 'four')
  await api.write(h, d.id, ':exit 1\n')
  await card(h, 'four').getByRole('button', { name: 'Dismiss' }).click()
  await expect(card(h, 'four')).toHaveCount(0)
})

test('AC26 no claude on PATH: banner, every new-chat control disabled; adding it and refocusing clears it', async () => {
  let bin = ''
  h = await launchWith({
    path: (f) => { bin = join(f.tmp, 'bin'); mkdirSync(bin); return `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` }
  })
  await expect(h.page.getByRole('alert').filter({ hasText: "claude isn't on your PATH. Install Claude Code, then come back to this window." })).toBeVisible()
  await expect(h.page.getByRole('combobox', { name: 'Project' })).toBeDisabled()
  await expect(h.page.getByRole('textbox', { name: 'Chat name' })).toBeDisabled()
  await expect(h.page.getByRole('button', { name: /Start chat/ })).toBeDisabled()
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click() // opening still works
  await expect(sessions(h).getByRole('button', { name: 'New chat in alpha' })).toBeDisabled()
  await expect(sessions(h).getByRole('textbox', { name: 'Chat name' })).toBeDisabled()
  await tab(h, 'Chats')
  expect(await h.page.evaluate(() => window.agentControl.startChat('default', 'alpha'))).toMatchObject({ ok: false, error: { code: 'CLAUDE_MISSING' } })
  symlinkSync(join(ROOT, 'tests/fixtures/claude'), join(bin, 'claude'))
  await refocus(h)
  await expect(h.page.getByText("isn't on your PATH")).toHaveCount(0)
  await expect(h.page.getByRole('button', { name: /Start chat/ })).toBeEnabled()
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expect(sessions(h).getByRole('button', { name: 'New chat in alpha' })).toBeEnabled()
})

test('AC27 socket cannot bind: "Chat status is off" banner; chat still spawns without --settings and shows as Open', async () => {
  h = await launchWith({ env: { AGENT_CONTROL_FORCE_SOCKET_FAIL: '1' } })
  await expect(h.page.getByText(/^Chat status is off: .*Chats still work, but won't show who needs an answer or send notifications\.$/)).toBeVisible()
  await startUI(h, 'alpha', 'no hooks')
  await expect.poll(() => stubLog(h).length).toBe(1)
  expect(stubLog(h)[0].argv).toEqual(['--session-id', expect.any(String)])
  await h.page.getByRole('button', { name: /All chats/ }).click()
  const w = h.page.locator('section.lane').filter({ has: h.page.getByRole('heading', { level: 2, name: /Working/ }) })
  await expect(w.locator('article').filter({ hasText: 'no hooks' })).toContainText('Open')
  await newChatIn(h, 'Beta')
  await expect.poll(() => stubLog(h).length).toBe(2)
  expect(stubLog(h)[1].argv).toEqual(['--session-id', expect.any(String)]) // no settings, no prompt
})

test('AC29 closing the window hides it; pty stays alive; tray show restores the same chats', async () => {
  h = await launchWith({})
  const c = await api.start(h, 'alpha', 'hide me')
  const pid = (await T(h)).pids[c.id]
  await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await expect.poll(winVisible).toBe(false)
  expect(alive(pid)).toBe(true)
  expect(await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.trayShow())
  await expect.poll(winVisible).toBe(true)
  expect((await api.chats(h)).map((x) => x.id)).toEqual([c.id])
  await expect(card(h, 'hide me')).toBeVisible()
  expect(alive(pid)).toBe(true)
})

test('AC30 Quit: no dialog with 0 chats; with 2 chats it asks, Cancel keeps both, Quit kills both and exits', async () => {
  h = await launchWith({})
  const a = await api.start(h, 'alpha', 'q1'); const b = await api.start(h, 'Beta', 'q2')
  const pids = Object.values((await T(h)).pids)
  expect(pids).toHaveLength(2)
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.requestQuit())
  await expect.poll(async () => (await T(h)).quitShown).toEqual(['Quit and end 2 chats?'])
  await sleep(500)
  expect(pids.every(alive)).toBe(true)
  expect((await api.chats(h)).map((x) => x.id).sort()).toEqual([a.id, b.id].sort())
  await h.app.evaluate(() => { (globalThis as any).__agentControlTest.quitDialog.answer = 'quit' })
  const closed = h.app.waitForEvent('close')
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.requestQuit())
  await closed
  for (const p of pids) expect(await gone(p)).toBe(true)
})

test('AC30b Quit with 0 chats exits immediately (default answer is cancel, so a dialog would block the exit)', async () => {
  h = await launchWith({})
  const closed = h.app.waitForEvent('close')
  await h.app.evaluate(() => (globalThis as any).__agentControlTest.requestQuit())
  await Promise.race([closed, sleep(5000).then(() => { throw new Error('app did not exit with 0 chats') })])
})

test('AC31 Open at login: calls recorded true then false; getOpenAtLogin reflects it (tray checkbox itself is native, not automatable)', async () => {
  h = await launchWith({})
  expect(await h.page.evaluate(() => window.agentControl.getOpenAtLogin())).toBe(false)
  expect(await h.page.evaluate(() => window.agentControl.setOpenAtLogin(true))).toBe(true)
  expect(await h.page.evaluate(() => window.agentControl.getOpenAtLogin())).toBe(true)
  expect(await h.page.evaluate(() => window.agentControl.setOpenAtLogin(false))).toBe(false)
  expect(await h.page.evaluate(() => window.agentControl.setOpenAtLogin('yes' as never))).toBe(false) // non-boolean ignored
  expect((await T(h)).loginItemCalls).toEqual([{ openAtLogin: true }, { openAtLogin: false }])
})

test('AC32 20 chats across 3 repos: all spawn, 20 cards, no cross-talk between ptys, ending all leaves no stubs', async () => {
  test.setTimeout(120_000)
  h = await launchWith({})
  await h.page.emulateMedia({ reducedMotion: 'reduce' }) // skip 40 view transitions
  const repos = ['alpha', 'Beta', 'gamma']
  const made = [] as Array<{ id: string; k: number }>
  for (let k = 0; k < 20; k++) made.push({ id: (await api.start(h, repos[k % 3], `chat-${k}`)).id, k })
  for (const m of made) await api.write(h, m.id, `tag-${m.k}-end\n`)
  await expect(h.page.getByRole('article')).toHaveCount(20)
  await expect(h.page.getByRole('heading', { level: 2, name: /^Not started/ })).toContainText('20')
  const pids = Object.values((await T(h)).pids)
  expect(new Set(pids).size).toBe(20)
  await expect.poll(() => stubLog(h).length).toBe(20)
  for (const m of made) {
    await card(h, new RegExp(`^chat-${m.k}$`)).getByRole('button').first().click()
    await expect(h1()).toHaveText(`chat-${m.k}`)
    await expect(term()).toContainText(`echo: tag-${m.k}-end`)
    const other = (m.k + 1) % 20
    await expect(term()).not.toContainText(`tag-${other}-end`)
    await h.page.getByRole('button', { name: /All chats/ }).click()
    await expect(h.page.getByRole('textbox', { name: 'Chat name' })).toBeVisible()
  }
  for (const m of made) await h.page.evaluate((i) => window.agentControl.endChat(i), m.id)
  await expect(h.page.getByRole('article')).toHaveCount(0)
  for (const p of pids) expect(await gone(p)).toBe(true)
})

test('AC33 security config: contextIsolation, no nodeIntegration, sandbox; renderer has no require/process; bridge is exactly the contract', async () => {
  h = await launchWith({})
  const prefs = await h.app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0].webContents as any).getLastWebPreferences())
  expect(prefs).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true })
  const r = await h.page.evaluate(() => ({
    req: typeof (window as any).require, proc: typeof (window as any).process, mod: typeof (window as any).module,
    ipc: typeof (window as any).ipcRenderer, keys: Object.keys(window.agentControl).sort()
  }))
  expect(r).toMatchObject({ req: 'undefined', proc: 'undefined', mod: 'undefined', ipc: 'undefined' })
  expect(r.keys).toEqual(['addRoot', 'answerPermission', 'answerQuestion', 'browserActive', 'browserEmulate', 'browserPoint', 'browserPointCancel', 'browserPointSend', 'browserRegister', 'browserUnregister', 'chatAgents', 'chatCommands', 'chatFiles', 'chatSubagents', 'cloneGitHubRepo', 'copyDiff', 'copyEntryPath', 'createEntry', 'discardCopy', 'dismissChat', 'dismissResumable', 'dismissSuggestion', 'endChat', 'fileUrl', 'fixConflict', 'getAppState', 'getChrome', 'getNewChat', 'getNewSubagent', 'getOpenAtLogin', 'getProjectDocs', 'getSettings', 'getShowBrowser', 'getUsage', 'gitCommit', 'gitCommitFiles', 'gitCounts', 'gitDiff', 'gitDiffAll', 'gitDiscard', 'gitFetch', 'gitIgnore', 'gitLog', 'gitPull', 'gitPush', 'gitShow', 'gitStage', 'gitStatus', 'gitSync', 'gitUnstage', 'handOff', 'killTerminal', 'listChats', 'listCopies', 'listDir', 'listEntryItems', 'listFiles', 'listGitHubRepos', 'listResumable', 'listRoots', 'listSuggestions', 'listTerminals', 'mergeCopy', 'moveEntries', 'newTerminal', 'onAppStateChanged', 'onBrowserEnsure', 'onBrowserEscape', 'onBrowserOpen', 'onChatCommandsChanged', 'onChatEnded', 'onChatFilesChanged', 'onChatSubagentsChanged', 'onChatsChanged', 'onCopiesChanged', 'onHandedOff', 'onOpenChat', 'onPtyData', 'onResumableChanged', 'onRunChanged', 'onSettingsChanged', 'onSuggestionsChanged', 'onTerminalExited', 'onUsageChanged', 'openEntry', 'openTerminal', 'pathForFile', 'pauseChat', 'pauseIdle', 'ptyResize', 'ptyScrollback', 'ptyWrite', 'readFile', 'refresh', 'removeRoot', 'renameEntry', 'renameTerminal', 'resolveTerminalLink', 'resumeChat', 'revealEntry', 'runRestart', 'runStart', 'runState', 'runStop', 'sendToChat', 'setAgent', 'setChrome', 'setEntryFolder', 'setModel', 'setNewSubagent', 'setOpenAtLogin', 'setSetting', 'setShowBrowser', 'setUpCopy', 'setViewedChat', 'startChat', 'startSuggestion', 'trashEntries', 'undoEnd', 'writeFile'])
})
