// ⌘K search: filtering and order (specs/next-four.md §B). Pure, unit-tested.
export const GROUPS = ['Chats', 'Projects', 'Pages', 'Skills', 'Agents', 'Plugins', 'Settings'] as const
export type Group = typeof GROUPS[number]
export interface SearchItem { group: Group; title: string; also?: string }  // also = more text that matches, e.g. a chat's repo

export const CAP = 8 // per group

/** Every typed word must appear (any case); titles starting with the first word come first, else the given order. */
export function rank<T extends SearchItem>(items: T[], query: string): Array<{ group: Group; items: T[] }> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return GROUPS.flatMap((group) => {
    if (!words.length && group !== 'Chats' && group !== 'Projects') return []
    const hits = items.filter((i) => i.group === group && words.every((w) => `${i.title} ${i.also ?? ''}`.toLowerCase().includes(w)))
    const late = (i: T) => Number(!!words.length && !i.title.toLowerCase().startsWith(words[0]))
    return hits.length ? [{ group, items: hits.sort((a, b) => late(a) - late(b)).slice(0, CAP) }] : []
  })
}

export const FILE_CAP = 50

/** Go to file (⌘P, specs/round-five.md D1): every typed word must appear in the path (any case). A file name that starts with
 *  the first word comes first, then a name that holds it, then a folder that does; ties go to the shorter path, then the given order. */
export function rankFiles(paths: string[], query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return paths.slice(0, FILE_CAP)
  const hits: Array<{ path: string; score: number }> = []
  for (const path of paths) {
    const low = path.toLowerCase()
    if (!words.every((w) => low.includes(w))) continue
    const name = low.slice(low.lastIndexOf('/') + 1)
    hits.push({ path, score: name.startsWith(words[0]) ? 0 : name.includes(words[0]) ? 1 : 2 })
  }
  return hits.sort((a, b) => a.score - b.score || a.path.length - b.path.length).slice(0, FILE_CAP).map((h) => h.path)
}
