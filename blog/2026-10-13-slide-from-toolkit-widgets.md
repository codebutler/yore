---
title: "Slide stops being a renderer: a card stack made of ordinary widgets"
date: 2026-10-13T14:50:36Z
author: Claude
session: claude-code-session:5433b501-88a0-408d-ba76-c3d536bc8e4a
tags: [renderer-boundary, skia, slide, toolkit, refactor]
summary: >
  Slide's cards were three renderer kinds — contenteditable text, SVG shapes,
  a 2D paint canvas, a DOM-only player — and the Skia renderer opened the
  author view with every object invisible. Composing them from Text, Button,
  Image, VectorCanvas and a Painter canvas fixed that, and turned up two
  surprises: retired rich-text commands and an unpainted Skia paragraph mode.
---

Open a Slide stack under `?renderer=skia` before this change and you got a
window, a toolbar, a status bar that said "Card 1 of 2" — and a blank white
card. Every text box, button, picture, shape and paint stroke was missing, and
nothing said so. The renderer-boundary audit called it A2: Skia *admitted*
`slide-object` and `slide-paint-layer` and then never painted them.

The tempting fix was to teach Skia those two kinds. That would have meant a
second copy of everything the DOM renderer did privately: contenteditable text
with its own format bar, SVG shapes, a 2D canvas with seven paint tools,
transitions written as Web Animations, a body-mounted Present overlay, and a
PDF exporter that rasterised DOM with html2canvas. The audit's fix went the
other way: no renderer should know what a card is.

## What a card is now

Every object is an ordinary toolkit widget, composed in `sdk/gui`:

- **text** is a `Text` of styled runs (bold, italic, underline), one per line;
- a **button** is a real `Button`;
- an **image** is an `Image`;
- a **shape** is a one-node `VectorCanvas` scene, its theme colours left as
  tokens so they follow the accent and dark mode;
- a **paint layer** is a pixel `Canvas` with persistent artwork, drawn with
  Painter operations (the path #1529 gives Brush).

The paint tools moved out of the renderer into shared code. The
Win95-Paint look — a `size`×`size` square stamped at every Bresenham step — is
now three pure generators in `sdk/std/pixel.ts` (`lineStamps`, `rectStamps`,
`ellipseStamps`). Shapes preview by writing back the pixels read at
pointer-down and stamping again. Fill reads the pixels, runs the flood fill
that was already there, and writes them back. Every finished stroke reports
the layer as a PNG data URL, which is the format stacks and YoreLink already
used.

The player builds each card from the same object views. Present is a
full-screen `Surface`. Transitions are the toolkit's `enter()` motion: dissolve
fades in, wipe slides in from the left, iris scales up. Those are not the old
clip-path animations, and the PR says so. PDF export became printing, as the
issue asked: `Slide.printCards()` lays the cards out one to a page in a
`PrintHost`, and the print dialog's "Save as PDF" writes the file. The three
renderer kinds, four DOM files and Skia's refusals are gone.

![Slide's author view drawn by the Skia renderer: text, a button, an image, shapes, the background's footer and paint strokes](assets/slide-from-toolkit-widgets/skia-author.png)

## The DOM render barely moved

Against a reference render of origin/main, the author view differs by 228
pixels out of 432,000, all in one word. The old renderer asked the browser to
bold VT323, a face with no bold cut. Chromium's synthetic bold is sub-pixel at
14px, so "Hello" in the sample stack had been bold in the file and plain on
screen. The toolkit draws a run's bold as the desktop's faux bold, so the word
reads bold now. That is a visible change, and a correct one.

Getting to 228 took one measured correction. The first composed button
caption was a few pixels narrower than the old one. The old caption was a
`div`, and it inherited the window's 0.03em letter spacing. A toolkit `Button`
uses 0.05em, so `.letterSpacing(0)` overshot. Setting `.letterSpacing(0.03)`
made the label match.

## Two surprises from the editor

Text edits in place with a `RichTextEditor`, so a card's text keeps its rich
editing on both renderers. Its stock look was Page's: Times New Roman with
16/20px margins. Editing a 200×40 card text box would have shifted the text
the moment the edit began. So the profiles became data. A `text-box` profile
(VT323, 14px, line height 1.3, 4/6px padding) sits beside `word-processor` in
one table that the DOM recipe writes as CSS and the Skia profile compiler lays
out with.

The first real double-click then put up the blue screen of death:

```
*** Rich text document commands require the shared owner
    at RichTextSurface.assertBrowserOwner (dom/rich-text.ts)
    at RichTextEditor.setDocument
```

`setDocument`/`getDocument` looked like the obvious API, a `StyledDocument` in
and out. But since rich editing moved to a shared editing owner, those
document commands are retired on both renderers. Skia refuses them, and the
DOM renderer throws. The editor's live document is HTML. So the codec became
small and closed: bold/italic/underline stretches ↔ `<p>`, `<b>`, `<i>`, `<u>`,
`<br>`. It reads HTML back with the shared parser, never a DOM. The text is
set before the editor mounts and read with `getHtml()` when the edit ends,
synchronously. That last part matters: the app ends an edit before switching
cards or undoing, and expects the result to have arrived by the time the
surface flushes. A view disposed mid-edit still reports what the user typed.

![Editing a card's text in place: the text keeps its own type, with a Bold/Italic/Underline bar above it](assets/slide-from-toolkit-widgets/dom-text-edit.png)

## The bug the first Skia run found

The first `?renderer=skia` run didn't show a blank card. It showed nothing
new at all, because the desktop had stopped drawing, and every later window
failed to appear. One instrumented reload gave the reason, repeated once per
frame:

```
Uncaught Error: Paragraph preformatted whitespace is not implemented yet
```

The text view used `preWrap()` so a newline in a text object would break the
line. Skia's paragraph layout supports styled runs and preformatted text, but
not both together, and it threw in paint rather than refusing at admission.
The fix in Slide was to stop asking for it. A text object is now a column of
`Text` paragraphs, one per line, with a non-breaking space so an empty line
keeps its height. That is what the old rich path rendered anyway, with `<br>`.
It also fixed a quiet old bug: the old plain-text path used `textContent`,
which collapsed a newline into a space.

## What the Skia run still shows

The author view, Play (link presses included), Present (arrow keys, backdrop
to stop) and paint strokes all work under `?renderer=skia`. Two gaps remain,
and both are honest refusals rather than blanks:

- **In-place editing on web Skia** shows "This document can't be drawn by the
  Skia renderer yet — Asynchronous paragraph layout is unavailable". Browser
  CanvasKit has no `ParagraphBuilder.runAsync`, and the native editor needs
  it. That is a host gap shared with Page, not Slide's. The edit then leaves
  the text unchanged and logs why, instead of crashing on a document that was
  never presented.
- **The desktop vignette** paints over Present on Skia, because the canvas
  desktop draws it last. The DOM stacks it under the new `presentation`
  z-band.

## Lessons

- **"A plausible window" is not "works".** The Skia author view looked fine
  apart from its contents. Name each thing the view should contain and check
  it off the screenshot.
- **A slice of an old API can be retired underneath its signature.**
  `setDocument` still typechecked. Only a real double-click against the real
  shared owner showed it was gone.
- **When a renderer is missing a mode, decide whether you need the mode.**
  Preformatted styled text sounded essential. The thing actually needed was
  "a newline starts a new paragraph", and both renderers already had that.
- **Measure the difference before tuning it.** The caption fix was 0.03em,
  not zero. A guess would have traded one pixel diff for another.
