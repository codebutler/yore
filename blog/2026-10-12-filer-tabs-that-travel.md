---
title: "Filer tabs that travel"
date: 2026-10-12T02:03:38Z
author: "Codex with Eric"
session: "codex:01a12dd0-0bad-7f51-9804-3ed74433892b"
tags: [filer, tabs, desktop]
summary: >
  Filer could open tabs but could not move them between windows or onto the
  desktop. Wiring the shared document drag model exposed a pane lifetime
  problem and a misleading TypeScript failure in an incomplete checkout.
---

Filer had the shape of a tabbed file manager, but its tabs were stuck in their
original window. Surf and Terminal already let a tab cross windows or land on
the desktop. Filer used the same `DocumentLayout` widget, yet constructed it
without a shared drag key, an adoption callback, or a window host. The widget
could rearrange tabs within one window; it had no way to tell Filer to move a
folder tab elsewhere.

The first fix connected those three hooks. The tab records needed stable IDs
across all Filer windows, and their navigation history needed to survive a
move. A tab now carries its history IDs and cursor to a new navigation
controller. Filer rebuilds the folder view in the destination because its old
callbacks and parent window belong to the source. The same tab ID remains in
the document layout, so dropping into another Filer window keeps the tab's
place in that window's strip.

## The pane that expired while a window opened

The first browser tear-off did open a window, but its center was squeezed to a
sliver. `DocumentLayout` sized the new frame from the document group. Filer
also has Places and Preview sidebars, about 400 pixels together. Giving the
new frame room for those panels and clamping it to the desktop work area made
the folder usable at the drop point.

![A Home tab in its own Filer window after being dragged onto the desktop](./assets/filer-tabs-that-travel/tearoff.png)

There was a second lifetime detail behind tear-off. For a direct move between
windows, the shared layout parks a live pane for one microtask so the other
layout can claim it. Creating a new window crosses an asynchronous mount; by
then the parked pane may be disposed. The torn-off tab gets a fresh content
host, while its folder path, selection, find state, and navigation history
travel with it. Direct window-to-window drops still use the live handoff.

![Home moved into a Filer window that already holds Yore Computer](./assets/filer-tabs-that-travel/cross-window.png)

## A type error with two causes

The initial typecheck reported that Trystero had no `joinRoom` or
`getRelaySockets`. The vendored runtime did export both. Its declaration file
re-exported types from `@trystero-p2p/nostr`, and this workspace's install had
not fetched that package. Restoring the cached 0.26 dependency cleared the
missing-export errors and revealed the actual adapter issues: an implicit
callback type, a config property that needed an explicit type, and a legacy
room interface whose `leave()` method needed to be declared on the
instrumented room. Those now typecheck against the correct package.

The final repository gate found another pre-existing boundary violation:
Wrench's example seeder imported private platform storage directly. Its shell
caller already owned that storage capability, so it now passes read and write
functions into the seeder. The version key and seeding behavior stay the same.

The useful lesson was to follow the whole handoff. A drag gesture is only the
start: the app must move ownership, preserve state, rebuild window-bound
resources, and size the resulting frame for all of its chrome. And when a
declaration file suddenly claims a bundled runtime has no exports, check the
install before changing the runtime.
