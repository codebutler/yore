---
title: "Plain boxes, one shade off: moving control recipes out of CSS"
date: 2026-10-08T00:40:14Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1553
tags: [renderer, skia, css, toolkit, refactor]
summary: >
  Select, Input, the list box, the Start button and the Throbber had looks
  that only DOM CSS knew, so the Skia renderer drew them as plain boxes. They
  are typed values now, the DOM's stylesheet is generated from them, and a
  golden-CSS diff plus pixel diffs proved the DOM did not move a pixel —
  twice, because main deleted half the slice while it was in review.
---

Yore has three renderers: the DOM, Skia on CanvasKit in the browser, and
Skia on Metal on the native desktop. The renderer-boundary audit
(`docs/renderer-boundary-audit.md`) found that many of the toolkit's *looks*
only existed for one of them. A `Select`, a text field, the list box a menu
opens, the taskbar's Start button, the Throbber's spinning globe — each was a
`[data-yore-recipe="…"]` rule in a CSS string inside `dom-renderer.ts`. Skia
never read that string. It drew those widgets as plain rectangles, the window
opened, and nothing complained. Findings C1, C5 and B9.

The fix is easy to describe: move each recipe into a typed value in
`widget-defaults.ts`, have Skia resolve it like the button and tab recipes
already were, and **generate** the DOM's CSS from the same value so the two
cannot drift. The constraint that made it interesting: the DOM had to stay
pixel-identical to `main`.

## Make "identical" mechanical first

Before moving anything, I dumped the current stylesheet (`RETAINED_CSS`,
plus the glyph-badge block of `base-styles.ts`) to a file and wrote a
throwaway comparator: parse each rule into selector → declarations,
normalise spacing, and print every selector that went missing, appeared or
changed. Every recipe I moved after that was checked in a second, not
discovered in a browser.

The comparator never needed to say "identical" — it needed to say *how*
each rule changed, so I could read the diff and decide whether a browser
would see a difference. `border-color:rgb(var(--c-accent) / .8)` becoming
`border:1px solid rgb(var(--c-accent) / 0.8)` is fine; the width and style
were already 1px solid. Most changes were of that kind.

## What the types were missing

- **A surface token for the Start button's wash.** `--bg-start` existed in
  CSS and `themeSurfaces()` already computed it; `ThemeColor` just had no
  `start`. Adding it touched the palette type, two test palettes and —
  because `ThemeColor` is Wren-visible — the generated bindings.
- **A spin.** The Throbber's globe turned with a CSS keyframe on a child
  element, perspective on the parent, triggered by `:hover` or
  `[aria-busy]`. The sync badge turned with another keyframe. Skia had a
  hand-rolled clock for the badge and nothing for the Throbber. Now there is
  one `AnimationState`, `{ kind: "spin", axis: "z" | "y", … }`: the DOM maps
  it to two keyframes, Skia to a 3×3 matrix — for the `y` axis, the
  homography you get from `perspective() rotateX() rotateY()` projected back
  onto the plane. The Throbber widget decides when its glyph spins (busy, or
  hovered) instead of a selector deciding for it.
- **Focus states that are not the buttons'.** Buttons ring on
  `:focus-visible`; a text field rings on any `:focus`; a `Select` rings
  while focus is anywhere inside it. The recipe defaults grew `focused` and
  `focusWithin` slots rather than bending what the button recipes meant.

The desktop's CSS-hook kinds went the same way: the selection marquee, both
icon labels and the screensaver backdrop are plain boxes now. Their
`data-role`, `data-yore-system` and `#saver-backdrop` hooks had no consumer
but a stylesheet, and the backdrop's black fade is typed on the widget,
driven by the saver runner.

## The shade that wasn't

`dom/recipe-css.ts` lowers a recipe's layout and paint into declarations
and pairs each state with the selector the hand-written rule used, so
specificity and source order did not move. It throws on any value it cannot
lower: a recipe value the DOM silently dropped would be exactly the drift
this work exists to end.

