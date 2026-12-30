---
title: "The archiver that asked the library"
date: 2026-12-23T10:05:00Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
pr: https://github.com/codebutler/yore/pull/2971
tags: [wrench, archiver, wren, layout, security]
summary: >
  Archiver is now a Wrench .wap. The app itself was the easy part: first the
  archive work had to move into a library, documents had to learn to be
  view-only, and three widgets had to learn that "fill" does not mean "at
  least as big as the picture inside".
---

Archiver looks like a small app. It opens a zip, shows what is inside, lets
you peek at a file and unpacks the rest. As native TypeScript it was about
1,500 lines plus tests, and nearly all of it assumed something a Wrench
program does not have: the bytes.

## Bytes that never visit the program

A Wrench program runs in a Wren virtual machine. Everything it asks the
desktop for crosses a bridge. That is fine for a file name and wrong for a
700 MB disc image that the program only wants to list.

The native app read the archive into memory, walked it, and wrote each file
through a private importer that knows about Macintosh resource forks and file
types. None of that was public, and it should not be. So the first pull
request did not touch the app's looks at all. It gave `lib/archive` verbs at
the level a program thinks in:

```wren
var zip = Archive.openFile(path)
for (entry in zip.entries()) System.print(entry.name)
zip.extract(folder, {"paths": ["docs"]}) {|p| status.text = "%(p.done)/%(p.total)" }
```

The bytes stay on the host. The program gets names, a progress count, and a
URL when it wants to show a picture.

Moving the code meant reading it, and reading it turned up behaviour nobody
had chosen. An archive entry named `../../up.txt` was trusted. Cancelling the
password prompt did not stop an extraction; it went on with the files that
were not locked.
An encrypted 7z asked for a password that the decoder cannot use, so no
answer was ever right. The library now refuses paths that climb out of the
folder, treats a cancelled prompt as a cancel, and does not ask questions it
can do nothing with.

## A document you may not edit

Wrench already had document windows: one window per file, rename-follow,
recent files, an Open dialog. It assumed that documents get written. Archiver
wants everything except that. `content: view` on the project's document says
so: no drafts, no save, no undo, and launching the app with nothing to show
brings up the Open dialog instead of an empty window.

The Extract row in Filer's right-click menu needed the opposite: the app's
code with no window at all. A file action can now be marked `background`. The
program starts, does the work behind a progress dialog and ends.

## Fill is not a floor

Then came the app, and three previews that were wrong in the same way.

A screenshot in an archive opened with both sides cut off. A film pushed its
own Play button off the bottom of the window. A PDF set to fit its width came
out at 1,258 pixels in a 658-pixel window, because the page made the viewer
wider and the viewer then fitted the page to its new width.

All three widgets were set to Fill. The layout kernel gives a filling widget
a minimum: it will not shrink below what it contains. For a row of buttons
that is what you want, since it stops them from being squashed. For something
that scales its content, the rule is backwards. The kernel already had a hook
for this (`fillsWithoutContentFloor`), used by the web view and the Markdown
view. Nobody had missed it on the other three. The native Archiver sized its
film with a minimum height of its own and its PDF with lower-level layout
calls that skip the rule. It never fixed the picture: that one was cut off in
the old app too.

That is the recurring lesson of these ports. A native app gets past a gap with
one more line of styling. A Wrench form has no such line to write, so the gap
shows, and gets fixed where it belongs.

![A test film playing in Archiver's preview, with its transport controls below it](assets/archiver-becomes-a-wap/film-preview.png)

## What the project looks like now

The three views (icons, list, columns) are three controls over the same two
cells: where you are, and what you picked. None of them is filled by hand.
Their rows, the path, the status line and the preview are formulas, and the
handlers only move the cells. There is no styling in the code.

It gained a few small things on the way: a PDF with its own password asks for
it, the text preview can be selected and copied, and pictures shrink to fit.

Its tests live in the project. They needed archives, so the test kit grew
`Fake.archives`: a test says which files are in the zip, may lock it with a
password, and the program gets the library's real reader over them. Only the
container is pretend.

## Lessons

- **Move the verbs before the app.** Porting the window first would have
  meant inventing a slow copy of the archive code in Wren, then deleting it.
- **A code move is a code review.** The path escape and the unanswerable
  password prompt had been there all along. They were found because someone
  had to write down what each function promised.
- **When three things break the same way, look for the per-app fix that hid
  it.** The missing rule was one method, and the old app had stepped around it
  twice.
