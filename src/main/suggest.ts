// Suggested chats (specs/top-ten.md 8): cards made by the MCP tool suggest_chat, in memory only. Nothing here starts a chat.
import { randomUUID } from 'node:crypto'
import type { Chat, Suggestion } from '../shared/types'
import { visible } from './asks'

export const SUGGEST_MAX = { title: 80, reason: 300, prompt: 4000 }
const PER_CHAT = 5, IN_ALL = 30
export const line = (s: string) => visible(s.replace(/\s+/g, ' ').trim())

export class Suggestions {
  private items: { chatId: string; s: Suggestion }[] = [] // oldest first
  constructor(private onChange: (list: Suggestion[]) => void = () => {}) {}

  list(): Suggestion[] { return this.items.map((i) => ({ ...i.s })) }
  get(id: string): Suggestion | undefined { return this.items.find((i) => i.s.id === id)?.s }

  /** Why the card was refused, for Claude to read; null = it is on the board (or already was). The stored text is what the card shows and what is sent. */
  add(by: Pick<Chat, 'id' | 'root' | 'repo' | 'title'>, a: { title: string; reason: string; prompt: string }): string | null {
    const t = { title: line(a.title), reason: line(a.reason), prompt: visible(a.prompt.replace(/\r\n?/g, '\n').trim()) }
    for (const k of ['title', 'reason', 'prompt'] as const) {
      if (!t[k]) return `The ${k} is empty.`
      if (t[k].length > SUGGEST_MAX[k]) return `The ${k} is over ${SUGGEST_MAX[k]} characters (invisible and control characters count as several).`
    }
    if (t.prompt.startsWith('-')) return 'The prompt must not start with "-".'
    if (this.items.some(({ s }) => s.root === by.root && s.repo === by.repo && s.prompt === t.prompt)) return null
    if (this.items.filter((i) => i.chatId === by.id).length >= PER_CHAT) return `This chat already has ${PER_CHAT} suggestions waiting for the user.`
    if (this.items.length >= IN_ALL) return `${IN_ALL} suggestions are already waiting for the user.`
    this.items.push({ chatId: by.id, s: { id: randomUUID(), root: by.root, repo: by.repo, ...t, from: line(by.title), at: Date.now() } })
    this.onChange(this.list())
    return null
  }

  remove(id: string) {
    const n = this.items.length
    this.items = this.items.filter((i) => i.s.id !== id)
    if (this.items.length !== n) this.onChange(this.list())
  }
}
