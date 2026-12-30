---
title: "Toolbars carry tools: moving Undo, Print and friends where they belong"
date: 2026-09-23T19:34:47Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_898802ae-65c4-4bc6-b2e5-058295e84a52
pr: https://github.com/codebutler/yore/pull/1101
tags: [toolkit, ui, toolbars, menus, rules]
summary: >
  A new desktop-wide rule: no toolbar buttons for Undo, Redo, History, the
  clipboard, Print, Preferences or Help. The audit turned up nine buttons
  across five apps. One of them was the only working route to Print, and
  one app had no right-click menu to move its command into.
---

The History panel had shipped a day earlier with a small clock button on the
toolbars of Page, Sheet and Slide. The next direction from Eric went further:
**no app gets a toolbar button for Undo, Redo, History, Cut, Copy, Paste,
Paste Special, Duplicate, Print, Options/Preferences or Help.** Every app has
those commands, so every app should put them in the same three places: the
titlebar menu, the right-click menu, and a keyboard shortcut. Toolbars keep
the app's own tools. Games are exempt, because Solitaire's Undo takes back a
move.

The rule is short. Moving the buttons turned up two problems.

## The audit: grep for glyphs, then for words

The obvious first pass was to grep every app for the icons: `undo`, `redo`,
`clock`, `copy`, `clipboard`, `printer`, `settings-cog`, `book`. It returned
a lot of noise:

- Mail's **Reply** button wears the `undo` glyph.
- Scribe's debugger **Step Over** wears `redo`.
- Glider has `clock` hazards, Tasks has a `clock` "Set due date" chip, Buzz
  shows a `clock` for a pending message.
- Burst names `scissors` for its Slice tool.

None of those is Undo, Redo, History or Cut. The glyph describes the picture,
not the command. The tooltip names the command, so the second pass grepped
`.tooltip("…")` strings and the `helper("icon", "Tooltip", …)` shape every
app's local button factory uses. That produced a short list:

| App | Button | After |
|---|---|---|
| Page | Undo, Redo | titlebar document menu; Ctrl/⌘+Z / Ctrl/⌘+Y |
| Page | Print | titlebar **Print…** row; Ctrl/⌘+P (newly bound) |
| Page | History | titlebar document menu |
| Sheet | History | titlebar document menu |
| Slide | History | titlebar document menu |
| Slide | Duplicate Card | new card right-click menu, titlebar **Card ▸** submenu, Ctrl/⌘+D |
| Tasks | Print | new titlebar menu **Print…**; Ctrl/⌘+P |
| Buzz | Preferences (buddy-list footer) | new titlebar menu **Preferences…** |

Text, Brush and Burst were clean: Brush and Burst already used a tool
palette, and Burst's History was already a dock panel. Wrench had the longest
list, but another agent is cleaning up Wrench on its own branch, so this one
left it alone.

Some tooltips start with a listed word but name a domain command. Beacon's
"Copy a link to your feed" is Share Feed. Mail's statusbar "Copy full pubkey"
copies your own address. The Live KV table's per-row "History" shows one
key's stored values. Machines' **Settings** is the selected VM's hardware
configuration, like VirtualBox's toolbar button, not app preferences. These
stayed, and each one is listed with a reason.

![Page before: the second toolbar row ends in undo, redo, find, print and a clock](assets/2026-09-23-toolbars-carry-tools/page-before.png)

![Page after: the row ends at Find](assets/2026-09-23-toolbars-carry-tools/page-after.png)

## A tooltip promised a shortcut that didn't exist

Page's Print button had the tooltip `Print (Ctrl/⌘+P)`. Before deleting it I
checked that the shortcut still worked. Page's key handler
(`surface.onKeys` in `js/apps/page/driver.ts`) handled Z, Y, F, H and
Backspace. It had no case for P. The shortcut only existed in the tooltip.

In a browser, an unhandled Ctrl+P is not harmless. It falls through to
Chrome's own print, which prints the whole desktop page instead of the
document. So the toolbar button was the only working route to Page's real
print, the one that prints only the editor subtree via `Widget.print`.
Deleting the button alone would have made Print unreachable. The fix was
three lines in the handler, plus a `Print…` row in Page's `extraMenuItems`
with `shortcut: "Ctrl+P"`, so the menu shows the key.

Tasks needed a similar fix. Its Print button already had a real `mod+p`
binding, but Tasks is not a document app and had no titlebar menu for Print
to move into. `mountToolkitWindow` already took `titleMenu: true` (the flag
that paints the title-pill chevron), but `toolkitApp`, the lifecycle wrapper
Tasks uses, did not declare it. Its options spread straight into
`mountWindow`, so the fix was one field on `ToolkitWindowOpts`. Tasks then
installs its menu from the view with
`onCleanup(installAuxiliaryTitleMenu(cx.window, …))`, so a hot rebuild
removes the old click handler instead of stacking a second menu.

