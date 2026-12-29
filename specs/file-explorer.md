# Files pane like VS Code's Explorer

Goal (2026-12-28): the Files pane should feel like VS Code's Explorer. Three agents read the VS Code source
(1.152.0, commit `5a56265b`, MIT) and this file keeps what they found. Paths below are in `microsoft/vscode`,
under `src/vs/`.

Decided with Carson:
- Two passes. **Pass 1** is the look and navigation and stays read-only. **Pass 2** is file operations, a new
  exception to "the app never writes to a repo's files".
- Pass 2 (2026-12-29) is the **core set**, allowed everywhere the tree shows (repos, a chat's own copy, HQ,
  `~/.claude`): see "Pass 2: what is built".
- The app's own colours and fonts (`docs/design.md`), not VS Code's hex values.
- No Open Editors section: the app has one preview pane.

## Pass 1: what is built

| # | Rule | VS Code source |
|---|---|---|
| 1 | Rows are 22px tall, 13px text, one line, ellipsis | `workbench/contrib/files/browser/views/explorerViewer.ts` `ITEM_HEIGHT` |
| 2 | Indent is 8px per level after an 8px base. A folder has a 16px chevron and a 6px gap, no folder icon. A file has a 16px icon and a 6px gap in the same place, so names line up | `base/browser/ui/tree/abstractTree.ts`, `media/tree.css` |
| 3 | The chevron points down when open and right when closed | `tree.css` |
| 4 | File icons are the Seti icon font, one colour per icon. Match order: whole file name, longest extension (`spec.ts` before `ts`), language, default | `extensions/theme-seti`, `editor/common/services/getIconClasses.ts` |
| 5 | Indent guides: one 1px line per level at x = 16 + 8k. Hidden until the mouse is over the tree. The guide of the focused row's folder is always shown, brighter | `abstractTree.ts`, `tree.css` |
| 6 | Focus and selection are separate. Focus is one row with a 1px outline, moved by the keys. Selection is a filled row, set by a click or by the open file. The fill is stronger while the tree has the keyboard | `base/browser/ui/list/listWidget.ts` |
| 7 | Click a file: select it and show it, the keyboard stays in the tree. Click a folder anywhere on its row: open or close it and select it. Click its chevron: open or close it only | `platform/list/browser/listService.ts`, `abstractTree.ts` |
| 8 | Keys: ↑ ↓ move the focus only. → opens a folder, then goes to its first child. ← closes a folder, else goes to the parent. Home, End, PageUp, PageDown. Space shows a file (folder: open or close). ⌘↓ the same. ⌘← closes every folder | `workbench/browser/actions/listCommands.ts`, `fileCommands.ts` |
| 9 | Type to jump: letters typed within 800 ms build a prefix; the focus moves to the next row whose name starts with it, wrapping. It never selects or opens | `listWidget.ts` |
| 10 | Order: folders first, then names by `Intl.Collator(undefined, { numeric: true })` (`a2` before `a10`), shorter first on a tie | `base/common/comparers.ts` |
| 11 | Compact folders: a folder whose only visible child is a folder shows as one row, `a/b/c`, with one chevron. A file, or a second child, ends the chain. A folder never opened shows only its own name | `base/browser/ui/tree/compressedObjectTreeModel.ts` |
| 12 | The tree follows the open file: its folders open, its row is selected and focused, and it is scrolled to the middle only when it is not fully in view | `explorerView.ts` `selectResource` |
| 13 | Open folders are remembered per project | `explorerView.ts` `treeViewState` |
| 14 | Header buttons, shown while the mouse or keyboard is in the Files section: **Refresh** (re-reads every open folder, then shows the open file again) and **Collapse folders** (closes every folder) | `explorerView.ts` |
| 15 | Git: names take the status colour, a file shows its letter at the right, a folder with changes shows a dot in that colour | `workbench/services/decorations/browser/decorationsService.ts` |
| 16 | A row's tooltip is its path. A link shows `⤷` at the right | `workbench/browser/labels.ts`, `explorerDecorationsProvider.ts` |
| 17 | ARIA: `tree` and `treeitem` with `aria-level`, `aria-setsize`, `aria-posinset`, `aria-expanded`, `aria-selected` | `abstractTree.ts`, `explorerViewer.ts` |

Kept from before, because the app already had them: lazy loading one folder at a time, re-listing on window focus
and every few seconds (VS Code watches the disk instead), and folder rows that pin to the top while their contents
scroll.

Left out of pass 1, on purpose:
- **Double click** moving the keyboard into the file, and **⌥ click** opening a folder and everything in it.
- **Stepping through `a/b/c`** with ← →: a compact row acts as its last folder.
- **Find in the tree** (⌥⌘F), file nesting, and hiding git-ignored files. The last two are off by default in VS Code.
- A spinner in the chevron after 800 ms: a "Loading…" row shows instead.
- The home-relative path in the tooltip: the renderer never has real paths, so it shows `repo/path`.

## Pass 2: what is built

The contract is `docs/api.md` §2 Files ("Files tree operations") and §5; main's side is `src/main/fileOps.ts`.

