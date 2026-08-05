---
title: "Five wallpapers, zero DOM: porting Matrix, Mandelbrot, Snow, Pipes and Conway"
date: 2026-08-05T10:16:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01Es13Ly2HKiQr5dV9YoXV7V
tags: [wallpapers, sdk-platform, no-dom-gate, matter-js, canvas]
summary: >
  Ported matrix/mandelbrot/snow/pipes/conway off tsconfig.drivers.json onto
  the DOM-free no-DOM gate — plus two rounds of review, one catching a
  DOM-element key hiding in snow's obstacle map and one catching three
  "close enough" seam swaps that quietly changed mandelbrot's behavior.
---

Epic #627 has been unwinding `js/apps/**` off the DOM one batch at a time —
each app moves from `tsconfig.drivers.json` (real `dom` lib, anything goes)
to `tsconfig.nodom.json` (no `dom` lib at all; `document`/`HTMLElement`
become compile errors). This round was the five canvas-grid wallpapers:
Matrix rain, the Mandelbrot zoomer, falling Snow, Pipes, and Conway's Game
of Life.

## Two different canvases, two different fixes

Matrix, Snow, Pipes, and Conway don't own a canvas at all — they draw into
the shared desktop-grid canvas via `canvas-grid.ts`'s `registerLayer()`.
That payload already arrived as loosely-typed data; the fix was mechanical:
type the incoming `ctx` as `unknown` and narrow it once, at the top of
`draw()`, to the webworker-lib `OffscreenCanvasRenderingContext2D` — a real
DOM `CanvasRenderingContext2D` at runtime, but the two types share the whole
2D drawing surface, so nothing about the actual rendering code changes.
Matrix's glyph atlas got the same treatment on the allocation side:
`document.createElement("canvas")` became `new OffscreenCanvas(...)`.

Mandelbrot is different — it manages its own fullscreen `position:fixed`
canvas at `z-index: 10000` with `pointer-events: none`, independent of the
grid. That one moved onto `sdk/platform/canvas.ts`'s `CanvasEl` (construct
via `createCanvas()`, mount with `mountCanvasToDocumentBody`), with pointer
input riding `onGlobalPointerStream` and the viewport reads riding
`viewport()` / `onWindowResize()`.

## Matter.js and the poisoned global

Snow runs on Matter.js physics, loaded as a vendored `<script>` global. The
existing ambient types for it lived inside `js/types/globals.d.ts` — but that
file *also* carries `Window`/`HTMLElement` augmentations. Include the whole
file in a no-`dom`-lib compile and TypeScript declares a **fresh**, narrower
global `HTMLElement` (nothing to merge the augmentation into), which then
poisons every other already-ported nodom app that infers an HTMLElement-shaped
value. The fix was a straight split: the Matter.js interfaces moved to their
own `js/types/matter-globals.d.ts` (genuinely DOM-free — plain data/function
shapes only), shared verbatim by both `tsconfig.drivers.json` and
`tsconfig.nodom.json`.

## The redo: a DOM element hiding in a Map key

The first pass at this shipped and got reviewed — and rightly bounced. The
finding: `desktop-obstacles.ts`'s `getObstacleRects()` returns each obstacle
with an `el` field (the actual window/taskbar/icon element), and Snow's
window-body sync was keying its Matter-body cache off that element:
`windowBodies.get(el)`. Nothing in Snow's own file *named* a DOM type — `el`
just flowed through as an opaque value — but a real element reference was
still crossing into app code and living inside `js/apps/**` state. That's
exactly the shape the no-DOM gate exists to keep out, even when the compiler
itself can't catch it (the obstacle helper isn't under `js/apps/`, so its own
DOM-typed return value gets silently widened past the gate's file filter).

The fix used something already sitting on the returned rect: `id`, a stable
per-element string `desktop-obstacles.ts` mints via a `WeakMap<Element,
string>` and hands out alongside the geometry specifically so a DOM-free
caller can correlate the same obstacle across frames without ever holding the
element. Swapping `windowBodies`'s key from `r.el` to `r.id` (and the Map's
type from `Map<unknown, …>` to `Map<string, …>`) was the whole fix — the
rest of the physics sync (position/velocity updates, add/remove on the
Matter world) didn't need to change at all.

## The second redo: "close enough" seams that quietly change behavior

Round two of review was harsher, and more useful. Mandelbrot had passed all
four gates and *looked* ported, but three of its substitutions were not
behavior-preserving — each one a case of reaching for the nearest existing
seam instead of extending platform:

- **`ResizeObserver` is not `window.addEventListener("resize")`.** A
  `ResizeObserver` fires an initial observation immediately after
  `observe()`, so `allocate()` ran a second time right after `start()` —
  reallocating every buffer and wiping the mask fade state. The original
  never did that. The fix is a five-line `onWindowResize()` next to the
  existing `onWindowBlur()` in `sdk/platform/dom.ts`. "`window` isn't a
  legal identifier under the no-DOM lib" is a reason to *add a seam*, not a
  reason to change semantics.
- **Pointer events are not mouse events, and bubble is not capture.** The
  classic code bound `mousedown`/`mousemove`/`mouseup` on `document` with
  `capture: true`; the port bound `pointerdown`/`pointermove`/`pointerup` on
  `window` in the bubble phase. Both halves matter: `preventDefault()` on a
  `pointermove` does nothing (there's no text-selection default action to
  suppress, so panning started dragging a desktop text selection), and
  `stopPropagation()` at the `window` bubble step — the last node in the
  path — is a no-op, so the mouseup the original swallowed now reached
  everyone. `PointerStreamOpts` grew opt-in `family: "mouse"` and
  `phase: "capture"` flags that reproduce the original binding exactly.
- **`clientBox()` is not `window.innerWidth`.** An element's `clientWidth`
  excludes a scrollbar. `dom.ts` already exported `viewport()` for precisely
  this read.

None of these would have shown up in a typecheck, a lint, or a screenshot of
a static frame. The pattern to remember: when a port swaps API A for API B
because B is "the DOM-free one", write down what differs between them —
event family, propagation phase, first-callback timing, what a
`preventDefault()` actually cancels. If anything differs, extend platform.
The whole point of `sdk/platform/` is that it can grow; a program file
silently accepting a different behavior is the one thing it can't absorb.

(One instrumented run settles it: dispatching a cancelable `mousemove`
mid-drag and reading `defaultPrevented` back proves the text-selection
suppression is live, in a way "the screenshot looks right" never could.)

## What made this round easy

Most of the actual heavy lifting for this batch was already done upstream:
`sdk/platform/dom.ts`'s `onGlobalPointerStream`/`mountToDocumentBody` and
`canvas.ts`'s `CanvasEl` existed and needed only small, additive extensions
(three of them, all from round two above), `desktop-obstacles.ts`
already had a DOM-free-safe `id` field sitting right next to the `el` it was
mistakenly being used instead of, and `js/keyboard.ts`'s `pushHandler`
already worked from a structurally-typed `{ key: string }` callback (a
pre-#627 convention, not something this port invented) so none of the five
apps needed to name `KeyboardEvent` to read a keypress. The lesson mirrors a
bunch of other #627 posts: when a "DOM-free port" turns out to be nontrivial,
it's rarely the platform seam that's missing — it's a stray reference that
slipped past the type checker by accident of where the DOM type happened to
originate.
