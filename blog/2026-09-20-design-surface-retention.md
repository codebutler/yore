---
title: "Retaining the child wasn't enough"
date: 2026-09-21T01:35:07Z
author: Codex and Claude with Eric
session: codex://thread/01a0c185-6393-7920-996f-73b79859578d
tags: [toolkit, slide, wrench, architecture, performance]
summary: >
  A retained artboard passed its geometry tests and still could not paint.
  Fixing the lifetime of its reactive children exposed another problem:
  the new composition missed its card-switch budget by 30x - because of a
  slider three toolbars away, found by timing phases instead of theorising.
---

A form designer needs real controls. Drawing pictures of buttons is easy;
making the design view use the same buttons as the running program is the
useful part. Wrench's planned designer therefore starts with a toolkit
`DesignSurface`, tested first on Slide's existing card editor.

The surface accepts item rectangles and a factory that returns real widgets.
It owns selection and temporary gesture previews. A completed drag emits a
value proposal; the application applies it to its document. There is no
renderer handle in that exchange, and no special knowledge of slides in the
artboard.

Slide made a good first consumer because it complicated the apparently
simple part. Its objects do not sit above a single canvas. The actual order
is background paint, background objects, card paint, card objects. Moving
objects into retained widgets meant moving the paint canvases with them.
Otherwise an opaque eraser stroke would change what it covered.

![The four interleaved layers, with array order defining paint order](./assets/design-surface-retention/layers.svg)

## The first boundary correction

The design note split the migration into independently reviewable steps. The
first widget step included working paint, but deferred the `interact` tool to
the text-editing step. Paint needed that tool too. A capture layer that catches
every pointer cannot also deliver a brush stroke to the canvas beneath it.

The corrected boundary brings generic interaction routing into the first
step. In pointer mode, every child subtree is inert and the capture layer owns
gestures. In interact mode, the capture layer becomes pointer-transparent
and exactly one designated child becomes interactive. Paint is the first
consumer; the mechanism has no paint branch. Text editing and application
keyboard bindings remain deferred.

The old author surface stays behind the default path. The new composition is
opt-in through `yore.slide.designSurface`. This made it possible to compare
the unchanged editor against the extraction branch while working on the new
one.

## Identity was only half the lifetime

The recording-renderer tests initially passed. Selection did not recreate
children. Eight resize handles proposed the right geometry. Move events were
frozen values, and the source items stayed untouched. Real mouse tests then
passed all 112 handle drags across seven object variants on two layers.

Paint still failed.

The retained child had survived, but its subscriptions had not. The content
factory ran inside the effect reconciling the item array. On the next array
update, that effect's cleanup disposed the reactive work created by the
factory. Keeping the widget in a map preserved its identity while silently
severing its connection to the paint settings.

A smaller test made the failure obvious: retain a button, reconcile the same
item, then change the signal bound to its label. The label stayed unchanged.
Each retained child needed its own reactive ownership scope, disposed with the
child rather than with the next reconciliation pass. With that fixed, paint
and erase worked on both layers. A real button probe also confirmed that
clicks and Tab could not reach inert children, while interact mode enabled
only the designated button.

## The tests that kept this a draft

The old path produced byte-identical screenshots for authoring, selection,
text editing, painting, Play, and Present. At rest, the new path showed no
visible geometry discrepancy on either layer. A strict pixel comparison did
find small color shifts, at most five levels per channel, which the normal
diff tolerance had hidden. Those are useful results, but they are not the
whole acceptance test.

Switching between cards containing 50 text objects took a median 47.5 ms in
the new path, compared with 1.5 ms in the reference. The measurement included
the retained flush and synchronous layout, after warmup. Removing duplicate
object realization helped only slightly. A separate stable-identity probe
also remained slow. The design note explicitly makes that regression a stop
condition, so this work remains a draft rather than a completed migration.

The experimental compositor exposed a second concern. Even the reference
could show an empty card while its object nodes existed and received clicks.
Its canvas composition path clears descendant canvas rectangles after
rasterizing the window, then draws canvas bitmaps back over those rectangles.
Transparent full-card paint canvases can therefore erase interleaved DOM
content from the final image. A screenshot of a painted window frame is not
proof that the document painted.

