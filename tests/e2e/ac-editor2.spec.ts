import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { alive, closeApp, expandPanel, launchWith, newChatIn, T, tab, type Harness } from './helpers'

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' })

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

const guest = (h: Harness) => h.app.evaluate(async ({ webContents }) => {
  const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')
  return g ? { url: g.getURL(), title: await g.executeJavaScript('document.title') } : null
})

test('git: Publish Branch then Push after a new commit (local bare remote); detached/empty states', async () => {
  let bare = ''
  h = await launchWith({
    env: GIT_ENV,
    repos: ['alpha', 'Beta', 'gamma'],
    setup: (f) => {
      bare = join(f.tmp, 'origin.git'); mkdirSync(bare); git(bare, 'init', '-q', '--bare')
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main'); writeFileSync(join(a, 'a.txt'), '1\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
      git(a, 'remote', 'add', 'origin', bare)
      // gamma: empty repo, no commits
      const g = join(f.reposRoot, 'gamma'); rmSync(join(g, '.git'), { recursive: true }); git(g, 'init', '-q', '-b', 'main')
      // Beta: detached HEAD
      const b = join(f.reposRoot, 'Beta'); rmSync(join(b, '.git'), { recursive: true })
      git(b, 'init', '-q', '-b', 'main'); writeFileSync(join(b, 'b.txt'), '1'); git(b, 'add', '-A'); git(b, 'commit', '-qm', 'b1'); git(b, 'checkout', '-q', '--detach')
    }
  })
  await tab(h, 'Projects')
  const p = h.page
  // empty repo
  await p.getByRole('button', { name: 'Open gamma', exact: true }).click()
  await expandPanel(h, 'Source control')
  await expect(p.getByText('No commits yet.')).toBeVisible()
  await expect(p.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled()
  await p.keyboard.press('Escape')
  // detached HEAD
  await p.getByRole('button', { name: 'Open Beta', exact: true }).click()
  await expandPanel(h, 'Source control')
  await expect(p.getByRole('textbox', { name: 'Commit message' })).toHaveAttribute('placeholder', 'Message (⌘Enter to commit)') // detached HEAD: no branch to name
  await expect(p.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled()
  await p.keyboard.press('Escape')

  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Source control')
  const publish = p.getByRole('button', { name: 'Publish Branch' })
  await expect(publish).toBeEnabled()
  await publish.click()
  await expect(p.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled() // published, nothing ahead
  expect(git(bare, 'log', '--format=%s', 'main').trim()).toBe('c1')

  writeFileSync(join(h.reposRoot, 'alpha', 'a.txt'), '2\n')
  const msg = p.getByRole('textbox', { name: 'Commit message' })
  await expect(p.getByRole('button', { name: 'a.txt, M' })).toBeVisible({ timeout: 10000 })
  await msg.fill('c2'); await msg.press('Meta+Enter')
  await p.getByRole('dialog').getByRole('button', { name: 'Yes' }).click() // nothing staged: stage everything and commit
  const push = p.getByRole('button', { name: 'Sync Changes 1↑' })
  await expect(push).toBeEnabled()
  await push.click()
  await p.getByRole('dialog').getByRole('button', { name: 'OK', exact: true }).click()
  await expect(p.getByRole('button', { name: 'Working…' })).toHaveCount(0)
  await expect(p.getByRole('button', { name: /^Sync Changes/ })).toHaveCount(0)
  expect(git(bare, 'log', '--format=%s', 'main').trim().split('\n')).toEqual(['c2', 'c1'])
})

test('git UI: staged+modified duplicate path and folder colours', async () => {
  h = await launchWith({
    env: GIT_ENV,
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main'); mkdirSync(join(a, 'd/e'), { recursive: true }); mkdirSync(join(a, 'only'))
      writeFileSync(join(a, 'a.txt'), '1'); writeFileSync(join(a, 'd/e/x.txt'), '1'); writeFileSync(join(a, 'd/y.txt'), '1'); writeFileSync(join(a, 'only/z.txt'), '1')
      git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
      writeFileSync(join(a, 'a.txt'), '2'); git(a, 'add', 'a.txt'); writeFileSync(join(a, 'a.txt'), '3')
      writeFileSync(join(a, 'd/e/x.txt'), '2')              // modified, nested
      writeFileSync(join(a, 'only/new.txt'), 'n')            // untracked -> folder green
      rmSync(join(a, 'only/z.txt'))                          // deleted
    }
  })
  await tab(h, 'Projects')
  const errs: string[] = []
  h.page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.text()) })
  await h.page.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files'); await expandPanel(h, 'Source control')
  await expect(h.page.getByRole('button', { name: 'a.txt, M' })).toHaveCount(2)
  await expect(h.page.getByRole('group', { name: 'Staged Changes' }).getByRole('button', { name: 'a.txt, M, staged', exact: true })).toBeVisible()
  await expect(h.page.getByRole('group', { name: 'Changes', exact: true }).getByRole('button', { name: 'a.txt, M', exact: true })).toBeVisible()
  await expect(h.page.getByRole('button', { name: 'Commit', exact: true })).toBeVisible()
  const tree = h.page.getByRole('tree')
  await expect(tree.getByRole('treeitem', { name: 'd', exact: true })).toHaveClass(/git-mod/)
  await expect(tree.getByRole('treeitem', { name: 'only', exact: true })).toHaveClass(/git-add/) // untracked beats deleted
  await expect(tree.getByRole('treeitem', { name: 'a.txt' })).toHaveClass(/git-mod/)
  const col = (n: string) => tree.getByRole('treeitem', { name: n, exact: true }).evaluate((e) => getComputedStyle(e).color)
  const [m, ad, d] = [await col('d'), await col('only'), await col('a.txt')]
  expect(m).toBe(d); expect(m).not.toBe(ad)
  expect(errs.filter((e) => /key/i.test(e))).toEqual([]) // duplicate React keys would warn here
})

