// api.md §9 Devices: emulate a phone or tablet in a Browser tab's guest over the DevTools protocol, as Chrome's device mode does.
import type { WebContents } from 'electron'
import { DEVICES, type DeviceId } from '../shared/types'

export const isDeviceId = (d: unknown): d is DeviceId => typeof d === 'string' && Object.hasOwn(DEVICES, d)

const current = new WeakMap<WebContents, DeviceId>()
const queue = new WeakMap<WebContents, Promise<void>>()

/** Runs one tab's requests in order, so a quick switch or rotate can't interleave; a failure detaches (no half-applied overrides). */
export function emulate(wc: WebContents, device: DeviceId | null, landscape: boolean): Promise<void> {
  const run = (queue.get(wc) ?? Promise.resolve()).then(() => apply(wc, device, landscape)).catch((e) => {
    current.delete(wc)
    try { if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach() } catch { /* gone */ }
    throw e
  })
  queue.set(wc, run.catch(() => {}))
  return run
}

/** device null = Desktop: clears every override and detaches. Reloads when the device (so the user agent) changes, not on rotate. */
async function apply(wc: WebContents, device: DeviceId | null, landscape: boolean) {
  if (wc.isDestroyed()) return
  const dbg = wc.debugger
  const was = current.get(wc) ?? null
  if (!device) {
    current.delete(wc)
    if (dbg.isAttached()) dbg.detach() // detaching ends the session, and with it every Emulation override
    if (was) wc.reload()
    return
  }
  const d = DEVICES[device]
  if (!dbg.isAttached()) dbg.attach('1.3')
  const [width, height] = landscape ? [d.h, d.w] : [d.w, d.h]
  await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: d.dpr, mobile: true,
    screenOrientation: landscape ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 }
  })
  await dbg.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await dbg.sendCommand('Emulation.setUserAgentOverride', { userAgent: d.ua, platform: d.platform })
  current.set(wc, device)
  if (was !== device) wc.reload()
}
