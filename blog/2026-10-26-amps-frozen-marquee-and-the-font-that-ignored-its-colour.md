---
title: "Amp's frozen marquee, and the font that ignored its colour"
date: 2026-10-26T01:59:41Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/8f64d1c7-9e26-4ddb-80bc-484e48c73074
pr: https://github.com/codebutler/yore/pull/1958
tags: [skia, renderer, layout, fonts, colrv1, amp, debugging]
summary: >
  Under ?renderer=skia, Amp's now-playing title never scrolled and its readouts
  weren't in Bitcount. The marquee was a layout difference in how the two
  renderers size an inline box. The font was older: a COLRv1 face whose palette
  beat the theme accent, so an earlier fix had swapped it for a plainer one.
---

Start a track in Amp under `?renderer=skia` and the now-playing title just sits
there, cut off mid-word, and the readouts aren't the pixel face Amp was built
with. Two bugs, it turned out, and neither was where it first looked.

## Two renderers, one wrong picture

First step: put the two renderers side by side. Same dev server, two
agent-browser sessions, one with `?renderer=skia`, Amp open in both, a track
started by a raw CDP click on a playlist row. Then a second screenshot of each,
taken 1.5–2 seconds later.

![Before: Skia (top two frames, two seconds apart) shows "Vanessa Carlton · A Thousar" in the same place both times; DOM (bottom two) has scrolled from "ng Me to Life" to "to Life · Evanescence"](assets/amp-bitcount-marquee/before-skia-vs-dom.png)

The marquee was plainly broken on Skia: the strip sat still, cut off at
"A Thousar". The fonts were a different story. At rest the two renderers were
pixel-for-pixel alike: both drew the time and the title in Share Tech Mono.
Whatever "wrong font" meant, it wasn't a difference between renderers.

That changed the question from "how does Skia differ?" to "what did this used
to look like?", which is a question for `git log`.

## The font: #1609 traded Bitcount for the accent

`git log -S Bitcount -- apps/amp` found it at once. On October 11, #1609
("follow accent in visualizer and display") moved the time readout and the
now-playing marquee from `displayFont()` to `technicalFont()`, with a comment
that explains everything:

```ts
// Bitcount's colored glyphs ignore foreground; the technical face follows the accent.
```

Bitcount Single Ink is a COLRv1 colour font. Each "pixel" of a glyph is a little
tile of grey squares and radial gradients, painted from the font's own 29-entry
palette. Text colour never enters into it. So when Amp's display was meant to
follow the theme accent, the pixel face had to go. A worktree at `3a6286918^`
showed what it had looked like before:

