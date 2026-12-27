# Bottlenecks
Last profiled 2026-12-26 on commit 48eab2e; launch re-timed 2026-12-27 with S1 on a quieter Mac. Run: `npm run build && node optimize/bench.cjs 5`

Target: app launch until **Start chat** works. **1.35 s → 0.46 s** with S1 (stand-in login shell of 0.8 s).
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
| B5 | Opening a project: 0.18 s (0.13-0.29). Rendering the README is about a third | `src/renderer/Workspace.tsx` | 32% of its profile (98 of 305 ms) | open |
| B6 | Opening a chat with full history: 0.19 s (0.15-0.29). The project README is rendered too, though the chat covers it | `src/renderer/Workspace.tsx` | 28% of its profile (79 of 285 ms) | open |

A chat printing 2.2 million characters showed them all in 0.72 s; the range (0.29-7.98 s) is too wide to rank.
Not measured: the packaged app, the GPU terminal renderer (tests use the DOM one), many chats open at once, memory.