test('preview: highlight colour, svg, >10MB image stays binary, Esc', async () => {
  h = await launchWith({
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha')
      writeFileSync(join(a, 'app.ts'), 'const x: number = 1 // hi\n')
      writeFileSync(join(a, 'v.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><script>alert(1)</script><rect width="4" height="4"/></svg>')
      writeFileSync(join(a, 'big.png'), Buffer.alloc(10 * 1024 * 1024 + 1, 1))
    }
  })
  await tab(h, 'Projects')
  const p = h.page
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  const tree = p.getByRole('tree')
  await tree.getByRole('treeitem', { name: 'app.ts' }).click()
  const kw = p.locator('pre.code span.hljs-keyword')
  await expect(kw).toHaveText('const')
  await p.waitForTimeout(600)
  const [c1, c2] = [await kw.evaluate((e) => getComputedStyle(e).color), await p.locator('pre.code').evaluate((e) => getComputedStyle(e).color)]
  expect(c1).not.toBe(c2)
  await p.screenshot({ path: join(h.tmp, 'hl.png') })
  console.log('SHOT', join(h.tmp, 'hl.png'), c1, c2)
  await p.keyboard.press('Escape')
  await expect(p.locator('pre.code')).toHaveCount(0)
  await tree.getByRole('treeitem', { name: 'v.svg' }).click()
  await expect(p.locator('img.pimg')).toHaveAttribute('src', /^data:image\/svg\+xml;base64,/)
  await tree.getByRole('treeitem', { name: 'big.png' }).click()
  await expect(p.locator('img.pimg')).toHaveCount(0)
  await expect(p.locator('.preview .note')).toBeVisible()
  await expect(p.getByRole('button', { name: 'Close preview' })).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(p.locator('.preview')).toHaveCount(0)
  // caret rotation closed -> open
  const d = tree.getByRole('treeitem', { name: 'src' })
  if (await d.count()) { /* alpha fixture has no src */ }
})

