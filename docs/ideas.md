# Ideas for Agent Control

Written 2026-12-26. Nothing here is decided or built. Pick one and run it through `/feature`; delete it from here once it ships or you reject it.

**Size:** S = a small change in one or two files. M = several files, or main and renderer together. L = needs a spec first.

## Do these first

1. **End chat goes to the next chat** (yours, below). You hit it every time you end a chat.
2. **Search anything with ⌘K.** The app has nine rail items and no search.
3. **Resume chats after a restart.** Today, quitting the app or a crash loses every open chat.
4. **Allow / Deny on the board.** Most "needs you" stops are one click of work.

## Ending and switching chats

- **End chat goes to the next chat** (Carson's idea) · S
  End chat always goes to the Chats board now. Instead, open another chat, and go to the board only when none are left. Suggested order: same project first, then any other project; within each, Needs you, then Finished, then Working, longest-waiting first.
  - Decide: should it ever jump to a chat that is still Working in *another* project? I'd say no, and show the board, since there's nothing to do there.
  - Fix with it: a known race (`docs/decisions.md`, 2026-11-24) sometimes sends End chat to the project view instead of the board. It's the same code in `App.tsx`.
- **Next chat that needs you** · S
  A shortcut (say ⌘J) that jumps to the longest-waiting chat, using the same order. Clear the whole queue without going back to the board.
- **⌘1–⌘9 for open chats** · S
  Switch chats the way you switch browser tabs, plus ⌘N for a new chat in the current project and ⌘W to end one.
- **Undo End chat** · M
  End chat stops the chat at once, even mid-task. Show "Chat ended · Undo" for a few seconds, and resume the session if you click it. Better than an "Are you sure?" box every time.
- **Clear finished** · S
  One button on the Finished lane that ends every chat in it.

## Knowing what needs you

- **Allow / Deny on the board** · L
  Show what the chat is asking to do, with both buttons on the card and maybe on the notification. Already on the "Later" list. Needs a security review, because the app would be answering permission requests for you.
- **Say "finished" when it's finished** · S
  A chat that finishes notifies you with "*repo* needs you", the same title as a permission request. Use "*repo* finished".
- **Match the dot to the status** · S
  In the Sessions pane a finished chat has the same dot colour as one that needs you. The board already has a separate Finished colour.
- **Notification choices** · S
  Settings switches for permission, finished and exited, each with an optional sound.
- **Last message on the card** · M
  Show the first line or two of Claude's final message on a Finished card, so you can often end the chat without opening it.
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

- **Resume after restart** · L
  Remember open chats and offer to bring them back with `claude --resume`. This goes against "chats are throwaway", so I'd limit it to chats that were open when the app quit.
- **Hand off** · L
  When a chat gets long, one button writes a short summary and starts a fresh chat with it. Already on the "Later" list, and it fits how you work better than long chats do.
- **Context meter** · M
  A thin bar showing how full a chat's context is, so you know when to hand off. Check first that reading it doesn't replace your own status line.
- **What happened today** · M
  One page of the day's chats by project: name, time spent, commits made. Useful for picking up the next morning.
- **Did it get written down?** · M
  When you end a chat that changed code but not `docs/decisions.md`, offer "Log decisions first".

## Reviewing and shipping changes

- **See the diff** · M
  Click a file in Source control to see what changed, in colour. Now you can commit from the app but can't review there.
- **What this chat changed** · M
  A list of the files a chat edited, next to its Commands list. Tells two chats in one repo apart.
- **Uncommitted and unpushed on project cards** · S
  A small mark such as "3 changed · 2 to push" on each project card, so work doesn't get forgotten.
- **Two chats, one repo warning** · S
  Tell you when you start a second chat in a repo where another is Working, since they can overwrite each other.
- **Worktrees** · L
  The full fix for that: give a chat its own copy of the repo, then merge or discard it. Already on the "Later" list.
- **CI status** · M
  Show whether the last push passed its GitHub checks, with **Fix it** to start a chat on the failure.

## Finding things

- **⌘K search** · M
  One box for projects, chats, files, skills, agents and settings.
- **Search inside a project** · M
  Find a file by name, then text across files. The file tree has neither.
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

**Best of this round:** Send to chat, Stuck chat alert, Point at the page, Dev server status.

## Talking to chats

- **Send to chat** · M
  Select text in a file preview, terminal or subagent report and click **Send to chat**. It is typed into the open chat with its file and line, ready for you to add a question.
- **Reply from the board** · M
  A one-line reply box on a chat that is waiting for input, for answers like "yes" or "go with the second one".
- **Drag a file from the tree into a chat** · S
  Files dropped from Finder already work. Do the same for the app's own file tree.
- **Message several chats at once** · M
  Tick a few chats and send them all the same line, such as "commit and stop".
- **Prompt drafts** · S
  A small notes box per project for prompts you're still working out, kept after you quit, with **Start chat** on each one.

## Catching problems early

- **Stuck chat alert** · M
  Flag a chat that has been Working for a long time with no new command or output, or that keeps failing the same command.
- **Failed command mark on the card** · S
  The chat's Commands list has ✓ and ✗. Show "2 failed" on the board card too.
- **Leftover processes** · M
  When a chat ends, list any dev servers it left running, with **Stop** beside each.
- **Checkpoint before a chat** · L
  Save the repo's state when a chat starts, with one **Put it back** button if the result is bad. Hard part: not undoing your own edits made meanwhile.
- **Keep the Mac awake while chats work** · S
  A Settings switch that stops sleep only while a chat is Working.

## Browser and testing

- **Point at the page** · L
  Click an element in the Browser tab and say what's wrong with it. The chat gets a screenshot, the element and your note. Great for "move this" and "wrong colour".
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
  The install-on-quit script already does this from Claude Code. Add a small "New version ready · Restart" note in the app.

## Bold ones

- **Race two chats** · L
  Give the same task to two chats in separate worktrees, compare the results, and keep one. Needs Worktrees first.
- **Chat relay** · L
  Set up steps once (build, review, fix), and each finished chat starts the next.
- **Morning screen** · L
  One page when you open the app: what finished overnight, what needs you, what is unpushed, and a suggested first task per project.
- **Ask about all my projects** · M
  One box that starts a chat able to read every repo, for questions like "where did I already build a date picker?"

# Round 3

From four subagents: similar tools, Claude Code's own features, friction in the app, and original ideas.

**Best of this round:** Suggested chats, Read the plan properly, Pick a direction.

## Small things that slow you down

- **Needs you count on the Chats button** · S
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

- **Suggested chats** · M
  When Claude spots something outside the current task, it offers a **Start chat** card with the prompt already written. Suits short chats. (From the Claude desktop app)
- **Read the plan properly** · M
  Show a chat's plan as formatted text in the centre, with **Start a fresh chat with this plan**. (From Claude desktop and Conductor)
- **Answer Claude's questions on the card** · M
  Show a multiple-choice question with its options as buttons. Less risky than Allow / Deny, so it could come first.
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
  Click changed lines, leave notes, and send them to the chat together. Needs See the diff first. (From Claude desktop)
- **Commit only this chat's files** · M
  Tick just the files one chat edited, so two chats in one repo don't end up in one commit. Files changed by shell commands would be missed.
- **Open ports on cards** · M
  A chip such as `:3000` on a chat: click to open the page, × to stop the server. (From cmux and Superset)

## Prototypes and showing your work

- **Pick a direction** · M
  Open a chat's prototype canvas (a Claude artifact) in the Browser tab with a small A / B / C / D bar beside it. Click one and add a reason; the chat records it in `taste.md` and carries on. The canvas already shows the versions side by side, so the app only adds the picking.
- **Taste by kind of project** · M
  Different kinds of project want different designs. Sort `taste.md` into rules for everything, rules per kind (gifts, serious apps, tools, sites) and picks for one project, and give each project a kind, so a chat reads only what applies.
- **First-time user test** · M
  An agent uses your app as someone new to it, such as a grandparent, and reports where it got stuck, with screenshots.
- **Talk through the page** · L
  Record yourself clicking and talking; the chat gets a numbered list of comments with screenshots. Build Point at the page first.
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

- **Allow / Deny:** possible. A `PermissionRequest` hook can answer, with a 10-minute default time limit.
- **Resume after restart, Undo End chat:** possible, with `--session-id` at the start and `--resume` later.
- **Worktrees:** `claude --worktree` makes the separate copy, so this may be smaller than L.
- **Last message on the card:** now S. The `Stop` hook includes the final message.
- **Context meter:** partly. Hooks give the size of the context window but not how much is used; that is in the status line data.
- **Usage limit warning:** partly. Reported to be only in the status line data, so the app would have to wrap your own status line. Not double-checked.
- **Check on chats from your phone:** `claude --remote-control` may do this without a server of our own. Check its login and security first.

# Left out on purpose

- **A custom chat screen instead of the terminal**: you rejected it on 2026-11-21, and the real CLI gets Claude Code's updates for free.
- **Renaming chats**: you chose against it on 2026-11-22.
- **Review dates on HQ cards**: you removed them on 2026-12-22.
