---
title: "The last plain boxes: sticky notes, an icon grid and a watermark that crashed the desktop"
date: 2026-10-13T22:17:31Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_19f0733a-bce9-403b-b8b4-d9af8c3309ee
pr: https://github.com/codebutler/yore/pull/1666
tags: [renderer, skia, css, toolkit, fonts]
summary: >
  The five paint recipes that still lived only in DOM CSS became typed values
  both renderers draw, the PR-preview stamp stopped needing a DOM id, and Skia
  admission lost its "report it and draw a box" escape hatch. Along the way:
  a CSS rule that had never matched, a line pattern that was really a line
  height, and a sticky note that froze the whole canvas desktop.
---

Yore draws its desktop two ways. The DOM renderer turns the widget tree into
HTML and CSS; the Skia renderer paints the same tree into one CanvasKit canvas,
in the browser (`?renderer=skia`) and on the native desktop. A *paint recipe*
is a named look — `button`, `tab`, `status-bar` — and for most of them the look
is a typed value in `widget-defaults.ts` that both renderers resolve. The DOM's
stylesheet is generated from those values, so the two cannot drift.

Five recipes were still the exception: `paper-window`, `ruled-note`,
`empty-state`, `icon-grid` and `icon-grid-tile`. Their look existed only as
hand-written CSS strings in the DOM renderer. Skia drew each one as a plain
box, and its admission layer printed a one-line warning instead of refusing
them, because the native desktop's own first-boot sticky note used two of
them. Issue #1508 was to finish the job: type the five, flip them to
`realized`, and make an unrealized recipe impossible rather than merely
reported. A sixth item rode along: the PR-preview watermark still had a DOM
kind and a hard-coded element id, so that a DOM-only mount module could find
it and slide it in front of the window container.

Here is the Skia sticky note before and after:

![A sticky note under the Skia renderer before the change: a grey box with small pixel-font text and no lines](assets/2026-10-13-the-last-plain-boxes/sticky-skia-before.png)

![The same sticky note after: yellow paper, handwritten text, a ruled line under every line](assets/2026-10-13-the-last-plain-boxes/sticky-skia-after.png)

## Port what painted, not what was written

The plan was mechanical: read each CSS rule, write the equivalent typed value,
generate the CSS back from it, and screenshot the DOM against `origin/main`
until the diff was zero. Most of it was. `empty-state` needed the generator to
learn `position`, `inset`, `align`, `justify`, `text-align` and `font-style`,
all values the layout and paint types already had. The tile needed
`touch-action` and `align-content`.

Then came the tile's inactive-window rule:

```css
.yore-window:not(.active) [data-yore-recipe="icon-grid-tile"][aria-selected="true"] {
  background: rgb(var(--c-fg) / .08); outline-color: rgb(var(--c-fg) / .35);
}
```

Selected tiles go grey when their window loses focus. Typing that needed a new
paint context ("is the window active?"), threaded into Skia's style
resolution. Before building it, I checked whether the rule actually did
anything. I opened Filer on main, selected a tile, opened Calc on top, and read
the tile's computed background. It was still `rgba(40, 70, 140, 0.18)`, the
active accent wash.

The rule had never matched. Every window body is realized inside its own
shadow root, so a selector that starts at `.yore-window` outside the root can't
reach a tile inside it. It was dead CSS that looked like a feature. So it went
away instead of being ported, and both renderers now agree on what the DOM
actually showed. The tile's `[aria-disabled]` rule went the same way for a
duller reason: the widget already sets the same opacity and cursor inline, so
the rule never won.

The file-drop highlight looked like it would be the same kind of story, and it
turned out the other way. The drop target *is* the tile box, so that rule did
paint. But the attribute it keyed on was written by DOM drag listeners, so
Skia had no way to know. The kernel already decides whether a drop is
accepted. Now it also records that as retained state (`fileDropActive`), the
DOM projects the attribute from it, and Skia's style resolution reads it. A
synthetic external `dragover` on both revisions gave identical computed styles
and a zero-pixel diff.

## A gradient that was really a line height

The sticky's ruled lines were this background:

```css
background: repeating-linear-gradient(to bottom, transparent 0,
    transparent calc(1.5em - 1px), var(--sticky-line-color) calc(1.5em - 1px),
    var(--sticky-line-color) 1.5em) 0 8px repeat local, var(--sticky-paper);
```

The obvious port is a `repeatingLinearGradient` paint value. It fails three
ways. `calc(1.5em - 1px)` isn't a `Length`. Skia's gradient path accepts only
pixel and percent stops. And `local` means the pattern scrolls with the text,
which a box background in Skia doesn't do. The layering rules have a test for
this situation: if the contract needs CSS-shaped escape hatches, you haven't
found the concept yet.

