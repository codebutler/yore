---
title: "Ask the neighbor to draw it"
date: 2026-12-23T15:28:33Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [yorenet, filer, thumbnails, pdfium, workers, e2e]
summary: >
  A neighbor's shared folder showed only glyphs, because an icon is no reason
  to fetch a file from another computer. Now the computer that has the file draws
  it. That was the easy half: making sure nothing else read the file whole
  turned up a picture that had never opened at all.
---

Filer draws small pictures of your files: photos, a frame of a movie, a PDF's
first page, a note's opening lines. In a neighbor's folder it drew none.
There is a rule behind that: an icon is no reason to fetch a file from another
computer. A folder of forty photos should not cross YoreNet because somebody
looked at it.

The rule is right, and it leaves one way out. The computer that has the file
has a drawing engine too. Ask it.

![Filer on a neighbor's shared folder: a blue and a red picture, a note shown as a small page, and one plain document glyph](assets/2026-12-23-ask-the-neighbor-to-draw-it/filer.png)

## A question an old host does not know

YoreNet file sharing has a small vocabulary: list, stat, read, and so on. The
new word is `thumbnail`, with a size, and the answer is a JPEG of a few
kilobytes, 64 at the very most. It did not need a new protocol version. A host that predates it
answers `EINVAL`, as it does for any word it does not know, and the client
stops asking that host until it leaves and comes back.

Neither side trusts the other much. The host answers only for files the
neighbor may read, limits what it will open by bytes and by pixels, draws two
at a time, and forgets requests from neighbors who left. The client checks
that what came back is a JPEG, of the size it asked for, before anything
decodes it.

In the test with two browsers and a relay on one machine, a 676 KB picture
arrived as an answer of under 2 KB. That looked like the end of it.

## Everything else that read the file

It was not, because the thumbnail was not the only thing that looked inside.

**Finding the type did.** To know that `holiday` is a PNG, Filer reads its
first bytes. For a neighbor's file "the first bytes" meant reading the file and
cutting off the start. So there is a second word, `bytes`, which takes a place
and a length. With a host too old to know it, the type now comes from the name
alone.

**The list view did, for every row at once.** Icon tiles already asked for
their pictures as they came into view. List and column rows asked when they
were built, and a table builds all its rows up to 400 of them: opening a folder
of 158 files made 157 requests. I was sure the toolkit had no way to say "this
row is showing", and had planned one. It had `observeVisibility`, on both
renderers, and two apps already used it. What it lacked was
telling a widget that it had been hidden when its row was taken out. With that
added, the list view asks for what it shows.

**The pointer did.** A file dragged out of Yore onto the real desktop has to be
ready before the drag begins, so Filer prepares it as the pointer passes over
it. Over a neighbor's file that fetched the whole file; over a folder,
everything inside it. A browser can fetch a web address after the drop, but a
neighbor's file has none. So a neighbor's file no longer leaves Yore by a drag: copy it
here first, which a drag inside Yore still does.

## The picture that never opened

Filer's Preview showed a broken image for a neighbor's picture. The obvious
suspect was the new code. The same two-browser test on the main branch, with
none of this work in it, showed the same broken image, and then something
worse: opening the picture in Brush gave a blank canvas.

A host answered `read` with the record's `body`. Text lives there. A picture
does not; its bytes are stored beside the record. So the answer said "here is
your picture", with no picture in it, and the reader made an empty file of
type `text/plain`. No error anywhere. It had been like that for as long as
anyone could have shared a photo.

A host now sends those bytes when they fit one answer, about 768 KB of file,
and refuses with `ETOOBIG` when they do not. Preview shows the small picture
for the large ones. Opening them still needs a read in pieces, which is not
there yet.

## Drawing for strangers

A thumbnail engine that only ever drew your own files could be relaxed about
time. One that draws because a neighbor asked, from a file anybody may have put
in a shared folder, cannot. A PDF can be made to take for ever.

The first attempt at such a file was the classic one: a form that draws another
form ten times, twelve levels deep. PDFium aborted in about a second
and said so, which is a perfectly good way to fail and no use as a test. A page
filled with a pattern whose tiles are a ten-thousandth of a point apart did it.
It is 700 bytes long and would still be drawing now.

The fix sounds simple: after 15 seconds, end the worker. But PDFium's worker
holds every open PDF, so ending it would close the document somebody was
reading, because a stranger's file had been slow. Covers are now drawn by a
second PDFium in a worker of its own, one at a time, so that when one takes too
long there is no doubt which. Everything waiting behind it is drawn by the next
worker, and the file has no thumbnail until it changes.

The end-to-end test reads one PDF in Viewer while the neighbor asks for a
picture of the endless one. The answer, "none", comes after 15.02 seconds, and
zooming the open document still draws it.

One gap showed up on the way. In Bun, which the native desktops run on,
ending a worker does not interrupt WebAssembly that is still running. The
browser stops it; Bun waits. The native side will need a process it can kill.

## What I would tell the next person

- **When you add the cheap way, look for who still uses the expensive one.**
  The request was the small part. The rule was being broken in three other
  places.
- **Run the old code before blaming the new.** The broken picture was
  placed by running the same test on the main branch, not by reading the diff.
- **An answer with nothing in it should be an error.** "Here is your picture",
  empty, stayed hidden far longer than a refusal would have.
- **Before ending a worker, ask who else lives in it.**
