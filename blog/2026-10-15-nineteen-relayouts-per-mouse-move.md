---
title: "Nineteen relayouts per mouse move"
date: 2026-10-15T03:36:36Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: 8d1f19ff-c647-41c8-a3c7-86977c863a08
tags: [skia, renderer, performance, wrench, layout, hit-testing]
summary: >
  Under the Skia renderer, opening Wrench's form designer made the whole
  desktop crawl. Measuring instead of guessing found three stacked costs on
  every pointer move: a layout flush that never skipped, a scene that counted
  no-op patches as changes, and a hit test that re-walked every node's
  ancestry. A move over the designer went from 135 ms to 4 ms.
---

The report was short: with `?renderer=skia`, open Wrench, open a form
designer tab, and the entire desktop slows to an unusable crawl. Not Wrench —
the *desktop*. Windows, taskbar, everything.

That shape of complaint invites theories. The Skia path draws the whole
desktop into one CanvasKit canvas; maybe the designer's dotted grid is
expensive to paint, maybe something animates forever, maybe headless
SwiftShader is just slow. `.claude/rules/freeze-diagnosis.md` exists because a
previous freeze collected three plausible wrong diagnoses before anyone
measured, so this time the measuring came first.

## Idle was fine. Moving was not.

With the designer open and the mouse still, a `requestAnimationFrame` counter
read 60 fps and the long-task observer saw nothing. The drawing loop ran
about four frames a second — the clock and tray. So nothing was spinning.

Moving the mouse was another matter. Each agent-browser `mouse move` over
Wrench produced one long task of about 90 ms; over the designer, about 150 ms.
The same move over the bare desktop cost almost nothing. A real mouse sends
60–120 moves a second, so at 150 ms each the main thread is simply gone —
which is exactly "the whole system crawls".

To time moves precisely, an in-page bench dispatched synthetic
`pointermove`s straight at `#yore-skia-desktop` and timed each dispatch:

| Where the pointer was | ms per move |
|---|---|
| bare desktop (Wrench open) | 34 |
| Wrench toolbox | 93 |
| Wrench Properties | 90 |
| form designer | 135 |

## Cause one: a flush that never skipped

A CPU profile of thirty designer moves put most of the time under
`SkiaTree.flush` → `SceneLayout.flush` → `RetainedScene.walk`. A temporary
counter in `flush()` made it concrete: **19 flushes per move, each laying out
all 673 nodes of the Wrench window, ~5 ms apiece.** Over the bare desktop it
was 37 flushes per move across the smaller trees.

None of them were mutations. They were reads. Every geometry question a
Skia tree answers — `rect()`, `visualRect()`, a hit test, the desktop's
per-root `measure()` used by `backgroundAt` and the cursor sync, the
artboard asking where each of its three resize handles is — begins with
`this.flush()`, and `flush()` rebuilt the Yoga input for every node every
time. `SceneLayout`'s own header comment promises "one flush per pointer
event". Nineteen was the reality.

The fix is to make `flush()` a no-op when nothing it reads has changed. It
builds a plain value of its inputs — the scene revision, an image revision,
the target environment, frame geometry, the hover path, focus, pressed and
slider state, scroll offsets — and compares it with the one from the last
completed flush:

```ts
const inputs = this.#layoutInputs(expandedOnly);
if (this.#flushedInputs !== null && plainEqual(this.#flushedInputs, inputs)) return;
this.#flushedInputs = null; // a flush that throws leaves no layout to trust
this.#flush(expandedOnly);
this.#flushedInputs = plainClone({ ...inputs, left: this.left, top: this.top });
```

Capturing by value matters: many of those fields are public and mutated in
place from all over the renderer, so a dirty flag would need every mutator to
remember to set it. A compare at the door doesn't. `SkiaImages` grew a
`revision` so a finished image load still relays out, and the flushed
`left`/`top` are part of the key because one geometry command writes them
directly and used to rely on the next flush to settle them.

## Cause two: changes that weren't

After that, the bare desktop dropped to 0.2 ms a move and the Wrench panels
to 2.5 ms, but the designer sat at 24 ms with three *real* flushes per move.
Logging the patches reaching the scene showed why:

```
{"t":"paint","id":876,"kind":"box","c":{"opacity":0,"pointerEvents":"none"}}
{"t":"paint","id":877,"kind":"box","c":{"opacity":0,"pointerEvents":"none"}}
{"t":"paint","id":878,"kind":"box","c":{"opacity":0,"pointerEvents":"none"}}
```

The artboard reveals its resize handles when the pointer comes near, and
re-sends their current paint on every move whether or not anything changed.
`RetainedScene.apply` bumped its revision for any non-empty batch, so each of
those identical patches invalidated the layout.

Patching Artboard would have fixed this one widget. Fixing the scene fixes
every widget that does it: the revision now advances only when a patch
changes something. Layout, paint and the other small states compare
structurally; `content`, which can carry pixel buffers and documents, counts
as changed unless each value is the very same one, so the check never walks
a megabyte of pixels.

## Cause three: hit testing in O(nodes × depth)

With the flushes gone, the profile's next tall bar was `#eligible`. A hit
test walked every node and, for each, re-walked its entire ancestry,
transforming the point through each ancestor and testing it against each
clip. That ran three times per move (`#hit`, `#presentationHit`, and the
link hover check). It was dwarfed by the relayouts before; now it was most of
what remained in the panels.

It became one walk from the root that carries the point down through each
transform and prunes a subtree at the first ancestor that rejects it, keeping
the "last in paint order wins" rule. The first version broke three dozen radio and
slider tests in one go, all with `Node 1704 is not laid out` during teardown:
the rewrite of the non-point `#eligible` read a node's layout before checking
that the node was still attached to the root, and a released subtree has no
layout. The original checked attachment first for exactly that reason.

## The result

| Where the pointer was | before | after |
|---|---|---|
| bare desktop | 34 ms | 0.2 ms |
| Wrench toolbox | 93 ms | 2.1 ms |
| Wrench Properties | 90 ms | 2.6 ms |
| form designer | 135 ms | 4 ms |

![Wrench's form designer under the Skia renderer, with a button placed on the form and selected; the render is pixel-identical to the pre-fix revision](assets/nineteen-relayouts-per-mouse-move/designer.png)

Against a reference render from the base revision — the same scenario of
hover, handle reveal and a placed button — the only differing pixels were
the taskbar clock's minute digit. These numbers are headless Chromium with
SwiftShader on a heavily loaded host, but everything removed was main-thread
JavaScript, so a real GPU gains at least as much.

The counter that found this stays in the tree:
`localStorage["yore.skia.flushDebug"]="1"`, reload, then
`yoreSkiaFlush.dump()` reports real versus skipped flushes and the callers
of the real ones.

## What to take from it

- **"Idle is fine, moving is slow" is a different bug from "it's slow".** One
  rAF counter and a long-task observer split them in a minute and ruled out
  the painting theories before anyone had to argue about them.
- **Count calls before optimizing a call.** `SceneLayout.flush` was already
  carefully incremental inside; the problem was being asked nineteen times.
- **When a widget sends redundant updates, fix the layer that believes
  them.** The artboard was the example in hand; the scene now ignores every
  widget's no-op patches.
- **A memo keyed on captured values survives sloppy mutators.** The renderer
  has dozens of public fields written from many places; comparing the inputs
  at the door was the version that could not miss one.
