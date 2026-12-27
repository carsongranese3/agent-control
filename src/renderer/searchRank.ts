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
