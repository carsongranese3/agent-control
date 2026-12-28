# Ideas for Agent Control

Written 2026-12-26. Nothing here is decided or built. Pick one and run it through `/feature`; delete it from here once it ships or you reject it.

**Size:** S = a small change in one or two files. M = several files, or main and renderer together. L = needs a spec first.

## Ending and switching chats

- **⌘1–⌘9 for open chats** · S
  Switch chats the way you switch browser tabs, plus ⌘N for a new chat in the current project and ⌘W to end one.
- **Clear finished** · S
  One button on the Finished group that ends every chat in it.

## Knowing what needs you

- **Allow / Deny for subagents** · L
  The board answers only the main Claude's requests. A subagent's terminal prompt stays hidden while the board waits, so this needs a way round that first.
- **Notification choices** · S
  Settings switches for permission, finished and exited, each with an optional sound.
- **Menu bar list** · M
  Clicking the menu bar icon drops down the open chats and their status. Click one to open it.

## Starting chats

- **Quick start from anywhere** · M
  A Mac-wide shortcut opens a small box: pick a project, type the task, press Enter. You never leave the app you're in.
- **Saved prompts per project** · M
  Buttons for what you type often: `/feature`, `/code-review`, "commit everything", "update graph". HQ's Run checkup already works this way.
- **Start from a screenshot** · M
  Paste an image into the New chat box and the chat starts with it attached.
- **Start from a GitHub issue** · M
  List a repo's open issues on the GitHub tab, each with a **Start chat** button that passes in the title and text.
- **Queue a task** · L
  Write the next task while a chat is Working; it is sent when the chat finishes.

## Keeping context when chats end

- **Context meter** · M
  A thin bar showing how full a chat's context is, so you know when to hand off. Check first that reading it doesn't replace your own status line.
- **What happened today** · M
  One page of the day's chats by project: name, time spent, commits made. Useful for picking up the next morning.
- **Did it get written down?** · M
  When you end a chat that changed code but not `docs/decisions.md`, offer "Log decisions first".

## Reviewing and shipping changes

- **What this chat changed** · M
  A list of the files a chat edited, next to its Commands list, for chats that share the repo. A chat in its own copy already has **Changes**.
- **CI status** · M
  Show whether the last push passed its GitHub checks, with **Fix it** to start a chat on the failure.

## Finding things

- **Search inside a project** · M
  Find a file by name, then text across files. The file tree has neither, and ⌘K leaves files out.
- **Pinned and recent projects** · S
  Put the projects you use most at the top of the Projects tab and the quick-start menu.
- **Past chats** · L
  Search old sessions by project and title and reopen one. Lower priority, as you treat chats as disposable.

## Seeing usage

- **Time and tokens per project** · M
  From your original notes. Start with working time, which the app already measures, and add tokens later.
- **Usage limit warning** · M
  Show how close you are to your Claude limit before you start several chats. Check first whether Claude Code gives the app that number.
- **Memory per chat** · M
  Show the memory each chat and its background shells use, and flag a heavy one. Worth it after the November lock-ups.

## Bigger bets

- **Grid view** · L
  Two to four live terminals side by side, across projects. Your notes ask to "see all of them running at the same time".
- **Check on chats from your phone** · L
  See what needs you and answer it away from the Mac. The most useful idea here, and the riskiest: today nothing outside your Mac can reach the app.
- **Scheduled chats** · L
  Run a prompt at a set time, such as HQ's `/checkup` every Monday morning, and find it in the Finished lane.
- **Subagent timeline** · M
  Bars showing when each subagent ran and which overlapped. Nice to look at, but the current list already tells you most of it.

# Round 2

**Best of this round:** Dev server status.

## Talking to chats

- **Reply from the board** · M
  A one-line reply box on a chat that is waiting for typed input, for answers like "yes". Multiple-choice questions are already answered on the card.
- **Drag a file from the tree into a chat** · S
  Files dropped from Finder already work. Do the same for the app's own file tree.
- **Message several chats at once** · M
  Tick a few chats and send them all the same line, such as "commit and stop".
- **Prompt drafts** · S
  A small notes box per project for prompts you're still working out, kept after you quit, with **Start chat** on each one.

## Catching problems early

- **Leftover processes** · M
  When a chat ends, list any dev servers it left running, with **Stop** beside each.

## Browser and testing

- **Dev server status** · M
  A dot on **Run this repo** showing whether it is running, with **Stop** and **Restart**, and its address opening in the Browser tab.
- **Phone and desktop side by side** · M
  Show one page on two devices at once. The device picker shows one per tab.
