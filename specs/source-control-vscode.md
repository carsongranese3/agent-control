# Source control like VS Code's (2027-01-01)

The Source control section under Files is rebuilt to look and work like VS Code 1.151.1's Source Control view (Modern UI): its **Changes** and **Graph** panes. Sizes, layout, wording and git status colours are VS Code's; background, text and accent stay the app's. The "…" menu of git commands (stash, branches, tags, remotes, undo commit, checkout, cherry-pick) is **not** built.

Kept from before, even where VS Code differs: hidden files (`.env` and the like) are never listed, staged or shown; Discard keeps every check it has and sends untracked files to the Trash; Pull and Sync are fast-forward only; a chat's own copy never fetches, pulls, pushes or syncs; Changes and Graph stay inside the one Source control section and scroll together.

## A. Changes

- **A1 Groups.** Rows are grouped, in this order: **Merge Changes** (conflicts), **Staged Changes**, **Changes** (unstaged and untracked). Merge and Staged are hidden when empty; Changes always shows. Each header is 22px, collapsible, with a round count badge.
- **A2 Row.** 22px: file icon, name, dimmed folder (`.9em`, 70%), then the status letter (11px, weight 600) in its colour: `M` `A` `D` `R` `U`, and `!` for a conflict. The name is not coloured; a deleted file's name is struck through. The letter's tooltip is VS Code's (Modified, Untracked, Deleted, Index Modified, Index Added, Index Deleted, Index Renamed, Conflict). Colours (Dark 2026): modified `#E5BA7D`, added / untracked / renamed `#73C991`, deleted / conflict `#F48771`.
- **A3 Row buttons**, shown on hover or focus, left to right: Changes row: **Open File**, **Discard Changes**, **Stage Changes**. Staged row: **Open File**, **Unstage Changes**. Merge row: **Open File**, **Stage Changes**. Clicking the row opens its diff, as before.
- **A4 Group buttons**, on hover or focus: Changes: **Open Changes** (one diff of the group), **Discard All Changes**, **Stage All Changes**. Staged: **Open Staged Changes**, **Unstage All Changes**. Merge: **Stage All Merge Changes**.
- **A5 Right-click a row**: Open Changes, Open File ─ Discard Changes, Stage Changes, Add to .gitignore (Changes); Unstage Changes (Staged); Stage Changes (Merge) ─ Reveal in Finder. Right-click a group: its A4 actions without Open.
- **A6 Several rows.** ⌘-click toggles a row, Shift-click selects a range; a plain click selects one and opens it. A row button or menu item on a selected row acts on every selected row of that group. ↑ / ↓ move between rows and headers.
- **A7 Discard asks first**, in VS Code's words: one tracked file `Are you sure you want to discard changes in '<file>'?` → **Discard File**; one deleted file `Are you sure you want to restore '<file>'?` → **Restore File**; one untracked file `Are you sure you want to DELETE the following untracked file: '<file>'? You can restore this file from the Trash.` → **Move to Trash**; several `Are you sure you want to discard ALL changes in <N> files? This is IRREVERSIBLE! Your current working set will be FOREVER LOST if you proceed.` → **Discard All <N> Files**. Several files are discarded one at a time and stop at the first failure.
- **A8 Staging a conflict** (always, whether or not its text still has conflict markers: the app does not read the file to check) asks `Are you sure you want to stage <file> with merge conflicts?` (several: `<N> files`) → **Yes**.
- **A9 Message box.** One line tall (26px), grows with its text to 10 lines, then scrolls. Placeholder `Message (⌘Enter to commit on "<branch>")`. ⌘Enter runs the button.
- **A10 Button** (26px, full width), first match:
  1. there is something to commit → **✓ Commit**, with a **More Actions…** dropdown: Commit, Commit (Amend) ─ Commit & Push, Commit & Sync (the last two not in a copy);
  2. the branch has no upstream and the repo has a remote → **Publish Branch**;
  3. ahead or behind → **Sync Changes 2↓ 1↑** (behind first; a zero side is left out);
  4. else **✓ Commit**, disabled.
  In a copy only 1 and 4 apply. Commit needs a message; Commit (Amend) with an empty message keeps the last commit's message.
