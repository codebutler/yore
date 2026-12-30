---
title: "Standing the Slider up"
date: 2026-09-22T22:19:36Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_bb34c1fe-ed23-4213-bd69-8526b4a8164b
pr: https://github.com/codebutler/yore/pull/1050
tags: [toolkit, renderer, skia, wrench, accessibility]
summary: >
  Wrench's tenth control needed a vertical Slider. The toolkit had none, and
  rotating a horizontal one was off the table. A native vertical range, a
  transposed Skia geometry, and one experiment that ruled out an "inverted" flag.
---

Wrench's F3 phase shipped nine of its ten form controls and stopped at the
last one. VSlider — Visual Basic's VScrollBar, used the way VB programs used it,
as a fader — needed a toolkit `Slider` that stands up. The toolkit's slider was
horizontal in both renderers, and F3 logged the reason it would not fake one:
rotating a horizontal slider 90° gives you a picture of a vertical slider. Its
hit testing, its focus ring and its accessibility tree still think it is
horizontal.

An earlier attempt at the vertical orientation had gone nowhere for a simpler
reason: nothing needed it. The toolkit rule is that a widget grows only when a
real caller appears. Wrench was that caller.

## The contract is one field

The semantic change is small. `ControlState` gets a Slider-only
`orientation?: "horizontal" | "vertical"`, and `Slider` gets two fluent
setters that write it and `aria-orientation` together:

```ts
new Slider(0, 0, 100, 1).vertical();   // min at the bottom
slider.orientation("horizontal");
```

The keyboard needed nothing. The shared controller's `valueForKey` already
treated Up and Right as "increase" and Down and Left as "decrease", with no
reference to an axis. A recording-renderer test drives the same ten keys
through a horizontal and a vertical slider and asserts the two change streams
are identical.

The harder question was what "vertical" means for the value. A fader puts min
at the bottom. VB6's VScrollBar puts it at the top. The brief allowed either,
as long as any top-is-min variant was a documented `inverted` flag.

## The experiment that killed `inverted`

The DOM renderer realizes a Slider as a native `<input type="range">` and lets
it execute pointer and key input itself (the "native-peer" executor). So the
first thing to learn was what Chromium does with a vertical range. A throwaway
page held three: horizontal, `writing-mode: vertical-lr; direction: rtl`, and
`writing-mode: vertical-lr` alone. Each got every key from 50:

```
h:  ArrowUp=51 ArrowRight=51 ArrowDown=49 ArrowLeft=49 PageUp=60 PageDown=40 Home=0 End=100
v:  ArrowUp=51 ArrowRight=51 ArrowDown=49 ArrowLeft=49 PageUp=60 PageDown=40 Home=0 End=100
vi: ArrowUp=49 ArrowRight=51 ArrowDown=51 ArrowLeft=49 PageUp=60 PageDown=40 Home=0 End=100
```

The `rtl` variant (`v`) puts min at the bottom and matches the horizontal key
contract exactly. The top-is-min variant (`vi`) moves the thumb in the
direction of the arrow, so Up *decreases*, while PageUp still increases. An
`inverted` flag would therefore mean one of two bad things. The DOM renderer
could disagree with the Skia renderer about what Up does. Or the shared key
policy could learn about inversion and the DOM renderer could stop delegating
keys to the native control, which the layering rules forbid unless the whole
executor moves.

Nothing needs top-is-min yet, so there is no flag. VSlider reads bottom to top.
The decision is logged along with the case that would reopen it.

## DOM: a real vertical control

With `direction: rtl` settled, the DOM change is a block of CSS that only
transposes the existing rules: the 129 × 18 box becomes 18 × 129, the 4 px
track height becomes a 4 px width, the 10 × 14 thumb becomes 14 × 10, and the
inline margin becomes a block margin. The renderer keys it off a private
`data-yore-orientation` attribute that `applyControl` sets from
`ControlState`. The horizontal rules are untouched, so the horizontal slider is
identical by construction and not only by measurement.

