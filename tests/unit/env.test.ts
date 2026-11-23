import { describe, expect, it } from 'vitest'
import { parseMarkedEnv, withoutClaudeSession } from '../../src/main/env'

const S = '@@AGENT_CONTROL_ENV_START@@', E = '@@AGENT_CONTROL_ENV_END@@'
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
