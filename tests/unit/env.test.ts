import { describe, expect, it } from 'vitest'
import { parseMarkedEnv } from '../../src/main/env'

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