test('browser: webview loads agent-file under the CSP; bad URLs refused; scheme only on the browser session', async () => {
  h = await launchWith({
    setup: (f) => { writeFileSync(join(f.reposRoot, 'alpha', 'page.html'), '<!doctype html><title>guest-ok</title><body>hi</body>') }
  })
  await tab(h, 'Projects')
  const p = h.page
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  await p.getByRole('tree').getByRole('treeitem', { name: 'page.html' }).click()
  await p.getByRole('button', { name: 'Open in browser' }).click()
  const addr = p.getByRole('textbox', { name: 'Address' })
  await expect(addr).toHaveValue(/^agent-file:\/\/[0-9a-f]{16}\/page\.html$/)
  await expect.poll(() => guest(h), { timeout: 10000 }).toMatchObject({ title: 'guest-ok' })
  expect((await guest(h))!.url).toMatch(/^agent-file:\/\/[0-9a-f]{16}\/page\.html/)

  // refused URLs: file:// and other schemes with // are refused outright
  await addr.fill('file:///etc/passwd'); await addr.press('Enter')
  await addr.fill('ftp://x.test/'); await addr.press('Enter')
  await p.waitForTimeout(500)
  expect((await guest(h))!.url).toMatch(/^agent-file:/)
  // javascript: has no // so it is treated as a host and goes to https, never a javascript: URL
  await addr.fill('javascript:alert(document.title)'); await addr.press('Enter')
  await p.waitForTimeout(1500)
  expect((await guest(h))?.url ?? '').not.toMatch(/^javascript:/)
  // a guest navigating to file:// is blocked by the main-process gate
  const own = await addr.inputValue()
  await addr.fill(own); await addr.press('Enter')
  await expect.poll(async () => (await guest(h))?.title).toBe('guest-ok')
  const blocked = await h.app.evaluate(async ({ webContents }) => {
    const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')!
    await g.executeJavaScript(`location.href='file:///etc/hostname'`).catch(() => {})
    await new Promise((r) => setTimeout(r, 800))
    return g.getURL()
  })
  expect(blocked).toMatch(/^agent-file:/)
  // path traversal and unknown root
  const codes = await h.app.evaluate(async ({ webContents }) => {
    const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')!
    return g.executeJavaScript(`Promise.all(['/..%2F..%2Fetc%2Fhosts','agent-file://nope/page.html','/.git/config'].map(u=>fetch(u).then(r=>r.status).catch(()=>'err')))`)
  })
  expect(codes[0]).toBe(404); expect(codes[2]).toBe(404); expect(codes[1]).toMatch(/404|err/) // cross-origin host is a CORS error

  const handled = await h.app.evaluate(({ session }) => ({
    def: session.defaultSession.protocol.isProtocolHandled('agent-file'),
    web: session.fromPartition('persist:browser').protocol.isProtocolHandled('agent-file')
  }))
  expect(handled).toEqual({ def: false, web: true })
  // the main renderer cannot fetch it (not handled + CSP)
  const r = await p.evaluate(() => fetch('agent-file://0123456789abcdef/page.html').then((x) => x.status).catch(() => 'blocked'))
  expect(r).toBe('blocked')
  // fileUrl refuses a non-file / escape
  expect(await p.evaluate(() => window.agentControl.fileUrl('default', 'alpha', '../beta/x'))).toBeNull()
  expect(await p.evaluate(() => window.agentControl.fileUrl('default', 'alpha', '.git/config'))).toBeNull()
})

