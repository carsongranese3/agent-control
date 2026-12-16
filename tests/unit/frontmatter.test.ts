import { expect, test } from 'vitest'
import { splitFrontmatter } from '../../src/renderer/util'

test('splitFrontmatter pulls key/value rows off the top and leaves the body', () => {
  const r = splitFrontmatter('---\nname: x\ndescription: "a: b"\nhint: >\n  one\n  two\n---\n# Title\n')
  expect(r.meta).toEqual([['name', 'x'], ['description', 'a: b'], ['hint', 'one two']])
  expect(r.body).toBe('# Title\n')
})

test('splitFrontmatter leaves text without frontmatter, or with a bare --- block, alone', () => {
  for (const t of ['# Hi\n---\nname: x\n---\n', 'text', '---\n\n---\nbody', '---\nname: x\nno close']) {
    expect(splitFrontmatter(t)).toEqual({ meta: [], body: t })
  }
})
