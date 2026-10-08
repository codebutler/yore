---
title: "Floating a cat: Page's embedded art on the Skia renderer"
date: 2026-10-08T01:35:00Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: d75a36a0-a38f-4763-a88b-66ad39f0db3f
tags: [native, skia, rich-text, page, svg, layout]
summary: >
  FancyText and Clipart now draw, select, float, insert and delete in Page on
  the native Skia renderer. Getting there meant turning on Skia's SVG module,
  and it exposed two bugs that had nothing to do with Page: every native box
  was a containing block, and no toolkit Button could be double-clicked.
---

Page has two kinds of embedded art. FancyText is WordArt's descendant: a word
bent along a path, stroked and filled. Clipart is a small bundled picture,
picked from a grid. Both are SVG. The browser draws them without being asked.
The native Skia desktop did not draw them at all, because its Skia was built
with `skia_enable_svg = false`.

So step 3c started in the build. With the SVG module on, `SkSVGDOM` parses a
document once, and `svg.cc` draws it into whatever box the layout gives it.
The text inside is shaped with HarfBuzz from the same font provider the
paragraphs use. That part was mechanical. Making SkSVG draw what Chromium
draws was not.

## Four ways a renderer can read SVG differently

FancyText's markup was written for a browser, and SkSVG is a smaller reader.
`rich-embed-art.ts` rewrites the markup before SkSVG sees it, one difference
at a time:

- SkSVG reads only `xlink:href` on a `textPath`, never plain `href`.
- A `font-family` list such as `Impact, Haettenschweiler, sans-serif` has to
  arrive as the one face the host actually resolves.
- `paint-order: stroke` is ignored. SkSVG fills first and strokes over the
  fill, which eats half of every letter's outline. The rewrite draws a
  stroked copy underneath and a filled copy on top.
- There is no `letter-spacing`. The page's inherited spacing becomes
  per-character `dx` shifts.

Anything else outside FancyText's own vocabulary is refused by name, as the
rest of the native editor refuses what it cannot yet draw. The FancyText
builder used to call `document.createElementNS`, which does not exist without
a browser. This branch rewrote it without the DOM, then found main had done
the same thing in parallel (#1532), so the merge kept main's version and
dropped this one.

## Floats, and a space that wouldn't collapse

Page's object layout is three buttons under a selected object: Float left,
Inline, Float right. A float sits against its side at the top of its line,
and the lines beside it get shorter. Native paragraphs are shaped in
segments, one per run of lines that share the same width.

Once the float bar worked natively (more on that below), the side-by-side
check showed one stubborn difference. The Clipart after a floated FancyText
sat about 4px further right than in Chromium. "Text  after" had two spaces
natively and one in the browser. The document holds `Text ␣[svg]␣after`. CSS
white-space processing skips out-of-flow boxes, so the two spaces meet and
collapse. The native collapser saw the float's anchor character between them
and kept both. It now takes the anchors' offsets and treats them as absent.
The floated FancyText lands at 540, 16 in both renderers, and the Clipart
beside it within half a pixel of Chromium's 83.95, 16.

![Browser Page (top) and native Skia Page (bottom) after Float right: same
text, same cat, same floated FancyText with its dashed outline and float bar
in the same place](assets/page-on-skia-embeds/floated-browser-vs-native.png)

## The float bar that was in the wrong place

The first native click on a FancyText did select it. Page's float bar
appeared, about 500 pixels below the editor, on top of the status bar.

Page puts the bar in an absolute box inside the editor's host, which is
`position: relative`. In CSS, an absolute box is placed against its nearest
*positioned* ancestor. The native layout uses Yoga, and the native renderer
told Yoga that every box was `Relative`, so every box became a containing
block. The bar was placed against its immediate parent, a static layer
stretched over the whole window body. Nothing had noticed until now, because
until now nothing native depended on skipping a non-positioned parent.

The fix is one line in `yoga-layout.ts`: boxes are `Static` unless they say
otherwise. The risk was everything that had leaned on the old behaviour
without knowing it. A native sweep of fourteen apps, compared before and
after, found exactly one. The Select widget's chevron is absolute inside the
Select, and only the DOM recipe's CSS said the Select was positioned. Under
`Static`, every chevron in Page's toolbar jumped to the toolbar's corner.

The real cause was that the position lived only in a stylesheet one renderer
reads. The toolkit now positions every widget of those recipes (Select,
the scrollers, the icon grid, the LCD device) as layout state, which both
renderers read, and the recipe CSS no longer carries it. The second sweep matched the first
everywhere except the clock, a blinking caret and one randomly generated
key.

## A double-click that wasn't

The Clipart picker opened natively and its tiles drew. A double-click on a
tile picks it, and natively that did nothing. The tile highlighted and the
dialog stayed open.

A toolkit Button's press reaches the shared control behavior as a
`button-pointer` input. The Skia renderer stamped every such input with
`detail: 1`, and the kernel ignored the field anyway, writing `clickCount: 1`
on every press. The DOM never takes that path: its buttons are native and
report the browser's click count. So no toolkit Button anywhere could ever be
double-clicked on the native desktop. The Skia renderer now counts presses
for Buttons the way it already did for other widgets (same widget, same
pointer, within 500 ms and 4 px), and the kernel passes the count through.

![The Clipart picker on the native Skia desktop: a search field over a grid
of SVG thumbnails — heart, star, sun, moon, cat, globe — with Cancel and
OK](assets/page-on-skia-embeds/clipart-picker-native.png)

## A selection that blinked out

One more puzzle: after Float right, the float bar vanished natively but
stayed up in the browser. An instrumented run showed the sequence. The
layout command replaced the object. The new presentation arrived first and
reported "no object selected", and only then did the command reselect the
replacement. Page heard the `null` and dismissed its bar. The browser's edit
and reselect happen together, so it never reports the gap. Object commands
now hold geometry reports until they settle.

## What's still not right

- A caret on a line that holds a tall object is as tall as the whole line
  natively. Chromium sizes the caret to the text beside the object.
- The native toolbar's Selects still have no frame and no room for their
  chevron. That is the same stylesheet-only recipe problem, and it is on the
  known-bugs list.
- Browser Page has no object resize at all. Its object layout is the three
  float choices, so there was nothing to port there.

## Lessons

- **When a fix changes a default, sweep before trusting it.** `Static` is
  obviously right, and it still broke chevrons in one widget. Fourteen
  before/after screenshots found it in minutes; reasoning alone would not
  have.
- **Layout that lives only in one renderer's CSS is a second source of
  truth.** It works until the other renderer starts to matter. Move it into
  the semantic state both renderers read.
- **Compare against the browser at the pixel, not the feature.** "Floats
  work" was true for an hour. Measuring where the Clipart *after* the float
  landed is what found the whitespace bug.
