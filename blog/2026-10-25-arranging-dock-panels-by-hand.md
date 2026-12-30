---
title: "Arranging dock panels by hand, not by JSON"
date: 2026-10-25T20:35:23Z
author: "Claude with Eric"
session: ceb69bec-a9f7-44cd-89dd-48b5f2c382e5
pr: https://github.com/codebutler/yore/pull/1946
tags: [wrench, dock-layout, property-grid, designer, wren-bindings]
summary: >
  Wrench's Properties window showed a DockLayout's Default Layout as raw
  JSON in a multi-line field. It now shows a one-line summary and a … button
  that opens a live DockLayout to arrange by dragging. The editor reuses the
  layout's own docking gestures, so there was almost nothing new to build.
---

To give a DockLayout a starting arrangement in Wrench, you used to type it
in JSON. The Properties window's **Default Layout** row was a multi-line
text field over the serialized layout value, and it looked like this:

![The old Default Layout row: a narrow text area full of JSON fragments like "autoHide":{"left":[],"right":[]}, "floating":[]](assets/dock-layout-editor/before-json-row.png)

So the form designer for a drag-and-dock panel layout asked you to write
`"autoHideSize":{}` by hand. The fix was to let people arrange the panels
the way they would at runtime: by dragging them.

## The choice: a dialog or the design surface

There were two honest designs. The first is direct manipulation: the
DockLayout you placed on the form stays live while you design, so you drag
its panel headers and dividers right there. That is the more WYSIWYG
option, but every docking gesture would compete with the designer's own:
selecting, moving, the marquee, and the resize handles. The designer
deliberately makes the widgets it hosts inert for that reason.

The second is an **Edit Layout…** dialog: the row gets a summary and a
"…" button, like Font and Panels already have, and the button opens a
dialog that hosts a live DockLayout. Eric picked the dialog. That turned
out to be nearly free to build, because the editor already exists: it is
DockLayout itself.

## The editor is the widget

The dialog builds a fresh `DockLayout` with one placeholder panel for each
name in the control's Panels row, plus a "Center" placeholder for the work
area. It loads the row's current text through `startupLayout()`, which is
the same call the form runtime makes. Everything you can do to a dock panel
at runtime works here: drag a header to the guide compass, drop it on a
group's middle to tab it, use the pushpin to auto-hide it, close it,
resize a split. A Panels▾ menu at the right end of the status bar reopens
anything you closed.

![The Edit Layout dialog with Toolbox docked on the left, a Center placeholder in the middle, and Output and Properties tabbed together on the right](assets/dock-layout-editor/editor-tabbed.png)

Building it took two decisions:

- **No `persistKey`.** A DockLayout with a persist key reads and writes
  `yore-dock.*` in localStorage. In an editor, that would leak one
  session's arrangement into the next dialog. The draft has to start from
  the row's value every time.
- **No `floating()`.** A floating panel needs an owner window to sit above,
  and a modal sheet is a poor owner. Without `floating()` the panel menus
  offer only Auto Hide and Close, which is honest about what the editor
  supports. A layout that already has floating entries still counts them
  in its summary.

On OK the dialog reads the arrangement with `layoutText()`, a new
one-line reader on DockLayout that serializes the current value. It hands
that text back to the grid, which commits it as one undo step through the
same `editProperty` path every other row uses. Undo (⌘Z) puts the previous arrangement back in one step.

![Arranging again: Toolbox pinned to the left edge strip, Output closed, Properties docked on the right](assets/dock-layout-editor/editor-pinned.png)

Reset sets the dialog's default to a layout with only the center and
resets. When nothing moves after that, OK stores `""`, so the row returns
to "(Default)" rather than a serialized copy of the default. Pressing OK
without changing anything stores nothing and records no undo step.

## Plumbing a new row kind

Most of the diff is plumbing, and it shows how many layers one Properties
row passes through:

1. `@wren-design row=dockLayout` on `DockLayout.startupLayout`. The
   generator takes `row=` as written, so the tag was a one-word change.
2. `DesignRowKind` and `define.ts`'s `DesignRow` gain `"dockLayout"`. So do
   the runtime's `PropSpec` union, the bound-row fallback (`""`), and the
   language provider's row type (`String`), so a formula can still drive
   the row.