test('Esc in commit box / URL box only blurs; Project/Browser tab switch keeps the chat terminal alive', async () => {
  h = await launchWith({
    env: GIT_ENV,
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main'); writeFileSync(join(a, 'a.txt'), '1'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
    }
  })
  const p = h.page
  await newChatIn(h, 'alpha', undefined, 'my chat')
  await expect(p.getByRole('tab', { name: 'Chats' })).toBeVisible()
  const pids = await T(h).then((t) => Object.values(t.pids))
  expect(pids).toHaveLength(1)
  await p.getByRole('tab', { name: 'Browser' }).click()
  await p.getByRole('textbox', { name: 'Address' }).focus()
  await p.keyboard.press('Escape')
  await expect(p.getByRole('tab', { name: 'Browser' })).toBeVisible() // still in the chat view, not Back
  await expect(p.getByRole('textbox', { name: 'Address' })).not.toBeFocused()
  await p.getByRole('tab', { name: 'Chats' }).click()
  await expandPanel(h, 'Source control')
  const box = p.getByRole('textbox', { name: 'Commit message' })
  await box.focus(); await box.fill('x'); await p.keyboard.press('Escape')
  await expect(box).not.toBeFocused()
  await expect(p.getByRole('tab', { name: 'Chats' })).toBeVisible()
  // the chat-name box does the same, and the half-written commit message survives leaving the project
  const name = p.getByRole('textbox', { name: 'Chat name' })
  await name.fill('half a na'); await name.press('Escape')
  await expect(name).not.toBeFocused()
  await expect(name).toHaveValue('half a na')
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Source control')
  await expect(p.getByRole('textbox', { name: 'Commit message' })).toHaveValue('x')
  await p.getByRole('tab', { name: 'Chats' }).click()
  expect(alive(pids[0])).toBe(true)
  await expect(p.locator('.xterm').first()).toBeVisible()
})

test('left pane stacks Source control directly under Files', async () => {
  h = await launchWith({
    env: GIT_ENV,
    repos: ['alpha'],
    setup: (f) => {
      const a = join(f.reposRoot, 'alpha'); rmSync(join(a, '.git'), { recursive: true })
      git(a, 'init', '-q', '-b', 'main'); writeFileSync(join(a, 'a.txt'), '1\n'); git(a, 'add', '-A'); git(a, 'commit', '-qm', 'c1')
    }
  })
  await tab(h, 'Projects')
  const p = h.page
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  const box = async (sel: string) => (await p.locator(sel).boundingBox())!
  const sc = () => box('.gitpanel .ghead')
  const shot = (n: string) => p.screenshot({ path: `test-results/stack-${n}.png` })
  const setPanel = async (name: 'Files' | 'Source control', open: boolean) => {
    const b = p.getByRole('button', { name, exact: true })
    if ((await b.getAttribute('aria-expanded')) !== String(open)) await b.click()
  }
  const page_settle = () => p.waitForTimeout(500)
  const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(4)
  const bottom = async () => { const r = await box('.pane.files'); return r.y + r.height }

  await setPanel('Files', false) // Files starts open
  await page_settle()
  await shot('both-closed')
  const fh0 = await box('.filesbody .ghead'); let s = await sc()
  expect(Math.abs(s.y - (fh0.y + fh0.height))).toBeLessThan(40)
  await setPanel('Files', true); await page_settle(); await shot('files-open')
  const rows = await p.locator('.filesbody .titem').last().boundingBox(); s = await sc()
  expect(s.y - (rows!.y + rows!.height)).toBeLessThan(40)
  expect(s.y + s.height + 40).toBeLessThan(await bottom())
  await setPanel('Source control', true); await page_settle(); await shot('both-open')
  const fb = await box('.filesbody'); near(fb.height, 280)
  const gp = await box('.gitpanel'); near(gp.y + gp.height, await bottom())
  await setPanel('Files', false); await setPanel('Source control', true); await page_settle(); await shot('sc-open')
  const fh = await box('.filesbody .ghead'); s = await sc()
  expect(s.y - (fh.y + fh.height)).toBeLessThan(40)
})

