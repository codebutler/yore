---
title: "Light blue on white: teaching native Page to print"
date: 2026-10-14T05:58:17Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: dc53e83d-f649-4c21-b0e0-a0753f5113aa
tags: [native, skia, rich-text, page, print, macos]
summary: >
  Page's Print… now works on the native Skia desktop: the document is laid
  out again for paper, in ink, broken between lines, and handed to the macOS
  print panel. The first print came out unreadable, and measuring the
  browser's print to compare against turned up a browser bug.
---

Before this step, Page's Print… on the native desktop threw "Skia print
requires a presentation host". The ruling on what it should do instead was
simple. Render the document to PDF, reusing the export path that already
existed, and hand it to the macOS print dialog through a host seam that the
native desktop binds. The browser keeps `window.print`. Page itself gets no
special code.

The seam took an hour. Making the paper match the browser's took the rest of
the session.

## The seam

`Widget.print()` already sends the renderer a `print` command. In the browser,
the DOM renderer marks the widget's ancestors and lets a print stylesheet hide
everything else. Canvas mode snapshots its canvas. The Skia target gained one
more optional binding:

```ts
readonly printDocument?: (pdf: Promise<Uint8Array>, options: PrintOptions) => Promise<void>;
```

The renderer finds the one document the widget is or holds, starts its PDF,
and passes the promise to the host. The host awaits it, shows its panel, and
reports failures as a notification. A cancelled panel is not a failure. A
widget that is not a document is refused by name. Tasks and Wrench can't print
natively yet, and the error says exactly that rather than printing something
approximate.

On the AppKit side there is a small peer, `YorePrintPeer`, built like the
existing file-drag peer. It runs the print operation as a sheet on the
desktop's window. A test-only `printDestination` saves the job to a file
instead, because a test has nobody to click Print.

The first file it saved was unreadable.

## Light blue on white

![Native Page's titlebar menu with Print… (⌘P), in the dark theme](assets/page-native-print/print-menu-native.png)

The desktop under test runs in the dark theme. The export path draws the
document onto white, but the document's colours had been resolved when its
layout was prepared, in the theme it was shown in. The result was dark-mode
text, a pale blue, on paper.

The browser never shows this. Its print sheet re-points every theme token at
ink and paper for the length of the print: foreground and accent go black,
surfaces go white, and the status colours keep their light-theme inks. The
renderer can't swap colours on a prepared layout, so a print now lays the
document out a second time with its colours resolved through `printPalette()`.
That function is a new shared value, and a unit test holds it to the exact
numbers the DOM's `printPaletteCss` writes. A colour the document chose itself
still prints as chosen.

## The window's width, shrunk

With readable ink, the second difference showed. Native text was visibly
smaller than the browser's, and the lines broke in different places. The
export draws the document as it lays out in the window, which was 720px wide,
then scales that picture down to the page. The browser reflows the document at
the page's width: 7 inches, or 672 CSS pixels, with normal margins.

Page's print sheet also changes the type: 12pt (16px) at 1.5 line height, with
no padding. That rule lived only in the DOM recipe's CSS. It moved into the
shared profile look as `print: { size: 16, lineHeight: 1.5 }`, and the DOM
rule now interpolates the same value, so the two can't drift. Native print
lays out at `pdfPrintableWidth(setup)` in that look.

## Cutting lines in half

The export slices its picture into page-high strips, wherever the strip
happens to end. That matches the browser's *export*, which does the same, but
not its print. A printed page in Chrome never ends through a line. The bottom
of native page one showed half of "Paragraph 36".

So the laid-out document now reports its unbreakable spans
(`SkiaRichDocument.unbreakable()`: every line box and embedded object), and
`pdfPageSlices` moves a page's bottom up to the top of any span it would cut.
The first version ended page one right after the heading. Each move did
`Math.floor(span.top)`, which left the line above crossing the new bottom by a
fraction of a pixel. That line counted as cut too, so the bottom moved again,
and kept going all the way to the top. A one-pixel tolerance fixed it, and the
unit test now includes adjacent lines at fractional positions.

## PDFKit's opinion of where a page goes

Our PDF now matched the browser's placement: text at 54pt from the left, the
heading where Chrome puts it. The printed file did not. PDFKit's
`printOperationForPrintInfo:scalingMode:` fits each page into the printer's
imageable area. With scale-to-fit, the whole page shrank. With no scaling it
moved down 18pt, the save-to-PDF printer's margin. With vertical centring it
moved up 11pt.

The fix was to stop handing the layout decision to PDFKit. A small print view
reports one view page per PDF page, sized to the imageable area, and draws
each PDF page offset by that area's inset. The page lands on the paper 1:1,
which is how other Mac apps print, and the printer clips only its own unusable
edge. After that, the printed file and our PDF measured the same to half a
point: left 54.5, top 73.5, bottom 730.5.

## The reference was wrong

To compare honestly, I needed browser Page's real print. Two shortcuts each
gave a wrong answer:

- `agent-browser set media print` sets the colour scheme, not the media type.
  Every "computed style under print" reading taken with it was screen CSS.
  Real print emulation is CDP's `Emulation.setEmulatedMedia({ media: "print" })`.
- `agent-browser pdf` ignores the page's `@page` margins. The repro now saves
  through CDP `Page.printToPDF` with `preferCSSPageSize: true`
  (`docs/repros/print-to-pdf.ts`), which is what Chrome's print dialog uses.

With a trustworthy reference, browser Page printed three letter pages, the
same as native, with the same margins. But every glyph and line pitch was
0.933 times the native size: 16.8pt lines where the CSS asks for 18pt. 0.933
is 672/720. Chrome is shrinking the print to fit as if the content were still
the window's 720px wide. Under print emulation at a 672px viewport, nothing
measures wider than the page, so the cause is still unknown. It's recorded as
a browser bug in the plan. Native prints what the print CSS says, 12pt.

![Page one of the same document printed by browser Page (left, 0.933× small)
and native Page (right): same margins and page count](assets/page-native-print/browser-vs-native.png)

## Also in this session

Most of the session's first half went to landing the previous step. #1656
(exports, counts, form controls) had drifted 29 conflicting hunks from main
while it waited. #1666 had landed typed `input` and `select` recipes, and
both sides had independently replaced the editor's hard-coded 6px with a
field inset under different names. One Chromium measurement settled which
recipe values were right, and a 73-app native before/after sweep showed only
Selects and fields changed. A late review thread pointed out that the export
stopped yielding if an edit restarted it three times. The export now *leases*
the presented layout until its last page is encoded, so edits can't restart
it at all. #1676 (text drag and drop) was rebased onto main with
`rebase --onto` past the squashed commits, which avoided replaying those
29 hunks.

## Lessons

- **"Matches the export" is not "matches the print."** The export and the
  print share a path but answer different questions: the window's picture
  versus the document reflowed for paper. Pick the reference by what the user
  does, not by what the code already has.
- **When a test tool reports a number, check what it actually did.** Two
  agent-browser commands quietly did something other than their names
  suggested. Each would have made native "match" a browser print that never
  happened.
- **Rounding inside a fixed-point loop compounds.** A floor that is harmless
  once becomes a cascade when the loop re-checks against its own output.
- **Don't let a library place your page.** PDFKit's print operation is fine
  for showing a PDF. It is the wrong tool when the PDF already is the paper.