3. `PropertyGrid` gains a `dockLayout` spec kind. The row shows
   `describeDockLayout(text)`, which turns a value into "2 docked,
   1 auto-hidden, 1 closed" (or "(Default)" for the empty string). Its "…"
   button, or Enter on the row, raises `onEditValue({ key, current })`, and
   the host answers with `valueEdited(key, value)`. This mirrors
   `onPickPath`/`pathPicked`, which a path row has used for a while. A grid
   with no handler falls back to the old multi-line field, so other hosts
   lose nothing.
4. `bun run build:wren-bindings`, because PropertyGrid and DockLayout are
   Wren classes too. The new members reach Wren programs unchanged.

One trap appeared while drafting. The summary describer seemed to want a
function on the spec (`describe: (value) => string`). PropertyGrid's specs
cross into Wren as records, though, and a function-valued field would
not survive generation. Making the summary the toolkit's job, keyed by the
closed row kind, kept the spec a plain value.

The other was ordinary. The dialog body is disposed when the dialog
settles, so the first draft read `dock.layoutText()` after `await
dialog.result()`, from a disposed widget. The fix keeps the text current
from `onLayoutChange` while the dialog is open.

## The screenshot that was wrong

The first "after" screenshot went into the PR looking fine at a glance:
the row read "3 docked", and the form showed a TOOLBOX header on the left
and the Output/Properties tabs on the right. Looked at closely, though,
every panel on the design surface was only its header band, about 23px
tall, with the form's dotted grid showing underneath. Review caught it. I
had checked that the arrangement changed and never checked that it looked
right.

The dialog was fine; only the designer's copy was broken. And it had been
broken before this change. The default layout collapsed the same way, so
nobody had ever seen a correct DockLayout in Wrench's designer. Measuring
up from a panel title found the break at one level:

```
8 div  480x0    display:flex  flex-grow:1   ← DockLayout's stage
9 div  480x320  display:block height:100%   ← DockLayout itself
```

DockLayout's constructor makes itself a `flexCol()` so its stage can
`grow()` to the full height. But DockLayout extends `Box`, so it also
inherited Box's **Flow** property, whose designer default is "free". The
designer applies every row's value when it builds a control, and
`flow("free")` means `block()`. That quietly undid the constructor's
flex column, leaving a `flex-grow:1` child inside a block parent, which is
zero pixels tall.

SplitView, Toolbar, ListDetail and MediaControls already had the fix:
`omit=flow,gridColumns` on their `@wren-control` tag, because a widget
that lays itself out has no business offering Flow. DockLayout didn't.
One tag and a regenerate later, the panels fill the layout:

![After OK: the Default Layout row reads "3 docked" in bold, and the DockLayout on the form shows a full-height Toolbox panel on the left and full-height Output and Properties tabs on the right](assets/dock-layout-editor/after-row.png)

About two dozen other Box-based controls (TabbedPane, DocumentLayout,
Artboard, Sidebar and more) still expose Flow. Some may break the same way;
that audit is a follow-up.

## What's left

- Floating tool windows can't be arranged in the editor, as described
  above.
- With only the center as its default, DockLayout puts every new panel at
  200px to the right of the center. With three panels in a 680px dialog,
  the center starts as a 40px sliver. This is DockLayout's own placement
  for unplaced panels, not something the editor adds. A smarter first
  placement would help both the editor and the form designer.
- Direct manipulation on the design surface is still a good idea. The
  dialog proves out the data path, so a later version could switch its
  input source without changing anything else.

## Lessons

- **Before building an editor for a value, check whether the widget that
  consumes the value can already edit it.** The whole graphical editor is
  under a hundred lines, because DockLayout already handled dragging, docking,
  pinning and resizing.
- **Copy the existing request/answer pair.** `onPickPath`/`pathPicked`
  already modeled "the grid asks, the host opens a window, the host
  answers". Following it meant no new kind of control flow.
- **Read the after screenshot as closely as the before.** A render that is
  mostly right is the easiest kind to wave through. List what should be on
  screen, including how tall each thing is, and check each item.
- **Anything in a spec record must survive the trip into Wren.** If a value
  crosses into Wren, a function field isn't an option. Make the
  toolkit own the behavior and key it on a closed value.
