# Ideas for Agent Control

Nothing here is decided. Pick one and run it through `/feature`; delete it from here once it ships or you reject it.

**Re-rated 2026-12-31 by Claude**, after a ten-agent review of the app. The ideas are the same ones gathered since 2026-12-26 (plus a few the review added, marked *new*); what changed is the order. They are now grouped by how strongly Claude would build them, best first inside each group. The rating weighs three things: how often you would use it, whether it guards against something that has already gone wrong (the memory freeze, loose edits blocking a merge, work left uncommitted), and how much of it already exists in the code.

**Size:** S = a small change in one or two files. M = several files, or main and renderer together. L = needs a spec first.

## 1. Build next

Claude's picks for the next round, in order. Each is used often or protects work, and most of the groundwork is already there.

1. **Blocked by auto mode** · M
   A note on a card listing the calls Claude Code's automatic check refused, with the reason, so you can see why a chat stalled. You run chats in auto mode, and today a refusal is invisible on the board. (Claude Code: the `PermissionDenied` hook; payload not yet checked)
2. **Update a copy from main** · M
   A copy shows "3 behind" once the repo has moved on, with **Update**. Conflicts then get fixed inside the copy by its chat, before Merge, not found at Merge. (From Nimbalyst and Vibe Kanban)
3. **Search text across files** · M
   A box above the tree that lists `path:line` hits and opens the preview at that line. Answers "where is this string" without spending a chat turn. The second half of "Search inside a project".
4. **Same file, two chats** · S
   Tell you when two chats sharing a repo have both edited one file, naming the file. Cheap once round five's Files edited list exists.
5. **Work not committed for days** · S
   A project card's changed count turns amber with an age, such as "14 files · 3 days". Nothing is committed unless you ask, so this is the only warning that finished work is unprotected.
6. **Reply from the board** · M
   A one-line reply box on a chat that asked a question, for answers like "yes". Multiple-choice questions are already answered on the card. It must stay blocked while a permission request is open.
7. **Pick a kept copy back up** · M
   A copy whose chat ended offers only Changes, Merge and Discard. Add **Continue in a new chat**, and a "1 kept copy" note on the project card so it isn't forgotten.
