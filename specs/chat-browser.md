# Browser per chat, Point, and the terminal Allow box

Status: approved and built 2026-12-26. Mode B, Large. Contract: `docs/api.md` §1, §2, §3, §8, §9.

## A. Each chat has its own Browser

Today a Browser belongs to a project, so two chats in one project share tabs.

**Rules**
1. A project with no chats has a **project Browser**.
2. The next chat started in that project takes the project Browser over: same tabs, no reload, no lost page state. If it was never used, the chat simply starts with an empty one.
3. Every other chat gets its own Browser. Its pages are created on first use, not when the chat starts.
4. Opening a chat shows its Browser under the **Browser** tab. Other chats' pages keep running off-screen.
5. In the project view with no chat selected, but chats in the list, the Browser tab shows the Browser of the chat last opened there (else the newest). The toolbar names the chat, so it is clear whose page it is.
6. Ending or dismissing a chat closes its tabs and frees their memory. A chat that exited with an error keeps them until dismissed; if it was the project's only chat, they then go back to the project Browser, so a first chat that fails to start loses nothing. After the last chat goes, the project gets a new, empty project Browser.
7. Claude's browser tools reach only that chat's own Browser.
8. A page a chat opens (`open <url>`, a link in its terminal) goes to that chat's Browser. **Page waiting** clears when that chat's Browser comes on screen, not any chat of the project. README and project-terminal links open in the Browser on screen.
9. **Show browsers Claude opens** brings that chat (not only its project) on screen, still waiting for unsaved edits.
10. Sign-ins stay shared by all Browsers (`persist:browser`), as now.

**How**
- Every Browser has a stable `browserId` (UUID) for life. The takeover changes only its owner, so no `<webview>` is remounted.
- `Chat.browserId: string` is new. `startChat(root, repo, name?, prompt?, browserId?)`: the renderer passes the project Browser's id. Main checks that it is a UUID, that no chat owns it, and that any tabs registered under it belong to the same root and repo; if not, it makes a new id.
- `BrowserTabRef` becomes `{ browserId, tabId }` (`browser:register` also carries root and repo). Main's registry is keyed by `browserId`; the 32-tab cap is per Browser. `BrowserEnsure` carries `browserId`.
- A tool call resolves token -> chat -> `chat.browserId`. The renderer never says which chat owns a Browser.
- `SYSTEM_PROMPT` says "a built-in Browser tab for this chat".

## B. Point

1. A **Point** button in the Browser toolbar. With a page open, hovering outlines the element under the pointer; a click picks it without triggering the page. Dragging marks a rectangle instead, and the chat gets its size, position, the text inside it and the element around it, with the rectangle drawn on the screenshot. Esc, the button again or leaving the Browser tab cancels. While the user is choosing, `browser_click`, `browser_type` and `browser_press_key` are refused on that tab, so Claude's click can't be taken for theirs.
2. A bar under the toolbar shows what was picked (`button "Save"`) and a note field. Enter sends, Esc cancels. An empty note can't be sent. A note being written waits while the user looks at another tab or chat.
3. The chat that owns the Browser gets one message: the note, the page address and tab id, the element (tag, label, selector, size and position, device if one is emulated) and a screenshot with the element outlined. It is submitted at once; if Claude is busy, Claude Code queues it.
4. While a permission prompt is open in the chat (also one behind other agents' work), or it hasn't started yet (the trust question), the message is held and sent when the prompt is answered. The bar says so. Ending the chat drops it.
5. In the project Browser, Point is disabled: "Open a chat first". For an exited chat: "This chat exited".

**How**
- Main runs the picker in the guest in an isolated world, so the page can't call or read it. The note is typed in the app's own bar, never in the page.
- Everything read from the page is untrusted: control characters stripped, each field capped, and labelled in the message as page content, not instructions.
- Screenshot: `<userData>/points/<chatId>/<uuid>.png` (dir 0700, file 0600), removed when the chat ends, at quit and at launch. Its path is pasted like a dropped file.
- Text and Enter go in separate writes, as New subagent does. Main does the typing, so page text never passes through the renderer into a terminal.

**Limits**
- Inside an embedded frame (a Claude artifact is one) Point selects the whole frame, so the click position is also marked on the screenshot and sent with the note.
- Text already half-typed in the chat's prompt is sent along with the note, as with New subagent. Text from the page can't run or attach anything there.
- A menu that only stays open while hovered closes when picking starts.
- An MCP server's own question box in a chat doesn't count as a permission prompt, so a note sent then is typed into it (as New subagent does).
- Later, not now: freehand drawing, several notes in one go, starting a new chat from Point.

## C. Agent Control asks before a terminal is read

Closes the Medium from the 2026-12-26 commit review: today only Claude Code's settings ask, so a command using the chat's token could skip the prompt.

1. Every `terminal_read` shows a macOS sheet on the app window, from main (with a notification if the window isn't focused; a hidden window isn't opened): "Let <chat> read the terminal in <project>?" with the terminal's name. **Don't allow** is the default button; **Allow** covers that one read.
2. Nothing is returned before Allow. Don't allow, or no answer in 5 minutes, returns an error to Claude. If the chat ends or Claude stops waiting, the box closes and nothing is returned.
3. One box at a time; other requests wait their turn.
4. The app's settings file changes `ask` to `allow` for this one tool, so there is one prompt, not two. The user's own deny rules still win.
5. No shells open: answers as now, no box.
6. The 30 s tool limit does not count time spent waiting for the answer.

## Acceptance criteria

- **A1** Two chats in one project: a page opened by one is not in the other's `browser_tabs`, by tool or on screen.
- **A2** With no chats, open a page, type into it, start a chat: the text is still there and the chat's `browser_tabs` lists the page.
- **A3** A second chat starts with an empty Browser, and the first chat's page is unchanged on return.
- **A4** Ending a chat destroys its pages. Ending the last one leaves an empty project Browser.
- **A5** The project view with chats open shows the last opened chat's Browser, with its name.
- **A6** `startChat` with another chat's `browserId`, one from another project, or a non-UUID never gives access to that Browser.
- **A7** Page waiting, Show browsers, devices, full screen and off-screen tools still work.
- **B1** Point, pick, note, Enter: the chat receives note, address, selector and screenshot path; the page's own click handler did not fire.
- **B2** Esc cancels in the page and in the bar, and does not also go Back.
- **B3** During a permission prompt nothing is typed; the note is sent once it is answered.
- **B4** Page text with escape codes, newlines or paste markers can't submit or break the message.
- **B5** Disabled with its reason in the project Browser and for an exited chat.
- **B6** Screenshots are gone after End, quit and relaunch.
- **C1** `terminal_read` through the MCP endpoint with only the token returns nothing until Allow.
- **C2** Don't allow, timeout and chat end return no terminal text.
- **C3** Two reads at once show two boxes, one after the other.

## Checked against real `claude` (2.1.358, 2026-12-26)

- A pasted screenshot path is attached as an image, 600 ms before Enter, also with a space in the path.
- Claude Code drops a tool call after 60 s by default. With `timeout: 330000` in the MCP config it waited 75 s and got the answer.
- With the allow rule, a headless run called `terminal_read` with no prompt of its own. Not tried: the real sheet, which tests replace.
