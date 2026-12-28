// Benchmark: node optimize/bench.cjs [runs=5] [--profile <dir>] [--memory]   (build first: npx electron-vite build)
// --memory: memory of the app's own processes (not claude's) idle, with 1 and 8 chats of full history, and after opening a chat 20 times; with --profile, heap snapshots too.
// Starts the built app under test mode with throwaway data and a fake claude/login shell. Never touches real chats, repos or ~/.claude.
const fs = require('fs'), os = require('os'), path = require('path')
const ROOT = path.resolve(__dirname, '..')
if (process.versions.electron) inApp(); else runner()

// ---- runner (plain node)
function fixtures() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bench-')))
  const w = (f, s, mode) => { f = path.join(tmp, f); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s, { mode }) }
  const para = (n) => Array.from({ length: n }, (_, i) => `## Part ${i}\n\nSome **prose** about part ${i} with \`code\`, a [link](https://example.com) and a list:\n\n- one\n- two\n\n\`\`\`ts\nconst x${i} = ${i}\n\`\`\`\n`).join('\n')
  // sizes follow the real repos: 11 of them, docs mostly 8-70 KB, one of 330 KB
  for (let i = 0; i < 11; i++) {
    w(`repos/r${i}/README.md`, `# r${i}\n\nWhat repo ${i} is.\n\n${para(i === 0 ? 60 : 40)}`)
    w(`repos/r${i}/CLAUDE.md`, `# r${i}\n\nWhat repo ${i} is.\n\n${para(i === 1 ? 2000 : 150)}`)
    w(`repos/r${i}/docs/decisions.md`, Array.from({ length: 200 }, (_, k) => `- 2026-01-01 — decision ${k} ${'x'.repeat(120)}`).join('\n'))
    require('child_process').execFileSync('git', ['init', '-q', path.join(tmp, `repos/r${i}`)])
  }
  // login shell: sleeps as long as the real one takes (0.80 s median, measured 2026-12-26), then runs the app's command; logs each start
  w('bin/sh-login', `#!/bin/sh\necho x >> "${tmp}/shells"\nsleep ${process.env.BENCH_SHELL_S || '0.8'}\nexec /bin/sh -c "$2"\n`, 0o755)
  // fake claude: 2.2M characters of coloured output (more than the scrollback cap), then END-MARK
  w('bin/claude', `#!/usr/bin/env node
if (process.argv[2] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
let s = ''; for (let i = 0; s.length < 2200000; i++) s += '\\x1b[3' + (i % 8) + 'm' + i + '\\x1b[0m the quick brown fox jumps over src/main/file' + i + '.ts:12 and on\\r\\n'
process.stdout.write(s + 'END-MARK\\r\\n'); process.stdin.resume()
`, 0o755)
  return tmp
}
function runner() {
  const { spawnSync } = require('child_process')
  const runs = Number(process.argv[2]) || 5
  const pi = process.argv.indexOf('--profile')
  const all = []
  for (let i = -1; i < runs; i++) { // the first is a warm-up
    const tmp = fixtures()
    const env = { ...process.env, NODE_ENV: 'test', BENCH_TMP: tmp, BENCH_T0: String(Date.now()), SHELL: path.join(tmp, 'bin/sh-login'), PATH: `${tmp}/bin:${process.env.PATH}`,
      AGENT_CONTROL_REPOS_ROOT: `${tmp}/repos`, AGENT_CONTROL_HQ_DIR: `${tmp}/hq`, AGENT_CONTROL_CLAUDE_DIR: `${tmp}/claude`, AGENT_CONTROL_SHELL_ENV: 'capture',
      AGENT_CONTROL_TERMINAL_SHELL: '/bin/sh', AGENT_CONTROL_GH: path.join(ROOT, 'tests/fixtures/gh-bin/gh') }
    delete env.ELECTRON_RUN_AS_NODE
    if (process.argv.includes('--memory')) env.BENCH_MEM = '1'
    if (pi > 0 && i === runs - 1) env.BENCH_PROFILE = path.resolve(process.argv[pi + 1])
    const r = spawnSync(require(path.join(ROOT, 'node_modules/electron')), [__filename, `--user-data-dir=${tmp}/ud`], { env, encoding: 'utf8', timeout: 90_000 })
    let m
    try { m = JSON.parse(fs.readFileSync(`${tmp}/result.json`, 'utf8')) } catch { console.error(r.stdout, r.stderr, r.signal); process.exit(1) }
    if (m.error) { console.error(m.error, r.stderr); process.exit(1) }
    m['login shells started (count)'] = fs.readFileSync(`${tmp}/shells`, 'utf8').trim().split('\n').length
    fs.rmSync(tmp, { recursive: true, force: true }) // made above, by this run
    if (i >= 0) all.push(m)
  }
  const r1 = (x) => Math.round(x * 10) / 10
  const med = (a) => a.sort((x, y) => x - y)[a.length >> 1]
  for (const k of Object.keys(all[0])) { const v = all.map((m) => m[k]); console.log(`${k.padEnd(46)} ${String(r1(med(v))).padStart(7)}   (${r1(Math.min(...v))}-${r1(Math.max(...v))})`) }
}

