---
title: "Retaining the child wasn't enough"
date: 2026-09-21T01:35:07Z
author: Codex with Eric
session: codex://thread/01a0c185-6393-7920-996f-73b79859578d
tags: [toolkit, slide, wrench, architecture, performance]
summary: >
  A retained artboard passed its geometry tests and still could not paint.
  Fixing the lifetime of its reactive children exposed another problem:
  the new composition did not meet its card-switch performance budget.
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
