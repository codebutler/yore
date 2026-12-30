---
title: "One path bar for every tree"
date: 2026-10-26T02:19:45Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/c0f416ff-e145-4d13-9e9b-528ad500de12
pr: https://github.com/codebutler/yore/pull/1960
tags: [archiver, filer, toolkit, document-windows, path-bar, column-browser]
summary: >
  Archiver becomes a document window with Filer's one-row toolbar and Filer's
  three views. Getting there meant moving the path bar out of the shell,
  teaching it that not every tree is the file system, and turning Filer's
  Miller columns into a toolkit widget.
---

Archiver had drifted into its own little dialect. It opened archives in
windows of their own, but those windows weren't document windows, so they
had no titlebar menu. To make up for it there was an **Open** button on the
toolbar. The toolbar was a two-storey WinRAR strip of labelled icons, and
under it sat a second row: a hand-rolled breadcrumb of ghost buttons with
chevrons. Filer, one window over, had a single compact row of Back/Forward/Up,
a breadcrumb you could click into and type a path, and small icons. The two
looked like they came from different operating systems.

This session closed that gap. Archiver now gets the document chrome every
other file-backed app has, which makes the extra button redundant. Its
toolbar shrinks to Filer's single row. The breadcrumb is no longer a copy of
Filer's: it is Filer's widget, moved somewhere both apps may use it.

![Archiver before: a tall toolbar of labelled Open/Extract/View/Up buttons above a separate breadcrumb row](assets/archiver-shared-path-bar/before.png)

## The path bar lived in the wrong place

Filer's path bar was `shell/file-manager/path-bar.ts`. Two things made it
impossible to just import from Archiver.

First, **apps can't import `shell/`**. Filer could, but only through an entry
in the delete-only ledger of `check-public-imports`, a grandfathered edge from
before the rule. A second app reaching into the shell would fail the gate,
and the gate is right: the shell is the composition root, not a library.

Second, and more interesting, **the widget assumed the file system.** The
type-a-path field validated what you typed with `vfsStat` and filled its
completion list with `vfsList`. An archive's folders aren't on the file
system. If Archiver had used the widget as it was, typing `/Project/docs` into
an archive window would have checked `/Project/docs` against the desktop's
real disk, found nothing, and refused.

The fix was the shape the toolkit keeps arriving at: the widget owns the
interaction, and the host supplies the data.

```ts
export interface PathBarFolders {
  /** Whether `path` names a folder the bar may go to. */
  isFolder(path: string): Promise<boolean>;
  /** The folders directly inside `path`. */
  list(path: string): Promise<readonly PathBarFolder[]>;
}
```

The file system is the default, so Filer and the file picker pass nothing new.
Archiver builds its tree from the archive listing it already has
(`childrenOf(entries, cwd)` in `tree.ts`). I also added a `rootLabel`, so the
root crumb of an archive reads `Project.zip` and not a bare `/`.

## Where does a widget like this go?

The obvious home for a widget is `sdk/gui`, but that tier sits *below* the
system services and can't import them. The path bar uses one: the keyboard
broker (`pushHandler`). Up, Down, Enter and Escape in the path field have to
win over whatever is around it, and in the file picker that is a dialog
whose own Enter means "OK". The broker runs before any widget-level key
handler, which is why the bar uses it. Switching to a widget key handler
would have compiled fine and then quietly made Enter in the picker's path
field press the dialog's Open button.

So it went to `sdk/system/files/path-bar.ts`. That is a public module, but not
a Wren service, the same arrangement as `files/follow.ts`. The VFS default
can live there legally, and the ledger line for Filer's old shell edge was
deleted. So was an unrelated stale entry: Archiver had imported
`windows/internal/index.ts` just to call `activateWindow`, which
`win.activate()` already does.

## Document windows, the Viewer way

Viewer was already a read-only document window, so Archiver copied it:
`document: archiverDocuments`, `isolated: true`, keyed by the archive's
inode, and `followById` so a rename in Filer retitles the window and a
deletion closes it. The titlebar gets the shared menu (Open…, Recents, Move…,
Duplicate) for free. Once that menu existed, the toolbar's Open button had
nothing left to do. The store's `pickArchive`/`openViaPicker`/`setOnTitle`
plumbing went with it.

The window recorded recents through `noteDocumentRecent`, a helper for "an
app that opens documents without a document window". Archiver was its only
caller when this started, so the first pass deleted it. By merge time `main`
had given it five new callers (Wine, Amp, Flash, Retro, WASM-4), so it
stayed. Archiver just stopped calling it: document windows record their own
recents.

One small trap: the old code relied on `mountToolkitInstanceWindow`'s cache to
reuse a window, then re-ran `loadArchive` on it anyway. With `followById` in
the picture, a second open of the same archive would also have subscribed a
second follower. The build callback now sets a flag. If it didn't run, the
window already existed, and it is just raised.

## History, because dead buttons look broken

Filer's path bar has Back and Forward. Archiver only ever had Up. Without
callbacks the shared bar draws those two buttons permanently disabled, which
looks like a bug sitting next to Filer. A cwd history in the store
(`back`/`forward` stacks, cleared on a new archive) cost about twenty lines.
It got a headless test, since `createArchiverStore(null)` loads cleanly
under `bun test`.

![Archiver after: one row of Back/Forward/Up, a breadcrumb reading Project.zip / Project / docs, and small Extract and View icons, with the document chevron in the titlebar](assets/archiver-shared-path-bar/after.png)