The concept is a note pad. The 1.5em period *is* the text's line height
(16px × 1.5 = 24px), and the 8px offset *is* the top padding. So the typed
value is `ruledLines: { color, offset }`, with the period taken from the
resolved typography. The DOM generator lowers it back to exactly that gradient.
Skia draws one 1px rule at the bottom of every line box, moved up by the text
editor's own scroll offset. A CanvasKit test pins the rows at y = 7, 31, 55
and 79.

The paper and ink colours needed a home too. They are per-window: each sticky
has its own palette, set as custom properties on its frame. They became theme
tokens (`paper`, `ink`, `paperLine`). Skia's per-tree palette already swapped
in a paper window's accent, so it now swaps in those three as well. Outside a
paper window the paper is clear and the ink is the text colour.

## The sticky that froze the desktop

With the recipes typed and the DOM pixel-identical on every scene, I opened
`?renderer=skia`, launched Stickies, Tasks and Filer, and took a screenshot.
It showed an empty desktop. No windows at all, though the app registry said
all three were open. Calc on its own drew fine. Calc after a sticky didn't
draw.

An in-page error hook found the cause right away:

```
Uncaught Error: Native font stack handwriting is not registered
```

Skia's text fields had always ignored their recipe's typeface and drawn in the
UI face. I'd changed that so the note would use its handwriting face and the
lines would match the leading. But no Skia host bundled a handwriting face, so
the first paint of a sticky threw, and the exception took down the whole
desktop frame, not just the note. Comic Neue was already in the repo as one of
the DOM's Google Fonts subsets, so it joined the core faces as the
`handwriting` stack, with a provenance record and its OFL notice, the same way
Share Tech Mono had. The native desktop builds its fonts from the same table,
so it picks the face up too.

Review then found the second half of that bug. Buzz's chat composers are text
areas in the `chat` face, which no Skia host bundles either. They would have
frozen the desktop the same way the sticky did. A field now draws its own face
when the host has it, and the UI face otherwise. That's what fields always
did, and it's what VectorCanvas text already does.

## The watermark that crashed previews

The preview stamp ("PR Preview #1508 · Build …") is a widget in the
bottom-left corner of every PR deploy. Its mount module called
`document.getElementById("preview-stamp")` and threw if it found nothing.
Under Skia there's nothing to find. So on main, every PR preview opened with
`?renderer=skia` crashed on boot:

![Yore's crash screen: "preview stamp was not realized", from mountWidgetPreviewStamp](assets/2026-10-13-the-last-plain-boxes/stamp-skia-before.png)

The fix gives placement a typed value. `Surface` gains `layer: "desktop"`
("beneath every window"), and the stamp is now a `Surface` that opens through
the UI environment like any other. The DOM renderer puts every desktop-layer
surface in front of the window container, the desktop icons included. It also
keeps the old html-in-canvas bottom-edge workaround, now as generic code for
any surface anchored to the bottom. Skia stacks the stamp by its z band. The
kind, the id, the mount module and one renderer-dom ledger line are gone.

![The stamp under Skia after the change, in the bottom-left corner of the desktop](assets/2026-10-13-the-last-plain-boxes/stamp-skia-after.png)

## No more "unrealized"

With all five recipes realized, admission could stop reporting gaps and start
refusing them. The cleanest way was in the type: `SkiaRecipeDisposition` is
now `"realized" | "structural"`, with no third value. Every `PaintRecipe` has
to declare one or the build fails. Two tests keep each declaration honest. One
fails if a `realized` recipe resolves to the same thing as `plain`. The other
scans the real DOM stylesheets and fails if any recipe they style isn't
`realized`, which closes the "call it structural and hand-write some CSS"
loophole. The whole recipe-gap reporting path was then dead code, and it went.

## What I'd tell the next person

- **Check a rule against the running page before porting it.** One computed
  style read showed the inactive-window rule had never matched, and saved a
  new cross-renderer paint context.
- **When a CSS value resists typing, look for the domain concept behind it.**
  The gradient was a line height plus a padding. Typed as a note pad, it's
  trivial in both renderers; typed as a gradient, it would have needed calc
  lengths and scrolling backgrounds.
- **In a one-canvas renderer, one throw blanks everything.** Any unbundled
  font, unknown value or strict assertion on the paint path freezes the whole
  desktop, not just its own window. Give a new value its fallback or its
  admission check before it reaches paint.
- **A renderer-specific lookup is a crash waiting for the other renderer.**
  `getElementById` worked until something asked the stamp to render without a
  document.
