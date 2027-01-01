import { expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp, launchWith, tab, type Harness } from './helpers'

let h: Harness
test.afterEach(async () => { if (h) await closeApp(h) })

// specs/round-five.md D2, QA edges: each line is its own element now, so copying, a terminal link's :line mark and find must still work on the file's text.
const CODE = 'const a = 1\n\n/* one\n   two (a.b) */\n\n\nconst s = `x\ny`\nexport { a, s }'

test('D2: a highlighted file copies exactly, path:line marks that line, and find takes regex-looking input as text', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ac-home-'))) // never the user's zsh profile
  writeFileSync(join(home, '.zshrc'), "PS1='$ '\n")
  h = await launchWith({
    env: { AGENT_CONTROL_TERMINAL_SHELL: '/bin/zsh', HOME: home, ZDOTDIR: '' },
    setup: (f) => { mkdirSync(join(f.reposRoot, 'alpha', 'notes')); writeFileSync(join(f.reposRoot, 'alpha', 'notes', 'c.ts'), CODE) }
  })
  const p = h.page
  await tab(h, 'Projects')
  await p.getByRole('button', { name: 'Open alpha', exact: true }).click()
  await p.getByRole('tab', { name: 'Terminal' }).click()
  const term = p.getByRole('group', { name: 'Terminal in alpha' })
  await expect(term.locator('.xterm-rows')).toContainText('$')
  await term.click()
  await p.keyboard.type('echo notes/c.ts:7\n')
  const row = term.locator('.xterm-rows > div').filter({ hasText: /^notes\/c\.ts:7\s*$/ }).first()
  await expect(row).toBeVisible()
  const bb = (await row.boundingBox())!
  await expect.poll(async () => { // xterm finds links on hover, then the click activates
    await p.mouse.move(bb.x + 15, bb.y + bb.height / 2)
    await p.mouse.move(bb.x + 25, bb.y + bb.height / 2)
    await p.waitForTimeout(200)
    await p.mouse.click(bb.x + 25, bb.y + bb.height / 2)
    return p.locator('[data-preview] .ppath').count()
  }).toBe(1)

  const code = p.locator('[data-preview] pre.code')
  await expect(code.locator('.ln')).toHaveCount(CODE.split('\n').length)
  await expect(code.locator('.codeline')).toBeVisible()
  const line = (await code.locator('.ln').nth(6).boundingBox())!, mark = (await code.locator('.codeline').boundingBox())!
  expect(Math.abs(mark.y - line.y), `mark at ${mark.y}, line 7 at ${line.y}`).toBeLessThan(5)
  expect(mark.height).toBeLessThan(line.height * 1.5)

  const copied = await code.evaluate((el) => { const s = getSelection()!; s.selectAllChildren(el.querySelector('code')!); return s.toString() })
  expect(copied).toBe(CODE)
  // part of a file, across a highlighted comment and blank lines
  const part = await code.evaluate((el) => {
    const ln = el.querySelectorAll('.ln'), r = document.createRange(), s = getSelection()!
    r.setStartBefore(ln[2]); r.setEndAfter(ln[5]); s.removeAllRanges(); s.addRange(r); return s.toString()
  })
  expect(part).toBe(CODE.split('\n').slice(2, 6).join('\n') + '\n')

  await p.keyboard.press('Meta+f')
  const bar = p.getByRole('search', { name: 'Find in file' }), input = bar.getByRole('textbox', { name: 'Find' })
  await input.fill('(a.b)')
  await expect(bar.getByRole('status')).toHaveText('1 of 1')
  await input.fill('a.*')
  await expect(bar.getByRole('status')).toHaveText('No results')
  await p.keyboard.press('Enter') // nothing to move to
  await expect(bar.getByRole('status')).toHaveText('No results')
})
