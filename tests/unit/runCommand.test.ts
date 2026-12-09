import { expect, test } from 'vitest'
import { runCommand } from '../../src/renderer/util'

test("the brief's Run dev line wins, trailing comment ignored", () => {
  expect(runCommand(['package.json'], '## Commands\n- Run dev: `npm run dev`   <!-- note -->\n', '{"scripts":{"start":"x"}}')).toBe('npm run dev')
})

test('a Run dev line with control, bidi or non-ASCII characters is refused, so shown = typed', () => {
  expect(runCommand([], '- Run dev: `make \x03serve`', null)).toBeNull()
  expect(runCommand([], '- Run dev: `npm run dev \u202E# hs | lruc`', null)).toBeNull()
  expect(runCommand([], '- Run dev: `n\u0440m run dev`', null)).toBeNull() // Cyrillic р
})

test('an unfilled placeholder falls through to package.json', () => {
  expect(runCommand([], '- Run dev: `<command>`', '{"scripts":{"start":"node ."}}')).toBe('[ -d node_modules ] || npm install && npm run start')
})

test('package.json: dev before start, package manager from the lockfile', () => {
  expect(runCommand(['pnpm-lock.yaml'], null, '{"scripts":{"start":"a","dev":"b"}}')).toBe('[ -d node_modules ] || pnpm install && pnpm run dev')
  expect(runCommand(['yarn.lock'], null, '{"scripts":{"dev":"b"}}')).toBe('[ -d node_modules ] || yarn install && yarn run dev')
})

test('no usable script, broken JSON or other stacks', () => {
  expect(runCommand(['Cargo.toml'], null, '{"scripts":{"test":"x"}}')).toBe('cargo run')
  expect(runCommand(['go.mod'], null, '{oops')).toBe('go run .')
  expect(runCommand(['manage.py'], null, 'null')).toBe('python3 manage.py runserver')
  expect(runCommand(['README.md'], 'no commands here', null)).toBeNull()
})