- **Send page errors to a chat** · M
  A count of console errors on the Browser tab; click it to pass them to the open chat.
- **Before and after screenshots** · M
  Save the page when a chat starts and again when it finishes, and compare them with a slider.

## Your projects

- **Project home** · M
  Above the README, show the latest decisions, open chats, uncommitted files and last commit, so you can see where you left off.
- **To-do list per project** · M
  Read a plain `TODO.md` in the repo, tick items off, and start a chat on any one. This ideas file could work the same way.
- **New project button** · M
  Name it and pick a root; the app makes the folder and opens a chat on `/build-project`.
- **Project health check** · M
  Mark repos with no `CLAUDE.md`, no README, or no commits in months.
- **Colour or icon per project** · S
  Shown on cards and chats, so you can tell five open chats apart at a glance.
- **Hide projects** · S
  Move repos you've stopped working on out of the main grid.

## Skills, agents and HQ

- **Run a skill from its card** · S
  Skill cards open the file. Add **Run in…**, which picks a project and starts a chat with that skill.
- **Skills you never use** · M
  Show when each skill and agent was last used, so you can delete the dead ones.
- **Make a skill from a chat** · M
  When a chat went well, one button asks Claude to turn what it did into a skill.
- **Capture a note to HQ** · M
  A quick box that starts an HQ chat to file the note in the right area, so the app still doesn't write to `~/hq` itself.

## Comfort and polish

- **Focus mode** · S
  Hide everything but the terminal with one key.
- **Terminal text size** · S
  ⌘+ and ⌘− in any terminal, remembered.
- **Reopen where you left off** · S
  Start on the last project and tab instead of the Chats board.
- **Light mode** · M
  Light / Auto / Dark in Settings, as you've picked for your other apps.
- **Shortcut list** · S
  Press ⌘/ to see every shortcut. Worth it once there are more than a few.
- **App updates itself on quit** · S
  The install-on-quit script already does this from Claude Code, with a popup once it's installed. Add a small "New version ready · Restart" note in the app.

## Bold ones

- **Race two chats** · L
  Give the same task to two chats in separate worktrees, compare the results, and keep one. Own copy already gives each chat its worktree.
- **Chat relay** · L
  Set up steps once (build, review, fix), and each finished chat starts the next.
- **Morning screen** · L
  One page when you open the app: what finished overnight, what needs you, what is unpushed, and a suggested first task per project.
- **Ask about all my projects** · M
  One box that starts a chat able to read every repo, for questions like "where did I already build a date picker?"

# Round 3

From four subagents: similar tools, Claude Code's own features, friction in the app, and original ideas.

**Best of this round:** Read the plan properly, Pick a direction.

## Small things that slow you down

- **Needs an answer count on the Chats button** · S
  Inside a project, nothing on screen shows that another project is waiting.
- **Projects remember their state** · M
  Keep the open tab, file and folders when you leave a project and come back.
- **Push while files are changed, and Pull** · M
  Push only appears when nothing is uncommitted, and there is no Pull.
- **Start again** · S
  A crashed chat only offers Dismiss. Add a button that starts a new one with the same project and name.
- **Better errors** · S
  Add Retry to "Couldn't read your projects", a × on the error banner, and "Couldn't reach localhost:3000 · Retry" in the Browser tab.
- **Open in editor / Show in Finder / Copy path** · S
  On right-click for any file or project.
- **More than one run command** · S
  A small menu beside **Run this repo** with the repo's test, build and lint scripts.
- **Mark as unread** · S
  Keep a chat flagged when you've looked but can't deal with it yet.

## Working with Claude

- **Read the plan properly** · M
  Show a chat's plan as formatted text in the centre, with **Start a fresh chat with this plan**. (From Claude desktop and Conductor)
- **Branch off this chat** · M
  Open a second chat that knows everything the first one does, to try another approach.
- **Bigger prompt box** · M
  A proper editor for long prompts that pastes into the terminal. Try Claude Code's own Ctrl+G first; it may be enough.
- **Second repo in one chat** · S
  An "Also open" picker on New chat, for work that spans two projects.
- **Compacting label** · S
  Say when a chat is trimming its context, so it doesn't look stuck.
- **Task list on the card** · M
  Show the task Claude is on, such as "3 of 7 · Write tests".

## Reviewing

- **Comment on lines of the diff** · M
  Click changed lines, leave notes, and send them to the chat together. The diff view is there to build on. (From Claude desktop)
- **Commit only this chat's files** · M
  Tick just the files one chat edited, for two chats that share the repo. Files changed by shell commands would be missed. Own copy with **Merge** already keeps them apart.
