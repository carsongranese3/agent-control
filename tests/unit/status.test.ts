import { describe, expect, it } from 'vitest'
import type { Chat } from '../../src/shared/types'
import { applyStatus, mapHook, parseWire } from '../../src/main/status'

const ID = '123e4567-e89b-42d3-a456-426614174000'
const chat = (o: Partial<Chat> = {}): Chat => ({ id: ID, root: 'default', repo: 'a', title: 't', status: 'working', statusSince: 1, startedAt: 1, ...o })
const wire = (id: string, body: unknown) => Buffer.from(`${id}\n${typeof body === 'string' ? body : JSON.stringify(body)}`)

describe('parseWire', () => {
  it('accepts a valid message', () => {
    const m = parseWire(wire(ID, { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'hi', extra: 1 }))
    expect(m).toEqual({ chatId: ID, hook: { event: 'Notification', notificationType: 'idle_prompt', message: 'hi', toolName: undefined } })
  })
  it('carries the url of the open shim message', () => {
    expect(parseWire(wire(ID, { hook_event_name: 'AgentControlOpenUrl', url: 'http://localhost:5173' }))?.hook)
      .toMatchObject({ event: 'AgentControlOpenUrl', url: 'http://localhost:5173' })
  })
  it.each([
    ['bad id', wire('nope', { hook_event_name: 'Stop' })],
    ['bad json', wire(ID, '{x')],
    ['array json', wire(ID, '[]')],
    ['event not allowed', wire(ID, { hook_event_name: 'SessionEnd' })],
    ['no newline', Buffer.from(ID)]
  ])('drops %s', (_, b) => expect(parseWire(b)).toBeNull())
})

describe('mapHook', () => {
  it('maps events per spec §3', () => {
    expect(mapHook({ event: 'UserPromptSubmit' })).toEqual({ status: 'working' })
    expect(mapHook({ event: 'PostToolUse' })).toEqual({ status: 'working' })
    expect(mapHook({ event: 'Stop' })).toEqual({ status: 'needs_you', reason: 'finished' })
    expect(mapHook({ event: 'PermissionRequest', toolName: 'Bash' })).toMatchObject({ reason: 'permission', message: 'Claude needs your permission to use Bash' })
    expect(mapHook({ event: 'Notification', notificationType: 'permission_prompt', message: 'm' })).toMatchObject({ reason: 'permission', message: 'm' })
    expect(mapHook({ event: 'Notification', notificationType: 'elicitation_dialog' })).toMatchObject({ reason: 'input' })
    expect(mapHook({ event: 'Notification', notificationType: 'auth_success' })).toBeNull()
    expect(mapHook({ event: 'Notification' })).toBeNull()
  })
})

describe('applyStatus', () => {
  it('notifies on entering Needs you and resets the clock', () => {
    const c = chat()
    expect(applyStatus(c, mapHook({ event: 'Stop' }), 50)).toEqual({ changed: true, entered: true })
    expect(c).toMatchObject({ status: 'needs_you', needsReason: 'finished', statusSince: 50 })
  })
  it('keeps statusSince and does not re-notify on the same status (Stop then idle_prompt resets reason, but stays in lane)', () => {
    const c = chat({ status: 'needs_you', needsReason: 'finished', statusSince: 50 })
    expect(applyStatus(c, mapHook({ event: 'Stop' }), 90)).toEqual({ changed: false, entered: false })
    expect(c.statusSince).toBe(50)
    const r = applyStatus(c, mapHook({ event: 'Notification', notificationType: 'idle_prompt' }), 99)
    expect(r).toEqual({ changed: false, entered: false })
    expect(c).toMatchObject({ needsReason: 'finished', statusSince: 50 })
  })
  it('input never replaces permission; permission replaces finished/input without resetting the clock', () => {
    const p = chat({ status: 'needs_you', needsReason: 'permission', statusSince: 50 })
    applyStatus(p, mapHook({ event: 'Notification', notificationType: 'idle_prompt' }), 99)
    expect(p).toMatchObject({ needsReason: 'permission', statusSince: 50 })
    for (const needsReason of ['finished', 'input'] as const) {
      const c = chat({ status: 'needs_you', needsReason, statusSince: 50 })
      expect(applyStatus(c, mapHook({ event: 'PermissionRequest', toolName: 'Bash' }), 99)).toMatchObject({ changed: true, entered: false })
      expect(c).toMatchObject({ needsReason: 'permission', statusSince: 50 })
    }
  })
  it('clears needs_you fields when going back to working', () => {
    const c = chat({ status: 'needs_you', needsReason: 'permission', message: 'm' })
    applyStatus(c, { status: 'working' }, 7)
    expect(c.needsReason).toBeUndefined()
    expect(c.message).toBeUndefined()
    expect(c.statusSince).toBe(7)
  })
  it('ignores hooks for exited chats and null mappings', () => {
    const c = chat({ status: 'exited', exitCode: 3 })
    expect(applyStatus(c, { status: 'working' }, 5).changed).toBe(false)
    expect(applyStatus(chat(), null, 5).changed).toBe(false)
  })
  it('notifies from unknown (Working lane) too, not from exited', () => {
    expect(applyStatus(chat({ status: 'unknown' }), mapHook({ event: 'Stop' }), 5).entered).toBe(true)
  })
})
