// Round five E1: a failed page load in plain words, for the Browser tab's message and browser_open's error.

/** Chromium's -3 (ERR_ABORTED): a cancelled load, as on a redirect or a second navigation. Not a failure. */
export const ABORTED = -3

const PLAIN: Record<number, string> = {
  [-102]: 'connection refused',
  [-105]: 'name not found', [-137]: 'name not found',
  [-7]: 'timed out', [-118]: 'timed out',
  [-106]: 'no internet'
}
/** Why a load failed: plain words for the common Chromium errors, else the error's own text (at most 200 chars). */
export const loadReason = (code: number, description: unknown): string =>
  PLAIN[code] ?? ((typeof description === 'string' && description.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 200)) || `error ${Number.isInteger(code) ? code : 'unknown'}`)