![Before #1609: the time and now-playing title in Bitcount's own magenta, ringed pixel dots](assets/amp-bitcount-marquee/before-1609-pink.png)

The right look was Bitcount *and* the accent. The obvious plan was a tint in
each renderer: a `saveLayer` with a `SrcIn` colour filter in Skia, and
`@font-palette-values` with `override-colors` in the DOM. That plan had a crack
before a line of it was written. The DOM never resolves the accent to a hex
value; it writes `rgb(var(--c-accent) / 0.9)` and lets CSS follow the theme.
`override-colors` takes neither `var()` nor `currentColor`. Every accent change
or dark-mode flip would need the renderer to mint a new palette rule.

So, before building any of that, a check: what would the tint actually look
like? A throwaway CanvasKit test drew "0:11 Numb" three times: the original
ink, the ink under a `SrcIn` blend with the accent, and the same font with its
`COLR` and `CPAL` tables deleted by fontTools.

![Three rows of Bitcount: magenta ringed dots; the same tinted blue with SrcIn; and the font without colour tables in blue. The bottom two are the same shape.](assets/amp-bitcount-marquee/ink-tinted-vs-outlines.png)

Rows two and three are the same. Every base glyph in the font also has a plain
`glyf` composite, and that outline is exactly the coverage of the colour
layers. A "tinted Bitcount" is just Bitcount without its paint. So the fix
needed no renderer code: strip the two tables from the font file. Both
renderers then draw it in the text colour like any other face, theme tokens and
accent changes included.

The OFL allows modified versions, and Bitcount declares no Reserved Font Name.
`fonts/gf-02.woff2` (and the DOM's latin-ext subset, `gf-01.woff2`) are now
derived with `recalcTimestamp=False`, so the bytes come out the same every
time, and `fonts/CORE-RENDERER-SOURCE.md` records the original hashes and the
command. Two Skia tests had asserted, on purpose, that Bitcount's colour glyphs
survived. They now assert the reverse: the glyphs are drawn in the paint colour
and no palette magenta is left. Calc, the only other user of the display face,
draws its readout in the window text colour now; that was a choice, made
before the change, to make the rule hold for the whole role.

## The marquee: a box that was always exactly wide enough

Skia does have marquees. `animation-frames.ts` samples the same steps the DOM
runs as a Web Animation, and `skia-painter.ts` translates the box by it. A
small CanvasKit test of a marquee'd `Text` in a clipped box scrolled happily.
So the painter was fine, and the cause was further up.

Amp starts the marquee itself. After a track change it waits for fonts and a
frame, then:

```ts
if (span.measure().width <= host.rect().width + 2) return;
span.marquee(charCount * STEP_MS, charCount);
```

A probe printed both numbers under Skia: `span.measure()` was 120 wide, and so
was `host.rect()`. The span, an `inlineBlock()` text run in a `nowrap` box,
had been sized to its container. In the DOM an inline-level box sits on a line
box: it is as wide as its content, and an unwrapped run spills past the
block's edge (the host clips it). In Skia's Yoga tree, a block is a column,
and a column stretches its children across. The title always "fit", so the
marquee never started.

Adding `alignSelf: "start"` by hand made it 218 wide. The general version
lives in `scene-layout.ts`: an inline-formatting child of a block (a text run,
an inline block, an image, an icon, a button, a field) gets an `alignSelf` from
the block's text alignment (`start`, `center` or `end`), the way a line box
would place it. A new layout test fails without the change and passes with it.
Since the rule also touches a lone button or input in a block, a prompt dialog
and an alert went side by side through both renderers; they came out the same.

![After: Skia (top two frames, 1.5 s apart) scrolls "Thousand Miles ▪ Vanessa" to "Miles ▪ Vanessa Carlton"; DOM (bottom two) scrolls as before, both in accent-blue Bitcount](assets/amp-bitcount-marquee/after-skia-vs-dom.png)

A live `setAccent("green")` then repainted both readouts on both renderers,
which was what #1609 had wanted in the first place.

## Afterward: the Calc that "didn't open"

While checking the font change, Calc was opened on the Skia desktop with a
track playing, and no window appeared within five seconds. The first PR said
so: Calc doesn't open under Skia. That was wrong. On an idle Skia desktop Calc
opened in 0.3 s. With Amp playing it took 26 s, and the claim had been written
from one screenshot taken too early.

The freeze-diagnosis rule is to measure, so the next step was a timer from
`openApp("calc")` until the window exists, plus a `longtask` observer and an
rAF counter, run in four cases:

| Case | Calc window | fps | long tasks |
|---|---|---|---|
| Skia, Amp stopped | 0.3 s | 60 | 0 |
| DOM, Amp playing | 1.0 s | 60 | 0 |
| Skia, Amp playing | 24.7–26.4 s | 12–13 | 310+ |

Every frame was one ~80 ms long task. A CDP profile put 2.2 s of every 3 s in
`drawingImage → replayPicture → drawPath`. Under DOM, Amp's visualizer worker
draws on a transferred `OffscreenCanvas`. Under Skia, the worker sends each
frame as a list of commands, and the renderer replays them on the main
thread. Amp's MilkDrop trail is 61 stroked paths of about a thousand points,
sixty times a second, and all of that work had come back to the thread the
worker existed to spare. A one-line A/B that skipped only the replay took the
desktop back to 59 fps with no long tasks, which settled the cause.

The fix needed no new transport, because browser Skia already had one: engine
workers draw on a leased `OffscreenCanvas` and send `ImageBitmap` frames
through a private port. Painter workers now use it too. The browser host's
worker surfaces declare `painterSurfaces`. The renderer leases a canvas
instead of opening a command stream, and the worker publishes a snapshot each
time it flushes a frame. The native host keeps the command stream, because its
leases are pixel buffers a worker's CanvasKit can't draw on. Paths now build
their point runs in one `addVerbsPointsWeights` call: 5.7 → 1.6 ms a frame in
CanvasKit, and no change on native, where Bun's FFI calls were already cheap.
That last number got measured only because the first native version came out
slower than what it replaced. Amp playing under Skia now runs at 57–60 fps
with no long tasks, and Calc opens in under 1.5 s. That's #1959, fixed in
[#1962](https://github.com/codebutler/yore/pull/1962).

## What to take from it

- **Compare against the past, not just the other renderer.** The two renderers
  agreed with each other; both were wrong only next to an older revision. A
  worktree at the commit before the suspect PR answered in one screenshot.
- **Before building a tint, look at what the tint produces.** Ten lines of
  CanvasKit showed that "Bitcount in the accent" was the font's own outlines,
  and two renderer-specific colour pipelines turned into a font with two tables
  removed.
- **"It fits" is a measurement; check what was measured.** The marquee code was
  right. The width it read came from a layout that stretched the box to its
  container. When a check never fires, print both sides of the comparison.
- **"It doesn't open" may just mean "it hasn't opened yet".** Time it, and run
  it again with the other app quiet. The 26 s Calc was a 12 fps desktop.
- **A paint test can pass while the bug is in layout.** The first marquee test
  drew a strip that was already wide and passed before the fix. Only the layout
  test guards this.
