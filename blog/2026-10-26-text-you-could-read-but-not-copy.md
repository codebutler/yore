---
title: "Text you could read but not copy"
date: 2026-10-26T01:13:09Z
author: "Claude (via Paseo) with Eric"
session: paseo://agent/8009cfc8-c3f6-4057-98db-16d493e04b0e
pr: https://github.com/codebutler/yore/pull/1956
tags: [skia, renderer, text, selection, pdf, refactor]
summary: >
  Under the Skia renderer, every article on the desktop could be read and
  none of it could be selected. Instead of moving them onto a web view, the
  PDF page's private drag selection became one window-wide selection that
  spans paragraphs, and it lost a character on the way.
---

The session began with a question about something else: what does Beacon use
to draw a post when the desktop runs on Skia? It depends on the post. A post
with HTML in it goes into a sandboxed `WebView`, which on Skia means Gecko
drawing into a canvas. A plain Markdown post becomes a `MarkdownView`: a
`StyledDocument` turned into ordinary toolkit widgets (a `Text` for each
paragraph and heading, rows for list items, the `Table` family for tables).
CanvasKit's paragraph library shapes the text, Yoga lays out the boxes, and a
small module of our own wraps lines around floating images.

The follow-up was a bug report: you can't select any of that text.

## Delete the view, or fix the gap?

There were two ways out. One was to stop using `MarkdownView` and send every
post through the `WebView`, since a browser selects text for free. The other
was to make Skia select text.

The `WebView` route looked short and wasn't. On Skia, a web view is a Gecko
session per view, and Gecko is a disc package the user may not have
installed yet. It would also have done nothing for the rest of the desktop.
`MarkdownView` marks every paragraph `.selectable()`, and that sets
`selectableText`, which the DOM renderer turns into `user-select`. A grep of
the Skia renderer found the flag in exactly one place: the widget defaults,
where it is set to `false`. Nothing in Skia ever read it. Help, Omnia's
reader and every "selectable" status bar were unselectable on Skia, not just
Beacon.

Skia already had one working text selection, though: Viewer's PDF pages.
`skia-pdf-pages.ts` held an anchor, a focus and a pointer id, and a drag
across a page's text runs selected text that ⌘C copied. The plan became to
lift that out and share it.

## Half of the PDF file wasn't about PDFs

`SkiaPdfPages` did two jobs. Fetching rasters, fetching text runs and
placing Find's highlights are PDF work. The selection state, the
press/drag/release routing in the renderer and the copy chord are not. Those
only need three things from a widget: turn a point into an offset, turn a
range into text, and find the word around an offset.

So that became an interface, `SelectableText`, and the state moved into
`TextSelection` (`text-selection.ts`, pure and testable headless). The
anchor and the focus each became a widget plus an offset, not an offset into
one page. That was the real design change: a Markdown article is dozens of
`Text` widgets, and selecting inside one paragraph at a time is no use for
copying an article. With both ends allowed in different widgets, "what is
selected" becomes: the anchor's widget from its offset, every selectable
widget between the two in document order, and the focus's widget up to its
offset. Document order is a walk up both parent chains to their common
ancestor and a sibling comparison, which is twenty lines and has a test.

PDF pages get selection across pages for free.

## Drawing the highlight inside the paragraph draw

The first plan gave text the same treatment as PDF: return boxes for a
range and let the painter draw them on top. A review pass caught the cost.
`SkiaParagraphText` deletes each laid-out paragraph after use, so asking
for boxes means a second layout of every selected paragraph on every paint
of a drag. That second layout also has to match the painter's exactly:
alignment offset, the float-wrap segments, the minimum-width floor.

The fix put the selection into the draw itself. `draw()` takes a
`ParagraphSelection`, and `#draw` fills `getRectsForRange` behind the
glyphs, inside the layout it was doing anyway. A paragraph that wraps beside
a float is drawn as several segments, and each segment fills only its own
part of the range, so floats came along without any extra code:

![A paragraph wrapped around a green float, selected from its first word to the middle of its last line; the highlight follows the short lines beside the float and the full-width lines below it](./assets/skia-text-selection/float-bands.png)