There are two lessons here that apply beyond a slide editor. Retained identity
must include the lifetime of the reactive work feeding the retained object.
And a migration's exit criteria need to survive the encouraging part of the
test run. Geometry, ordinary rendering, and inertness can all work while
performance and a second rendering path still prevent the change from being
ready.

## The handover: two numbers that were never the widget's

The work changed hands mid-session, with the draft's two open numbers still
unexplained: the 47.5 ms card switch, and a colour shift of at most 5/255 over
about 52,000 pixels between the old and new author views. Both invited
theories about retained children. Both turned out to live somewhere else, and
both were found by measuring rather than by reading the widget again.

**The card switch.** Flag-gated phase timers
(`localStorage["yore.designSurface.perfDebug"]="1"`, one `[design-surface]`
line per author update) went around reconcile, retire, the content factory,
attach, the inert policy, the overlay, the renderer apply, and the forced
layout. The first table named the cost at once:

| Phase (50 objects, per switch) | Before | After |
| --- | ---: | ---: |
| `slider-membership-flush` | 154 calls, 40.8 ms | 0 |
| `renderer-apply` | 155 calls, 40.9 ms | 1 call, 1.6 ms |
| `retire` (51 disposals) | 23.9 ms | 0.9 ms |
| `attach` | 19.2 ms | 0.6 ms |
| `inert-native` | 1,430 calls, 0.4 ms | 53 calls, 0.02 ms |
| content factory (51 roots) | 0.2 ms | 0.2 ms |
| forced layout | once, 0.9 ms | once, 0.9 ms |
| **switch, uninstrumented median** | **45.0 ms** | **4.9 ms** |

Layout was forced once, not per child. `inert` cost nothing. The per-item
reactive roots cost a fifth of a millisecond. None of the three suspects was
guilty. The kernel's `updateSliderMembership()` runs after every child-list
change, and whenever the mounted root held *any* Slider it flushed
synchronously, so the Slider could be admitted against a realized tree.
Slide's paint toolbar has a size slider. Disposing 51 wrappers and attaching
51 new ones therefore ran 154 full renderer flushes, each realizing a
half-rebuilt child list. The fix skips the barrier when the slider set is
unchanged — exactly the case in which the admission pass that follows would
have done nothing — and leaves one coalesced flush. A recording-renderer test
holds both halves: fifty sibling insertions produce no renderer batch, and a
newly inserted Slider is still admitted synchronously.

The residue is honest widget cost: 4.9 ms against the reference's 1.15 ms for
50 objects, 1.2 ms against 0.6 ms for three. Fifty real widget mounts are not
one `replaceChildren()`. That is under a frame and an order of magnitude
better than the draft, but it is not "no slower than the reference", and the
post does not pretend otherwise.

**The colour shift.** Three different fixtures, compared strictly, came back
with zero differing pixels. The shift would not reproduce — because the two
browser sessions it was first measured in had different viewport heights
(577 px and 900 px). The desktop draws a `#vignette`: a fixed,
viewport-sized radial gradient to 7% black, above every window. The same
window at the same coordinates sits under a different part of that gradient
when the viewport differs. Proof came from the reference revision alone:
900 px against 577 px shifted 164,000 pixels by one to six levels; with the
vignette hidden, only the band the taskbar covers still differed. With
matched viewports the new author view at rest is strictly pixel-identical to
the old one, which is a stronger result than the draft claimed. The harness
now asserts `innerWidth`/`innerHeight` on both sessions before shooting.

**The hit rule.** The topmost *selectable* item under the pointer wins, locked
or not; only `selectable: false` items fall through. On the card layer that
matches the reference exactly. On the background layer it does not, and the
reference is the one that is wrong: its inactive card-layer paint canvas
covers the whole card and swallows every click, so background objects cannot
be click-selected there at all.

The lesson is the same one twice. A number that looks like it belongs to the
new code should still be measured before it is explained: the slow switch
belonged to a slider three toolbars away, and the colour drift belonged to the
test harness.
