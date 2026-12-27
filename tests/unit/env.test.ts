import { describe, expect, it } from 'vitest'
import { knowsInterrupt, parseMarkedEnv, withoutClaudeSession } from '../../src/main/env'

const S = '@@AGENT_CONTROL_ENV_START@@', E = '@@AGENT_CONTROL_ENV_END@@'
describe('knowsInterrupt', () => {
  it.each([['2.1.335 (Claude Code)\n', true], ['2.1.334 (Claude Code)', false], ['2.0.400', false], ['2.2.0', true], ['3.0.0', true], ['1.9.999', false], ['', false], ['oops', false]])('%s -> %s', (v, ok) => expect(knowsInterrupt(v)).toBe(ok))
})
describe('parseMarkedEnv', () => {
  it('parses NUL-separated env between markers, ignoring rc noise', () => {
    const out = `welcome banner\n\n${S}\nPATH=/a:/b\0HOME=/h\0MULTI=x\ny=z\0\n${E}\nbye`
    expect(parseMarkedEnv(out)).toEqual({ PATH: '/a:/b', HOME: '/h', MULTI: 'x\ny=z' })
  })
  it('is null when markers are missing or env is empty', () => {
    expect(parseMarkedEnv('PATH=/a\0')).toBeNull()
    expect(parseMarkedEnv(`${S}\n${E}`)).toBeNull()
    expect(parseMarkedEnv(`${S}\nPATH=/a`)).toBeNull()
  })
})

describe('withoutClaudeSession', () => {
  it('drops a parent session\'s markers, keeps user config and the input untouched', () => {
    const env = { PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CODE_USE_BEDROCK: '1' }
    expect(withoutClaudeSession(env)).toEqual({ PATH: '/bin', CLAUDE_CODE_USE_BEDROCK: '1' })
    expect(env.CLAUDECODE).toBe('1')
  })
})
