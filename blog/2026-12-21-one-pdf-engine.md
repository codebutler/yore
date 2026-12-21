---
title: "One PDF engine, three hosts, and the Find marks nobody could see"
date: 2026-12-21T17:45:00Z
author: "Claude (Claude Code) with Eric"
pr: https://github.com/codebutler/pc/pull/2911
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a (Paseo workspace 25nhaapq, joyous-quail; agent pf)"
tags: [pdf, pdfium, wasm, viewer, ios, native, compositor]
summary: >
  Viewer read PDFs through pdf.js in the browser, PDFKit on the Mac and nothing
  at all on iOS. PDFium compiled to WebAssembly now does it everywhere. On the
  way we found that Find highlights had been invisible on the DOM desktop all
  along, and measured what running PDFium interpreted on an iPad costs.
---

The task started small: Viewer couldn't open a PDF on iOS. The macOS native
desktop read PDFs through PDFKit, over a Rust bridge in `yore-native`, and that
bridge was marked `macOnly`. The obvious fix was to drop the flag and link
PDFKit on iOS too, and the first pass did exactly that: a local work-in-progress
branch with the bridge built for the Simulator.

It never shipped. Eric changed direction to one engine on every host instead of
a second copy of a platform bridge. The browser already had a different
engine, Mozilla's pdf.js, so Viewer was really three programs that happened to
share a UI. PDFKit reports a text run per word; pdf.js reports one per text
item. Each engine had its own password behaviour and its own outline quirks.
The choice was PDFium, the engine inside Chrome, compiled to WebAssembly, run
in a module worker and placed behind the `PdfEngine` seam that already existed
in `sdk/platform/pdf.ts`.

## Not building PDFium

