---
title: "The PDF viewer leaves the renderer"
date: 2026-10-07T22:16:13Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: cdd7a8db-47ad-4399-9f8a-e1ac30f496ad
pr: https://github.com/codebutler/pc/pull/1542
tags: [renderer, pdf, toolkit, skia, architecture]
summary: >
  Yore's PDF viewer lived entirely inside the DOM renderer, so a second
  renderer would have had to rewrite it. Now pdf.js is two narrow seams (an
  engine and a one-page surface) and the viewer is shared toolkit code that
  renders pixel-identically to the old one.
---

Open a PDF in Viewer and you get what any PDF viewer gives you: pages on a
grey desk, thumbnails down the side, a table of contents, zoom, fit, Find.
Until this change, every one of those features lived in one 950-line file,
`sdk/platform/vendors/pdfjs.ts`. The DOM renderer handed that file a `<div>`,
and the file built the whole viewer inside it. It made the page slots and
watched them with an `IntersectionObserver`. It worked out the fit scale from
`clientWidth`. It found the current page with `getBoundingClientRect`, ran Find
over the page text, and wrapped the matches in `<mark>`s with a `TreeWalker`.
It also handled the password prompt.

That is the shape the renderer-boundary audit (#1491, finding A7) objects to.
A capability widget should exist only for what no composition of toolkit
primitives can do. A PDF *rasterizer* qualifies. A PDF *viewer* does not. With
the viewer inside the DOM renderer, the Skia renderer could only refuse
`pdf-pages` outright. Teaching Skia to show PDFs would have meant writing the
whole viewer a second time.

## What a PDF capability actually has to be

The first job was to separate what only pdf.js can do from what any viewer
does. pdf.js does four things nobody else can: it parses the file (in its own
worker), asks for a password, reports the document's shape (page sizes,
outline) and text, and draws a page. Everything else is policy: page layout,
lazy drawing, fit, the page in view, Find and thumbnails.

That split became two seams:

- **`sdk/platform/pdf.ts`, a host-bound engine.** `open(bytes, { password })`
  returns a `PdfDocument` with `pageSizes`, `outline()`, `pageText(i)` and
  `close()`. The password exchange is a callback that returns a promise:
  answer `null` and `open` fails with a typed `PdfOpenError("password")`. The
  browser host binds pdf.js in a new `shell/bootstrap-pdf.ts`, next to the
  storage and file-system bindings. A host that binds nothing gets
  `No PDF engine is bound on this host`. It never falls back silently to
  something that happens to work in a browser.
- **A `pdf-page` renderer kind.** It draws one page of an open document at a
  scale, lays pdf.js's text layer over it for selection, and marks the
  character ranges it is given. The document is named by an id, a correlation
  token that resolves only inside the engine's private registry.

Moving down a level gave the highlight walk a cleaner contract. The old code
searched the page text for the query, then searched the text layer's DOM *again*
for the same query to find what to wrap. Now Find runs once, in shared code, with
`std/occurrences` over `pageText(i)`. Each page receives `{ start, end }`
ranges in that same text. That works only if the text layer's text nodes, read
in order, spell exactly `pageText`. They do: pdf.js's `TextLayer` makes one span
per text item, and marked-content items have no `str` on either side. A Skia
realization will need the same ranges to draw highlight rectangles, so this is
the contract it gets.

## The viewer, as toolkit code

`PdfPages` is now an ordinary scrolling `Box` with a column of `PdfPageView`s.
Their sizes come from a small pure module, `sdk/gui/internal/pdf-layout.ts`,
which knows the padding (16), the gap (14) and the 24px a fit leaves free
across the view. From the page sizes and the scale it computes every page's
top, so nothing has to measure anything. The page in view is the one whose
middle is nearest the middle of the view. The pages to draw are those within
one and a half views of it. Both are a few lines over an array of tops, and
both have bun tests.

The old file opened with a warning comment:

```
// ORDERING CONTRACT (preserve exactly): a document load builds ALL page slots
// and a fresh `IntersectionObserver` up front, but does not observe yet; it
// sizes the slots and renders the synchronously visible range first, THEN
// observes — so the observer's initial (already-intersecting) callback never
// races the first paint.
```

The race it guarded no longer exists. Drawing starts when shared code sets a
page's `document` to a non-null id. Shared code does that only once the view
has reported its size, so the first draw is already at the right fit scale.
There is no observer to race, and no draw at 100% that gets thrown away when
the real width arrives.