- **Open ports on cards** · M
  A chip such as `:3000` on a chat: click to open the page, × to stop the server. (From cmux and Superset)

## Prototypes and showing your work

- **Pick a direction** · M
  Open a chat's prototype canvas (a Claude artifact) in the Browser tab with a small A / B / C / D bar beside it. Click one and add a reason; the chat records it in `taste.md` and carries on. The canvas already shows the versions side by side, so the app only adds the picking.
- **First-time user test** · M
  An agent uses your app as someone new to it, such as a grandparent, and reports where it got stuck, with screenshots.
- **Talk through the page** · L
  Record yourself clicking and talking; the chat gets a numbered list of comments with screenshots. Builds on Point.
- **Try it on my phone** · S
  A QR code that opens the running app on your real phone. Anyone on the same Wi-Fi could open it too, so keep it off until clicked.
- **Taste check** · S
  An agent compares the open page with `taste.md` and lists only what breaks it, using the rules for that kind of project.
- **Project film** · M
  Save a screenshot each time a chat finishes, then watch the project grow. Good for your personal site.
- **Show mode** · L
  Full screen, one finished project at a time, for when someone asks what you've been making.

## Learning and staying aware

- **Things you keep telling Claude** · M
  A chat finds corrections you've made more than once and suggests a rule for each. You accept or reject them.
- **Overnight choices** · M
  List the decisions a `/sleep` run made, each with **Keep** or **Change**. Only worth it if you use `/sleep` often.
- **Teach me this change** · S
  A saved prompt that explains the main idea behind what was just built, using your code.
- **Peek** · M
  Hold a key in any app to see every chat's status; let go and it's gone.
- **Say it out loud** · S
  Speaks "Cookbook finished" when you're in another app. Off by default.

## What Claude Code allows

Checked against the official docs and `claude` 2.1.358 on 2026-12-26, except where noted. None of it has been tried in the app.

- **Context meter:** partly. Hooks give the size of the context window but not how much is used; that is in the status line data.
- **Usage limit warning:** partly. Reported to be only in the status line data, so the app would have to wrap your own status line. Not double-checked.
- **Check on chats from your phone:** `claude --remote-control` may do this without a server of our own. Check its login and security first.

# Round 4

