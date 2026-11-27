# Spec: GitHub tab (delta on v2)

Status: approved 2026-11-24 · Mode B (change to the built v2)
Extended 2026-11-25 by GitHub Lists (cards per List, `gh api graphql`); see decisions.md and api.md §7.
Sources: `docs/decisions.md` "2026-11-24 — GitHub section scope" (settled, not re-asked here), `specs/v1.md` §1 rail decision and AC17, `specs/v2.md`, `docs/api.md` (§2 Roots, §4 test hooks, §5 validation), `docs/design.md`, `src/main/env.ts`, `src/main/repos.ts`.

Everything in `specs/v1.md` and `specs/v2.md` stays true unless a section below replaces it. No prototype: the tab reuses the Projects-tab look (h1 + subline, banners, `.proj` card grid `minmax(260px, 1fr)`, pills, mono labels; `docs/design.md` tokens).

---

## 1. Scope

**In**
1. The **GitHub** rail item becomes a real tab, like Projects.
2. It lists the signed-in `gh` account's **own** repos (no org repos), each marked **local** or **not local** against the default root.
3. A local repo opens its project view. A not-local repo has **Clone**: clone into the default root, then add it to GitHub Desktop.
4. Data comes from the `gh` CLI only. No OAuth, no token in the app, no new npm dependency.

**Out (do not build)**: org or collaborator repos; filter/search; cancelling a clone from the UI; clone progress percentage; cloning into roots other than the default; pull/fetch/sync of local repos; opening repos on github.com (window navigation stays denied); issues/PRs; any write to GitHub.

## 2. Current behaviour that changes

| Now | After |
|---|---|
| GitHub rail item: disabled placeholder, `aria-disabled="true"`, tooltip "Coming later" (v1 §1, AC17) | A real tab button named **GitHub**, `aria-current="page"` when shown (§4) |
| The app writes only `<userData>/roots.json` | Clone also creates `<default root>/<name>`, written by `gh`/`git`, never by the app itself (decision 2026-11-24) |
| Quit asks only when chats are open (v1 F8) | It also asks when clones are running (§8) |

Unchanged: Chats, Projects, Claude/Skills/Agents/Plugins entries, the three-pane view, roots, chats and hooks.

## 3. Concepts

- **gh**: found by scanning the captured login `PATH` (as `findClaude` does for `claude`), rechecked on each GitHub list call. Run with `execFile`/`spawn` and an args array, never a shell; env = the cached login env (`withoutClaudeSession`) plus `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `NO_COLOR=1`, `GIT_TERMINAL_PROMPT=0`; stdin ignored (so nothing can hang on a prompt). The app never reads, passes or stores a token; `gh` uses its own credentials.
- **List call**: `gh repo list --json name,nameWithOwner,description,isPrivate,isFork,isArchived,pushedAt --limit 1000` (no owner argument = the signed-in account's own repos; org repos are never included). 30s timeout, stdout capped at 10MB.
- **Owner** shown in the subline = the owner part of the first repo's `nameWithOwner`; none when the list is empty.
- **Repo id**: `nameWithOwner` (`owner/name`). It is the only thing the renderer sends back. Main accepts it only if it is in the last list main itself fetched successfully.
- **Default root** = `~/dev/GitHub` (`AGENT_CONTROL_REPOS_ROOT` under test). Only it is used for matching and cloning.
- **Local match rule** (main, on every list call, against `discoverProjects` of the default root):
  1. For each default-root project with a `.git` **directory**, read `.git/config` (first 64KB) and take the `url` of `[remote "origin"]`. Normalise GitHub URLs to lowercase `owner/name`: `https://github.com/o/n`, `https://<user>@github.com/o/n`, `git@github.com:o/n`, `ssh://git@github.com/o/n`, each with optional `.git` and trailing `/`. Anything else (no origin, another host, `.git` is a file, unreadable) = "no GitHub origin".
  2. Repo R is **local** as project P if P's origin equals R's `nameWithOwner` (case-insensitive). With several such P, prefer the one whose folder name equals R's name, else the first by name. P's folder name may differ from R's name; the row then still opens P.
  3. Else R is **local** as P if P's folder name equals R's name (case-insensitive) and P has no GitHub origin.
  4. Else R is **not local**. Clone is **blocked** when:
     - `folder_exists`: anything (folder, file, symlink, non-git folder, or a project whose origin is a different repo) named R's name exists in the default root (`lstat`, so macOS case-insensitivity applies naturally);
     - `hidden_name`: R's name starts with `.` (e.g. `.github`); the app hides dot-folders, so it would never appear as a project;
     - `root_unavailable`: the default root is missing, unreadable, or is itself a repo (a one-project root).