- **A11 Nothing staged.** Commit then asks `There are no staged changes to commit. Would you like to stage all your changes and commit them directly?` → **Yes** (this once), **Always**, **Never**. Always stops asking. After Never, "something to commit" means staged changes only. The choice is kept in `localStorage` (`ac:git:smartCommit`).
- **A12 Sync** pulls (fast-forward only), then pushes. The first time it asks `This action will pull and push commits from and to "<upstream>".` → **OK**, **OK, Don't Show Again** (`ac:git:confirmSync`).
- **A13 Header buttons** on the Changes header, on hover or focus: **Commit**, **Refresh**, **Views and More Actions…** with View as List / View as Tree and Sort Changes by Name / Path / Status (list only; default path). Tree mode shows folders (single-child chains as one row `a/b/c`) with **Discard Changes** / **Stage Changes** or **Unstage Changes** on each folder. Mode and sort are kept in `localStorage` (`ac:git:view`, `ac:git:sort`).

## B. Graph

- **B1 Commits** of the branch and of its upstream (so commits not pulled yet are listed), 50 at a time; more load when the last row scrolls into view.
- **B2 Row.** 22px: the lane drawing, the subject, the author dimmed. HEAD's row is bold. Lanes follow VS Code's drawing: 11px per lane, curves for branches and merges, HEAD a ring, a merge commit a double ring. The branch's lane is blue, its upstream's purple, other lanes take VS Code's five lane colours in turn.
- **B3 Pills** only for the current branch (blue, branch icon and name) and its upstream (purple, cloud icon; its name too when the branch's pill is not on the same commit).
- **B4 Incoming / Outgoing.** When the branch and its upstream differ: an **Outgoing Changes** row above HEAD when HEAD is ahead, and an **Incoming Changes** row above the commit both share when the upstream is ahead. Neither opens anything.
- **B5 Click a commit** to expand it to its changed files (icon, name, folder, letter); click again to collapse. A file opens that file's diff in that commit. The row's **Open Changes** button (hover or focus) opens the whole commit's diff.
- **B6 Right-click a commit**: Open Changes ─ Copy Commit Hash, Copy Commit Message.
- **B7 Hover a commit** for half a second: a card with the author, the date (relative and absolute), the subject, `N files changed, +X −Y`, its pills and its short hash.
- **B8 Header buttons**, on hover or focus: **Go to Current History Item**, then outside a copy **Fetch From All Remotes**, **Pull**, **Push** (or **Publish Branch** without an upstream), then **Refresh**.

## C. Contract (`docs/api.md` §14)

New: `gitStage`, `gitUnstage`, `gitSync`, `gitFetch`, `gitLog`, `gitCommitFiles`, `gitIgnore`. Changed: `GitFileStatus` gains `'!'`; `GitCommit` gains `parents`; `GitState` gains `head`, `upstreamHead`, `mergeBase`; `gitCommit` takes `opts` (`all`, `amend`) and no longer stages on its own; `gitShow` takes a `path`; `gitDiffAll` takes `staged`.

## D. Edge cases

- Every path a write takes must be one `gitStatus` lists at that moment, on the matching side; anything else is refused and nothing changes.
- Add to .gitignore appends to `<repo>/.gitignore` only when that is a regular file or absent (never a link); it is the one file the panel writes itself.
- A repo with no commits: Unstage works (`git rm --cached`), the Graph says "No commits yet.", Amend fails with git's message.
- A git failure shows git's message under the button, as before.
- Not built, said plainly: the "…" git commands; Open File (HEAD); Reveal in Explorer View; the ref picker (the Graph is always "Auto"); VS Code's two-way prompts for a file deleted on one side of a conflict; opening an editor for an empty commit message (the button is disabled instead); a tree view of a commit's files.
