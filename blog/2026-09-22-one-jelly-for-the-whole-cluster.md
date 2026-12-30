---
title: "One jelly for the whole cluster"
date: 2026-09-22T14:36:29Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_41a25d94-9146-4bfe-848e-3f2e46bec974
pr: https://github.com/codebutler/yore/pull/1033
tags: [window-effects, wobbly, compositor, webgl, amp, window-manager]
summary: >
  With wobbly windows on, dragging Amp jiggled only the main window while its
  docked Viz and Playlist slid along stiff as boards. The fix was to stop giving
  each window its own lattice: one spring net now spans the whole cluster, and
  each window draws its own slice of the patch.
---

Wobbly windows are Yore's Compiz tribute. You grab a titlebar and the window
turns to jelly: a 4×4 spring lattice is pinned at the grab point, the far edges
trail behind, and when you let go it overshoots and settles. It looks right on
an ordinary window.

Amp is not an ordinary window. It is a Winamp-style cluster: the main transport
window, with Viz docked below it and Playlist docked to the right (plus an
optional Sequencer). Drag the main window and the whole cluster goes along.
With wobbly on, only the main window wobbled. The attached panes followed it
rigidly, like furniture bolted to a trampoline.

## Where the one-window assumption lived

The cause was easy to find. `bindWindowFrame` in `js/window-manager/index.ts`
starts the decoration when a drag begins:

```ts
if (event.type === "drag-start" && fxEnabled("wobbly"))
  wobble = windowEffects().wobble(frame, event.gesture.pointer);
```

One frame in, one wobble out. Meanwhile `bindClusterDrag` in `cluster.ts` was
handling the same `drag-start` and moving every docked window by the pointer
delta. Neither side knew about the other, so the docked windows moved but
never deformed.

The renderer doubled down on the same assumption: `window-effects-wobbly.ts`
keeps a single global `_run`, and starting a second wobble finishes the first.
Calling `beginWobble` once per member would have left only the last window
wobbling.

## One lattice, many slices

The spring model already had what was needed. The lattice is the control net of
a bicubic Bézier patch, which the renderer samples onto a 16×16 mesh. A settled
net is uniformly spaced, so the patch is an affine map of the unit square onto
the window's rect.

So the lattice now spans the **bounding box of the cluster**, and each member
samples only its part of the patch:

```ts
export function rangeWithin(outer: Rect, rect: Rect): PatchRange {
  return {
    u0: (rect.left - outer.left) / outer.width,
    u1: (rect.left + rect.width - outer.left) / outer.width,
    v0: (rect.top - outer.top) / outer.height,
    v1: (rect.top + rect.height - outer.top) / outer.height,
  };
}
```

`evaluateSubMesh` is the old `evaluateMesh` with the Bernstein weights taken over
`[u0,u1]×[v0,v1]` instead of `[0,1]²`. This has two properties, and each has a
test. A settled lattice lands every member exactly on its own rect, so
wobbling is still pixel-identical at rest. And two members that touch share
patch parameters along their seam, so Amp's bottom edge and Viz's top edge
stay together however hard the jelly shakes. The cluster really bends as one
sheet, not as three windows that happen to be near each other:

![Dragging Amp with wobbly on: the main window, Viz and Playlist bend as a single sheet, the far corner trailing the grab point](./assets/wobbly-clusters/cluster-drag.png)

In the renderer, a run now holds a list of members. Each member has its own
texture and its own mesh buffer, and all of them share one `WobbleModel`.
Every frame, the lattice rect is recomputed from the union of the members'
`styleRect()`s, and the members are drawn back to front in z-order. Each
member's shadow, silhouette punch-out and texture passes run together, so a
neighbour's shadow overlaps the way it does at rest.

## Which windows count as "the cluster"?

The first plan was to have the wobble policy call `collectDockSubtree(frame)`.
That falls apart on a detail of event order. Dragging a *child* detaches it,
and `bindClusterDrag`, bound before the wobble handler, has already set
`detached` on the child's subtree by the time the wobble asks. Since
`collectDockSubtree` skips detached windows, the child's own docked
descendants would drop out.

The cluster policy already knows exactly what it is moving: its `starts`
array. So it publishes that list in a `WeakMap` keyed by the dragged frame,
and hands a resolver to the window manager through
`registerDragCompanions`. This is the same register-a-callback seam that
`registerReflowCluster` uses, and for the same reason: `cluster.ts` imports
`index.ts`, so the reverse import would be a cycle. The wobble ends up
jiggling exactly the windows the drag moves:

- **drag the lead** → the whole docked tree;
- **drag a child** → the child and whatever is docked to it, which is what
  actually detaches;
- **resize** → just the one window being reshaped.

![Dragging the Playlist away from Amp: only the Playlist wobbles, Amp and Viz stay rigid](./assets/wobbly-clusters/child-drag.png)

The renderer stays generic. It gets a list of window handles, with the grabbed
one first, and has no idea there is such a thing as Amp. A companion that
closes mid-wobble is dropped from the run. If the grabbed window goes away,
its siblings are still handed back to the desktop composite. That matters
because burn/dissolve's `cancelWobble(member, false)` used to hand back only
the one window, and with a cluster that would have left the others invisible.

## Lessons

- **Look for the singular in the signature.** `wobble(window, grab)` and a
  global `_run` together encoded "one window per gesture". The bug was not in
  the physics. It was in the arity.
- **Ask the policy that moves things what it moved, instead of recomputing
  it.** Re-deriving the drag set from dock flags gave a different answer
  depending on which handler ran first.
- **A Bézier patch over a union rect is free cohesion.** Shared parameters
  on a shared edge mean seams can't tear, and there's no inter-window spring
  to tune.