test('browser full screen: button fills the window; Esc from the app or from inside the page restores it without going Back', async () => {
  h = await launchWith({ setup: (f) => { writeFileSync(join(f.reposRoot, 'alpha', 'page.html'), '<!doctype html><title>guest-ok</title><body>hi</body>') } })
  await tab(h, 'Projects')
  const p = h.page
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  await p.getByRole('tree').getByRole('treeitem', { name: 'page.html' }).click()
  await p.getByRole('button', { name: 'Open in browser' }).click()
  await expect.poll(() => guest(h), { timeout: 10000 }).toMatchObject({ title: 'guest-ok' })
  const win = () => p.evaluate(() => [window.innerWidth, window.innerHeight])
  const box = async () => { const b = (await p.locator('.browser').boundingBox())!; return [Math.round(b.width), Math.round(b.height)] }

  await p.getByRole('button', { name: 'Full screen', exact: true }).click()
  await expect.poll(box).toEqual(await win())
  await p.keyboard.press('Escape') // focus is in the app
  await expect(p.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible()
  await expect(p.getByRole('tab', { name: 'Browser' })).toBeVisible() // not Back

  await p.getByRole('button', { name: 'Full screen', exact: true }).click()
  await expect(p.getByRole('button', { name: 'Exit full screen' })).toBeVisible()
  await h.app.evaluate(({ webContents }) => {
    const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')!
    g.focus(); g.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  })
  await expect(p.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible()
  await expect(p.getByRole('tab', { name: 'Browser' })).toBeVisible()

  await p.getByRole('button', { name: 'Full screen', exact: true }).click()
  await p.getByRole('button', { name: 'Exit full screen' }).click()
  await expect(p.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible()
})

test('browser: blob:/data: subframes render (artifact viewers); a web page still cannot frame agent-file', async () => {
  const frames = '<!doctype html><iframe srcdoc="<p>SRCDOC-OK</p>"></iframe><iframe id=b></iframe><iframe src="data:text/html,<p>DATA-OK</p>"></iframe>'
    + "<script>document.getElementById('b').src = URL.createObjectURL(new Blob(['<p>BLOB-OK</p>'], { type: 'text/html' }))</script>"
  h = await launchWith({ setup: (f) => { writeFileSync(join(f.reposRoot, 'alpha', 'page.html'), '<!doctype html><body>secret</body>') } })
  let fileUrl = ''
  const srv = createServer((q, r) => {
    r.setHeader('content-type', 'text/html')
    r.end(q.url === '/frames' ? frames : `<!doctype html><iframe src="${fileUrl}"></iframe>`)
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  const frameTexts = () => h.app.evaluate(async ({ webContents }) => {
    const g = webContents.getAllWebContents().find((w) => w.getType() === 'webview')
    // a frame that is still loading may never answer; give each a moment
    const text = (f: Electron.WebFrameMain) => Promise.race([f.executeJavaScript('document.body ? document.body.innerText : ""').catch(() => ''), new Promise((r) => setTimeout(() => r(''), 500))])
    return g ? Promise.all(g.mainFrame.frames.map(text)) : []
  })
  try {
    const p = h.page
    await tab(h, 'Projects')
    await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
    await p.getByRole('tab', { name: 'Browser' }).click()
    const addr = p.getByRole('textbox', { name: 'Address' })
    await addr.fill(`${base}/frames`); await addr.press('Enter')
    await expect.poll(() => guest(h), { timeout: 10000 }).toMatchObject({ url: `${base}/frames` })
    await expect.poll(frameTexts, { timeout: 10000 }).toEqual(['SRCDOC-OK', 'BLOB-OK', 'DATA-OK'])
    fileUrl = (await p.evaluate(() => window.agentControl.fileUrl('default', 'alpha', 'page.html')))!
    await addr.fill(`${base}/framer`); await addr.press('Enter')
    await expect.poll(() => guest(h), { timeout: 10000 }).toMatchObject({ url: `${base}/framer` })
    await p.waitForTimeout(1000)
    expect(await frameTexts()).not.toContain('secret')
  } finally { srv.close() }
})

test('browser: a sign-in popup opens as a sheet on the app window, keeps its opener, and closes; target=_blank loads in place', async () => {
  const pages: Record<string, string> = {
    '/opener': `<!doctype html><title>waiting</title><a id=tab target=_blank href="/tabbed">tab</a>
      <script>addEventListener('message', (e) => { document.title = e.data })</script>`,
    '/popup': `<!doctype html><script>opener.postMessage('signed-in', '*'); setTimeout(() => close(), 300)</script>`,
    '/stay': '<!doctype html><title>sheet</title>',
    '/tabbed': '<!doctype html><title>tabbed</title>'
  }
  const srv = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(pages[q.url ?? ''] ?? '') })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  const run = (js: string) => h.app.evaluate(({ webContents }, js) => webContents.getAllWebContents().find((w) => w.getType() === 'webview')!.executeJavaScript(js, true), js)
  const windows = () => h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ url: w.webContents.getURL(), child: !!w.getParentWindow(), modal: w.isModal() })))
  h = await launchWith()
  try {
    const p = h.page
    await tab(h, 'Projects')
    await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
    await p.getByRole('tab', { name: 'Browser' }).click()
    const addr = p.getByRole('textbox', { name: 'Address' })
    await addr.fill(`${base}/opener`); await addr.press('Enter')
    await expect.poll(() => guest(h), { timeout: 10000 }).toMatchObject({ url: `${base}/opener` })
    // OAuth-style popup: posts back to its opener, then closes itself
    await run(`window.open('${base}/popup', 'signin', 'width=500,height=600'); 1`)
    await expect.poll(() => guest(h), { timeout: 10000 }).toMatchObject({ title: 'signed-in', url: `${base}/opener` })
    await expect.poll(async () => (await windows()).length, { timeout: 5000 }).toBe(1)
    // a popup that stays is a modal sheet on the app window
    await run(`window.open('${base}/stay', 'x', 'width=500,height=600'); 1`)
    await expect.poll(async () => (await windows()).find((w) => w.url.endsWith('/stay')), { timeout: 10000 }).toMatchObject({ child: true, modal: true })
    await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getParentWindow())?.close())
    await expect.poll(async () => (await windows()).length, { timeout: 5000 }).toBe(1)
    // non-web popups are refused
    await run(`window.open('file:///etc/passwd', 'y', 'width=500,height=600'); 1`)
    await p.waitForTimeout(500)
    expect(await windows()).toHaveLength(1)
    // target=_blank: same guest, no window
    await run(`document.getElementById('tab').click(); 1`)
    await expect.poll(() => guest(h), { timeout: 10000 }).toMatchObject({ title: 'tabbed' })
    expect(await windows()).toHaveLength(1)
  } finally { srv.close() }
})

test('preview: pencil edits the raw file, saves to disk, Preview shows the draft', async () => {
  h = await launchWith({ setup: (f) => { writeFileSync(join(f.reposRoot, 'alpha', 'n.md'), '# Old\n') } })
  await tab(h, 'Projects')
  const p = h.page
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await expandPanel(h, 'Files')
  await p.getByRole('tree').getByRole('treeitem', { name: 'n.md' }).click()
  await expect(p.getByRole('heading', { name: 'Old', exact: true })).toBeVisible() // exact: the Files heading holds "New folder"
  await p.getByRole('button', { name: 'Edit file' }).click()
  const box = p.getByRole('textbox', { name: 'File contents' })
  await expect(box).toHaveValue('# Old\n')
  await box.fill('# New\n')
  await expect(p.getByText('• unsaved')).toBeVisible()
  await box.press('Meta+s')
  await expect(p.getByText('• unsaved')).toHaveCount(0)
  expect(readFileSync(join(h.reposRoot, 'alpha', 'n.md'), 'utf8')).toBe('# New\n')
  await p.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(p.getByRole('heading', { name: 'New', exact: true })).toBeVisible()
})
