import { useEffect, useState } from 'react'
import type { GitCount } from '../shared/types'

const api = window.agentControl

/** Uncommitted and unpushed work per project: read when the Projects tab opens and on window focus while it shows. */
export function useGitCounts(on: boolean) {
  const [list, setList] = useState<GitCount[]>([])
  useEffect(() => {
    if (!on) return
    let live = true
    const load = () => { api.gitCounts().then((l) => live && setList(l)).catch(() => {}) }
    load()
    window.addEventListener('focus', load)
    return () => { live = false; window.removeEventListener('focus', load) }
  }, [on])
  return (root: string, name: string) => list.find((c) => c.root === root && c.name === name)
}

/** "3 changed · 2 to push"; '' when clean or unknown. */
export const countText = (c?: GitCount) =>
  !c ? '' : [c.changed && `${c.changed} changed`, c.ahead && `${c.ahead} to push`].filter(Boolean).join(' · ')