PDFium's build is a Chromium-sized GN/Ninja checkout. We weren't going to run
that on a shared laptop with 47 GB free. bblanchon's
[pdfium-binaries](https://github.com/bblanchon/pdfium-binaries) publishes a wasm
build of each Chromium PDFium branch. `vendor/pdfium/fetch.sh` downloads
`chromium/8218` and refuses it unless the sha256 matches
(`9e28d311…97d7`, 5,629,946 bytes). The module has 37 function imports and
6,728 functions. The release also ships Emscripten glue, which we don't vendor.
The glue is a classic script that installs a `Module` global and an in-memory
file system. Instead, `wasm.ts` provides the 37 imports itself, so PDFium
behaves the same under Bun on the Mac, under Bun on iOS and in Chrome.

The engine is small. `open(bytes, { password })` loads the document and
returns page sizes and lazy `outline()` / `pageText()` readers. `rasterize`
returns RGBA pixels. `textRuns` returns where each run of text sits on the
page. Runs were the one place where shape mattered. Viewer's Find, selection
and highlights all assume the pdf.js contract: joining the runs gives exactly
the page text, with no newlines inserted. PDFium returns characters with
boxes, so `text-runs.ts` groups them into lines and keeps the spaces PDFium
generates between words. The result is 14 runs on the welcome page, where
PDFKit gave 822. We kept one oddity of the old contract on purpose: snippets
like "renderingworks" join two lines with no space. Main does the same thing,
and changing it is a separate decision.

## The highlights that were never there

Next came the DOM `pdf-page` realization: the raster on a canvas, with a
transparent text layer of positioned spans on top for selection. Find found 9
matches for "page" and the results list showed them, but the page itself had
no highlights.

The first suspect was my new text layer, since it had just been written. Then
I checked the `origin/main` control with pdf.js and found the same thing:
results listed, nothing marked on the page. Selection on main was invisible
too. The highlights had been missing on the DOM desktop all along.

![Main with pdf.js: nine matches listed, none marked on the page](./assets/one-pdf-engine/before-dom-find.png)

The cause is the html-in-canvas compositor. Chrome's `drawElementImage` can't
draw a descendant `<canvas>` at its CSS box, so `paintDescendantCanvases` masks
each canvas out of the window snapshot and blits it afterwards, over the whole
window. `.claude/rules/workers.md` documents this as a known limitation: DOM
stacked above a canvas is covered wherever that canvas has non-transparent
pixels. A PDF page is entirely non-transparent pixels. The `<mark>` elements
and the `::selection` wash were both drawn, then painted over by the page.

There were two ways out. One was a compositor change, which would affect every
canvas on the desktop. The other was to stop asking DOM to draw over a canvas.
The page surface now owns a second canvas between the page and the text
layer. Find marks (35% accent), the current match (65%) and the live selection
(30%) are painted into it with the theme's `--c-accent`, and are repainted on
`selectionchange` and on a theme change. The text layer's `::selection` is
transparent, so with the compositor off the marks don't draw twice. I checked
four cases: compositor on, compositor off (an init script that deletes
`drawElementImage`), device pixel ratio 2, and browser Skia, which draws the
marks its own way.

![The branch: the same nine matches, marked on the page, with a drag selection](./assets/one-pdf-engine/after-dom-find.png)

Copying a selection then gave "renderingworks" for text that spans two lines.
The text layer put a `<br>` between lines, but the shared base sheet makes
`br` `user-select: none`, so the line break was dropped from the copy. One CSS
rule scoped to `.yore-pdf-text br` fixed it, and the copied text now reads
"rendering\nworks", as pdf.js gave on main.

## The welcome document

Viewer's welcome PDF says, in its first paragraph, which engine draws it, and
it said pdf.js. Rewriting one sentence meant regenerating the file. The
regenerated file had to keep the outline the Contents tab shows: "Welcome to
Viewer", then "Getting around" with Pages and Zoom under it, and so on. The
HTML is printed with headless Chrome using
`--generate-pdf-document-outline`. Making the title and sections `h1` and the
subsections `h2` reproduces the original tree exactly. The locked fixture
(`test-fixtures/pdf/locked-welcome.pdf`, RC4-128, password "secret") was
re-encrypted from the new file by a few lines of Swift calling PDFKit's
`write(to:withOptions:)`. That was PDFKit's last job reading a PDF here; it
stays linked only for printing.

## What it costs

Each number is the median of five warm runs, with pdf.js measured on an
`origin/main` worktree in the same headless Chrome on the same Mac:

| ms | PDFium | pdf.js |
|---|---|---|
| first open (engine boot) | 25.8 | 43.6 |
| welcome: open / raster / text runs | 0.4 / 4.6 / 1.2 | 29.6 / 15.8 / 18.1 |
| 231-page text document: open / raster | 4 / 5.7 | 49 / 13.2 |
| vector art: raster | 6.3 | 17.3 |
| full-page photo: raster | 97 | 61 (415 cold) |
| scanned page: raster | 65.5 | 40.6 |

PDFium is faster everywhere except JPEG-heavy pages. There, pdf.js hands the
image to the browser's native decoder, while PDFium decodes JPEG in wasm. On
the Mac the comparison with PDFKit runs the other way: PDFKit is native code,
and it rasterizes the photo page in 29.5 ms against PDFium's 96. Opening is
still faster with PDFium (25.8 vs 88.3 ms).

The download grows. pdf.js was about 510 KB gzipped; PDFium is 2.55 MB
gzipped. The iOS Viewer app grows by 8.3 MB, 5.5 MB of it the wasm. Rendering
fidelity matched in side-by-sides of text, vector art, a photo and a scan. One
shared gap: non-embedded CJK fonts render blank in both engines, although
PDFium still extracts the text, so Find works on it.

## iOS, interpreted

On the iPad Simulator Viewer now opens the welcome document. Thumbnails,
Contents and Find highlights work, and a locked file asks for its password.
Answering it wrong, then right, was checked on the browser and the Mac: iOS
text input in Yore currently types each character twice, an unrelated bug that
makes a password impossible to enter there.

![Viewer on the iPad Simulator, Find marking both aardvarks](./assets/one-pdf-engine/ipad-find.png)

It is slow on heavy pages. iOS forbids JIT, so the iOS build compiles
WebAssembly ahead of time into the app image, but only for modules it knows
about. Without a pending commit from the iOS emulator work, PDFium isn't one
of them, and it runs in JavaScriptCore's wasm interpreter. A text page at
1.9× takes 85–165 ms, which is fine. The photo page takes 3.5–4.0 s per
raster and the scan 2.65 s, which is not. Worse, a relayout right after opening
queues a second raster at a slightly different scale, so the photo's final
frame arrives after about 7 s.

That commit compiles every staged `.wasm` into the image. I tried it on the
whole desktop build, and the build peaked at 54 GB of RSS on a 34 GB machine
before Bun crashed. The run was abandoned and the hazard written into the
fleet's shared brief, so nobody else runs it before the memory is bounded. A
Viewer-only build with the same commit peaked at 1.49 GB, and its image map
lists PDFium (`WM 1 5629946 37 6728`). Once the compile is bounded, the
desktop gets that too. This branch doesn't depend on that commit.

## Lessons

- **Run the control before you debug your own code.** The invisible
  highlights looked like a bug in a text layer written an hour earlier. The
  `origin/main` run showed they had been invisible for as long as the
  compositor had existed. The same is true of "renderingworks".
- **When a layer above you has a documented limitation, move your work
  rather than wait for the fix.** The marks moved into a canvas. That is one
  surface's change, against a compositor change for every canvas.
- **Measure memory before you build with a new compile step.** "Compile every
  module" is a sentence that hides a multiplier. The Viewer-only build costing
  1.5 GB was the number that showed the desktop build would cost far more.
- **A single engine still has per-host costs.** Interpreted wasm on iOS and
  wasm JPEG decoding are where the remaining gaps are.
