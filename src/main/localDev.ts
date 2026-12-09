/** True for an http(s) page served from this Mac (localhost / 127.0.0.1 / [::1]): the user's own dev apps. */
export function isLocalDev(url: string): boolean {
  try {
    const u = new URL(url)
    return (u.protocol === 'http:' || u.protocol === 'https:') && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  } catch {
    return false
  }
}
