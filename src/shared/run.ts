/** Exactly `http://localhost:<port>` or `http://127.0.0.1:<port>` with an optional path: the only address Run this repo offers to open (api.md §11). */
export const isLocalUrl = (s: unknown): s is string =>
  typeof s === 'string' && s.length <= 2000 && /^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}(?:[/?#][\x21-\x7e]*)?$/.test(s)
