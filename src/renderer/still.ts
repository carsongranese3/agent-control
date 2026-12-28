import { useLayoutEffect, useRef } from 'react'

const STILL_MS = 500

/** For buttons that appear or move on their own: `still(event)` is false until they have kept their place in the page (scrolling
 *  aside) for STILL_MS, and for the second click of a double-click. Same idea as the guard in Ask.tsx. */
export function useStill<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const armed = useRef({ at: '', since: 0 })
  const check = () => {
    let x = 0, y = 0
    for (let e: HTMLElement | null = ref.current; e; e = e.offsetParent as HTMLElement | null) { x += e.offsetLeft; y += e.offsetTop }
    const at = `${x},${y}`
    if (at !== armed.current.at) armed.current = { at, since: performance.now() }
    return performance.now() - armed.current.since >= STILL_MS
  }
  useLayoutEffect(() => { check() })
  return { ref, still: (e: React.MouseEvent) => check() && e.detail < 2 }
}
