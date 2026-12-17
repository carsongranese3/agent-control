# Terminal: closer to VS Code (2026-12-16)

Applies to the shared `Terminal` component (chats and the project Terminal tab) unless noted.

## 1. GPU renderer
- Load `@xterm/addon-webgl`. If it throws or its context is lost, dispose it; xterm falls back to its DOM renderer. No visible setting.

## 2. Find (⌘F)
- ⌘F in a terminal opens a find bar over its top-right corner (`role="search"`, name "Find in terminal"): a text field ("Find"), toggle buttons **Match case**, **Use regular expression**, **Match whole word** (`aria-pressed`), **Previous match**, **Next match**, **Close find**, and a live result count ("3 of 12", "No results").
- Typing searches incrementally (`@xterm/addon-search`, highlights all matches). Enter = next, Shift+Enter = previous. Esc or Close: closes the bar, clears highlights, refocuses the terminal; the Esc never reaches App's Back handler.
- An invalid regex shows "No results", no error thrown.

## 3. Unicode widths
- Load `@xterm/addon-unicode11` and set `unicode.activeVersion = '11'` (emoji/CJK take two columns).

## 4. File links
- Hovering text that looks like a path (`a/b.ts`, `./x.md`, `/abs/path.ts`, optional `:line` or `:line:col`, also `path(line,col)`) underlines it **only if** main confirms it names an existing, non-hidden regular file inside the project. Click (⌘-click not required, same as URLs) opens it in the project's Preview, scrolled to `line`, with that line highlighted.
- New contract call `resolveTerminalLink(root, repo, text, cwd?)` → `{ path, line? } | null`. `path` is repo-relative. Main strips the `:line:col` suffix, tries `text` as absolute, then relative to `cwd` (only if `cwd` is inside the repo), then relative to the repo; confines with the file-viewer rules (§5); non-UUID-free strings over 1,024 chars → null.
- `cwd` comes from shell integration (§6, OSC 633 `P;Cwd=`); chats pass none (their cwd is the repo).

## 5. Several terminals per project, split panes
- Main keeps a list of shells per project. Contract:
  - `openTerminal(root, repo)`: unchanged — the project's first live shell, or a new one.
  - `newTerminal(root, repo, splitOf?)`: always spawns a shell; if `splitOf` is a live shell of the same project, it joins that shell's **group** (shown side by side), else a new group. At most 10 shells per project → `{ok:false}` "Too many terminals".
  - `listTerminals(root, repo)`: `TerminalInfo[]` `{ id, title, group }` in creation order; unknown project → `[]`.
  - `renameTerminal(id, title)`: title trimmed, 1–40 chars, no control chars; else ignored.
  - `killTerminal(id)`: ends the shell; `onTerminalExited(id)` fires as today.
- Default titles: the shell's name (`zsh`), then `zsh 2`, `zsh 3`… per project. Each pane is a `group` named `<title>: Terminal in <repo>`.
- Terminal tab UI (match the app; VS Code layout): a toolbar row — **New terminal**, **Split terminal**, **Find**, **Copy last command output**, **Kill terminal** — above the panes. Panes of the active group sit side by side with a 1px divider; the focused pane has an accent outline. When the project has 2+ shells, a list on the right (`<ul>` named "Terminals") has one row per shell, with `┌ ├ └` for split groups: a button with the title (click selects and focuses its group; double-click or F2 renames inline, Enter saves, Esc cancels and does not go Back) and a trash button "Kill <title>". Buttons rather than a listbox because each row has two actions.
- Only the active group's panes are mounted (each mount replays scrollback, per §Terminal catch-up). Last shell exits → today's "The shell exited. New terminal" note.
- **Run this repo** types into the first shell and shows its group.

## 6. Shell integration (project shells only)
- zsh: spawn with `ZDOTDIR=<resources>/shell/zsh`, `AGENT_CONTROL_ZDOTDIR=<user's ZDOTDIR or HOME>`. Our `.zshenv/.zprofile/.zshrc/.zlogin` source the user's own file of the same name with `ZDOTDIR` set to theirs, then switch back; `.zshrc` installs `precmd`/`preexec` hooks; `.zlogin` restores `ZDOTDIR` for good. `HISTFILE` stays the user's.
- bash: spawn with `['--init-file', <resources>/shell/bash/init.sh]`; it sources `/etc/profile` and the first of `~/.bash_profile`, `~/.bash_login`, `~/.profile` (login semantics), then installs hooks via `PROMPT_COMMAND` + a `DEBUG` trap.
- Other shells (fish, sh — the e2e default): unchanged, no integration.
- Sequences (VS Code's OSC 633): `A` prompt start, `B` prompt end, `E;<cmd>` command line (escaped), `C` output start, `D;<exit>` done, `P;Cwd=<dir>`.
- Renderer (any terminal that emits them): a ✓ (exit 0) or ✗ (non-zero) mark in a left gutter at each finished command's prompt line, with a tooltip "Exit code N"; clicking the mark copies that command's output. ⌘↑ / ⌘↓ scroll to the previous / next prompt. **Copy last command output** copies the newest finished command's output (lines between `C` and `D`), shows "Copied" briefly; disabled when there is none. Marks survive a remount because scrollback replays the sequences.

## Known limits
- Output replayed into a terminal of a different width than it was drawn at (a new shell's first prompt at the default 120 columns, or the pane narrowing when the Terminals list appears) can show zsh's `%` end-of-line mark and a repeated prompt. Live resizes reflow correctly.
- File links only match a path within one row (a long path wrapped onto two rows is not a link).
- Under test the WebGL renderer is off (`?nogpu`); the GPU path is covered only by the add-on's own fallback.

## Out of scope
Profiles, images, ligatures, sticky scroll, suggestions, quick fixes, moving terminals to windows, persistent sessions across app restarts.
