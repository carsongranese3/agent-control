import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AgentControlApi } from '../shared/types'

const on = <T>(channel: string, cb: (p: T) => void) => {
  const h = (_: unknown, p: T) => cb(p)
  ipcRenderer.on(channel, h)
  return () => { ipcRenderer.removeListener(channel, h) }
}

// One ipc listener for all terminals; filtered per chat.
const ptySubs = new Set<(m: { chatId: string; data: string; end: number }) => void>()
ipcRenderer.on('pty:data', (_, m) => ptySubs.forEach((f) => f(m)))

const api: AgentControlApi = {
  refresh: () => ipcRenderer.invoke('projects:refresh'),
  getProjectDocs: (root: string, repo: string) => ipcRenderer.invoke('projects:docs', root, repo),
  listRoots: () => ipcRenderer.invoke('roots:list'),
  addRoot: () => ipcRenderer.invoke('roots:add'),
  removeRoot: (id: string) => ipcRenderer.invoke('roots:remove', id),
  setEntryFolder: (id: string, reset?: boolean) => ipcRenderer.invoke('entries:setFolder', id, reset),
  listEntryItems: (id: string) => ipcRenderer.invoke('entries:items', id),
  listDir: (root: string, repo: string, rel: string) => ipcRenderer.invoke('files:listDir', root, repo, rel),
  readFile: (root: string, repo: string, rel: string) => ipcRenderer.invoke('files:readFile', root, repo, rel),
  writeFile: (root: string, repo: string, rel: string, text: string, base?: string) => ipcRenderer.invoke('files:write', root, repo, rel, text, base),
  fileUrl: (root: string, repo: string, rel: string) => ipcRenderer.invoke('files:url', root, repo, rel),
  gitStatus: (root: string, repo: string) => ipcRenderer.invoke('git:status', root, repo),
  gitCommit: (root: string, repo: string, message: string) => ipcRenderer.invoke('git:commit', root, repo, message),
  gitPush: (root: string, repo: string) => ipcRenderer.invoke('git:push', root, repo),
  gitDiff: (root, repo, path, staged) => ipcRenderer.invoke('git:diff', root, repo, path, staged),
  gitCounts: () => ipcRenderer.invoke('git:counts'),
  startChat: (root: string, repo: string, name?: string, prompt?: string, browserId?: string, ownCopy?: boolean) => ipcRenderer.invoke('chats:start', root, repo, name, prompt, browserId, ownCopy),
  endChat: (id: string) => ipcRenderer.invoke('chats:end', id),
  dismissChat: (id: string) => ipcRenderer.invoke('chats:dismiss', id),
  listChats: () => ipcRenderer.invoke('chats:list'),
  answerPermission: (chatId: string, askId: string, allow: boolean) => ipcRenderer.invoke('chats:answerPermission', chatId, askId, allow),
  answerQuestion: (chatId, askId, picks) => ipcRenderer.invoke('chats:answerQuestion', chatId, askId, picks),
  sendToChat: (chatId, text, from) => ipcRenderer.invoke('chats:sendTo', chatId, text, from),
  onChatEnded: (cb) => on('chats:ended', cb),
  undoEnd: (id) => ipcRenderer.invoke('chats:undoEnd', id),
  listSuggestions: () => ipcRenderer.invoke('suggestions:list'),
  onSuggestionsChanged: (cb) => on('suggestions:changed', cb),
  startSuggestion: (id) => ipcRenderer.invoke('suggestions:start', id),
  dismissSuggestion: (id) => ipcRenderer.invoke('suggestions:dismiss', id),
  listCopies: (root, repo) => ipcRenderer.invoke('copies:list', root, repo),
  onCopiesChanged: (cb) => on('copies:changed', cb),
  copyDiff: (id) => ipcRenderer.invoke('copies:diff', id),
  mergeCopy: (id, message) => ipcRenderer.invoke('copies:merge', id, message),
  discardCopy: (id) => ipcRenderer.invoke('copies:discard', id),
  handOff: (id) => ipcRenderer.invoke('chats:handOff', id),
  onHandedOff: (cb) => on('chats:handedOff', cb),
  listResumable: () => ipcRenderer.invoke('chats:resumable'),
  onResumableChanged: (cb) => on('chats:resumableChanged', cb),
  resumeChat: (id: string) => ipcRenderer.invoke('chats:resume', id),
  dismissResumable: (id: string) => ipcRenderer.invoke('chats:dismissResumable', id),
  chatCommands: (id: string) => ipcRenderer.invoke('chats:commands', id),
  onChatCommandsChanged: (cb) => on('chats:commandsChanged', cb),
  chatSubagents: (id: string) => ipcRenderer.invoke('chats:subagents', id),
  chatAgents: (id: string) => ipcRenderer.invoke('chats:agents', id),
  onChatSubagentsChanged: (cb) => on('chats:subagentsChanged', cb),
  setViewedChat: (id: string | null) => ipcRenderer.send('chats:setViewed', id),
  onChatsChanged: (cb) => on('chats:changed', cb),
  onOpenChat: (cb) => on('chats:open', cb),
  openTerminal: (root: string, repo: string) => ipcRenderer.invoke('terminal:open', root, repo),
  newTerminal: (root: string, repo: string, splitOf?: string) => ipcRenderer.invoke('terminal:new', root, repo, splitOf),
  listTerminals: (root: string, repo: string) => ipcRenderer.invoke('terminal:list', root, repo),
  renameTerminal: (id: string, title: string) => ipcRenderer.send('terminal:rename', id, title),
  killTerminal: (id: string) => ipcRenderer.send('terminal:kill', id),
  resolveTerminalLink: (root: string, repo: string, text: string, cwd?: string) => ipcRenderer.invoke('terminal:link', root, repo, text, cwd),
  onTerminalExited: (cb) => on('terminal:exited', cb),
  ptyScrollback: (id: string) => ipcRenderer.invoke('pty:scrollback', id),
  ptyWrite: (id: string, data: string) => ipcRenderer.send('pty:write', id, data),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  ptyResize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
  onPtyData: (id: string, cb: (data: string, end: number) => void) => {
    const f = (m: { chatId: string; data: string; end: number }) => { if (m.chatId === id) cb(m.data, m.end) }
    ptySubs.add(f)
    return () => { ptySubs.delete(f) }
  },
  getAppState: () => ipcRenderer.invoke('app:state'),
  onAppStateChanged: (cb) => on('app:stateChanged', cb),
  getOpenAtLogin: () => ipcRenderer.invoke('app:getOpenAtLogin'),
  setOpenAtLogin: (v: boolean) => ipcRenderer.invoke('app:setOpenAtLogin', v),
  getChrome: () => ipcRenderer.invoke('app:getChrome'),
  setChrome: (v: boolean) => ipcRenderer.invoke('app:setChrome', v),
  getShowBrowser: () => ipcRenderer.invoke('app:getShowBrowser'),
  setShowBrowser: (v: boolean) => ipcRenderer.invoke('app:setShowBrowser', v),
  getNewSubagent: () => ipcRenderer.invoke('app:getNewSubagent'),
  setNewSubagent: (v: boolean) => ipcRenderer.invoke('app:setNewSubagent', v),
  getNewChat: () => ipcRenderer.invoke('app:getNewChat'),
  setAgent: (id: string) => ipcRenderer.invoke('app:setAgent', id),
  setModel: (model: string) => ipcRenderer.invoke('app:setModel', model),
  listGitHubRepos: () => ipcRenderer.invoke('github:list'),
  cloneGitHubRepo: (id: string) => ipcRenderer.invoke('github:clone', id),
  onBrowserEscape: (cb) => on('browser:escape', cb),
  onBrowserOpen: (cb) => on('browser:open', cb),
  onBrowserEnsure: (cb) => on('browser:ensure', cb),
  browserRegister: (m) => ipcRenderer.send('browser:register', m),
  browserUnregister: (m) => ipcRenderer.send('browser:unregister', m),
  browserActive: (m) => ipcRenderer.send('browser:active', m),
  browserEmulate: (m) => ipcRenderer.send('browser:emulate', m),
  browserPoint: (m) => ipcRenderer.invoke('browser:point', m),
  browserPointCancel: (m) => ipcRenderer.send('browser:pointCancel', m),
  browserPointSend: (m, note) => ipcRenderer.invoke('browser:pointSend', m, note)
}
contextBridge.exposeInMainWorld('agentControl', api)
