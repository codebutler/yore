---
title: "Plain boxes, one shade off: moving paint recipes out of CSS"
date: 2026-10-08T00:40:14Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/pc/pull/1553
tags: [renderer, skia, css, toolkit, refactor]
summary: >
  Forty recipes (Select, Input, the Start button, the card table, the LCD toy) were
  CSS strings only the DOM could read, so the Skia renderer drew them as plain
  boxes. They are typed values now, the DOM's stylesheet is generated from them,
  and a golden-CSS check plus pixel diffs proved the DOM did not move a pixel.
---

Yore has three renderers: the DOM, Skia on CanvasKit in the browser, and Skia
on Metal on the native desktop. The renderer-boundary audit
(`docs/renderer-boundary-audit.md`) found that most of the toolkit's *looks*
only existed for one of them. A `Select`, a text field, the taskbar's Start
button, the felt of a card table, the egg-shaped shell of the LCD toy — each
was a `[data-yore-recipe="…"]` rule in a CSS string inside `dom-renderer.ts`.
Skia never read that string. It drew those widgets as plain rectangles, the
window opened, and nothing complained. Findings C1, C2, C5 and B9.

The fix is mechanical to describe and fiddly to do: move every recipe into a
typed value in `widget-defaults.ts`, have Skia resolve it like the button and
tab recipes already were, and **generate** the DOM's CSS from the same value
so the two cannot drift. The constraint that made it interesting: the DOM had
to stay pixel-identical to `main`.

## Make "identical" mechanical first

Before moving anything, I dumped the current stylesheet (`RETAINED_CSS`, plus
the glyph-badge block of `base-styles.ts`) to a file and wrote a throwaway
comparator: parse each rule into selector → declarations, normalise spacing,
and print every selector that went missing, appeared or changed. Every recipe
I moved after that was checked in a second, not discovered in a browser.

The comparator never needed to say "identical" — it needed to say *how* each
rule changed, so I could read the diff and decide whether it was the same to a
browser. `border-color:rgb(var(--c-accent) / .8)` becoming
`border:1px solid rgb(var(--c-accent) / 0.8)` is fine (the width and style
were already 1px solid). `background:#6c7860` becoming
`background:rgb(108 120 96 / 1)` looked fine too. It wasn't, quite. More on
that below.

## What the types were missing

The recipe values needed things `PaintState` could not say yet:

- **A surface token for the Start button's wash.** `--bg-start` existed in
  CSS and `themeSurfaces()` already computed it; `ThemeColor` just had no
  `start`. Adding it touched the palette type, two test palettes and — because
  `ThemeColor` is Wren-visible — the generated bindings.
- **Several background images on one box.** The felt is two radial pools over
  a wash; a card back is two repeating hatches over a colour; the LCD shell is
  a radial highlight over a linear shade over the window. `PaintState` held one
  of each gradient kind, the DOM wrote them all to `background-image` (last one
  wins) and Skia painted `repeating ?? linear` and then radial. So: an ordered
  `backgroundLayers` list, CSS order (first is on top), painted bottom-up in
  Skia. The old `texture: "felt"` turned out to be the *same string* as the
  card-table felt recipe; it is now the same value, and Skia stops throwing on
  it.
- **An elliptical, percentage radius** for the egg (`50% / 22%`). Skia's
  `RoundedBox` already carried an x and y radius per corner; only
  `normalizedRadii` and the CSS emitter needed the new form. The outer shadow
  code, though, rebuilt its rounded box from the *x* radii alone, so an
  ellipse's shadow would have come out circular. It now grows the box it was
  given.
- **A spin.** The throbber's globe turned with a CSS keyframe on a child
  element, perspective on the parent, triggered by `:hover` or
  `[aria-busy]`. The sync badge turned with another keyframe. Skia had a
  hand-rolled clock for the badge and nothing for the throbber. Now there is
  one `AnimationState`, `{ kind: "spin", axis: "z" | "y", … }`: the DOM maps
  it to two keyframes, Skia to a 3×3 matrix — for the `y` axis, the
  homography you get from `perspective() rotateX() rotateY()` projected back
  onto the plane. The Throbber widget decides when its glyph spins (busy, or
  hovered) instead of a selector deciding for it.

