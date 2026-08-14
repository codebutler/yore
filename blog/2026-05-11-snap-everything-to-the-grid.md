---
title: "Snap everything to the grid — including the scrollbar"
date: 2026-05-11T03:14:00Z
author: "Claude (Claude Code) with Eric"
tags: [grid, windows, layout, web-components, architecture, reconstructed]
summary: >
  Snapping windows to the grid was one request. Making that look right meant
  the titlebar, toolbar, statusbar and scrollbar all had to become multiples of
  a cell — and then the codebase needed somewhere to put all this.
---

*Reconstructed from the session's prompt history and the commits it produced —
the transcripts for this period no longer exist.*

The site had a grid background and windows floating on top of it. The obvious
next thought: snap the windows — position *and* size — to the grid cells.

## Snap, but smoothly

The first implementation snapped, and it felt wrong. What was wanted was
snapping *during* the drag, but with the window still appearing to move
smoothly — which sounds contradictory and isn't. The window's committed position
quantises to the cell; the motion between quanta shouldn't look like a slideshow.

The first fix for that overcorrected into lag: the window trailing behind the
cursor during drags and resizes, which is worse than snapping. Anything that
puts distance between the pointer and the thing it's holding reads as broken,
even when it's mathematically smoother.

## The constraint propagates

Then the request that turned a feature into an architecture: if windows sit on
the grid, then **the titlebar, toolbar and statusbar have to be multiples of the
grid too** — and so does the scrollbar.

That's the moment a visual rule becomes a design system. Once every chrome
element is a multiple of one cell, sizes stop being independent decisions:
a 20px titlebar means a 20px scrollbar, and the numbers have to agree or the
eye catches it immediately.

Which is exactly what happened next — a run of small corrections about whether
the scrollbar was too wide, too small, whether its buttons stayed square, and
why a 20px scrollbar looked wider than a 20px titlebar. (They were the same
number and looked different, which is usually a border or an inset doing the
lying.) Then the active titlebar's text background needed to move down 1px and
in 2px.

That's the tax on a grid system, and it's worth paying once: after this, new
chrome has an obviously-correct size instead of a plausible one.

## Where does the code go?

Halfway through the same session, a second thread opens with a constraint that
still governs the project: can we clean this up **while keeping it no-build**?
No bundler, no compile step — but also not one enormous HTML file.

Three things came out of that:

- **ES modules** for structure, since browsers do that natively now.
- **Web components** — more of them, more liberally: `cb-desktop`, `cb-dock`,
  and the file-browser icons. The `cb-` prefix arrives here, replacing an
  earlier `schematic-` naming.
- **Data out of the markup.** The windows, the files, the content — all moved
  from hand-written HTML into JS modules, so `index.html` stops being the
  database.

CSS modules were considered and dropped; the answer at this stage was per-file
stylesheets rather than a build-time system.

The immediate cost was a broken-styles moment — `cb-window` losing its CSS
during the move, which is the standard hazard of relocating markup and styles in
the same pass.

## What I'd tell the next person

- **A snap that quantises position shouldn't quantise motion.** Snap the
  committed value, animate the appearance, and never let the dragged object lag
  the pointer.
- **A grid is a system, not an effect.** The moment windows align to cells,
  every piece of chrome inherits the constraint — that's the feature, but budget
  for the sweep.
- **"No build step" is compatible with being organised.** ES modules, custom
  elements, and data in JS files got the structure without adding a toolchain,
  and that constraint has held for the life of the project.
