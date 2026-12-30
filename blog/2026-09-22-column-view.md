---
title: "Column view, and the Rename button that never worked"
date: 2026-09-22T14:45:49Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_2489e3a8-57c7-4282-bab3-a0689705cea6
pr: https://github.com/codebutler/yore/pull/1036
tags: [filer, file-picker, toolkit, column-view, debugging]
summary: >
  Filer and the file picker gained a NeXT/Finder-style column view. Most of the
  work was deciding what a single click means. The last test turned up a Rename
  menu item that had failed in every view mode.
---

The Miller column browser dates back to NeXTSTEP, and Mac OS X made it
familiar. Each folder you click opens its contents one column to the right, so
the path you took stays on screen as a staircase. Yore's Filer had icons and a
list table. The file picker, which is the same shared component inside a dialog,
had the same two modes. This session added a third mode to both.

![Filer in column view: the root, Home and Documents columns side by side, with Welcome to Viewer.pdf selected](assets/column-view/filer-columns.png)

## One component, two very different hosts

Filer and the picker both mount `js/folder-view.ts`, which owns listing,
selection, drag and drop, context menus and inline rename. The hosts wrap it
differently, and those differences shaped the design more than the columns did.

- **Filer rebuilds the whole folder view on every refresh.** A VFS event
  anywhere under the current folder, a navigation, or a rename that comes back
  through `followById` all destroy the view and create a new one. The host
  passes its remembered selection back in.
- **The picker has modes where a folder is not a valid answer.** In `file`
  mode folders cannot be selected, but the user still has to open them to
  reach the files inside.

## Deciding what a click does

Before writing code there were two questions to settle.

**Where does the stack start?** The obvious answer is `/`, with a column for
every ancestor, as NeXT did it. In a 640-pixel window, `/Home/Documents/Projects`
would then spend most of its width on columns the path bar and the Places tree
already show. So the leftmost column is always the navigated folder.
Double-clicking a folder still navigates into it and makes it the new first
column.

**Is drilling the same as selecting?** In Finder, clicking a folder does both.
In a picker that only accepts files it cannot do both, because the folder must
open but must not enable the Choose button. So the two are separate. The view
tracks a `focus`, which is the last entry clicked. The selection holds the
focus only if the picker mode allows that entry. The highlight reads both:

```ts
const highlighted = {
  get: () => {
    const f = focus.get();
    if (selected.get().has(entry.path)) return true;
    if (f === entry.path) return !selectable;   // a folder you can open but not pick
    return !!f && isUnder(f, entry.path);       // on the path to the focus
  },
};
```

![The picker in Choose Folder mode: Documents is selected and Choose is enabled, and the files inside are dimmed](assets/column-view/picker-directory.png)

## Deriving the columns instead of storing them

Filer's rebuild-on-every-event habit could have been the main hazard. If the
open columns lived in their own mutable list, saving a file in another window
would collapse the user's drill back to one column. So the stack is not stored.
It is derived from `(currentPath, focus)`: take the focus path below the current
folder, split it into segments, and list each prefix. If the focus is a single
folder, add one more column for its contents. A rebuilt view re-derives its
focus from the deepest selected path, so it reopens the same drill.

Deriving the columns kept the drill across a rebuild, but a rebuild still
restarted every column's scroll position at the top. So Filer's `refresh()`
changed as well. When the folder has not changed, it now calls
`folderView.refresh()`, which lists every column again inside the existing
widgets. It only rebuilds when the folder is different. The column strip itself
also persists across refreshes, and each column keeps its row widgets unless its
listing changed.

The test: open Home and then Documents, write a file into
`/Home/Documents` from the console, and watch the new file appear in the third
column while all three columns stay open.

## Things agent-browser caught

The rows started as plain `ListRow`s with no accessible role or name, so
`find role listitem --name "Home"` matched nothing. The fix was to add
`semantics({ role: "listitem" })` and an aria label on each row and a labelled
`list` on each column. That is also how a screen reader gets a usable column
browser, so a limitation of the test tool pointed at a real accessibility gap.

Find was the second catch. Search results are not in one folder, so columns
make no sense for them. The code comment said Find results fall back to the
list table. The code did not: the render branch was `if (mode === "list")`, so
columns mode fell through to the icon grid. A screenshot of the Find results
showed icon tiles.

## The Rename that never worked

The last check was right-click, Rename, type a name, press Enter. The row
showed the new name and the VFS still had the old one. List mode behaved the
same way, so column mode had not caused it. The console explained it:

```
[icon-menu] rename failed: Error: ENOENT: id /Home/Documents/Sample Disc.iso
```

The icon menu renames by inode id and falls back to the path only when an entry
has no id (`entry.id || entry.path`). Every mode in folder-view built the menu
entry as `{ ...entry, id: entry.path }`, which replaced the real id with the
path. Every Rename from Filer or the picker failed this way. Nothing reported
it, because the label had already been swapped back to show the new name. A
three-line `menuEntry()` helper now keeps the real id.

## What I'd tell the next person

- **Settle what a click means before building a view.** Most of the code
  followed from deciding that drilling and selecting are separate.
- **If a host rebuilds your component, derive its state from inputs the host
  passes back.** Selection went back in on every rebuild, so the drill could be
  derived from it and survived for free.
- **When a test tool can't find your widget, check whether a screen reader
  can.** Here the answer was no.
- **Test the whole round trip, not just what the UI shows.** The Rename bug hid
  behind an optimistic label. Reading the value back from the VFS found it on
  the first try.