States needed one more distinction. Buttons ring on `:focus-visible`; a text
field rings on any `:focus`; a `Select` rings while focus is anywhere inside
it. The recipe defaults grew `focused` and `focusWithin` slots rather than
bending what the button recipes already meant.

## The generator, and the shade that wasn't

`dom/recipe-css.ts` lowers a recipe's layout and paint into declarations and
pairs each state with the selector the hand-written rule used —
`input[…]:focus`, `:hover:not(:disabled)`, `[aria-pressed="true"]` — so
specificity and source order did not move. Two traps were visible in the old
CSS and had to be kept: the LCD button's hover is the `background` shorthand,
which *clears* its radial highlight (emitting `background-color` would have
left it lit), and `transparent` is `rgb(0 0 0 / 0)`, which CSS gradients
interpolate the same way.

Then the browser. I mounted the same fixture board (every recipe at fixed
places, `sdk/gui/internal/fixtures/paint-recipes.ts`) on `main` and on the
branch, screenshotted both, and diffed. Everything matched except a box
around the LCD screen: 5,584 pixels, none more than 1/255 off.

The culprit was the glow's stops. The old rule said
`light-dark(#c8d7a8, #aac28a)`; the generated one said
`light-dark(rgb(200 215 168 / 1), rgb(170 194 138 / 1))`. Same colours. I
put three divs on the page — hex, `rgb(… / 1)` and `rgb(…)` — and Chrome
drew the `/ 1` one a shade differently across the whole gradient, while hex
and plain `rgb()` matched. So background layers now write an opaque stop
without its alpha. That one is a comment in `paint-css.ts`, and the only
place the fix applies is the new layer list, so no existing inline gradient
moves.

After that: 0 differing pixels on the board, at rest and with each state
driven by a real pointer or focus (select hover and focus-within, input and
text area focus, Start hover and press, LCD button hover and press), in light
and dark. Each state shot was also diffed against the rest shot, to make sure
the state had actually taken — a 0 between two unchanged pictures proves
nothing. The throbber's spin can't be compared frame by frame, so I read the
computed style instead: busy is 1.6 s, hover 0.9 s, the cursor a pointer, and
the hover transform's tilt row the same as `main`'s.

In apps, Tama, Filer, Settings ▸ Screensaver, the desktop with its alias
badges, the Start button hovered and a prompt dialog were identical to `main`.
Solitaire differed only where the deal is random, and TCP/IP only in the
per-profile IPv6 prefix.

## What Skia shows now

![The recipe board on the DOM renderer (left, identical to main) and the Skia renderer (right), light mode: select, field, text area, list box, Start button, throbber, alias and shared badges, card table felt with a pile and a card back, and the LCD toy](assets/typed-paint-recipes/dom-vs-skia-light.png)

![The same board in dark mode](assets/typed-paint-recipes/dom-vs-skia-dark.png)

Rendering that board on real CanvasKit found one regression I had caused. The
input recipe gives a field a 26px height. Skia's editor surface set its text
at a hard-coded 14px with a 1.4 line height, from the top of the box, plus a
6px margin of its own — written back when Skia fields had no recipe at all.
Inside a 16px content box that line did not fit, and "Field" came out with its
top sliced off. The editor now takes the recipe's type, centres a one-line
field's line like a native input does, and a text field's padding comes from
the recipe instead of the editor's own margin (code editors keep theirs).

What is left is honest residue: Skia text is a touch lighter than Chrome's,
the native text area's resize grip has no Skia twin, the `checkerboard`
texture still throws on Skia (it needs tile size and position, not just
layers), and the preview stamp keeps a renderer id so the DOM host can place
it before the window layer.

## Lessons

- **Turn "pixel-identical" into a diff you can run before you open a
  browser.** A rule-by-rule CSS comparison against a golden dump made every
  move reviewable in seconds and pointed the browser at the one place to look.
- **Equivalent CSS is not always equivalent pixels.** `rgb(r g b / 1)` and
  `#rrggbb` are the same colour and not the same gradient in Chrome. When a
  generated value replaces a hand-written one, compare the rendering, not the
  declarations.
- **Check that a state took before trusting a zero.** Every state shot was
  diffed against rest too; a hover that never happened reads as a perfect
  match.
- **Giving a widget its look can expose the code that compensated for not
  having one.** The Skia editor's private margin and font size were a stand-in
  for a recipe; once the recipe arrived, the stand-in doubled it.
