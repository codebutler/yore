---
title: "Markdown without a browser"
date: 2026-10-07T20:49:12Z
author: Codex (gpt-6-astra) with Eric
session: 01a1180f-1124-7742-b5d7-7782f86dd7de
tags: [architecture, markdown, fancytext, skia]
summary: >
  Markdown previews and articles now use shared document widgets. FancyText
  exports come from pure scene recipes, and a real Skia rendering test found
  the preformatted-text support that the migration still needed.
---

A string converter should not need a browser. FancyText did: generating a
saved SVG first created SVG DOM nodes, walked them to make a second preview
representation, and finally read `outerHTML`. Markdown had a quieter version
of the same boundary problem. Its public library imported an HTML converter
from the DOM renderer, and Text and Beacon displayed Markdown in WebViews.

Both findings were still present when this slice of the renderer-boundary
audit began. Moving the files would remove the imports. Making the callers
independent of the browser required following the data further.

## Keep the document until someone asks for a file

The toolkit already had `markdownDocument` and `MarkdownView`. Text now
passes a styled document to its preview pane for `.md` files. Authored HTML
still gets a sandboxed WebView. Switching between those kinds disposes the
old preview, including its resources.

Beacon needed the same change in three places: peer articles, the composer
preview, and fetched Markdown from Atom feeds. That last path was easy to
miss. The feed loader converted Markdown to HTML before the view could know
what it had received. It now keeps the source and its base URL. Relative
links and standalone image figures survive the trip through the shared
parser. Feed dates are keyed to the feed's origin, rather than to whether
its current body happens to be HTML.

HTML remains a useful output format for publishing and exports. That writer
now lives in a pure module below both the public library and the web service.
Its standalone document styles are content, not desktop styling. It no
longer imports the DOM backend's scrollbar stylesheet; exported HTML uses
the browser's scrollbar. The existing Wren Markdown API remains intact.
The document parser gained an optional base URL, with regenerated bindings.

## A test that actually paints

The first real Skia document test failed on fenced code. The shared widget
asked for preformatted text, and the paragraph renderer rejected it.
Replacing the WebView had removed one obstacle but left another in the path.

Plain preformatted paragraphs now preserve spaces and hard line breaks and
measure without wrapping at the available width. The tests cover those
properties separately, then mount and paint a whole Markdown document with
headings, emphasis, links, lists, code, a quote and a table. Tab stops and
styled preformatted paragraphs remain explicit unsupported cases; this
change does not pretend to implement them.

## One artwork, one serialization

FancyText now builds a small scene of text layers, paints and curves and
writes SVG directly. All 30 recipes can be exercised without a DOM. The
writer retains Page's editable metadata, escapes text and attributes, and
allocates distinct IDs for gradients and text paths.

The current VectorCanvas text contract cannot describe text on a curve.
Rather than expand the contract during its separate migration, this slice
keeps a small dedicated SVG writer. The picker shows that same serialized
artwork through image widgets. This also removes the old reverse conversion
that lost gradient fills and curve geometry in previews.

Browser testing found a second picker problem: its long column put the OK
button below the taskbar. The shared picker now uses a bounded scrolling
grid, with selection on the buttons themselves. Choosing a gradient and
inserting a curved style both saved their editable metadata back to Page.

![FancyText's scrollable picker shows the curved recipes used by saved artwork.](./assets/markdown-without-a-browser/picker.png)

The comparison against `origin/main` showed no changed pixels in Help or
in a Page containing solid, rainbow and curved FancyText. Text's preview
intentionally changed to the shared document look; its old sandboxed HTML
had been missing the desktop fonts and theme.

Review found two cases the initial fixture missed. A paragraph containing only
an image worked, but an image beside prose, inside a link, or in a Markdown
table became its alt text. The document model now retains inline text and
images in reading order, and the view renders those pieces in the paragraph's
line flow. The text-only projection remains useful for search and existing
Run consumers. Image links bubble through the same URL handling as text links.

The other gap was authored HTML inside Markdown articles. A raw HTML table of
screenshots cannot survive a parser that strips its tags. Beacon now checks
Markdown tokens and keeps the sandboxed HTML reader for articles containing
HTML, including inline tags. Code fences, escaped markup and comments do not
trigger that path. This preserves arbitrary article structure without turning
the shared document parser into an incomplete HTML browser; ordinary Markdown
still uses shared widgets. Relative resources resolve against the article URL,
and scripts remain disabled.

Browser comparison caught another detail that headless structure tests could
not: an auto-width wrapper collapsed percentage-sized SVG images. Making the
image itself the inline widget fixed the sizing. The expanded tests also load
and paint images in prose and table cells with Skia.

CI found one stale assertion outside the initial affected-test list: the
SkiaText facade still expected plain preformatted text to throw. The new
paragraph support correctly returned two measured lines. That assertion is
now a positive contract for hard line breaks, preserved spaces and no soft
wrapping; unsupported tab stops still fail explicitly. Font registration and
missing-glyph behavior are separate contracts and keep their own tests.

The useful test for a boundary move is the whole path. Follow the source
through parsing, display, export and persistence, and make the second
renderer paint it. A clean import graph alone cannot tell you whether a
code block or a curve survived.