8. **Task list on the card** · M
   Show the task Claude is on, such as "3 of 7 · Write tests", on the card and in the chat header. (Claude Code: the task tools' input, or the `TaskCreated` / `TaskCompleted` hooks; check the shapes first)
9. **Comment on lines of the diff** · M
   Click changed lines, leave notes, and send them to the chat together with `file:line`. The most common feature in similar tools that this app lacks. (From Claude desktop, Conductor, Warp)
10. **Past chats** · L
    Browse a project's earlier sessions by title and reopen one with `claude --resume`. You asked for this in your first notes, and two review agents raised it again.
11. **Time and tokens per project** · M
    From your original notes. Working time per chat and project is already measured; add tokens per chat from the transcript. Shows which run is eating the 5-hour limit.
12. **Files refresh as Claude edits** · M
    The file tree and Source control update when a chat changes a file, not only on window focus or the 5-second poll. The hook data arrives already (round five).

## 2. Worth doing

Good ideas without the urgency of group 1. Roughly best first inside each heading.

### Chats and the board
- **Waiting time on the card** · S — "Waiting 12 min" on chats that need an answer, longest first.
- **Start again** · S — a crashed chat only offers Dismiss; add a button that starts a new one with the same project and name.
- **Quick start from anywhere** · M — a Mac-wide shortcut opens a small box: pick a project, type the task, Enter. A Mac-wide ⌘J belongs with it.
- **⌘1–⌘9 for open chats** · S — switch chats like browser tabs, plus ⌘N for a new chat in the current project and ⌘W to end one.
- **Keys on the board** · S — ↑ and ↓ move between cards, Enter opens one, A and D answer a permission request.
- **Allow always** · M — a third button beside Allow / Deny that picks Claude Code's own "don't ask again" answer.
- **Readable Allow cards for long commands** · S — show a very long command's start and end with the middle folded. (From Paradev)
- **Carry on by itself** · M — a chat stopped by the usage limit continues when the limit resets, with "resumes 3:00pm" on its row. Off by default. Check first that the app can tell why a turn ended.
- **Mark as unread** · S — the manual half: keep a chat flagged when you've looked but can't deal with it yet.
- **A start window for the empty board** · S — a small drawing and one **New chat** button, as `taste.md` asks for empty pages.
- **Why a chat ended** · S · *new* — tell a real end from a `/clear` in the Undo and Resume lists. (Claude Code: the `SessionEnd` hook)

### Starting chats
- **Model per chat** · S — a model picker beside Own copy, so a quick job can use Haiku without changing Settings.
- **Start in plan mode** · S — a tick on New chat: Claude proposes a plan before it edits. (Claude Code: `--permission-mode plan`)
- **Saved prompts per project** · M — buttons for what you type often: `/feature`, `/code-review`, "commit everything". HQ's Run checkup already works this way.
- **Feature from selection** · S — select a line in this file or a spec and choose **New /feature chat**: it opens with `/feature <that text>` typed, not submitted.
- **Start from a screenshot** · M — paste an image into the New chat box and the chat starts with it attached.
- **Pinned and recent projects** · S — the projects you use most at the top of the Projects tab.
- **New project button** · M — name it; a chat starts on `/build-project`, so Claude makes the folder and the app still writes nothing.
- **Plugin agents in the agent lists** · S · *new* — the Agents page and the New subagent picker leave out agents that come from plugins (`src/main/repos.ts` shortcut).

### Reviewing and shipping
- **Undo a chunk from the diff** · M — a button on each changed block that puts it back, for when a chat got nine things right and one wrong. (From the Codex app)
- **Undo commit** · S — on the latest unpushed commit in the Graph.
- **Push while files are changed** · S — Push only appears when nothing is uncommitted.
- **CI status, and a pull request from a copy** · M — whether the last push passed its GitHub checks, with **Fix it**; beside Merge, push the copy's branch and open a pull request with `gh`. Read-only plus one `gh pr create`.
- **Checks before Merge** · M — Merge first runs the repo's test and typecheck commands in the copy and shows pass or fail. (From Conductor)
- **Write the commit message** · M — a button that drafts the message from the changes. You still press Commit.
- **Did it get written down?** · M — when you end a chat that changed code but not `docs/decisions.md`, offer "Log decisions first".
- **Stash all / Bring back** · S — beside Discard.
- **Quitting in the middle of a Merge** · S · *new* — it leaves the repo mid-merge today (`src/main/copies.ts` note).

### Your /feature flow
- **Gate verdict on the card** · M — when a qa-agent or security-auditor subagent finishes, the row shows "QA: GO" or "Security: NO-GO · 2 High", from the report the app already keeps.
- **Did it test?** · S — a chip on a Finished card: tests passed, failed or not run, from the Commands list and the project's Test command.
- **Read the plan properly** · M — a chat's plan as formatted text in the centre, with **Start a fresh chat with this plan**. (From Claude desktop and Conductor)
- **Pick a direction** · M — a chat's prototype canvas in the Browser tab with an A / B / C / D bar; your pick and reason go to the chat, which records it in `taste.md`.
- **Find a decision** · M — ⌘K also searches the dated lines of every project's `docs/decisions.md` and `~/.claude/taste.md`.
- **Inboxes on the HQ page** · M — counts of what is waiting (recordings, saved links, notes), each with a button that starts the right chat.

### In the chat
- **What Claude kept after compacting** · M — open the summary a chat kept after trimming its context, so you can correct it. (Claude Code: `PostCompact`, now received)
- **Subagent tokens** · M — each subagent row shows its tokens and tool calls, so the expensive ones stand out.
- **Chat shows you a file** · S — an MCP tool that lets a chat open a file in the preview at a line, for "look at this".
- **Follow along** · M — the preview opens each file as Claude edits it.
- **Paste last screenshot** · S — a shortcut that types the newest Mac screenshot's path into the open chat. (From cmux)
- **Search every terminal** · M — one box that searches the text of all open chats and shells. Answers "which chat printed that error?". (From cmux)
- **Prompt marks** · S — each prompt leaves a tick on the chat's scrollbar, with ⌘↑ / ⌘↓ between them. The chat's redraws may make the marks unreliable; try it first. (From cmux)

### Browser and running the repo
- **Browser keys** · M — ⌘R reload, ⌘L address bar, ⌘T new tab, ⌘F find in page, ⌘+ and ⌘− zoom. Try ⌘R first: it probably reloads the whole app window today.
- **Open ports on cards** · M — a chip such as `:3000` on a chat: click to open the page, × to stop the server. (From cmux and Superset)
- **Leftover processes** · M — when a chat ends, list any dev servers it left running, with **Stop** beside each.
- **Send page errors to a chat** · M — a count of console errors on the Browser tab; click it to pass them to the open chat.
- **Point extras** · M · *new* — several notes in one go, and starting a new chat from Point (`specs/chat-browser.md` "Later").
- **A teardown command for a copy** · S · *new* — an optional `CLAUDE.md` line run before Discard. (From Superset)

### Memory and safety
- **Low-memory brake** · L — when macOS memory turns critical, pause the heaviest process a chat started (not Claude itself) and show **Resume** or **Stop it**. The November freeze was one 11 GB Python loop. Check that pausing is safe first.
- **Count detached jobs in a chat's memory** · M · *new* — a job started with `nohup` isn't counted today (`src/main/procs.ts` shortcut).
- **Real-data tripwire** · M — mark in red any chat command that looks like it touches real data: `rm` with a wildcard, reset, seed or erase. The main agent's are held for Allow / Deny.
- **Self-check page** · M — whether hooks are arriving, the `claude` version, whether `gh` is signed in and the browser tools are up, for when a chat's status looks wrong.

### Projects
- **Project home** · M — above the README: the latest decisions, open chats, uncommitted files and last commit.
- **Projects remember their state** · M — keep the open tab, file and folders when you leave a project and come back.
- **Reopen where you left off** · S — start on the last project and tab.
- **Retry on "Couldn't read your projects"**, and a × on the error banner · S — the rest of "Better errors".

### Bigger bets
- **Review page** · L — one diff of everything a chat changed; comment on lines, send them to the chat, commit there.
- **Run pipeline** · L — a `/feature` run as its steps, with subagents, gate verdicts and checkpoints answered from the board.
- **Past chats** · L — ended chats per project, searchable, with files changed and Resume. (Also Build next 10.)
- **Today page** · M — every repo's loose ends in one list: uncommitted, unpushed, kept copies, unfinished runs.
- **Start queue** · M — on low memory a new chat waits as Not started and starts when there is room; nothing running is stopped.
- **Scheduled chats** · L — run a prompt at a set time, such as HQ's `/checkup` every Monday morning, and find it in the Finished lane.
- **Grid view** · L — two to four live terminals side by side. Your notes ask to "see all of them running at the same time"; on 8 GB, two is the realistic number.

## 3. Maybe later

Fine ideas that Claude would leave until one starts to hurt. No order.

### Chats and the board
- **Allow / Deny for subagents** · L — a subagent's terminal prompt stays hidden while the board waits, so this needs a way round that first.
- **Group the board by project** · S — a switch that lists chats under their project.
- **Note on a chat** · S — one line you write on a card, such as "waiting for the API key". Not a rename.
- **Chats started outside the app** · M — show Claude sessions you started in a plain terminal, read-only. (Claude Code: `claude agents --json`; its output wasn't checked)
- **What resuming costs** · S — the Resume list shows how long each chat has been idle and roughly what reopening it costs.
- **What happened today** · M — one page of the day's chats by project: name, time spent, commits made.
- **Prompt drafts** · S — a notes box per project for prompts you're still working out, with **Start chat** on each.
- **Drag a file from the tree into a chat** · S — files dropped from Finder already work.

### Starting chats
- **Start from a GitHub issue** · M — a repo's open issues on the GitHub tab, each with **Start chat**.
- **Start as an agent** · S — start the chat as one of your team's agents. (Claude Code: `--agent`, behaviour not confirmed)
- **Second repo in one chat** · S — an "Also open" picker on New chat. (Claude Code: `--add-dir`)
- **Branch off this chat** · M — a second chat that knows everything the first one does. (Claude Code: `--fork-session`)
- **Quick question without a chat** · M — one question to a cheap model, with no chat left behind. (Claude Code: `claude -p`)
- **Effort and permission-mode defaults** · S · *new* — in Settings beside Claude model. (Claude Code: `--effort`, `--permission-mode`)

### Reviewing and source control
- **Discard after `rm --cached` then `add -N`** · S · *bug, found by QA 2027-01-01* — in that hand-made state Discard overwrites the file from the last commit without moving it to the Trash. Fix: also trash when the row is an unstaged `A`.
- **The "…" git commands** · L — stash, branches, tags, remotes, undo last commit, checkout, cherry-pick: the part of VS Code's Source Control left out on 2027-01-01.
- **Commit only this chat's files** · M — tick just the files one chat edited. Own copy with Merge already keeps chats apart.
- **Changed since the gate** · M — "QA GO at 14:02 · 3 files changed since" beside Commit.
- **Started before the setup changed** · S — an "old setup" mark on a chat started before you edited an agent or `CLAUDE.md`.
- **Branches** · M — click the branch name to switch or make a branch. You commit to main, so rarely needed.
- **A port for each copy** · S — so two copies can both run their dev server. (From Conductor)
- **Permission log** · M — what you allowed today, per project, with a button that starts a chat on `/fewer-permission-prompts`.

### Browser and testing
- **Inspect** · S — Chrome's developer tools for the page. It may detach device emulation; check that first.
- **Dark mode and reduced motion switches** · S — beside Device, and settable by chats.
- **Downloads that work** · M — save files from your own local apps to Downloads, and say so when another site's is blocked.
- **What Claude saw** · M — a strip of the screenshots a chat took through its browser tools.
- **Phone and desktop side by side** · M — one page on two devices at once.
- **Before and after screenshots** · M — the page when a chat starts and when it finishes, compared with a slider.
- **First-time user test** · M — an agent uses your app as someone new to it and reports where it got stuck. More a skill than an app feature.
- **Taste check** · S — an agent compares the open page with `taste.md`. Also more a skill.
- **Try it on my phone** · S — a QR code for the running app. Anyone on the same Wi-Fi could open it too, so off until clicked.
- **More than one run command** · S — a menu beside Run this repo with the repo's test, build and lint scripts.

### Projects, skills and HQ
- **Team on the project** · S — project cards show their team, and the New subagent picker lists that team's agents first.
- **Prototypes button** · S — opens the project's canvas from the link in `docs/design.md`.
- **To-do list per project** · M — read a plain `TODO.md`, tick items off, and start a chat on any one.
- **Project health check** · M — mark repos with no `CLAUDE.md`, no README, or no commits in months.
- **Colour or icon per project** · S — so you can tell five open chats apart at a glance.
- **Hide projects** · S — move repos you've stopped working on out of the main grid.
- **Skills you never use** · M — when each skill and agent was last used.
- **Make a skill from a chat** · M — one button asks Claude to turn what it did into a skill.
- **Capture a note to HQ** · M — a quick box that starts an HQ chat to file the note.
- **Search for and turn plugins on or off** · M · *new* — from your first notes. It would write to `~/.claude`, which the app doesn't do; a chat can.
- **Open in editor** · S — on right-click for a file or project. Show in Finder and Copy path are built.
- **Ask about all my projects** · M — a chat able to read every repo, for "where did I already build a date picker?"

### Comfort
- **Light mode** · M — Light / Auto / Dark in Settings.
- **Focus mode** · S — hide everything but the terminal with one key.
- **Terminal text size keys** · S — ⌘+ and ⌘− in any terminal. The size is already a setting.
- **"New version ready · Restart" note** · S — the install-on-quit script already installs on quit.
- **Clean copy** · S — text copied from a chat with its lines rejoined. (From cmux)
- **What this chat read** · S — the `CLAUDE.md` and rules files a chat loaded. (Claude Code: `InstructionsLoaded`)
- **On battery while chats work** · S — one notification below 20% battery with chats still Working.

### Learning
- **Things you keep telling Claude** · M — a chat finds corrections you've made more than once and suggests a rule for each.
- **Overnight choices** · M — the decisions a `/sleep` run made, each with Keep or Change. Only if you use `/sleep` often.
- **Teach me this change** · S — a saved prompt that explains the idea behind what was just built.
- **Morning screen** · L — what finished overnight, what needs you, what is unpushed. Project home and the board cover most of it.

## 4. Claude would skip these

Still your call. Each has a reason it ranks last.

- **Subagent timeline** · S — rows already show durations; bars add only who overlapped whom, in a narrow pane. The data is there if parallel runs ever become hard to read.
- **Queue a task** · L, **Bigger prompt box** · M — Claude Code already queues typed input and has its own editor (Ctrl+G).
- **What each turn changed** · L — duplicates Claude Code's `/rewind` with a second snapshot system to keep correct.
- **Try a copy in the main folder** · L — mirrors a copy's edits into the repo folder: exactly the loose-edits state that once blocked a merge.
- **Race two chats** · L, **Chat relay** · L — doubles token use against the plan limits; `/feature` already chains build, review and fix.
- **Message several chats at once** · M — rare, and a wrong tick sends a line to the wrong chat.
- **Answer from the notification** · M — left out in `specs/next-four.md`; action buttons on an unsigned app's notifications are unreliable.
- **Peek** · M — the tray title and menu already answer "does anything need me?".
- **Say it out loud** · S — the notification sound covers it.
- **Talk through the page** · L, **Project film** · M, **Show mode** · L — a lot of work for something used a few times a year.
- **Cost in dollars** — Claude Code records 0 on a subscription (decided 2026-12-28).

## Left out on purpose (your decisions)

- **A custom chat screen instead of the terminal**: you rejected it on 2026-11-21, and the real CLI gets Claude Code's updates for free.
- **Renaming chats**: you chose against it on 2026-11-22.
- **Review dates on HQ cards**: you removed them on 2026-12-22.
- **A Stop button on cards**: you chose against it on 2026-12-28, as Esc in the chat already interrupts Claude.
- **Check on chats from your phone**: set aside on 2026-12-28. `claude --remote-control "<name>"` (or `/remote-control` in a chat) does it with no server of ours: outgoing connections only, same claude.ai sign-in, and the phone can answer permission requests and questions. The Mac must stay awake and online. Not tested: whether the board's hooks fire for prompts sent from the phone. If built, a Settings switch like **Chats use Chrome**.
- **Pausing idle chats without a click**: you chose the button on 2026-12-31.
- **Per-file staging**: decided against on 2026-12-26.

Removed as already built before this re-rating: Notification choices (a switch for each kind, 2026-12-28), Dev server status (Run this repo's dot, Stop, Restart and Open), Show in Finder and Copy path in the Files tree (2026-12-29).