// ---- inside Electron
function inApp() {
  const { app } = require('electron')
  const { performance } = require('perf_hooks')
  const out = { }, T0 = Number(process.env.BENCH_T0), P = process.env.BENCH_PROFILE, tmp = process.env.BENCH_TMP
  const mark = (k, t = Date.now()) => { out[k] = t - T0 }
  const done = () => { fs.writeFileSync(`${tmp}/result.json`, JSON.stringify(out)); globalThis.__agentControlTest.quitDialog.answer = 'quit'; app.quit() }
  mark('launch: Electron runs our code')
  app.getAppPath = () => ROOT
  let ins
  if (P) { fs.mkdirSync(P, { recursive: true }); ins = new (require('inspector').Session)(); ins.connect(); ins.post('Profiler.enable'); ins.post('Profiler.setSamplingInterval', { interval: 200 }); ins.post('Profiler.start') }
  app.on('browser-window-created', (_e, w) => {
    mark('launch: window created')
    w.webContents.once('dom-ready', () => drive(w.webContents).catch((e) => { out.error = String(e.stack || e) }).finally(done))
  })
  require(path.join(ROOT, 'out/main/index.js'))
  mark('launch: main bundle loaded')
  app.whenReady().then(() => mark('launch: Electron ready'))

  async function drive(wc) {
    const js = (s) => wc.executeJavaScript(s, true)
    // resolves with the wall-clock time the condition first held, after the next paint
    const until = (cond) => js(`new Promise((ok) => { const t = setInterval(() => { if (${cond}) { clearInterval(t); requestAnimationFrame(() => setTimeout(() => ok(Date.now()))) } }, 2) })`)
    const cpu = async (name, fn) => {
      if (!P) return fn()
      wc.debugger.attach(); await wc.debugger.sendCommand('Profiler.enable'); await wc.debugger.sendCommand('Profiler.start')
      await fn()
      fs.writeFileSync(path.join(P, name), JSON.stringify((await wc.debugger.sendCommand('Profiler.stop')).profile)); wc.debugger.detach()
    }
    const listed = until(`document.querySelectorAll('#quick-project option').length > 0`)
    mark('launch: projects listed', await listed)
    mark('launch: Start chat usable', await until(`document.querySelector('.quick button[type=submit]') && !document.querySelector('.quick button[type=submit]').disabled`))
    const p = await js(`({ o: performance.timeOrigin, f: performance.getEntriesByName('first-contentful-paint')[0]?.startTime, n: performance.getEntriesByType('navigation')[0].domInteractive, s: performance.getEntriesByType('navigation')[0].domContentLoadedEventStart })`)
    mark('launch: page starts loading', p.o); mark('launch: first paint', p.o + p.f)
    out['launch: page script load+run (duration)'] = p.s - p.n
    const gap = (name, a, b) => { out[name] = out[`launch: ${b}`] - (a ? out[`launch: ${a}`] : 0) }
    gap('phase 1: Electron starts', null, 'Electron runs our code'); gap('phase 2: Electron gets ready', 'Electron runs our code', 'page starts loading')
    gap('phase 3: page loads, projects listed', 'page starts loading', 'projects listed'); gap('phase 4: waiting for the login shell', 'projects listed', 'Start chat usable')
    if (ins) await new Promise((r) => ins.post('Profiler.stop', (_e, x) => { fs.writeFileSync(path.join(P, 'main-launch.cpuprofile'), JSON.stringify(x.profile)); r() }))
    await new Promise((r) => setTimeout(r, 1200)) // let launch work settle

    if (process.env.BENCH_MEM) return memory(wc, js, until)
    const click = (sel, cond) => js(`(() => { window.__t = Date.now(); (${sel}).click() })()`).then(() => until(cond)).then(async (t) => t - (await js('window.__t')))
    const byName = (n) => `document.querySelector('[aria-label="${n}"]')`
    const text = (n) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('${n}'))`
    await js(`(${text('Projects')}).click()`); await until(byName('Open r0'))
    await new Promise((r) => setTimeout(r, 500))
    await cpu('open-project.cpuprofile', async () => { out['open a project: README shown'] = await click(byName('Open r0'), `document.body.innerText.includes('Part 59')`) })
    await new Promise((r) => setTimeout(r, 500))
    const end = `(document.querySelector('.xterm-rows')?.textContent ?? '').includes('END-MARK')`
    await cpu('chat-output.cpuprofile', async () => { out['chat prints 2.2M characters: all shown'] = await click(byName('New chat in r0'), end) })
    await new Promise((r) => setTimeout(r, 500))
    await js(`(${text('Chats')}).click()`); await until(`document.querySelector('article button.open') && !document.querySelector('.xterm')`)
    await new Promise((r) => setTimeout(r, 500))
    await cpu('open-chat.cpuprofile', async () => { out['open a chat with full history: end shown'] = await click(`document.querySelector('article button.open')`, end) })
  }

  // Memory of Electron's own processes (main, window, webviews, GPU, helpers) after a garbage collection. The fake claude is not counted.
  async function memory(wc, js, until) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const mins = new (require('inspector').Session)(); mins.connect()
    const mainCmd = (m, a) => new Promise((r) => mins.post(m, a, (_e, x) => r(x)))
    wc.debugger.attach()
    const snap = async (label) => {
      await sleep(800)
      await mainCmd('HeapProfiler.collectGarbage'); await wc.debugger.sendCommand('HeapProfiler.collectGarbage')
      await sleep(800)
      const m = app.getAppMetrics(), mb = (f) => m.filter(f).reduce((n, x) => n + x.memory.workingSetSize, 0) / 1024
      out[`${label}: app total (MB)`] = mb(() => true)
      out[`${label}: main process (MB)`] = mb((x) => x.type === 'Browser')
      out[`${label}: window and webviews (MB)`] = mb((x) => x.type === 'Tab')
      out[`${label}: GPU and helpers (MB)`] = mb((x) => x.type !== 'Browser' && x.type !== 'Tab')
      out[`${label}: processes (count)`] = m.length
      out[`${label}: main JS heap (MB)`] = process.memoryUsage().heapUsed / 1e6
      out[`${label}: page JS heap (MB)`] = (await wc.debugger.sendCommand('Runtime.getHeapUsage')).usedSize / 1e6
      out['peak: app total (MB)'] = Math.max(out['peak: app total (MB)'] || 0, m.reduce((n, x) => n + x.memory.peakWorkingSetSize, 0) / 1024)
    }
    const heap = async (name) => {
      if (!P) return
      const chunks = []; const on = (_e, m, p) => { if (m === 'HeapProfiler.addHeapSnapshotChunk') chunks.push(p.chunk) }
      wc.debugger.on('message', on); await wc.debugger.sendCommand('HeapProfiler.takeHeapSnapshot', { reportProgress: false }); wc.debugger.off('message', on)
      fs.writeFileSync(path.join(P, `page-${name}.heapsnapshot`), chunks.join(''))
      require('v8').writeHeapSnapshot(path.join(P, `main-${name}.heapsnapshot`))
    }
    const press = (sel) => js(`(${sel}).click()`)
    const byName = (n) => `document.querySelector('[aria-label="${n}"]')`
    const text = (n) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('${n}'))`
    const end = `(document.querySelector('.xterm-rows')?.textContent ?? '').includes('END-MARK')`
    const chatIn = async (n) => {
      await press(text('Projects')); await until(byName(`Open r${n}`))
      await press(byName(`Open r${n}`)); await until(`${byName(`New chat in r${n}`)} && !document.querySelector('.xterm')`)
      await press(byName(`New chat in r${n}`)); await until(end)
    }
    await snap('idle')
    await chatIn(0); await snap('1 chat')
    for (let n = 1; n < 8; n++) await chatIn(n)
    await snap('8 chats')
    const reopen = async () => {
      await press(text('Chats')); await until(`document.querySelector('article button.open') && !document.querySelector('.xterm')`)
      await press(`document.querySelector('article button.open')`); await until(end)
    }
    await reopen(); await snap('8 chats, one opened 1 time'); await heap('opened-1')
    for (let n = 0; n < 20; n++) await reopen()
    await snap('8 chats, one opened 21 times'); await heap('opened-21')
    out['growth per extra chat (MB)'] = (out['8 chats: app total (MB)'] - out['1 chat: app total (MB)']) / 7
    out['growth per reopen: page JS heap (MB)'] = (out['8 chats, one opened 21 times: page JS heap (MB)'] - out['8 chats, one opened 1 time: page JS heap (MB)']) / 20
    wc.debugger.detach()
  }
}
