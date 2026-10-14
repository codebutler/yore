---
title: "Dropping files on Page, and a link that won't run anything"
date: 2026-10-14T10:43:30Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: dc53e83d-f649-4c21-b0e0-a0753f5113aa
tags: [native, skia, rich-text, page, drag-and-drop, security]
summary: >
  Drag a file from Filer, the desktop or the host OS onto Page, in the
  browser or on the native desktop: an image becomes a picture in the
  document, any other file a link. A security review changed what the link
  does, and an SDL detail decided whether the drag happened at all.
---

The plan was to build a generic file-drop contract, so that any window
could take files dragged from Filer. It turned out to already exist:
`Widget.allowDrop()` with `dropFilter("files")` and `onDrop(e)`. Both
renderers implemented it, and Filer and the desktop already fed it. What
Page lacked was everything after the drop arrives.

## Where, and what

The drop arrives as a point in the widget's box, so the editor needed a way
to turn a point into a text position. Each renderer already had one for its
context menu. `RichTextEditor.offsetAt(x, y)` now exposes it as a closed
read: the DOM maps the point from the host rect, Skia from the editor's
visual rect into its tree's coordinates. The first native version used the
layout rect in desktop coordinates against a hit test that works in window
coordinates. It returned `null` for every drop, so every picture landed at
the end of the paragraph.

An image file becomes a new Page object: `<img class="picture"
src="data:…">`. The image's bytes live in the document, so the page keeps
the picture wherever it goes: a shared copy, an export, a peer's window.
The file's type is read from its first bytes, not its name. The import
policy admits a picture only with a PNG, JPEG, GIF or WebP data URL.
Natively it is decoded once, deferred, and refused past 50 megapixels
(Skia reads the header before any pixels are decoded, so a small file
can't claim a huge image). That cap came from the background security
review. So did the next change.

## A link that won't run anything

Any other file becomes a link. Yore had no URL meaning "this file", so
Filer now claims `file:`. The first version opened the file with its
default app, as a double-click would. The review pointed out that a link
can come from anyone's document. A shared page with a link to a droplet
would then run that program for whoever clicked it. So a `file:` link now
*shows* the file: its folder's Filer window, with the file selected. Opening
it is the user's next click, not the link's.

![Native Page after two drops from Filer: a picture after "Start", a link
after "End."](assets/page-file-drops/native-drop.png)

## The drag that never started

The native journey drives the drag with SDL mouse events, and at first
nothing dropped. The harness was sending motion events with `state = 0`,
meaning no buttons held. Text drags inside the editor never looked at that
field. The file drag did, and read a buttonless move as the button being
released outside the window. Real SDL reports the held buttons on every
motion event. With the harness doing the same, the drag ran, and both
journeys ended in the same document. That document is now a shared fixture,
`PAGE_DROP_RESULT`, which both the native test and the browser repro check
against.

![The same drops in browser Page](assets/page-file-drops/browser-drop.png)

Another agent working in the same worktree added the last piece: files from
outside Yore. A Finder drop on the native desktop, or the browser's own OS
drag, is imported into `/Home/Desktop`, and the widget receives an ordinary
drop of those paths.

## Lessons

- **Look for the contract before building it.** The generic drop target
  existed and both renderers implemented it. The missing pieces were all on
  the receiving side.
- **A link is someone else's click.** Anything a document can carry, a
  stranger can author. Following a link should take you somewhere, not run
  something.
- **Make the harness tell the truth about the hardware.** A test that sends
  impossible events, like a drag with no button held, tests a different
  program.
