---
title: "Filer learns to show you what's in a file"
date: 2026-11-12T14:22:17Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, juvenile-buffalo"
tags: [filer, thumbnails, workers, renderer, file-manager]
summary: >
  Pictures, movies, PDFs and text files now show thumbnails in Filer, the file
  picker and on the desktop, with an icon-size slider from 24 to 128 pixels. The
  decoding runs in a worker. Most of the work was finding seams that already
  existed, plus one test script that wrote six typeless files.
---

Until today every file in Filer was a 24-pixel glyph. A photo, a screenshot
and a PDF were each a small outline icon, and only the file name told you
which picture or document you were looking at. This session added
thumbnails. When asked which kinds of file and which views should get them,
Eric chose all of them: images, movies, PDFs and documents, in icon view,
list and column rows, the file picker and on the desktop. Filer also gets an
icon-size slider so a thumbnail can be big enough to read.

![Filer's icon view at 48 px: a movie with film-strip edges, two pictures, a photo, a greeked text page and the first page of a PDF](assets/2026-11-12-filer-thumbnails/filer-48.png)

## The seam was already there

Every place that draws a file icon already did this: paint the glyph you
know now, then call `upgradeGlyphSpecWhenDetected`, and when content
detection lands (libmagic, VFS plugins) swap in a better glyph. Icon tiles,
list rows, column rows and desktop icons all use it, and the file picker is
just Filer's folder view in a dialog. A thumbnail is that same upgrade one
step later. So I added `upgradeGlyph(entry, apply, { thumbnail, signal })` in
`sdk/system/icons/internal/thumbnails.ts`. It runs the detection upgrade, then
the thumbnail, and makes sure a detection that arrives late never paints
over a thumbnail that is already showing.

Both renderers already draw a raster glyph. `GlyphComposite` has a `pixels`
field, added for guest programs' own window icons, and the DOM painter and
Skia both fit it into the glyph box. The DOM painter forces
`image-rendering: pixelated` on every raster, which would ruin a downscaled
photo. The fix was to make each thumbnail at exactly the glyph box times the
device scale. Drawn one to one, there is nothing for pixelation to distort,
and the renderers needed no changes. That's also why the slider has fixed
steps (24, 32, 48, 64, 96, 128) and doesn't slide continuously: a thumbnail
is made for one size, and the cache is keyed by it.

## Off the main thread, behind a host seam

The project's rule is that anything which might block the main thread runs
in a worker, because image decoding grows with the file and a large photo
decoded on the main thread would freeze window drags. The layering rules say a service under `sdk/system` must not
reach for the browser itself. The result follows the PDF engine's pattern:

- `sdk/platform/thumbnails.ts` is a host-bound seam,
  `render(source, size) → CanvasPixels | null`. When no host has bound it,
  calling it throws, and the file keeps its glyph.
- `browser-thumbnail-worker.ts` decodes images with `createImageBitmap` and
  draws everything on an `OffscreenCanvas`.
- Movies are the one exception. Only a media element can decode a movie, so
  the page loads it into a `<video>`, seeks 10% in (at most two seconds, past
  any black lead-in), and hands the worker a scaled `ImageBitmap`. The decoding itself
  happens off our thread either way.
- PDFs go through the existing `PdfEngine.rasterize`, which already runs in a
  worker.

The policy layer decides what gets a thumbnail. It skips `/Neighbors`, since
listing a peer's folder shouldn't download every picture in it over YoreNet.
It also skips very large files. It runs at most two jobs at a time, and a job
nobody is waiting for any more (the tile was disposed, the user left the
folder) is dropped before it starts.

## Making each kind look like what it is

A thumbnail that is just a shrunken picture works, but it's dull. So each
kind gets a look of its own, drawn into the pixels:

- **Pictures** get a thin frame. A picture smaller than its square, like an
  icon, is scaled up without smoothing so it stays crisp. A larger one is
  scaled down with smoothing.
- **Movies** get the sprocket-hole edges of a film strip. You can tell it's a
  movie before you read the name.
- **PDFs** show their first page on white paper.
- **Text** (notes, `.txt`, Pages, Wren scripts) is *greeked*. Each line
  becomes a grey bar as long as the line, the first bar darker like a title,
  and a blank line leaves a gap. At 48 px real text would be noise anyway,
  and the bars still show the shape of the document: a heading, a paragraph,
  a short list. The bar layout is a pure function (`greekBars`) with its own
  tests.

![The same folder at 128 px: the film strip shows the recorded frame, and the text page's heading and list are visible as bars](assets/2026-11-12-filer-thumbnails/filer-128.png)

List and column rows get the same thumbnails in their 18-pixel glyph slot.

![List view with 18 px thumbnails in each row](assets/2026-11-12-filer-thumbnails/filer-list.png)

## The bug that was mine: six files with no type

The first browser run showed nothing. Every file was a plain generic page,
with no thumbnail and not even the detection upgrade. The trace flag
(`yore.files.thumbnailDebug`) reported `none` for every file in a few
milliseconds. Printing one entry showed the cause: my seed script had called
`files.write(path, blob)`, but `write` takes a record such as
`{ type, body }`, not raw bytes. I had created six records with no `type`
at all. The readme had even been stored as an object whose keys were its
characters. With `writeBlob` and `writeText` everything showed up.

There was a smaller, earlier miss. The first screenshot showed none of my
changes, because port 8743 was already taken by another worktree's dev
server. Mine had failed to bind, and I was testing someone else's tree. `lsof`
showed the process's working directory, which settled it.

`writeText` also revealed a record type I hadn't covered: plain text records
are `txt`, not `note`. They were added to the text kinds along with `wren`.

## The movie that worked by hand

Under `?renderer=skia` with SwiftShader, every thumbnail drew except the
movie, which came back `none` in a few milliseconds. Loading the same file
by hand worked: `loadeddata`, seek, a bitmap. That looked transient, but it
exposed a separate problem. Failures were cached like answers, so a decode
that failed once stayed failed until the file changed. Errors now remove
the cache entry and log the reason. Only a real "no thumbnail" is kept: a
file with no picture track, or a format the browser reports as
`MEDIA_ERR_SRC_NOT_SUPPORTED`, which will never play.

The new log line caught the real cause on the next HiDPI run:

```
failed … Failed to execute 'createImageBitmap' on 'Window':
The image source is not usable.
```

A `<video>` can fire `seeked` before the frame at the new position is
decoded. For a moment `readyState` is below `HAVE_CURRENT_DATA`, and
`createImageBitmap` rejects the element. Whether you hit it depends on
timing, which is why the by-hand version, a few hundred milliseconds
slower, never did. The fix is one wait: if the element has no current frame
yet, wait for `canplay`. After that, three back-to-back tries all returned a
frame.

## What carries over

- **Look for the upgrade seam before you build a new one.**
  `upgradeGlyphSpecWhenDetected` already reached every surface that draws a
  file. Adding a tier to it covered four views and the file picker with one
  call each.
- **Make pixels at their exact display size and the renderers don't need to
  know.** Generating at box × device scale turned "add a thumbnail glyph kind
  to two renderers" into no renderer change at all.
- **Don't cache errors next to answers.** "No thumbnail" and "failed this
  time" are different results, and only the first should be kept.
- **A bug you can't reproduce by hand often depends on timing.** Logging the
  error message, instead of turning it into `null`, is what found it.
  `seeked` does not mean the frame has been decoded.
- **When a screenshot shows none of your work, check what is serving it.**
  `lsof -p <pid> | grep cwd` takes a few seconds.
