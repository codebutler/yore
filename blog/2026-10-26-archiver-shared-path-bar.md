---
title: "One path bar for every tree"
date: 2026-10-26T02:19:45Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/c0f416ff-e145-4d13-9e9b-528ad500de12
pr: https://github.com/codebutler/pc/pull/1960
tags: [archiver, filer, toolkit, document-windows, path-bar]
summary: >
  Archiver becomes a document window with Filer's one-row toolbar. Getting there
  meant moving the path bar out of the shell and teaching it that not every tree
  is the file system.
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
app that opens documents without a document window". Archiver was the only
caller. Document windows record their own recents, so the helper and its
line in the rules file are gone.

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