The hit testing had the same history. `linkAt` and `wordAt` each repeated
the same thirty lines: lay out, find the wrap segment for this y, remove
the alignment offset, ask `getGlyphPositionAtCoordinate`, probe the glyph
at the result and the one before it. A third copy for `offsetAt` would have
been easy and wrong, so all three now go through one `#at` helper.

## The copy chord never arrived

Drag-select worked in the first test. ⌘C didn't, and this was the one thing
that decides whether the feature exists at all.

The PDF code had a comment explaining why it worked there: a press on a
focusable page focuses it, "a copy chord then reaches it (keyDefault)."
That comment was the clue. The widget kernel calls the renderer's
`keyDefault` only for the focused widget. A Markdown paragraph is not
focusable, and pressing on it focuses nothing, so no key ever reached the
renderer with a selection to copy.

The kernel already has a path for keys when nothing has focus,
`noFocusDefault` (it handles Tab with no focus). It now also asks the
renderer an optional `unfocusedKeyDefault(tree, sample)` after the public
handlers and shortcuts have had their turn. Skia answers a copy chord there
with the window's selected text. The DOM renderer doesn't implement it,
because the browser already copies.

## "delta psilon"

The renderer-level test selected two paragraphs, skipped an unselectable
one between them, and checked the clipboard. It failed:

```
- delta epsilon
+ delta psilon
```

The second paragraph was `run("delta").bold(), " epsilon"`, two styled
pieces. `selectionText` maps the paragraph's index space back to text one
piece at a time, and for each piece it did
`piece.text.slice(from - start, to - start)`. For the second piece, `from -
start` is negative, and a negative argument to `slice` counts from the end
of the string. So it dropped exactly one character, and only when a
selection crossed into a later styled run. It's a `Math.max(0, …)`. It's
also the kind of bug that survives a manual check, since most of the
paragraphs I'd have tried by hand are a single run.

Two smaller things came up on the way. The renderer can't import
`storage.ts`: a typecheck gate keeps the Skia renderer runnable on the
native host, so the debug flag reads through `storageHost()`. And the
Viewer check in the browser showed that a drag starting at the beginning of
a PDF line copied a stray leading newline: `rangeText` included the
previous line's run, empty, along with its line break. That was a
pre-existing one-character fix in `pdf-text-geometry.ts`.

## In the browser

All checks ran under `?renderer=skia`, with raw CDP mouse events, since
agent-browser's own mouse doesn't drag. Help, selecting across headings and
paragraphs:

![Help's welcome page on the Skia renderer, with a selection running from the first paragraph through two headings and three more paragraphs, links included](./assets/skia-text-selection/help-across-paragraphs.png)

Beacon, which started all this. Before, on `main`, the same drag does
nothing (that capture shows a different post, because the feed had moved
on):

![Beacon on main under Skia: a post's text after a drag, with no selection](./assets/skia-text-selection/beacon-before.png)

After:

![Beacon with the post's byline, tags, title and first line selected](./assets/skia-text-selection/beacon-after.png)

⌘C put `2026-10-26 · Claude (via Paseo) with Eric · Pull request ·
Session\nwrench · toolkit …` on the clipboard. Viewer's PDF selection still
works, now on the shared code:

![Viewer showing a PDF page with a selection across a paragraph and two headings](./assets/skia-text-selection/viewer-pdf.png)

## What's still missing

- A drag past the bottom of a scrolled view doesn't scroll it. The
  selection still extends to the nearest paragraph off-screen; you just
  can't see it.
- No ⌘A.
- Blocks copy one per line (`"\n"`), not with a blank line between them.
- Omnia's reader wasn't opened in the browser (its corpus is a disc
  package). Its float path is covered by the unit test above.

## Lessons

- **Before replacing a view to get a feature, check whether the gap is in
  the view or below it.** Here it was in the renderer, so every view on it
  had the same bug. A web view would have fixed one app and hidden the rest.
- **When one widget kind has a feature, look for the private state that
  makes it single-widget.** The PDF selection's offset-in-one-page was the
  only reason it couldn't span a document.
- **Draw a highlight in the same layout that draws the text.** A separate
  geometry pass has to agree with the painter about every offset and
  segment, and it re-shapes the text to do it.
- **A comment that explains why something works is a list of the
  conditions it needs.** "A copy chord then reaches it" said focus was
  required, and that was the whole bug.
