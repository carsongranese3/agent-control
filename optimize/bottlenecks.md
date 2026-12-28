# Bottlenecks
Last profiled 2026-12-28 on commit d04748b (launch shares are from 2026-12-26, commit 48eab2e). Run: `npm run build && node optimize/bench.cjs 5`

Target: app launch until **Start chat** works. **1.35 s → 0.46 s** with S1 (stand-in login shell of 0.8 s); 0.40 s (0.38-2.33) on 2026-12-28, of which about 0.24 s is Electron and 0.16 s the page and project list.
Shares are from the 2026-12-26 profile, before S1, when it took 2.45 s because other programs were using the processor.

| # | Bottleneck | Where | Share of time | Status |
|---|---|---|---|---|
| B1 | Start chat stayed off, with a "`claude` isn't on your PATH" warning, until the login shell had answered; the first refresh also started a second login shell | `src/main/index.ts` `recheckClaude`, `startChat` | 31% (0.77 s); now 0.02 s | fixed (S1) |
| B2 | Electron starts, before any app code runs | Electron itself | 30% (0.73 s) | accepted: not our code |
| B3 | Electron gets ready and the window is created; almost all idle waiting on Electron | `src/main/index.ts` `createWindow` | 22% (0.54 s) | accepted: mostly Electron |
| B4 | The page loads and lists projects: one 2.6 MB script, then the project list | `src/renderer/App.tsx`, `src/main/repos.ts` `discoverProjects` | 17% (0.42 s); 0.15 s on the quieter Mac | open |

Other waits measured (their own totals, not part of launch):

| # | Bottleneck | Where | Share of time | Status |
|---|---|---|---|---|
| B5 | Opening a project: 0.14 s (0.11-0.20). Parsing the README is 57 of 196 ms profiled | `src/renderer/Workspace.tsx` | 29% of its profile | accepted: the README is what is being opened |
| B6 | Opening a chat with full history: 0.17 s → 0.13 s. The project README was parsed too, though the chat covers it | `src/renderer/Workspace.tsx` | 28% of its profile (62 of 219 ms) | fixed (S2) |
| B7 | Every update while a project or chat is open (status, subagents, git) parsed the README again, 60-80 ms each | `src/renderer/Workspace.tsx` | 80 of 284 ms while a new chat printed | fixed (S2) |

A new chat printing 2.2 million characters shows them all in about 0.2 s (0.17-0.24).
Every wait measured is now under 0.2 s except launch, which is mostly Electron: fast enough.
## Memory
Measured 2026-12-28 on the working tree over d04748b. Run: `npm run build && node optimize/bench.cjs 5 --memory`
The app's own processes only (main, window, GPU, helper), after a garbage collection; the chats' `claude` processes are not counted.
**530 MB with 8 chats of full history** (481-542); 446 MB idle (390-450); peak 689 MB (675-1135) while a chat prints.

| # | Bottleneck | Where | Kind | Share | Status |
|---|---|---|---|---|---|
| B8 | Electron's four processes before the app holds anything (the figure counts shared framework pages once per process, so it overstates) | Electron itself | memory | 84% (446 of 530 MB) | accepted: not our code |
| B9 | The window with a terminal open: xterm's 10,000-line buffer and the page (136 → 172 MB with one chat, 210 MB after eight) | `src/renderer/Terminal.tsx:73` | memory | 14% (74 MB) | accepted: one terminal at a time, no growth on reopen |
| B10 | Scrollback kept in main, 2 MB per chat (main JS heap 4.7 → 23.8 MB with eight chats) | `src/main/chats.ts:9` | memory | 4% (19 MB) | accepted: capped |

No leak found: opening a chat 21 times instead of once left the page's JS heap at 10.6 → 11.0 MB and the window at 207 → 209 MB (ranges overlap).
Each extra chat costs the app about 2-9 MB.
What is heavy sits outside the app's code: on 2026-12-28 the installed app held 338 MB while two chats' process trees held 983 MB and 924 MB, mostly R scripts those chats had started (5 `R` processes, 653 MB).
Light enough: nothing of ours takes a meaningful share.

Not measured: the packaged app, the GPU terminal renderer (tests use the DOM one), Browser-tab webviews (one Chromium process per tab), project Terminal shells (each keeps its own xterm buffer), memory after chats end.