![Four toolkit sliders in a window: a horizontal one, then three vertical ones at 0, 50 (focused) and a disabled 50](assets/2026-09-22-standing-the-slider-up/dom-vertical-sliders.png)

Because the control really is vertical, everything else follows: Chromium
hit-tests along the y axis, the focus ring outlines the rotated thumb, and the
accessibility tree reports `aria-orientation="vertical"`. The same markup
renders unchanged under the html-in-canvas compositor.

## Skia: transposed geometry

The Skia renderer paints the slider itself and executes input in shared code,
so orientation has to reach three places: intrinsic layout, the painter's
track/thumb boxes, and the pointer-to-fraction mapping. All three now go
through helpers in `slider-defaults.ts` (`sliderIntrinsicSize`,
`sliderGeometry`, `sliderPointerFraction`). For vertical, the fraction counts
up from the bottom edge:

```ts
const along = vertical
  ? rect.bottom - point.y - SLIDER_DEFAULTS.thumbWidth / 2
  : point.x - rect.left - SLIDER_DEFAULTS.thumbWidth / 2;
```

The horizontal branch is the old code, moved. The CanvasKit raster that the
existing test writes was byte-identical before and after.

![The Skia renderer's vertical fixture: sliders at 0, 50, 100 (keyboard-focused) and a disabled 50](assets/2026-09-22-standing-the-slider-up/skia-vertical-sliders.png)

## "Find the Skia flag" — there isn't one

The brief guessed the Skia renderer was selected by a flag, perhaps one calc
used. It isn't selectable in the desktop at all. The renderer runs in bun tests
against real CanvasKit and in the browser only through the e2e fixture
`scripts/e2e/fixtures/canvas-host.mjs`. That fixture gained
`mountCanvasSliderFixture(true)`, and the browser checks drove it with raw CDP
mouse and key events. It also turned up an unrelated fault: the fixture's
`dispose()` throws `Unknown scene node 1`. The same failure appears on the base
revision, so it is recorded here and not fixed.

## The control

Wrench's `vslider` is HSlider stood up. It shares the same `SLIDER_PROPS`
(Value, Min, Max, SmallChange, LargeChange, each with a category and a
description), fires `Change` and `Scroll`, is named `VSlider1`, and has an icon
that is the HSlider glyph transposed rect by rect. In the designer it draws,
resizes, takes property edits and deletes like any other control.

![Wrench's designer with VSlider1 selected, 180 px tall, its thumb 70% of the way up after Value was set to 70](assets/2026-09-22-standing-the-slider-up/wrench-vslider.png)

One change was undone before the PR. The first pass mapped VB6's `VScrollBar`
class name to `vslider` in the `.frm` import alias table. The `.frm` import was
dropped from the project partway through the session, so that mapping and its
plan text came back out. Another phase owns removing the rest.

## What was measured

- DOM and Skia, with real CDP input: track press, drag clamped past both ends,
  pressing the thumb without a jump, all eight keys, wheel (ignored, matching
  the horizontal slider in both renderers), and a disabled slider that takes
  no input.
- Horizontal slider parity against the base revision: the Skia fixture page
  byte-identical, Wrench's HSlider form region byte-identical, and Amp's
  volume window 0 differing pixels. The only differences in the Amp screenshot
  were in its playlist, which is shuffled per profile.

## Lessons

- **Probe the native control before designing the flag.** Twenty-four key
  presses on a scratch page settled a design question that argument would not
  have: the native top-is-min range changes key semantics, so `inverted` was
  never a free boolean.
- **Transposition beats rotation.** Every piece of vertical geometry here is
  the horizontal piece with its axes swapped: box, track, thumb, margin,
  fraction. That makes the vertical path easy to review, and it keeps the
  horizontal path identical.
- **Add CSS instead of editing it.** New rules scoped to a new attribute
  can't change a render that never matches them. That is a stronger
  guarantee than a clean pixel diff.
- **Check how a renderer is actually selected before verifying through it.**
  The brief assumed a flag. The fixture was the only way in.
