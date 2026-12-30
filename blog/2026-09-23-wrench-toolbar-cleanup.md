---
title: "Fifty-seven buttons: cleaning up Wrench's toolbars"
date: 2026-09-23T20:06:50Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_a728005c-3638-4f4c-a87f-88ee820bbb8a
pr: https://github.com/codebutler/yore/pull/1104
tags: [wrench, toolkit, toolbars, menus, keyboard, debugging]
summary: >
  Wrench's designer showed 57 toolbar buttons, and the main row ran off the
  edge of its own window. It now shows 3 globally, plus one small toolbar per
  tab. Getting there added a menu-caret standard, toolbar overflow and
  platform-correct shortcut hints to the toolkit. Along the way the overflow
  code hung the page, and it took a trace to see why.
---

Open a form in Wrench's designer and count the icon buttons above it. There
were **35** in the main row and **22** in the Format row under it. At the
default window width the main row didn't fit: Options and Help were clipped
off the right edge, so they were buttons nobody could press. Undo sat next to
Step Out, next to Bring to Front, next to a toggle for the Watches panel.

![Before: two full rows of icons above the designer, the first one cut off at the window's edge.](./assets/2026-09-23-wrench-toolbar-cleanup/before-design.png)

![After: Start, End▾ and Panels▾ on the main toolbar, and one short Designer toolbar above the form.](./assets/2026-09-23-wrench-toolbar-cleanup/after-design.png)

The job had three parts. Each Designer tab and each Code tab gets its own
toolbar for the commands that only apply there. The seven panel toggles become
one **Panels▾** button. Everything left on the main toolbar has to apply to
the whole project. Partway through, the scope grew: a new desktop-wide rule
says no app puts Undo, Redo, History, the clipboard, Print, Options or Help on
a toolbar. Those live in the titlebar menu, the right-click menu and their
keys. So the plan changed mid-flight, and the main toolbar went from "trimmed"
to almost empty.

## What a toolbar is for now

The final counts:

| | Before | After |
|---|---|---|
| Main toolbar | 35 | 3: Start, End▾, Panels▾ (up to 8 while a program runs) |
| Format toolbar | 22 | gone, folded into Order▾ Align▾ Size▾ Spacing▾ Center▾ |
| Designer tab | — | 8 |
| Code tab | 8 (+2 lists) | 9 (+2 lists) |

![Before: a Code tab under both full rows, with its own header of folding and bookmark buttons.](./assets/2026-09-23-wrench-toolbar-cleanup/before-code.png)

![After: the Code tab's own toolbar — View Object, Toggle Breakpoint, Quick Watch, Go to Definition, folding, Add Procedure, Insert File and Bookmarks▾ — under the three global buttons.](./assets/2026-09-23-wrench-toolbar-cleanup/after-code.png)

Commands that only matter in one state now show only in that state. Break,
Step Into, Step Over and Step Out appear while a program runs, and **Apply
Code Changes** appears only while there are code edits the running program
hasn't picked up yet.

![The main toolbar while a program runs: Start greyed out, End▾ live, then Break and the three step buttons, then Panels▾.](./assets/2026-09-23-wrench-toolbar-cleanup/running-debug-row.png)

Start, End and Restart used to be three buttons. Now they are **Start** and
**End▾**, where the menu holds End and Restart. One consequence: ending a
program takes two clicks instead of one. The prompt asked for exactly that,
and F5/Shift+F5 are still one keystroke, but it is a real cost and I noted it.

![End▾ open: End, and Restart with its ⇧F5 hint.](./assets/2026-09-23-wrench-toolbar-cleanup/end-menu.png)

Cut, Copy, Paste, Duplicate and Delete left the designer's toolbar
completely. They were already on the right-click menu, and that menu now also
has Select All, an **Order ▸** submenu, every Format submenu, Tab Order and
View Code. The titlebar menu gained **Edit**, **Code** and **View** submenus,
plus a **Wrench Help** row it never had. The old toolbar had been the only
route to Help.

![The titlebar menu's Edit submenu, each row with its key: ⌘X, ⌘C, ⌘V, ⌘D, ⌫, ⌘A, then Order.](./assets/2026-09-23-wrench-toolbar-cleanup/title-menu-edit.png)

## The caret is the renderer's job

A button that opens a menu needs to say so, and the request was specific: a
small down-arrow overlay, drawn by the renderer, never by the app. Apps in
this codebase can't touch the DOM, so that turned out to be the natural
shape. `ToolButton.menu(fn)` sets one closed semantic value,
`hasPopup: "menu"`. The DOM renderer turns that into `aria-haspopup` plus an
`::after` that masks a new 5×3 pixel sprite. The Skia renderer draws the same
sprite from the same `MENU_CARET` constants. The app writes:

```ts
new ToolButton().icon("sidebar").tooltip("Panels").ariaLabel("Panels")
  .menu(() => dock.viewMenuItems());
```

and never touches a caret. `viewMenuItems()` was already in `DockLayout`: one
checkable row per registered panel, then Reset Layout, rebuilt on every open.
Burst's View submenu was already using it. So Panels▾ is that list behind a
button, and the checkmark follows a panel closed from its own ✕ with no extra
code.

![Panels▾ open: every dock panel with a check by the open ones, then Reset Layout.](./assets/2026-09-23-wrench-toolbar-cleanup/panels-menu.png)

The first version of the caret sat at `right: 1px; bottom: 2px`, which put it
on top of the corner of the 14px icon. You could see it in a zoomed
screenshot: the Size icon's bottom-right square merged into the arrow. Doing
the math on the 24×22 face showed that the padding box's own corner is clear
of the centred icon, so `0, 0` fixes it with no halo. Checking hover,
pressed, open and disabled in both themes then found a second problem: while
the menu was open, the button didn't look pressed. My
`[aria-expanded="true"]` rule was losing to the transparent background that
`ToolButton.icon()` writes inline. The disabled-icon rule in the same sheet
already used `!important` for exactly this reason, so this one does too. The
Skia path treats an open menu button as held down in its style context.

![Menu button states, dark theme on the left and light on the right. Rows: rest, hover, pressed, menu open. The End▾ beside it is disabled, and its caret dims with it.](./assets/2026-09-23-wrench-toolbar-cleanup/caret-states.png)

## Overflow, and the page that stopped answering

A toolbar that is too narrow should move its trailing buttons into a **»**
menu. The design took one decision that mattered. Wrench's debug buttons use
`bindVisible(running)`, so if overflow hid buttons by setting `hidden`, two
writers would fight over the same flag. Instead, overflowed buttons are
*re-parented* into a hidden holder box and moved back when there is room. The
tests used a recording renderer with a fake row layout, and all passed.

In a real browser I narrowed the window to 700px, and the agent-browser call
timed out. So did the next one. The page had stopped answering.

It would have been easy to write a theory here. Instead I added a flag-gated
trace (`localStorage["yore.toolbar.overflowDebug"]="1"`, `[toolbar-overflow]`),
opened a fresh session and did the same thing again. One resize produced
**9,319** trace lines. Almost all of them read:

```
[toolbar-overflow] 1202 reflow child 1207 22x20 (re-entrant, skipped)
[toolbar-overflow] 1202 reflow toolbar 22x20 (re-entrant, skipped)
```

Look at that second line: the toolbar's *own* resize handler reporting 22×20,
which is a button's size. **Resize events bubble.** The toolbar heard every
child's resize, including the ones its own reflow caused when it moved
buttons into the holder and back. Every reflow scheduled more reflows. At 960px
nothing moved, so the loop never started. At 700px it never stopped.

The fix is to reflow only when something the toolbar cares about has actually
changed: its own width, or the set of children the *app* shows. Those
`hidden` flags are never touched by the reflow's own moves. After the fix the
same resize logged 4 lines. A regression test sends a bubbled child resize
and asserts that no measurement happens.

The next bug came from the kernel doing its job. Choosing an overflow row
called `button.activate()`, and nothing happened. Shared button policy only
activates an *eligible* button, and a button inside a hidden holder isn't
eligible. That is correct: a programmatic press shouldn't reach something off
screen. So an overflow row puts its button back, presses it through the
normal path (one executor), and then lets the toolbar reflow.

The last change came from the full test run. A Machines test lists its
toolbar's children and suddenly saw two new ones: the holder and the » button.
So both are now created the first time a toolbar overflows. A toolbar that
never overflows contains exactly the children the app gave it.

![The Designer toolbar at 580px: Tab Order, View Code, Order▾, Align▾, then » open with Make Same Size, Spacing and Center in Form as submenus and Lock Controls as a check row.](./assets/2026-09-23-wrench-toolbar-cleanup/overflow-design-tab.png)

![The Code tab at a narrow width: the object list, View Object, then » open with Toggle Breakpoint, Quick Watch (greyed out), Go to Definition, the folding rows, Add Procedure, Insert File and a Bookmarks submenu, each with its key.](./assets/2026-09-23-wrench-toolbar-cleanup/overflow-code-tab.png)

## Hints that match the keyboard

Every tooltip now shows its key, like "Start (F5)", and the prompt asked for
hints to be *derived*, not hand-written. Wrench doesn't use the toolkit
keymap (`cx.bindKeys`). Its key mapper has context rules the toolkit keymap
can't express: F-keys still work while typing in the code editor, controls
that handle their own keys get first refusal, and typing a key starts editing
a property. So I didn't migrate it. Wrench gets one chord table,
`WRENCH_SHORTCUTS`, and a test runs every entry through `wrenchKeyCommand`
and checks it produces that command. It runs twice, once for each platform.
The tooltips, the menu rows and the key mapper can't drift apart without that
test failing.

Then a follow-up asked for platform-correct spelling. That moved formatting
into `sdk/gui/shortcuts.ts`. `formatShortcut("mod+shift+z")` gives "Ctrl+Shift+Z"
on Windows and Linux and "⇧⌘Z" on a Mac, with the modifiers in Apple's ⌃⌥⇧⌘
order. The desktop sets the platform once at boot. `standardShortcut("redo")`
covers the fact that Redo is ⇧⌘Z on a Mac and Ctrl+Y elsewhere. That was only
honest to show after checking that the shared history key handler, Slide and
Page accept both. The document menu's Undo and Redo rows now show their keys,
and the hand-written `"Ctrl+Z"` style hints a parallel PR had just added in
Page, Tasks and Slide go through the same helpers.

Checking the result in the browser turned up one more wrong hint: Delete
showed as **⌦**. A Mac keyboard's Delete key sends Backspace (⌫), which the
mapper already accepted, so on a Mac the hint is now ⌫. The same pass caught
a false claim. Help said New Project was on Ctrl/⌘+N, but nothing in the tree
binds it, and browsers keep that key for a new window anyway. I removed the
claim from the docs.

## Two PRs landed underneath

Two other branches merged into the integration branch while this one was in
progress. The New Project dialog added a **New Project…** button at the left
of the main toolbar. Under the new rule, New belongs in the titlebar menu, so
it came out during the merge. The toolbar-rule PR added a static check,
`toolbar-rule.test.ts`, with a temporary exemption for Wrench. That exemption
is gone now, and Wrench passes with no allowlist entries.

![Burst's Panels▾ at the right of its status bar, open over its four panels.](./assets/2026-09-23-wrench-toolbar-cleanup/burst-panels.png)

Burst uses the same Panels▾. It has no toolbar at all, so the button sits at
the right end of its status bar.

## What I'd tell the next person

- **Measure a hang before explaining it.** "A layout loop in the browser" was
  the obvious guess, and it was wrong about where the loop was. One flagged
  trace line — a *toolbar* reporting a *button's* size — named the bug.
- **Events that bubble will bring back your own side effects.** If a handler
  changes the tree, and the tree's changes come back as events the same
  handler hears, key the work on the state you care about, not on "an event
  arrived".
- **When the kernel refuses something, it is usually right.** The
  held-button activation failure was shared policy doing its job. The fix was
  to put the button where a press is legitimate, not to call its handler
  around the policy.
- **Derive hints from bindings, and test the link.** The round-trip test cost
  twenty lines and settled "derive, don't hand-write" for good. It also meant
  the Mac follow-up was a table and formatter change, not a hunt through
  every string.
