# Solutions tried
Read before trying anything.

## S2: Parse the project README once, and not until the Project tab is shown (B5, B6, B7), KEPT, 2026-12-28
- **Result:** opening a chat 171 ms (160-189, 5 runs) → 125 ms (93-150, 7 runs), 1.4x. A new chat printing 2.2M characters 236 ms (221-286) → 196 ms (170-236): the ranges overlap, so not proven. Opening a project is unchanged within noise (138 → 108 ms; it still has to parse the README)
- **Why:** `react-markdown` parses on every render and the README sat in `Workspace`, which renders again on every status, subagent and git update. Each of those cost 60-80 ms of parsing a README hidden behind the chat. Now it is parsed when its text changes, and first when the Project tab is opened
- **Not done:** before and after were not timed in alternating rounds (another chat was editing the tree); the after runs were on the busier Mac. How often `Workspace` renders in real use was not counted
- **Where:** `src/renderer/Workspace.tsx` `readmeEl`
- **Retry if:** never

## S1: Don't block on the login shell at launch, and start it only once (B1), KEPT, 2026-12-27
- **Result:** Start chat usable after 1.35 s → 0.46 s (2.9x), 6 runs each in two alternating rounds; the second round, on a busier Mac, was 1.36 s → 0.65 s
- **Why:** nothing on screen needs the shell. `claude` counts as found until the launch capture is in, and `startChat` waits for it. The recheck in the first refresh no longer starts a second shell. A start clicked during the wait still takes as long as the shell does
- **Also seen:** the real login shell took 1.2-1.3 s alone and about 1.6 s with a second one beside it
- **Where:** `src/main/index.ts` `recheckClaude`, `startChat`; `src/renderer/App.tsx` `newChat`; `src/renderer/Board.tsx`
- **Retry if:** never. To make an early click faster too, the captured PATH could be saved between launches, but it can go stale