The first version also carried LcdDevice's egg-shaped shell and the card
table's felt, which needed background-image layers and elliptical radii.
Mounting a fixture board on `main` and on the branch, the screenshots
matched everywhere except a box around the LCD screen: 5,584 pixels, none
more than 1/255 off. The culprit was the glow's gradient stops. The old rule
said `light-dark(#c8d7a8, #aac28a)`; the generated one said
`light-dark(rgb(200 215 168 / 1), rgb(170 194 138 / 1))`. Same colours. Three
divs on one page — hex, `rgb(… / 1)` and `rgb(…)` — showed Chrome drawing the
`/ 1` one a shade differently across the whole gradient, while hex and plain
`rgb()` matched.

That fix no longer ships. While the PR sat in review, `main` removed Tama,
Egg and Flick (#1611), and with them `LcdDevice`, and moved the card table
into Wrench (#1626). Their recipes left `PaintRecipe`, and the background
layers and percentage radii that only they used went with them; a contract
field with no caller is dead weight. The lesson stays: *equivalent CSS is
not always equivalent pixels*.

## Verifying it, twice

The board (`sdk/gui/internal/fixtures/paint-recipes.ts`) holds every
remaining recipe and an alias and a shared badge. On both revisions I shot it
at rest and with each state driven by a real pointer or focus — select
hover and focus-within, input and text-area focus, Start hover and press —
in light and dark. Every pair: 0 differing pixels. Each state shot was also
diffed against the rest shot, to make sure the state had taken; a 0 between
two unchanged pictures proves nothing. The Throbber's spin cannot be
compared frame by frame, so I read the computed style instead (busy 1.6 s,
hovered 0.9 s, a pointer cursor). The saver backdrop was checked live:
black over everything while a saver runs, `opacity: 0; pointer-events:
none` the moment a key dismisses it, so clicks reach the desktop.

All of that ran once against the main of the day the PR opened, and again
after merging five days of `main` back in.

![The recipe board on the DOM renderer (left, identical to main) and the Skia renderer (right), light mode: select, field, text area, list box, Start button, and the alias and shared badges](assets/typed-paint-recipes/dom-vs-skia-light.png)

![The same board in dark mode](assets/typed-paint-recipes/dom-vs-skia-dark.png)

(The Skia half draws without icons: since #1610 icon artwork loads
asynchronously from packed assets, which the headless test harness does not
provide. The badge chrome still draws.)

## The bug the recipe exposed

Rendering the board on real CanvasKit found a regression I had caused. The
input recipe gives a field a 26px height. Skia's editor set its text at a
hard-coded 14px with a 1.4 line height, from the top of the box, plus a 6px
margin of its own — written back when Skia fields had no recipe at all.
Inside a 16px content box that line did not fit, and "Field" came out with
its top sliced off. The editor now takes the recipe's type, centres a
one-line field's line like a native input does, and a field's padding comes
from the recipe instead of the editor's own margin (code editors keep
theirs).

What is left is honest residue: Skia text is a touch lighter than Chrome's,
the native text area's resize grip has no Skia twin, `paper-window`,
`ruled-note`, `empty-state` and the icon-grid recipes are still DOM-only,
and the preview stamp keeps a renderer id so the DOM host can place it
before the window layer.

## Lessons

- **Turn "pixel-identical" into a diff you can run before you open a
  browser.** A rule-by-rule CSS comparison against a golden dump made every
  move reviewable in seconds and pointed the browser at the one place to
  look.
- **Equivalent CSS is not always equivalent pixels.** `rgb(r g b / 1)` and
  `#rrggbb` are the same colour and not the same gradient in Chrome.
- **Check that a state took before trusting a zero.**
- **Giving a widget its look can expose the code that compensated for not
  having one.** The Skia editor's private margin and font size were a
  stand-in for a recipe; once the recipe arrived, the stand-in doubled it.
- **A slice that sits for a week is a different slice.** Half of this one
  was deleted upstream while it waited. Merging back meant deleting code,
  not just resolving conflicts — and re-running every pixel check.