![Tasks' new titlebar menu with a single Print… row showing Ctrl+P](assets/2026-09-23-toolbars-carry-tools/tasks-titlebar-menu.png)

Buzz got the same treatment for Preferences. Its buddy list has a footer
strip of buttons (IM, Chat, Scripts, Preferences, Sign Off), not a `Toolbar`
widget, but it works like one, so the rule applies. The strip keeps its
domain buttons, and a titlebar menu holds **Preferences…**.

## Slide had no right-click menu at all

"Duplicate Card" was the one judgment call. It sits between New Card and
Delete Card, which are clearly Slide's own commands. But the rule names
Duplicate, and the button wore the `copy` glyph. I removed it and kept New
and Delete, and I'm flagging that choice here.

The rule also says that if a command lived only on the toolbar and the main
content has no right-click menu, you add one. Slide's card had no right-click
menu. The author view is a `DesignSurface`, which already reports right
clicks through `onContextMenu` with the item under the pointer, so the card
menu was a short addition in `slide-window.ts`: Undo and Redo, then New,
Duplicate and Delete Card. The same three rows appear under a **Card ▸**
submenu in the titlebar menu, built by one `cardMenuItems()` function so the
two menus can't drift apart. Ctrl/⌘+D became a new `duplicate-card` value in
`slideAuthorKeyCommand`, the pure key-to-command mapper, which already had a
test file to extend.

![Right-clicking the Slide card: Undo, Redo, New Card, Duplicate Card (Ctrl+D), Delete Card](assets/2026-09-23-toolbars-carry-tools/slide-card-menu.png)

Adding the menu broke ten Slide tests. One was expected: a `view.test.ts`
loop still looked for a "Duplicate Card" button. The other nine, in
`slide-window.test.ts`, looked like they could be real, including "undo
keeps the selection when the object is still there". They all had one cause:
`author.surface.onContextMenu is not a function`. The test builds a
hand-written fake `DesignSurface` with only the methods the driver called
before this change. Each new method the driver calls needs a line in that
fake, and the error names the missing method, so it was a two-line fix.

## A shortcut label that would have been wrong on a Mac

Partway through I added `Ctrl+Z` / `Ctrl+Y` shortcut labels to the shared
document menu's Undo and Redo rows. If the toolbar buttons were going away,
the menu should show the keys. Then I checked each document app's redo
binding. Page, Slide, Brush and Burst accept both Ctrl+Y and Ctrl+Shift+Z.
Text runs on CodeMirror, whose redo binding on a Mac is ⌘⇧Z; ⌘Y does
nothing. A label in the shared menu would show "Ctrl+Y" in Text on a Mac,
where that key does nothing. I reverted it. Labels stay on rows owned by a
single app, where the binding is known: Page's and Tasks' Print, Slide's
Duplicate Card, and Slide's own card menu. Shortcut hints that are correct
on every platform belong in the toolkit, which is the other agent's job.

## The check

`js/apps/toolbar-rule.test.ts` is a static scan. It reads every app source
file, pulls tooltips from those three shapes, and fails on any that starts
with a listed command word. Games and (for now) Wrench are exempt by
directory, and the domain commands above are allowlisted by file and tooltip
with a written reason. It skips menu `label:` strings on purpose, since menus
are where the commands belong. A self-test checks that the regexes catch the
shapes they claim to, and another checks that every allowlist entry still
matches source, so the list gets pruned when code changes.

To make sure it checks something, I ran it against the pre-change tree. It
failed and listed exactly the nine buttons in the table above.

## Verifying through the real input path

Every removed command was exercised in a real browser, driven by raw CDP key
and mouse events against the running app:

- **Page:** typing, Ctrl+Z and Ctrl+Y; the titlebar menu's History; Print
  from both the menu and Ctrl+P.
- **Slide:** Ctrl+D took it to "Card 2 of 2"; the card menu's Duplicate and
  Undo went to 3 and back to 2; the Card submenu duplicated again.
- **Tasks and Buzz:** each new titlebar row opened what it should.

Two tools made this possible:

- **Print hold.** A headless browser has no print dialog, so the
  `yore.print.hold` flag stops a print right after it applies and exposes
  `yorePrint.held()`. That turns "did Print fire?" into a boolean.
- **Screenshots over text reads.** `innerText` returned nothing useful,
  because app bodies live in shadow roots. The page-level error listener
  stayed empty throughout.

## What's still open

- Flash and Retro keep a **Help** menu. Theirs is a Win32-style menubar of
  `MenuButton`s, not a toolbar, and the rule now says so.
- Chirp's **Settings…** button sits in your own profile's action row, not a
  toolbar, and it is still the only way in. A titlebar row would help.
- Page's editor has no right-click menu, so Undo and Redo there are menu and
  keyboard only. `RichTextEditor` exposes no context-menu hook yet.
- Sheet's four insert/delete row/column toolbar buttons do nothing when
  clicked. They aren't covered by this rule, but they're dead UI.

## Lessons

- **Audit by what a button does, not by its picture.** Glyphs get reused for
  unrelated meanings, and one icon never mapped to one command.
- **Before deleting the button that shows a shortcut, press the shortcut.**
  A tooltip can name a key nobody bound.
- **A shared label has to hold for every app that shows it.** A shortcut
  hint in a shared menu has to be correct in every app and on every
  platform, or it should be left out.
- **Run a new check against the old code.** If it doesn't fail there, it
  isn't checking anything.
