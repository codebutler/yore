---
title: "A PDF in values"
date: 2026-10-01T06:50:54Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1333
tags: [gui, wren, pdf, viewer, platform-layering]
summary: >
  Viewer's PDF widgets handed the app a 30-method pdf.js facade, which no
  Wren program could hold. They now take a document's bytes, a zoom, a find
  query and a page, and report back the document, the page in view, the zoom
  and what Find found. Proving it pixel-identical turned up an older bug:
  Viewer's pages had never scrolled.
---

Every toolkit widget is on its way to being a Wrench control, and PDF was the
odd one out. `PdfPages.connect(thumbnails)` returned a `PdfViewerSurface`:
30 methods with names like `buildPageSlots`, `startPageCanvasRender`,
`setThumbState` and `renderPageTextLayer(idx, textContent: unknown, …)`.
Viewer's 778-line `render-engine.ts` drove it page slot by page slot, with
pdf.js document objects it loaded itself through an app-side `pdf-engine.ts`
that imported the vendored library directly. It typechecked without the DOM
library, but it was still a canvas facade, the thing the layering rules
forbid. No Wren program could hold one: there's nothing in Wren to hand a
`textContent: unknown` to.

## What a PDF is, as values

The question was what Viewer actually wants from a PDF. It turned out to be
short:

- **in:** a document's bytes, a fit (`"width"`, `"page"`) or a zoom, a find
  query, a page to go to, a match to show;
- **out:** the document (page count, and the outline with each entry's page
  already resolved), the page in view, the zoom in effect, what Find found
  (every match with the text around it), a password request, a load error.

`PdfPages` keeps the inputs as retained state, and one-shot requests carry a
revision, the way `AssistantCharacter` counts gestures. So a Wren program can
set everything before its window is shown, and a remount replays the
document. The two inputs that only make sense as answers, `password` and
`cancelPassword`, are commands: they can't happen before the renderer has
asked. `PdfThumbnails` just names its `PdfPages`, and the renderer pairs them
by widget id in whichever window each one is.

All of the pdf.js orchestration moved below the line, into
`sdk/platform/vendors/pdfjs.ts`. That covers the worker setup, base
dimensions, the observer-driven lazy render, fitting on resize, the current
page from the scroll position, text extraction, the snippets and the
highlight walk. The two pure helpers, `findMatches` and `snippet`, went to
`sdk/std/occurrences.ts`, because the platform and Viewer's tests both use
them. Viewer's controller dropped to about 350 lines of app policy: files,
dialogs, keys, zoom stepping, and the outline and results lists.

## The generator had opinions

`scale(value)` was the obvious name for a zoom setter. `Widget` already has
`scale()`, a transform, so TypeScript stopped the override. It became
`zoom(value)`. That also tidied the event: `onZoomChange(handler: (zoom,
fit) => void)` gives Wren a generated event whose fields are named `zoom` and
`fit`. The generator then makes both live properties, so a computed that
reads `pdf.zoom` follows it, with no tag needed.

The designer gate caught the next problem. Wrench's widget-control test sets
every Properties row on a fresh control and reads it back. `fit` came back as
`"width"` after being set to `"page"`, because `getFit()` returned what the
renderer last reported, and a headless test has no renderer. A property has
to read back what was set, so `getFit()` now returns the request and
`getZoom()` the requested zoom, or a fit's computed one.

## Parity found an older bug

The parity check was the real Viewer against a reference server built from
`origin/wrench-integration`. Both used the seeded `Welcome to Viewer.pdf` in
the same 880×680 window, through the same sequence: rest, Find "viewer", the
Contents tab, an outline click, two zoom steps, End, a thumbnail click. Every
pair came out at **0 differing pixels** inside the window.

The End screenshot was identical, and it was also wrong in both. The status
bar said "Page 2 of 2" while page 1 was still on screen, and the right half
of the status bar was covered by the page. A geometry probe on both builds
explained it: the pages' scroll container was 1676 px tall in a 596 px pane.
Its parent, `scrollWrap`, is a plain block `Box`, so `pages.grow()` did
nothing there, and the container took its content's height. It never
scrolled, so the wheel and End couldn't reach page 2, and the window
clipped the rest. One `.flexCol()` fixes it: End lands on page 2, and the
status bar shows its zoom again.

That's the change in the PR that isn't pixel-identical, and it's meant not to be.

## From Wren

The last check was a Scribe script, not Viewer:

```wren
var pdf = PdfPages.new()
var thumbs = PdfThumbnails.new().pages(pdf)
pdf.onLoad {|doc| System.print("loaded %(doc.pages) pages, %(doc.outline.count) outline entries") }
pdf.onFindResults {|r| System.print("found %(r.matches.count) of '%(r.query)'") }
Window.new().title("PDF from Wren").child(Row.new().child(thumbs.width(150)).child(pdf.grow())).show()
pdf.open(Files.readBlob("/Home/Documents/Welcome to Viewer.pdf"))
pdf.find("aardvark")
```

It printed "loaded 2 pages, 4 outline entries", "found 2 of 'aardvark'", and
the page and zoom events as they came.

![A window built by a Wren script: thumbnails of both pages on the left, page 2 on the right with the second "aardvark" highlighted, and the script's printed events behind it in Scribe.](assets/pdf-as-values/wren-window.png)

## Lessons

- **Ask what the caller wants, not what the library does.** The facade
  followed pdf.js's shape: slots, canvases, text layers. What Viewer needed
  fit in a handful of values and six events.
- **A requested value and a reported value aren't the same property.** Read
  back what was set; report what happened as an event.
- **Identical to the reference isn't the same as correct.** Both renders
  agreed, and both were wrong. Read the screenshot as well as the diff count.
