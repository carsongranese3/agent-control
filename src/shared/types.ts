export type ChatStatus = 'working' | 'needs_you' | 'exited' | 'unknown'
export type NeedsReason = 'permission' | 'finished' | 'input'
export type Unsubscribe = () => void

export interface Decision {
  date: string | null          // 'YYYY-MM-DD' from the line's leading date, else null
  text: string                 // plain text, markdown markers stripped, never HTML
}
export interface ProjectDocs {
  next: string | null          // first line after "Next:" in CLAUDE.md "## Current run", markers stripped; null if absent
  decisions: Decision[]        // last 3 of docs/decisions.md, NEWEST FIRST; [] if missing/unreadable
}
export interface Project {
  name: string                 // folder name under the repos root
  docs: ProjectDocs            // card shows docs.decisions[0]
}

export interface Chat {
  id: string                   // UUID v4
  repo: string                 // project name (may no longer be in the projects list, AC28)
  title: string                // first prompt, newlines -> spaces, trimmed, max 80 chars then '…'; else 'New chat'
  status: ChatStatus
  needsReason?: NeedsReason    // present only when status === 'needs_you'
  message?: string             // hook text, plain text, max 500 chars
  statusSince: number          // when the current status/reason began
  startedAt: number
  exitCode?: number            // present only when status === 'exited'
}

export interface AppState {
  reposRoot: string            // display form, '~' for home, e.g. '~/dev/GitHub'
  claudeFound: boolean         // false -> show the PATH banner, disable every new-chat control
  status: { on: boolean; reason?: string }   // on=false -> "Chat status is off: <reason>" banner
}

export type ErrorCode =
  | 'INVALID_REPO'      // failed validation or outside the repos root
  | 'REPO_GONE'         // valid name but folder or .git no longer exists -> show "That repo is gone"
  | 'CLAUDE_MISSING'
  | 'PROMPT_TOO_LONG'
  | 'INVALID_ARGUMENT'  // wrong type, NUL char in prompt, etc.
  | 'SPAWN_FAILED'
export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: ErrorCode; message: string } }

// docs/api.md §2: the shape of window.agentControl
export interface AgentControlApi {
  refresh(): Promise<{ projects: Project[]; appState: AppState }>
  getProjectDocs(repo: string): Promise<ProjectDocs>
  startChat(repo: string, prompt?: string): Promise<Result<Chat>>
  endChat(chatId: string): Promise<void>
  dismissChat(chatId: string): Promise<void>
  listChats(): Promise<Chat[]>
  setViewedChat(chatId: string | null): void
  onChatsChanged(cb: (chats: Chat[]) => void): Unsubscribe
  onOpenChat(cb: (chatId: string | null) => void): Unsubscribe
  ptyScrollback(chatId: string): Promise<{ data: string; end: number }>
  ptyWrite(chatId: string, data: string): void
  ptyResize(chatId: string, cols: number, rows: number): void
  onPtyData(chatId: string, cb: (data: string, end: number) => void): Unsubscribe
  getAppState(): Promise<AppState>
  onAppStateChanged(cb: (state: AppState) => void): Unsubscribe
  getOpenAtLogin(): Promise<boolean>
  setOpenAtLogin(value: boolean): Promise<boolean>
}