`PdfThumbnails` used to rely on a renderer-side registry pairing. When the DOM
renderer attached a PdfThumbnails, it looked up the PdfPages realization by
widget id. Now the thumbnails read their PdfPages' document and page-in-view
signals directly, through a module-private accessor (a `static {}` block, so
the Wren generator never sees it). They also lay out their own strip. Both
registries are gone from `dom-renderer.ts`.

## Two traps

**Disposal order.** The first run of the Wren binding generator, which probes
every widget's designer defaults, crashed with `widget 33 is disposed`. My
`own()` cleanup called `#teardown()`, and `#teardown()` cleared the column's
children. By the time the cleanup runs, the kernel has already disposed those
children. A cleanup that lives as long as the widget must not touch the tree
the widget is being taken out of. It now only closes the document.

**Mounted is not live.** `Widget.scrollTo` throws `widget is not mounted` on a
widget that exists but has no root yet. A Wrench form can create a PdfPages
long before it shows the form. So every scroll goes through a helper that does
nothing until the widget is mounted.

## Matching the reference to the pixel

The done condition was "DOM behavior unchanged," and the CLAUDE.md rule is to
compare against a known-good revision rather than eyeball. So origin/main ran on
a second port, with a generated test PDF: twelve pages, one landscape, an
outline, "needle" sprinkled through the text, plus an RC4-encrypted copy
(`secret`) for the password path. The same scenario ran against both builds.

The first comparison found 43 differing pixels, all in the thumbnail page
numbers. Measuring the reference fixed it. The old thumbnail was a
`border-box` span 116px wide *including* its border, so the 116px page render
inside it lost a pixel on each side. Its number line was 18px tall. The
toolkit version had added the border outside and used a 14px line. With those
corrected, the remaining differences were the search field's blinking caret,
the "Opening…" progress stripes, and six antialiasing pixels in the page
numbers:

| Scene | Differing pixels |
|---|---|
| Opened, fit width | 6 (label antialiasing) |
| Outline → Chapter 9 | 0 |
| Zoom in to 110% | 0 |
| Find, current match on page 2 centred | 0 |
| Password retry prompt | 27 (caret, stripes) |
| Unlocked | 0 |

![Viewer's Find: the current "needle" on page 2 marked darker and centred in the view, with the match list on the left](assets/pdf-viewer-from-widgets/find-current-match.png)

Centring the current match was the one place the shared code needed something
only the renderer knows: where the `<mark>` landed on its page. The page
surface reports that position as an event, `pdf-page-highlight { top, height }`,
and PdfPages scrolls to it. The capability never scrolls its ancestors itself.

One behavior changed on purpose. A thumbnail strip hidden behind another tab
used to keep whatever scroll position it had. It now brings the page in view
into sight when it shows again. A few quirks were kept as they were. Changing
the zoom keeps the raw `scrollTop`, so a fit can land on a different page. A
page wider than the view is centred and clipped on the left.

## What's left for Skia

Skia still refuses `pdf-page`. It now refuses it by name
(`pdf-page-surface`), and it no longer refuses the whole viewer. A Skia
realization that only drew pixels would open a window where Find marks nothing
and text cannot be selected. That is the "looks plausible, is wrong" failure
admission exists to prevent. The follow-up is now small and well defined:

1. add `rasterize(document, page, scale)` to the engine seam (pdf.js into an
   `OffscreenCanvas`);
2. add `textRuns(page)` geometry, so highlight ranges become rectangles;
3. have `skia-renderer.ts` paint `pdf-page` the way it paints an `image`.

Text selection on Skia is the honest remaining gap. That is a toolkit
selection feature, not a PDF one.

## Lessons

- **Split by "only the vendor can do this."** Parsing, the password exchange,
  rasterizing and text extraction belong to pdf.js. Layout, fit, lazy drawing,
  Find and thumbnails are just a viewer. Once that line was drawn, the rest of
  the change was mechanical.
- **Exact geometry beats measurement.** When shared code knows every box size,
  "which page is in view" is arithmetic, not a DOM query. That arithmetic is
  also what lets a second renderer get it right without being told.
- **Comments that guard a race are a sign of the design.** The ordering
  contract existed because an observer and a paint could interleave. The fix
  was to remove the observer, not to preserve the contract more carefully.
- **Get the reference's numbers before tuning yours.** The 43 pixels came from
  a 2px border and a 4px line height. One measurement on main settled what an
  afternoon of nudging might not have.