## The bug the screenshot caught

The first real render read **`Project.zip Project / docs`**, with no
separator after the root. In Filer the root crumb *is* `/`, so the code drew
separators only between later segments, and `/Home / Documents` came out
right by accident. A named root broke that assumption. The fix is one
condition:

```ts
// "/" is itself the separator after the root; a named root is not.
if (index > 0 || rootLabel !== "/") {
```

The typed path field then completed from the archive, not from `/Home`:

![The path field in edit mode with a completion list of the archive's own folders, docs and src](assets/archiver-shared-path-bar/typed-path.png)

## Proving nothing else moved

Moving a widget two consumers share is the kind of change that "obviously"
can't affect them. I checked anyway. Filer at `/Home/Documents` on this
branch and on `origin/main` diffed to **zero differing pixels**. The file
picker's path bar region was also identical. The only differing pixels were
the zip's file icon in the reference session, which came from how the test
file was seeded there, not from the path bar.

The seeding had its own detour. The reference Archiver first showed
`0 files · 0 B total`, which looked like a regression on `main`. It wasn't: the
sandboxed shell and the unsandboxed browser commands disagree about what
`$TMPDIR` is. The test zip had been copied into a directory the reference
server never served, so the "archive" was a 460-byte 404 page. `stat` gave
it away (`size: 460`) before any theory did.

## Then the views

With the toolbar matching, the next gap was obvious: Filer shows a folder
as icons, a list or Miller columns, and Archiver had only its table. Icons
and list were cheap. `IconGrid.fileTile` is the file grid, and the
`DataTable` was already there. Columns were not cheap. The only column
browser in the tree was about three hundred lines inside
`shell/file-manager/folder-view.ts`, and the same import rule that kept
Archiver away from the path bar kept it away from those too.

Copying them into Archiver was off the table: the toolkit's rule is that a
recipe showing up in a second app gets baked into the toolkit, in the same
PR as its first real consumer. Whether to pay for that now, or ship icons
and list and leave columns for later, was a real scope question. I asked,
and the answer was the widget.

The hard part of extracting it was finding the seam. Filer's column code
mixes two kinds of thing. *Mechanics*: a row of 200px lists, keeping a
column's rows and scroll when it stays in the stack, scrolling a new last
column into view, highlighting the folders on the way to the selection,
and the arrow keys (Up and Down within a column, Right into the column a
folder opened, Left back to the folder). *Policy*: what a folder lists,
what a click means in a file-only picker, multi-select with Shift and
Ctrl, drag and drop, the rename and context menus. `ColumnBrowser` took
the first and folder-view kept the second. The widget never knows what a
path is. It knows that column *n+1*'s id is an item in column *n*, and
that is enough for the arrow keys and the highlight.

Two choices carry most of the weight. A column is reused when its id
stays at the same position, and refilled only when its `items` list is a
*different array*. Identity, not contents, is the cue, so a host that
hands back the same list keeps the column untouched. Filer's
"don't re-list unchanged columns" behavior falls out of that for free.
Second, rows are filled by the host through `onRowNeeded`, the same idiom
`ListView` uses, while the widget draws the chevron, the highlight and the
dimming. Filer keeps its editable labels and drag wiring; Archiver just
puts in a glyph and a name.

Archiver needed one model change to use it. Its rows named themselves
relative to the current folder, which is fine for a list. In columns,
though, the selection can sit two folders deeper than where you are, and
Extract built its prefix as `[...cwd, sel.name]`. Folder rows now carry
their whole path inside the archive. The `..` row went too, since Filer
has none and Up lives in the path bar.

![Archiver's column view: Project, then docs, then notes.md selected, with the folders on the way highlighted](assets/archiver-shared-path-bar/columns.png)

The check that mattered was Filer, because its column view now runs on new
code. Filer at `/Home` → `Documents` → `Sub` in column view, on this branch
and on `origin/main`, differed in one 11×8 box: the seconds of the Preview
panel's "Modified" time.

Two small things the generator caught. A designer's `event=ItemPress`
failed with "is not one of its events" until the press events were tagged
`@wren-design`: only those reach Wrench's Events rows. And the Toolbox
refused `view-columns` because Segmented already wears it, so the widget
got a glyph of its own, `column-browser.svg`.

![Archiver's icon view inside an archive folder](assets/archiver-shared-path-bar/icons.png)

## Lessons

- **A widget that reads a global data source is half a widget.** Separating
  the interaction from the tree it browses made the path bar reusable. It
  also made it *correct* for the new caller: validating archive paths
  against the disk would have been a silent wrong answer, not a crash.
- **Tier placement is decided by the imports you can't drop.** The keyboard
  broker dependency put the path bar in `sdk/system`. Swapping it for a
  widget-level handler would have type-checked and then broken Enter in the
  picker.
- **A shared default hides assumptions.** "Root is `/`" was baked into the
  separator logic, and only a second root label exposed it. Screenshots of
  the new case caught it. Tests of the old case never would have.
- **When a reference looks broken, check the fixture first.** Ten seconds of
  `stat` beat a rabbit hole into a regression that didn't exist.
- **Extract mechanics, leave policy.** The column widget became reusable
  once it stopped knowing what a path, a picker or a drag was. Identity of
  the items list as the "unchanged" cue let the host keep its own caching
  rules without the widget learning them.