- **Name check** (main, on gh output): `nameWithOwner` must match `^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]{1,100}$` and its name part must equal `name`; items failing it are dropped and logged. The clone target is built only from such a name, and must also pass `validRepoName` (`src/main/repos.ts`), which already rejects `/`, `\`, NUL and a leading `.`. `description` is plain text, control characters removed, cut to 300 chars.

## 4. GitHub tab

- Rail: the item is a button named **GitHub** (no tooltip, no `aria-disabled`), after Projects/Claude/Skills/Agents/Plugins in the existing order. It is shown even when `gh` is missing (the tab explains). Clicking it leaves any open chat and focuses `#board-h1`, like the other tabs. It keeps `aria-current="page"` while a project view opened from it shows.
- Sidebar: hidden on the GitHub tab, as in the three-pane view (§6.3 of v2); **Toggle sidebar** is `aria-disabled="true"`.
- Main area: h1 **GitHub** (`#board-h1`), subline "N repos · <owner> · M local" (empty list: "No repos on your GitHub account."). Then the banner (if any), then the grid.
- **Sort**: `pushedAt` newest first; repos with no `pushedAt` last; ties by name, case-insensitive.
- **Card** (`.proj` styling), per repo: name (card title), pills `private` / `fork` / `archived` when true, description (if any, clamped to 3 lines), mono muted "pushed <relative time>" (e.g. "pushed 3 days ago"; none: "never pushed"), then:
  - **Local**: a `local` pill; the whole card is one button named **"Open <name>"** (R's GitHub name) that opens the project view of the matched default-root project (same as Projects-tab "Open <repo>"). Back from that view is labelled **"GitHub"** and returns to this tab, focus on `#board-h1`.
  - **Not local, not blocked**: the card is not a button; it holds a button **"Clone <name>"** (amber primary style).
  - **Not local, blocked**: no Clone button; a muted note: `folder_exists` "A folder named <name> is already in ~/dev/GitHub."; `hidden_name` "Can't clone: names starting with . are hidden here."; `root_unavailable` "~/dev/GitHub is missing or can't be used." (the root shown in its display form).
  - **Cloning**: the button becomes disabled, text "Cloning…", accessible name **"Cloning <name>"**, the card has `aria-busy="true"`. Other cards stay usable; more than one repo may clone at once.
  - **Clone failed**: the Clone button returns, and under it an inline message (`role="alert"`) "Clone failed: <message>". It clears on the next Clone of that repo or when the tab is reopened.
  - **Cloned**: the card turns local (`local` pill, "Open <name>"), and a muted note shows on it until the tab is reopened: "Cloned and added to GitHub Desktop." or, when Desktop isn't installed, "Cloned. GitHub Desktop isn't installed, so it wasn't added there." or, when opening Desktop failed, "Cloned. Couldn't open GitHub Desktop: <reason>." Focus stays on the card (now the "Open <name>" button). A polite live region announces "Cloned <name>" / "Clone of <name> failed".
- Clone state lives in main: the list result carries `cloning: true` for in-flight clones, so leaving and reopening the tab mid-clone still shows "Cloning…".

### 4.1 States (banner replaces the grid unless noted)

| State | Shows |
|---|---|
| Loading, first fetch | Subline "Loading your GitHub repos…", grid of 6 empty skeleton cards (static under reduced motion), `aria-busy="true"` on the grid |
| Refreshing with a list shown | The list stays; no skeleton |
| `gh` not found on PATH | Banner "GitHub CLI (gh) not found. Install it (`brew install gh`), run `gh auth login` in a terminal, then come back to this window." |
| Signed out (gh exit code 4, or stderr mentions `gh auth login`) | Banner "You're not signed in to the GitHub CLI. Run `gh auth login` in a terminal, then come back to this window." |
| Other failure (network, timeout, bad JSON) | Banner "Couldn't load your GitHub repos: <first stderr line, max 200 chars, or 'timed out' / 'unexpected output'>" with a **Retry** button. If a list was loaded earlier, it stays below the banner (stale) and Clone stays usable for repos in it. |
| Empty | "No repos on your GitHub account." |
| Default root unavailable | The list shows; every not-local card shows the `root_unavailable` note |

Banners use the existing Projects-tab banner style and `role="status"`; commands are in mono.

## 5. Clone

1. Renderer calls `cloneGitHubRepo(nameWithOwner)`. Main checks, in order: argument is a string (`INVALID_ARGUMENT`); it is in main's last successful list (`UNKNOWN_GITHUB_REPO`); not already cloning (`CLONE_IN_PROGRESS`); `gh` still found (`GH_MISSING`); default root ok and not a one-project root (`ROOT_UNREADABLE`); the name passes §3 name check and `validRepoName` (`INVALID_REPO`); `lstat(<real default root>/<name>)` finds nothing (`TARGET_EXISTS`).
2. Main runs `gh repo clone <nameWithOwner> <absolute target>` (args array; the target starts with `/`, so it can't be read as a flag), as its own process group (`detached`), cwd = the default root, 10-minute timeout. `gh` handles auth and the user's ssh/https preference.
3. Non-zero exit or timeout: `CLONE_FAILED`, message = last non-empty stderr line (max 300 chars) or "timed out". Exit code 4: `GH_SIGNED_OUT`. git removes the folder it created on a normal failure. The app never deletes anything; if a folder is left behind the next list shows the card as `folder_exists`.
4. Success: main confirms `<target>/.git` exists, then adds it to GitHub Desktop:
   - `app.getApplicationNameForProtocol('x-github-client://')` empty: skip, `desktop: 'not_installed'`.
   - else `shell.openExternal('x-github-client://openLocalRepo/' + encodeURIComponent(<target real path>))` (the URL is built in main only); resolves → `'opened'`, rejects → `'failed'` with its message. Desktop coming to the front is expected.
   - Desktop problems never turn the clone into a failure.
5. Resolves `{ ok: true, value: { project: <name>, desktop, desktopMessage? } }`. The renderer then calls `refresh()` and the GitHub list again, so Projects, Chats sidebar, quick-start and this tab all show the new project.

## 6. Data refresh

| Data | Update |
|---|---|
| GitHub list | When the tab is opened; on window focus **only while the GitHub tab (or a project view opened from it) is shown**; Retry; after each clone ends. Never on a timer. |
| Local / blocked marks | Recomputed by main on every list call (cheap, local disk) |
| Clone state | Live from the clone call; `cloning` in each list result |
| Projects and every other list | Unchanged (v2 §8), plus a `refresh()` after a successful clone |

Main runs at most one list call at a time; a second request while one runs shares its result.

## 7. IPC additions (backend-agent locks names and shapes in `docs/api.md`)

Proposed, in the `docs/api.md` style:
- `listGitHubRepos(): Promise<GitHubList>` (channel `github:list`, invoke, never rejects), where
  `GitHubList = { state: 'ok'; owner: string | null; repos: GitHubRepo[] } | { state: 'gh_missing' | 'signed_out' } | { state: 'error'; message: string }` and
  `GitHubRepo = { nameWithOwner: string; name: string; description: string | null; isPrivate: boolean; isFork: boolean; isArchived: boolean; pushedAt: number | null; local: string | null /* default-root project name */; blocked: 'folder_exists' | 'hidden_name' | 'root_unavailable' | null; cloning: boolean }`. Main sorts (§4).
- `cloneGitHubRepo(nameWithOwner: string): Promise<Result<{ project: string; desktop: 'opened' | 'not_installed' | 'failed'; desktopMessage?: string }>>` (channel `github:clone`, invoke).
- New `ErrorCode`s: `GH_MISSING`, `GH_SIGNED_OUT`, `UNKNOWN_GITHUB_REPO`, `CLONE_IN_PROGRESS`, `TARGET_EXISTS`, `CLONE_FAILED`, `CLONE_CANCELLED`; reused: `INVALID_ARGUMENT`, `INVALID_REPO`, `ROOT_UNREADABLE`.
- Same sender check as every other handler.

## 8. Edge cases and failure states

- **gh missing / signed out / network / timeout / unparseable JSON**: §4.1 banners; nothing crashes, other tabs are unaffected.
- **Signed in to a different account later**: the next list shows that account's repos; main's id list is replaced, so a Clone for a repo from the old list gets `UNKNOWN_GITHUB_REPO` (renderer then re-lists).
- **Odd names**: GitHub allows `[A-Za-z0-9._-]`; anything else from gh is dropped (§3). Leading `.` = `hidden_name`. A leading `-` is safe: it is never the start of an argument (`owner/-x`, `/abs/path/-x`). `..` can't pass the regex + `validRepoName`.
- **Forged id from the renderer** (`../x`, a URL, `other-org/repo`, a path): not in main's list, `UNKNOWN_GITHUB_REPO`, nothing spawned.
- **Concurrent clones of the same repo** (double-click, two windows of state): the second gets `CLONE_IN_PROGRESS`; the renderer keeps the "Cloning…" state. Different repos clone in parallel.
- **Target appears between list and clone** (user created the folder): `TARGET_EXISTS`, the card re-lists as `folder_exists`. If it appears during the clone, git fails into a non-empty folder → `CLONE_FAILED`.
- **Partial folder after failure**: git normally removes it; if one remains (e.g. kill -9), the card shows `folder_exists`. The app never deletes it (decision 2026-11-24: git writes, the app doesn't).
- **Quit during a clone**: the v1 F8 dialog also shows when clones are running; the message becomes "Quit and end N chats?" / "Quit and cancel N clones?" / "Quit, end N chats and cancel M clones?". Quit sends SIGTERM to each clone's process group (git cleans up its folder on SIGTERM), SIGKILL after 2s, then exits. Shutdown/logout quits without asking (as v1) and SIGKILLs any running clone at once. Pending clone calls resolve `CLONE_CANCELLED`.
- **Window closed (hidden) during a clone**: the clone keeps running; the card shows the result when the tab is next viewed.
- **GitHub Desktop not installed or `openExternal` fails**: clone still succeeds; §4 note.
- **Already open in GitHub Desktop**: Desktop handles it (selects it); not the app's concern.
- **Repo is local in an extra root only**: shown as not local (only the default root counts); Clone may create a second copy in `~/dev/GitHub`. Accepted.
- **Empty repo on GitHub** (never pushed): clones fine (git warns "empty repository", exit 0); card says "never pushed".
- **Archived repo**: listed with the `archived` pill, cloneable.
- **Default root missing or itself a repo**: list shows, Clone blocked (`root_unavailable`); the app never creates the root.
- **Huge account** (over 1,000 repos): only the first 1,000 by gh's order are fetched. `// shortcut:` in main; out of scope for ~18 repos.
- **gh prints ANSI or prompts**: `NO_COLOR`, `GH_PROMPT_DISABLED`, `GIT_TERMINAL_PROMPT=0` and closed stdin prevent both; an ssh host-key prompt fails fast instead of hanging.

## 9. e2e stubs and test surfaces

- **`tests/fixtures/gh-bin/gh`** (node script, like `tests/fixtures/claude`): appends `{ argv, cwd }` to `GH_STUB_LOG`. Behaviour by env:
  - `repo list …`: prints the JSON file at `GH_STUB_REPOS` (default `[]`). `GH_STUB_MODE=signedout`: prints "To get started with GitHub CLI, please run: gh auth login" to stderr, exit 4. `GH_STUB_MODE=network`: stderr "error connecting to api.github.com", exit 1. `GH_STUB_LIST_DELAY_MS` delays output.
  - `repo clone <nwo> <target>`: waits `GH_STUB_CLONE_DELAY_MS` (default 0), then `mkdir -p <target>/.git` and writes `<target>/.git/config` with `[remote "origin"] url = https://github.com/<nwo>.git`, exit 0. If `<nwo>` is listed in `GH_STUB_CLONE_FAIL` (comma-separated): stderr "fatal: repository not found", exit 128, nothing created.
  - `GH_STUB_MODE_FILE` (added by QA): if set and readable, its trimmed contents override `GH_STUB_MODE`, so GH-AC5 can flip the mode after launch and assert Retry recovers.
  - Any other argv: exit 2.
- **Isolation**: under `NODE_ENV=test`, main uses only `AGENT_CONTROL_GH` (absolute path to the stub) and never looks `gh` up on PATH, so the user's real `gh` can never run in a test. Unset or empty = `gh_missing`. `tests/e2e/helpers.ts` sets it to the stub by default, plus `GH_STUB_LOG` in the temp dir. A test for "not installed" sets it to `''`.
- **`__agentControlTest.github`**: `{ desktopInstalled: boolean /* default true; replaces getApplicationNameForProtocol */; opened: string[] /* every URL passed to openExternal; the real openExternal is never called under test */ }`.
- `tab(h, name)` in helpers accepts `'GitHub'`.

## 10. Acceptance criteria

Each is one e2e test unless marked "(unit)" or "(manual)". Fixture: default root `R0` with `alpha` (origin `https://github.com/me/alpha.git`), `beta2` (origin `git@github.com:me/beta.git`), `gamma` (no origin), `delta` (origin `https://github.com/someone/delta`), and a plain folder `notes`. `GH_STUB_REPOS` lists `me/alpha`, `me/beta`, `me/gamma`, `me/delta`, `me/notes`, `me/omega`, `me/.github`, private `me/secret`, with distinct `pushedAt`.

**Tab and list**
- GH-AC1. The rail **GitHub** button has no `aria-disabled`; clicking it shows h1 "GitHub" with focus on it, the button gets `aria-current="page"`, the sidebar is hidden and **Toggle sidebar** is `aria-disabled="true"`. Replaces v1 AC17 for GitHub.
- GH-AC2. Cards appear newest `pushedAt` first; the subline reads "8 repos · me · 3 local"; `secret` shows a `private` pill. The stub log shows one `repo list` with `--json` and `--limit`, and no owner argument.
- GH-AC3. Local marks: `alpha` (origin), `beta` (origin match, opens project `beta2`), `gamma` (name, no origin) are local; `delta` (origin is someone/delta) and `notes` (plain folder) show "A folder named … is already in …" and no Clone; `.github` shows the hidden-name note; `omega` and `secret` show **Clone omega** / **Clone secret**.
- GH-AC4. Clicking **Open beta** opens the project view with h1 `beta2`; Back (labelled "GitHub") returns to the GitHub tab with focus on its h1; nothing is spawned.
- GH-AC5. `GH_STUB_MODE=signedout` shows the `gh auth login` banner; `AGENT_CONTROL_GH=''` shows the "not found" banner; `GH_STUB_MODE=network` shows "Couldn't load your GitHub repos: error connecting to api.github.com" with **Retry**, and Retry after clearing the mode shows the list.
- GH-AC6. Empty `GH_STUB_REPOS` shows "No repos on your GitHub account."
- GH-AC7. With the GitHub tab shown, a window focus event triggers a new `repo list`; on the Chats tab it does not.

**Clone**
- GH-AC8. With `GH_STUB_CLONE_DELAY_MS=1500`, clicking **Clone omega** shows a disabled "Cloning omega" button and `aria-busy` on the card; switching to Projects and back still shows it cloning. After it ends: stub log has `repo clone me/omega <R0>/omega`, the card is local with **Open omega**, the note "Cloned and added to GitHub Desktop." shows, `github.opened` equals `["x-github-client://openLocalRepo/" + encodeURIComponent(<R0 real>/omega)]`, and the Projects tab lists `omega`.
- GH-AC9. With `desktopInstalled = false`, cloning succeeds, `opened` is empty, and the note "Cloned. GitHub Desktop isn't installed, so it wasn't added there." shows.
- GH-AC10. With `GH_STUB_CLONE_FAIL=me/secret`, Clone shows "Clone failed: fatal: repository not found" (`role="alert"`), the Clone button returns, and no `<R0>/secret` exists.
- GH-AC11. Two rapid `cloneGitHubRepo('me/omega')` calls: one stub clone runs, the other resolves `CLONE_IN_PROGRESS`.
- GH-AC12. `cloneGitHubRepo` with `'../x'`, `'me/../../x'`, `'/tmp/x'`, `'https://github.com/me/omega'`, `'other/omega'`, `42` and `'me/.github'` each fail (`UNKNOWN_GITHUB_REPO`, `INVALID_ARGUMENT` or `INVALID_REPO`) and spawn no `repo clone`.
- GH-AC13. Creating `<R0>/omega` after the list loads, then Clone: `TARGET_EXISTS`, and the card re-lists with the folder-exists note.
- GH-AC14. Quit while a clone runs (delay 5000, no chats) shows "Quit and cancel 1 clones?" (frontend may pluralise); Cancel keeps it running; Quit kills the stub's process group and exits.

**Unit**
- GH-AC15. (unit) URL normalisation maps the four §3 URL forms (with and without `.git` and trailing `/`, mixed case) to `owner/name`, and returns null for GitLab, local paths and junk.
- GH-AC16. (unit) The match function implements §3 rules 1-4, including the several-matches preference and each `blocked` reason.
- GH-AC17. (unit) The gh-output validator drops entries with bad `nameWithOwner`, a name mismatch, or non-string fields, and strips control characters from descriptions.

**Manual**
- GH-AC18. (manual) In the packaged app, signed in with real `gh`: the tab lists your ~18 repos and no org repos; cloning a not-local repo lands it in `~/dev/GitHub/<name>` and GitHub Desktop opens with it added.

## 11. Existing tests that change

- v1 AC17 / the rail placeholder test: GitHub is no longer disabled (GH-AC1).
- AC30 / the Quit test: unchanged for chats only; GH-AC14 adds the clone case.
- `tests/e2e/helpers.ts`: `AGENT_CONTROL_GH` + `GH_STUB_LOG` in `launchWith`, `tab()` accepts `'GitHub'`, a `ghLog(h)` reader like `stubLog`.

## 12. Open questions (defaults chosen; build with them unless the user says otherwise)

- Q1. A partial folder left after a killed clone: the app leaves it (default, per the "git writes, not the app" decision) and shows `folder_exists`. Alternative: main deletes a folder it saw created by that clone.
- Q2. Sidebar on the GitHub tab: hidden (default). Alternative: show the Chats-tab sidebar.
- Q3. A repo cloned in an extra root counts as not local (default). Alternative: match against every root.
- Q4. Forks and archived repos are listed with pills (default). Alternative: hide archived.
