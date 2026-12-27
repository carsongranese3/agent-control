# Solutions tried
Read before trying anything.

## S1: Don't block on the login shell at launch, and start it only once (B1), KEPT, 2026-12-27
- **Result:** Start chat usable after 1.35 s → 0.46 s (2.9x), 6 runs each in two alternating rounds; the second round, on a busier Mac, was 1.36 s → 0.65 s
- **Why:** nothing on screen needs the shell. `claude` counts as found until the launch capture is in, and `startChat` waits for it. The recheck in the first refresh no longer starts a second shell. A start clicked during the wait still takes as long as the shell does
- **Also seen:** the real login shell took 1.2-1.3 s alone and about 1.6 s with a second one beside it
- **Where:** `src/main/index.ts` `recheckClaude`, `startChat`; `src/renderer/App.tsx` `newChat`; `src/renderer/Board.tsx`
- **Retry if:** never. To make an early click faster too, the captured PATH could be saved between launches, but it can go stale
