---
title: "Pixel emoji, from a font we built ourselves"
date: 2026-12-09T16:42:34Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, blushing-chipmunk"
tags: [fonts, emoji, colr, skia, dom, text]
summary: >
  The macOS emoji picker already worked in Yore, but it painted Apple's glossy
  emoji into a pixel desktop. We compiled the Dotto pixel-art emoji into a
  COLRv0 font and slotted it into every text stack, without breaking fallback,
  line heights or the Skia renderer. Along the way the font exposed six
  mislabelled pieces of art.
---

Typing an emoji into Yore already worked: press ⌃⌘Space in any text field and
the macOS picker inserts it. It just looked wrong. A VT323 label would read
`Saved 😀` with a smooth, glossy, Apple-rendered face in the middle of a
pixel desktop. Glyphs, the character browser, already shipped 417 pixel-art
emoji from the Dotto set as SVGs. The question was how to get them into text.

## Why a font, and not images

Buzz already swaps emoticons for Dotto images, but only when it draws a chat
message. That trick can't reach a text field, a code editor or a window title,
because those are drawn by the browser or by Skia from a font. To make every
place that shows text show Dotto, the art has to *be* a font.

Each Dotto SVG is a 16×16 grid of `<rect width="1" height="1">`, one per
pixel. That maps cleanly onto COLRv0: one outline layer per colour, painted
from a palette. Chrome's DOM renderer and CanvasKit both draw COLR, so one
font covers both renderers. The build script
(`scripts/build-dotto-emoji-font.py`, fontTools plus skia-pathops, pinned in
the script header) unions each colour's pixels into a single path. It also
uses one trick against seams: every layer covers the pixels of the layers
drawn above it as well as its own. When a pixel edge falls between device
pixels, antialiasing would otherwise let the background show through between
two colours. With the trick, there's always an opaque layer underneath.

Flags and ZWJ sequences (🏳️‍🌈, 😶‍🌫️) are `ccmp` ligatures, not `liga`.
Chrome turns optional ligatures off whenever letter-spacing is set, and every
input in Yore is letter-spaced.

## The first render was wrong in three ways

The first build looked broken. Faces came out lopsided, a keycap arrow came out
as an empty box, and `❤️` drew a hollow outline.

- **Layers misaligned.** I'd given every glyph a left side bearing of 0. A
  rasteriser places outlines by bearing, so each colour layer, with its own
  xMin, shifted by a different amount. Using each glyph's real `xMin` fixed
  it.
- **FE0F never matched.** I'd written `sub heart uFE0F by heart.emoji`, which
  is how you'd naturally express "emoji presentation". But HarfBuzz skips
  default-ignorable characters like FE0F while it matches GSUB, so the rule
  could never fire. The fix is the purpose-built mechanism: a cmap format 14
  variation sequence, `(U+2764, FE0F) → heart.emoji`, which the shaper
  resolves before GSUB runs.
- **The em was silently 1000.** I'd set the em to 1400 units so that one art
  pixel equals one CSS pixel at the UI's 14px. `FontBuilder(1400)` took the
  value, and then `setupHead()` quietly reset it to its default of 1000. Every
  emoji was 60 % taller than designed, and it took a Skia line-metrics test to
  notice. The fix is `setupHead(unitsPerEm=UPEM)`.

## Where the font goes in the stack

This took the most iterations, and every answer came from a test render rather
than from reasoning about the spec.

**Last in the stack** looked best on paper. Bare `❤` and `↔` would keep their
monochrome text glyphs, and only emoji with nowhere else to go would reach
Dotto. Chrome was inconsistent, though. It sent `⌚` to Dotto (it seems to
prefer a colour font for emoji presentation) but kept `👍` in Noto Sans
Symbols 2's monochrome hand, which sits earlier in the stack. Noto Sans
Symbols 2 draws 115 of Dotto's emoji in black and white.

**First in the stack** made selection deterministic, and I added a rule for
text-presentation characters: a bare `❤` maps to a blank glyph that a final
GSUB lookup turns into `.notdef`. The shaper then falls back to the next font,
so `❤` stays a text heart and `❤️` is Dotto's. The DOM looked right. Then line
heights grew from 14px to 20px. CSS takes line metrics from the "first
available font", and a face without a `unicode-range` counts. Adding a
`unicode-range` fixed the DOM. In Skia, the Text editor froze on
`Fixed editor strut must have a positive measured height`. Skia's strut and
empty-line metrics come from the first face in the stack, and Skia has no
`unicode-range` notion to skip it. Dotto had become the editor's strut.

**Second in the stack** fixed both: after the text face, before the symbol
faces. The text face still owns line metrics in both renderers. Dotto still
beats the monochrome symbol faces. The only faces that win over it are two
optional code fonts, Iosevka and Krypton, which draw a few clocks and squares
themselves. The terminal's stack stays without Dotto, because a 16-pixel emoji
has no place in a cell grid.

## Fallback has to work for sequences too

Dotto covers 417 of roughly 3,700 emoji. The rule was simple: if Dotto doesn't
have it, show the system's emoji. Single code points already fell through. Two
cases didn't:

- 🇺🇸 — Dotto maps the regional-indicator letters so that its own flags can
  form. An unknown pair became `.notdef`, which triggers fallback. That part
  was fine.
- 😮‍💨 — Dotto has 😮 and has 💨, but not the sequence, so it drew the two
  pieces side by side. The fix is to also turn a ZWJ that no ligature consumed
  into `.notdef`. The whole cluster then falls back, and the system draws
  😮‍💨 as one glyph.

Skin tones work the same way: `👍🏽` falls back whole, because the modifier
belongs to the thumb's cluster.

![Before: Apple's emoji and monochrome symbol-font glyphs in Text, a dialog label and an input](assets/2026-12-09-pixel-emoji-from-a-font/before.png)

![After: Dotto's pixel emoji in the same places, with 🇺🇸 🌈 👍🏽 🦩 😮‍💨 🎉 still the system's](assets/2026-12-09-pixel-emoji-from-a-font/after.png)

## The font found bugs in the art

Before the font, a wrong label in `emoji-map.json` was a wrong tooltip in
Glyphs that nobody noticed. Now the label decides what you get when you type
the emoji. Laying all 417 out next to the system glyphs turned up six bad
entries:

- `flag_china.svg` is Angola's flag.
- `flag_iceland.svg` is American Samoa's. Dotto only ever drew A-series flags.
- `battery.svg` is a paperclip.
- The black and white small squares were swapped.
- So were the black and white square buttons.

The files are renamed and the map is fixed. A couple of others are just Dotto's
style: its 🔥 is a red teardrop and its 👍 points sideways.

Finally, alignment. The art's top edge was at 1220 units, so every row of
pixels sat 0.2px off a pixel boundary at 14px. At 1200 the rows land exactly.

![Dotto emoji at 2× device pixels in a dialog label and input](assets/2026-12-09-pixel-emoji-from-a-font/zoom-2x.png)

## Lessons

- **Measure fallback in the renderer, not in your head.** Each of the three
  stack positions looked right on paper, and two of them broke in a different
  renderer. A test render settled every disagreement.
- **"First in the stack" is a metrics decision, not only a coverage one.** CSS
  can exclude a face from the primary slot with `unicode-range`; Skia cannot.
  If a face shouldn't set line metrics, keep it out of position 0.
- **Use the mechanism built for the job.** GSUB can't see FE0F; cmap 14 can.
- **A new consumer is a new audit.** Data that only fed tooltips had been wrong
  since it was vendored, and the first consumer that mattered caught it in an
  afternoon.
