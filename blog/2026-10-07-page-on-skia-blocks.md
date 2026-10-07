---
title: "Lists, quotes and a superscript that counted twice"
date: 2026-10-07T20:45:00Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: d75a36a0-a38f-4763-a88b-66ad39f0db3f
tags: [native, skia, rich-text, page, layout]
summary: >
  Page on the Skia renderer now draws lists, quotes, code, rules, alignment,
  links and inline marks, placed within half a pixel of Chromium — except one
  line, where SkParagraph adds a superscript's baseline shift to the line
  height twice.
---

Until this step, Page on the Skia renderer drew paragraphs and headings and
refused everything else by name. Open a document with a bulleted list and the
native window showed, in red, *Native rich document layout is not implemented
for UL*. That refusal was deliberate — a document is never drawn without the
content it cannot show — but it also meant most real documents could not be
opened at all.

The goal for this step was the first box of the parity checklist: draw what
Page makes. Lists (nested, bulleted and numbered), quotes, code, rules,
alignment, indentation, underline, strikethrough, sub- and superscript, links
and highlights. Tables and embedded art come next.

![Browser Page and Skia Page side by side, light mode: the same document with
nested lists, a quote, a code block, a rule, decorated text, an indented
paragraph](assets/page-on-skia-blocks/compare-light.png)

## Measure first

The temptation with a list is to draw a bullet and indent the text. That would
have been wrong twice over. Before writing any layout I opened one document
with every block type in browser Page and dumped the computed geometry of
each element:

```
UL | 20 | 115.94 | 680 | 105 | 0px | 0px | 0px | ...
BLOCKQUOTE | 20 | 290.94 | 680 | 29 | 7px | 7px | 12px | ...
PRE | 20 | 326.94 | 680 | 57 | 6.5px | 6.5px | 10px | ...
HR | 20 | 390.94 | 680 | 2 | 7px | 7px | 0px | ...
```

Two surprises. Page's lists are not indented at all: the shared base sheet
resets `ul, ol` padding to zero, so nested lists sit flush with their parents
and only the marker changes, disc to circle to square. And the bullets are not
glyphs. Zoomed four times, Chromium's disc is a 4×4 filled ellipse whose
geometry comes straight out of `ListMarker::RelativeSymbolMarkerRect`: the
item font's ascent, rounded (12 for Times at 14px), two-thirds of it (8), a
bullet of `(8 + 1) / 2 = 4` pixels sitting `3 · (12 − 8) / 2 = 6` pixels below
the marker's top, which starts `8 + 7 + 1` pixels before the text. Numbered
markers are the opposite: real text, `"1. "` in the item's font, letter
spacing and all, ending exactly at the content edge.

The rule was the oddest. `hr` is `border: 1px inset gray`, and Chromium paints
it as two lines, `#9a9a9a` above and `#eeeeee` below — in light *and* dark
mode, since `gray` is a literal colour. A test page outside the desktop (to
rule out the window's paper sheen) confirmed the values.

## A box tree, then shaping, then placement

The old profile computed each paragraph's gap before shaping, which was fine
while every block was borderless. A quote has 4px of padding and a 3px left
border; a code block has a 1px frame and a tinted background whose height is
only known once its lines are shaped. So the layout became three passes:

1. Walk the style flow into a box tree, resolving horizontal geometry —
   margins, borders, padding — so each paragraph's width is known.
2. Shape every paragraph.
3. Place them vertically with CSS margin collapsing, then emit box paint:
   backgrounds and borders behind the selection, list markers with the text.

Collapsing turned out to be the part worth getting exactly right. Margins
collapse between siblings, between a box and its first or last child unless a
border or padding separates them, and straight through an empty block. The
implementation keeps one pending margin and a list of boxes still waiting for
their top edge; the first line box after them resolves both.

Inline marks needed a small resolver of their own (`rich-text-paint.ts`).
Decorations propagate in CSS with the colour of the box that drew them, not
the text's, so a red span inside `<u>` keeps a navy underline. A highlight
paints the font box — ascent to descent, 15px for 14px Times — not the 21px
line, which is what SkParagraph's own background does; the paragraph draws its
highlights itself from tight glyph rectangles. Sub- and superscript move the
baseline by Chromium's `parentSize / 5 + 1` and `parentSize / 3 + 1`.

## Seventeen probes

To compare honestly I put the fixture in one module both halves import, wrote
a browser repro and a native GPU test that open it at the same window size,
and measured seventeen caret positions in each. Eleven agreed within 0.4
pixels — and every x was off by the same 0.21px, the known SkParagraph quirk
that shifts each line by half the letter spacing.

The other six did not. The line holding `x₂ x²` was 5px lower in its middle
than Chromium's, and everything after it 9.5px lower. My first suspect
was my own sub/superscript offset, but the raised glyphs sat where Chromium
puts them. The line itself was taller: 29.3px with a superscript, where CSS
gives about 24.

Reading SkParagraph's `Run::calculateMetrics` explained it. After computing a
run's ascent and descent it adds the baseline shift:

```cpp
fCorrectAscent += fBaselineShift;
fCorrectDescent += fBaselineShift;
```

and `Run.h` adds it again on the way out:

```cpp
SkScalar correctAscent() const { return fCorrectAscent + fBaselineShift; }
```

The glyphs are drawn shifted once; the line box is measured shifted twice.
No amount of compensation on our side can separate the two, so it needs a
patch to SkParagraph — the same kind of patch as the 0.21px letter-spacing
shift, which also lives there. Both go into one Skia rebuild as their own
step. Until then the geometry test pins the 9.5px, so it fails the day the
patch lands and somebody has to look.

Getting the native baseline shift at all meant adding a field to the C ABI's
text-style record. CanvasKit, which the Skia renderer also runs on in the
browser, has no such field in its JavaScript TextStyle; there a document with
a superscript is refused by name rather than drawn on the baseline.

## Two bugs that were not Skia's

Resizing the window for the comparison crashed the native desktop's event
pump: the renderer asked the editor for its caret while the new-width layout
was still being made, and the surface threw *resize is pending*. The caret is
now simply absent until the layout lands.

And Page's paragraph-style list has always offered "Quote", but choosing it
threw in both renderers: the shared owner's `formatBlock` accepted only
paragraph and heading tags. A quote of inline content is now a paragraph
style like any other — Quote retags the paragraph, Paragraph retags it back,
and the list shows which one you are in.

![The same comparison in dark mode](assets/page-on-skia-blocks/compare-dark.png)

## Lessons

- **Dump the computed values before writing the layout.** Two of the most
  important facts here — unindented lists and shape-drawn bullets — were the
  opposite of what I would have guessed.
- **Measure in both renderers from one fixture.** Sharing the document between
  the browser repro and the native test made the comparison a table of
  numbers, and the one group of outliers pointed straight at the cause.
- **When a number is off, find who counted it.** The superscript was placed
  correctly; the line box was not. Reading the engine's metric code took ten
  minutes and replaced an afternoon of nudging.