Added 2026-12-28. From four subagents (friction found by reading the code, Claude Code features the app doesn't use, similar tools, your own workflow) and Claude's own list. Ideas credited to Claude Code's docs name hook fields and flags that were read there but not tried in the app.

**Best of this round:** Everything follows the copy, Asked a question, Run stage on the card.

## Own copy

- **Everything follows the copy** · M
  In a chat with its own copy, **Run this repo**, new terminals and Source control still act on the main repo, so you can test the version without the chat's changes and not notice. Make them follow the copy, with a label saying which one you're in.
- **Fix the conflict** · M
  A conflicting Merge is undone and you get one sentence. Name the clashing files and add **Ask Claude to fix it**, which has the copy's chat bring in the repo's latest commits and resolve them, ready to Merge again.
- **Update a copy from main** · M
  A copy shows "3 behind" once the repo has moved on, with **Update**. Today you find out only at Merge. (From Nimbalyst and Vibe Kanban)
- **Set up a copy** · M
  A copy starts without `.env` and `node_modules`, so its chat often can't run the app. A per-project list of files to copy in and one command to run, such as `npm install`. Left out of the first build on purpose: the app would be writing a secrets file into the repo folder, so it needs your say first. (From Conductor and Superset)
- **A port for each copy** · S
  Each copy's chat gets its own port number, and **Run this repo** uses it, so two copies can both run their dev server. (From Conductor)
- **Checks before Merge** · M
  Merge first runs the repo's test and typecheck commands in the copy and shows pass or fail beside the button, with **Fix it** sending a failure to the chat. (From Conductor)
- **Pick a kept copy back up** · M
  A copy whose chat ended offers only Changes, Merge and Discard. Add **Continue in a new chat**, and a "1 kept copy" note on the project card so it isn't forgotten.
- **Open a pull request from a copy** · M
  Beside Merge: push the copy's branch and open a pull request with `gh`, for repos where you'd rather review on GitHub.
- **Try a copy in the main folder** · L
  A switch that mirrors a copy's changes into the repo while it's on, so the dev server and the install-on-quit build run the copy's code. Off puts the repo back. (From Conductor and Sculptor)

## The board

- **Asked a question** · M
  Claude often ends a turn with a question in plain text, and the chat lands in Finished although it needs you. When its last message ends in a question, put it under Needs an answer as "Asked a question".
- **Stop** · S
  A button on Working cards and in the chat header that interrupts Claude without ending the chat. Most useful on a chat marked stuck, which today offers only Open.
- **Show the edit on the Allow card** · M
  When Claude asks to edit a file the card shows only the path. Show the old and new lines there, so you can allow it without opening the chat.
- **Readable Allow cards for long commands** · S
  For a very long command, show its start and end with the middle folded. (From Paradev)
- **Allow always** · M
  A third button beside Allow / Deny that picks Claude Code's own "don't ask again" answer, so the same request stops coming back.
- **Keys on the board** · S
  ↑ and ↓ move between cards, Enter opens one, A and D answer a permission request.
- **Carry on by itself** · M
  A chat stopped by a dropped connection is retried; one stopped by the usage limit continues when the limit resets, with "resumes 3:00pm" on its row. Off by default. Check first that the app can tell why a turn ended. (From cmux and Paradev)
- **Waiting time on the card** · S
  "Waiting 12 min" on chats that need an answer, longest first.
- **Group the board by project** · S
  A switch that lists chats under their project, for days with many chats in a few repos.
- **Note on a chat** · S
  One line you write on a card, such as "waiting for the API key". Not a rename: the chat's name stays.
- **Answer from the notification** · M
  Allow and Deny buttons on the macOS notification itself, so a simple request never pulls you back into the app.
- **Blocked by auto mode** · M
  A list on a card of the calls Claude Code's automatic check refused, with the reason, so you can see why a chat stalled. (Claude Code: the `PermissionDenied` hook)
- **Chats started outside the app** · M
  Show Claude sessions you started in a plain terminal, read-only, so the board is complete. (Claude Code: `claude agents --json`; its output wasn't checked)

## Starting chats

- **Start in plan mode** · S
  A tick on New chat: Claude proposes a plan before it edits anything. Pairs with **Read the plan properly**. (Claude Code: `--permission-mode plan`)
- **Model per chat** · S
  A model picker beside Own copy, so a quick job can use Haiku without changing Settings for every later chat.
- **Start as an agent** · S
  A picker that starts the chat as one of your team's agents, such as qa-agent. (Claude Code: `--agent`, behaviour not confirmed)
- **Feature from selection** · S
  Select a line in `docs/ideas.md`, `changes.txt` or a spec and choose **New /feature chat**: a fresh chat opens with `/feature <that text>` typed, not submitted.
- **Quick question without a chat** · M
  A small box on a project that asks one question with a cheap model and shows the answer, with no chat left behind. (Claude Code: `claude -p`)
- **What resuming costs** · S
  The Resume list shows how long each chat has been idle and roughly what reopening it costs. (Claude Code: `SessionStart` fields such as `estimated_cache_write_usd`)

## Your /feature flow

- **Run stage on the card** · M
  A chat's row shows where its `/feature` run is, such as "Step 5 · Gate", and the open checkpoint question. Large runs already write this to `## Current run` in the repo's `CLAUDE.md`; smaller ones would report it through a new MCP tool. A project with a run and no chat gets **Resume run**.
- **Gate verdict on the card** · M
  When a qa-agent or security-auditor subagent finishes, the row shows "QA: GO" or "Security: NO-GO · 2 High", from the report the app already keeps.
- **Changed since the gate** · M
  Source control shows "QA GO at 14:02 · 3 files changed since" beside Commit, so you know whether what you're committing is what was checked.
- **Did it test?** · S
  A chip on a Finished card: tests passed, failed or not run, worked out from the chat's Commands list and the project's Test command.
- **Started before the setup changed** · S
  A chat started before you edited an agent, a team's `FLOW.md` or the repo's `CLAUDE.md` gets an "old setup" mark with **Start fresh**.
- **Team on the project** · S
  Project cards show their team, and the New subagent picker lists that team's agents first.
- **Find a decision** · M
  ⌘K also searches the dated lines of every project's `docs/decisions.md` and `~/.claude/taste.md`, and opens the file at that line.
- **Inboxes on the HQ page** · M
  Counts of what is waiting (Brain Dump recordings, saved links, video-tip notes), each with a button that starts the right chat. The app only counts files.
- **Prototypes button** · S
  Opens the project's canvas in the Browser tab from the link in `docs/design.md`.

## Source control

- **All changes in one view** · S
  One scrollable diff of everything uncommitted, as copies already have. Today you open each file in turn.
- **Discard one file's changes** · M
  An undo button on each row under Changes, with a question first, plus **Stash all** and **Bring back**.
- **Undo a chunk from the diff** · M
  A button on each changed block that puts it back, for when a chat got nine things right and one wrong. (From the Codex app)
- **Branches** · M
  Click the branch name to switch or make a branch, with a warning if chats are running in that repo.
- **Click a commit** · M
  A commit in the Graph opens what it changed, with **Copy hash** and, for the latest unpushed one, **Undo commit**.
- **Write the commit message** · M
  A button that drafts the message from the changes. You still press Commit.
- **Work not committed for days** · S
  A project card's changed count turns amber with an age, such as "14 files · 3 days". Nothing is committed unless you ask, so this is the only warning that finished work is unprotected.
- **Same file, two chats** · M
  Tell you when two chats sharing a repo have both edited one file, naming the file.
- **What each turn changed** · L
  A snapshot before each prompt gives a chat a list of its turns, each opening that turn's diff, with **Go back to here**. Claude Code's `/rewind` can't be seen from the board. (From Conductor and Opcode)

## Browser

- **Browser keys** · M
  ⌘R reload, ⌘L address bar, ⌘T new tab, ⌘F find in page, ⌘+ and ⌘− zoom. Try ⌘R first: it probably reloads the whole app window today.
- **Dark mode and reduced motion switches** · S
  Beside Device, so you can check a page both ways without changing your Mac's settings. Chats could set them too.
- **Inspect** · S
  Opens Chrome's developer tools for the page. Check that it works while a device is chosen.
- **Downloads that work** · M
  Downloads are cancelled with no message. Save files from your own local apps to Downloads with **Show in Finder**, and say so when another site's is blocked.
- **What Claude saw** · M
  A strip of the screenshots a chat took through its browser tools, so you can check what it looked at.

## Memory and safety

- **Pause a chat** · M
  Stops a chat's process to free memory but keeps its row as Paused; one click resumes it. A chat Finished for hours shows "idle 17 h · 340 MB" with **Pause** and **End**. (From cmux)
- **Low-memory brake** · L
  When macOS memory turns critical, pause the heaviest process a chat started (not Claude itself) and show **Resume** or **Stop it**. The November freeze was one 11 GB Python loop. Check that pausing is safe first.
- **Real-data tripwire** · M
  Mark in red any chat command that looks like it touches real data: `rm` with a wildcard, reset, seed or erase, or the repo's `Run dev:` command where the test command belongs. The main agent's are held for Allow / Deny.
- **On battery while chats work** · S
  One notification below 20% battery with chats still Working, since the app keeps the Mac awake for them.
- **Permission log** · M
  What you allowed today, per project, with "you allowed `npm test` 14 times" and a button that starts a chat on `/fewer-permission-prompts`.
- **Self-check page** · M
  One page showing whether hooks are arriving, the `claude` version, whether `gh` is signed in and the browser tools are up, for when a chat's status looks wrong.

## In the chat

- **Prompt marks** · S
  Each prompt you sent leaves a tick on the chat's scrollbar, and ⌘↑ / ⌘↓ jump between them, as project shells already do between commands. (From cmux)
- **Paste last screenshot** · S
  A shortcut that types the newest Mac screenshot's path into the open chat. (From cmux)
- **Clean copy** · S
  Text copied from a chat comes with its lines rejoined, not broken at the terminal's width. (From cmux)
- **Search every terminal** · M
  One box that searches the text of all open chats and shells, and jumps to the match. Answers "which chat printed that error?". (From cmux)
- **Follow along** · M
  The preview opens each file as Claude edits it, so you can watch the work without reading the terminal.
- **Chat shows you a file** · S
  A new MCP tool that lets a chat open a file in the preview at a line, for "look at this".
- **Files refresh as Claude edits** · M
  The file tree and Source control update when a chat changes a file, not only on window focus. (Claude Code: `PostToolUse` file paths)
- **Subagent tokens** · M
  Each subagent row shows its tokens and tool calls, so the expensive ones stand out. (Claude Code: the Agent tool's `PostToolUse` response)
- **What Claude kept after compacting** · M
  After a chat trims its context, open the summary it kept, so you can correct it before carrying on. (Claude Code: `PostCompact`)
- **What this chat read** · S
  The `CLAUDE.md` and rules files a chat loaded, and why. (Claude Code: `InstructionsLoaded`)
- **A start window for the empty board** · S
  A small drawing and one **New chat** button, replacing the bare "No chats open." line, as `taste.md` asks for empty pages.

# Left out on purpose

- **A custom chat screen instead of the terminal**: you rejected it on 2026-11-21, and the real CLI gets Claude Code's updates for free.
- **Renaming chats**: you chose against it on 2026-11-22.
- **Review dates on HQ cards**: you removed them on 2026-12-22.
