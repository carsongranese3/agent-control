// Find in the file preview (⌘F) and its line numbers (specs/round-five.md D2). No React, no app API: unit-tested.

/** highlight.js HTML (only <span> tags; the source text is escaped) cut into one piece per line, each with its spans closed and reopened. */
export function splitLines(html: string): string[] {
  const open: string[] = []
  return html.split('\n').map((line) => {
    const start = open.join('')
    for (const m of line.matchAll(/<(\/?)span[^>]*>/g)) { if (m[1]) open.pop(); else open.push(m[0]) }
    return start + line + '</span>'.repeat(open.length)
  })
}

/** Where `query` occurs in `text`, any case, left to right without overlap: the start offsets. */
export function matchOffsets(text: string, query: string): number[] {
  if (!query) return []
  // shortcut: a few letters change length when lowercased (İ); such a text is searched case-sensitively, fold per character if that ever matters.
  const low = text.toLowerCase(), q = query.toLowerCase()
  const [hay, needle] = low.length === text.length && q.length === query.length ? [low, q] : [text, query]
  const out: number[] = []
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push(i)
  return out
}

/** Every occurrence of `query` in the text under `root`, as Ranges; a match may run across elements (highlight.js cuts words into spans). */
export function findRanges(root: Node, query: string): Range[] {
  const nodes: Text[] = [], starts: number[] = []
  let text = ''
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) { nodes.push(n as Text); starts.push(text.length); text += (n as Text).data }
  let k = 0
  const at = (offset: number, end: boolean): [Text, number] => { // `end`: an offset on a node boundary stays in the earlier node
    while (k + 1 < nodes.length && (end ? starts[k + 1] < offset : starts[k + 1] <= offset)) k++
    return [nodes[k], offset - starts[k]]
  }
  return matchOffsets(text, query).map((o) => {
    const r = document.createRange()
    r.setStart(...at(o, false))
    r.setEnd(...at(o + query.length, true))
    return r
  })
}

/** Scrolls the nearest scrolling ancestor so the match is on screen, in the middle if it wasn't. */
export function revealRange(r: Range): void {
  let s = r.startContainer.parentElement
  while (s && !(s.scrollHeight > s.clientHeight && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement
  if (!s) return
  const rect = r.getBoundingClientRect(), box = s.getBoundingClientRect()
  if (rect.top < box.top || rect.bottom > box.bottom) s.scrollTop += rect.top - box.top - box.height / 2
}