| Operation | How |
|---|---|
| New File, New Folder | The Files header buttons (in the focused folder, or the focused file's folder) and a folder's or the empty space's right-click menu. The name box, its checks and `a/b/c.txt` as below |
| Rename | Enter or F2, or the menu. One name, in the same folder. The previewed file and open folders follow the new name |
| Delete | ⌘⌫ or the menu, after "Are you sure you want to delete …? You can restore from the Trash." with **Move to Trash**. Always the Trash; the next row takes the focus |
| Cut, Copy, Paste | ⌘X, ⌘C, ⌘V or the menu. The tree's own clipboard, not the Mac's. Cut rows at 50%, Esc cancels a cut. A copy that collides is `file copy.txt`, then `file copy 2.txt` |
| Drag to move | Onto a folder, a file (its folder) or the space under the rows (the top); ⌥ copies; a move asks first; a closed folder opens after 500 ms; several rows drag as a count |
| Several rows | ⌘ click, ⇧ click, ⇧ with ↑ ↓, ⌘A. A command on a selected row acts on all of them |
| Right-click menu | The table under "Right-click menu" below, plus nothing else |
| Reveal in Finder, Copy Path, Copy Relative Path | Menu only. Main does them; the renderer never gets a real path |

Safety rules, all enforced in main: every path is confined to the project; a hidden name (`.env`, `.git`, …) can't
be made, renamed to, moved or trashed; a link is handled as the link and never followed; nothing replaces an
existing file; nothing is deleted for good.

Left out, on purpose (Carson picked the core set):
- **Undo** (⌘Z already brings back an ended chat; the Trash undoes a delete).
- **Finder**: files dragged in or pasted from it.
- **Permanent delete** (⌥⌘⌫) and **Replace** on a name clash: a clash is refused with a message.
- "Do not ask me again" on the delete and move questions.
- A `/` in a new name when renaming (VS Code moves the item), double-clicking empty space for New File, and
  Open in Integrated Terminal.
- A file with unsaved edits in the preview can't be renamed, moved or trashed until they are saved or discarded
  (the tree says so); VS Code carries the edits along.
- A loose file listed at the top of an HQ area lives in a linked folder, so it is view-only: an operation on it
  says the file no longer exists.
- The menu opens by right-click only (no keyboard opener), and trashing the previewed file leaves its last
  contents in the preview.

## Pass 2: VS Code reference

All from `workbench/contrib/files/browser/fileActions.ts`, `fileActions.contribution.ts`, `explorerViewer.ts`.

**New File / New Folder.** The target is the focused folder, or the focused file's parent, or the top. The folder
opens and a name box appears as a row inside it, with the icon changing as you type; every other row dims to 30%.
`a/b/c.txt` makes the folders too, and a trailing `/` makes a folder. Enter accepts, Esc cancels, clicking away
accepts a valid name. A new file opens; a new folder is selected. Double-clicking empty space starts New File.

**Name checks**, shown under the box. Errors block Enter; the warning does not.

| Case | Message |
|---|---|
| Empty | `A file or folder name must be provided.` |
| Starts with a slash | `A file or folder name cannot start with a slash.` |
| A sibling has the name | `A file or folder **{0}** already exists at this location. Please choose a different name.` |
| Not a valid name | `The name **{0}** is not valid as a file or folder name. Please choose a different name.` |
| Space at either end (warning) | `Leading or trailing whitespace detected in file or folder name.` |

**Rename.** Enter on macOS. The name without its last extension is selected (`a.tar.gz` selects `a.tar`); a folder
or a dotfile is selected whole. A `/` in the new name moves the item. The open file follows the rename.

**Delete.** ⌘⌫ moves to the Trash, ⌥⌘⌫ deletes for good. A confirm comes first (`explorer.confirmDelete`, on by
default) with **Move to Trash** and "Do not ask me again": `Are you sure you want to delete '{0}'?`, with
`and its contents` for a folder, and `the following {0} files` for several. Deleting for good says
`permanently delete` and adds `This action is irreversible!` for a folder. Afterwards the next row takes the focus.

**Cut, copy, paste.** ⌘X, ⌘C, ⌘V. Cut rows show at 50% until pasted; Esc cancels the cut. Paste goes into the
focused folder, or the focused file's parent. A copy that would collide is named `file copy.txt`, then
`file copy 2.txt`. Pasting into a folder's own descendant is refused. Files copied in Finder can be pasted, after
a confirm.

**Drag and drop.** Move by default, ⌥ copies. A move asks first:
`Are you sure you want to move '{0}' into '{1}'?` with **Move** and "Do not ask me again". A folder under the
pointer opens after 500 ms. Dropping on a file means its folder, and that folder's rows are highlighted; dropping
on empty space means the top. Not allowed: onto itself, into its own descendant, or into the folder it is already
in. Several rows drag as a count. Near the top or bottom edge (35px) the list scrolls. Files dragged in from
Finder are copied in. A name collision asks:
`A file or folder with the name '{0}' already exists in the destination folder. Do you want to replace it?`

**Undo.** ⌘Z in the tree undoes the last operation. Undoing a create always asks first. A deleted folder cannot
be brought back.

**Right-click menu**, groups in this order. Right-clicking a row outside the selection selects it first.

| On | Items |
|---|---|
| A file | Reveal in Finder (⌥⌘R) · Cut, Copy · Copy Path (⌥⌘C), Copy Relative Path (⇧⌥⌘C) · Rename…, Delete. No Paste |
| A folder | New File…, New Folder…, Reveal in Finder · Cut, Copy, Paste · Copy Path, Copy Relative Path · Rename…, Delete |
| Empty space | New File…, New Folder…, Reveal in Finder · Paste · Copy Path, Copy Relative Path |

VS Code's Open to the Side, Open With, Compare, Open Timeline, Find in Folder and Open in Integrated Terminal
need features this app does not have, apart from the last, which could open the Terminal tab there.

**Failures.** Create, rename and paste show a message (create with Retry). A failed drop shows a dialog.

## Not checked

- Nothing was rendered: the measurements come from the source, so compare against a real VS Code window.
- ⌘↑, and ⌘↓ on a folder, each have two commands bound in the source; which wins was not confirmed.
- What counts as an invalid file name on macOS (`base/common/extpath.ts` was not read).
- Current VS Code hides Open Editors by default and uses a "Dark 2026" theme first; an older installed build may differ.
