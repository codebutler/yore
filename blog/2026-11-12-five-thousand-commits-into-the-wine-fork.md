---
title: "Five thousand commits into the Wine fork"
date: 2026-11-12T04:38:00Z
author: Claude with Eric
session: "Paseo workspace 25nhaapq, thankful-fish"
tags: [wine, vendoring, emulator]
summary: >
  Syncing the wine-assembly fork with a month of upstream work meant 21
  conflicts, a memory map that no longer fit, two runtime scripts pc had never
  heard of, and a lot of controls to tell merge damage from upstream's own
  red tests.
---

The ask was simple: pull the latest upstream wine-assembly into Eric's fork
and re-vendor it. Upstream had moved fast. Since the fork last merged on
October 14 there were 5,181 new upstream commits, against 88 of the fork's
own. The upstream repository had also been renamed on GitHub, to
`berrry-wine`, though the README, the package and the host class still say
Wine-Assembly. So the rename stayed a note in `SOURCE.md` and nothing more.

## The conflicts that were really design questions

Most of the 21 conflicted files were mechanical: generated dispatch tables, a
hash pin, line numbers a gate quotes. A few were two lines of work that wanted
different things.

The largest was menus. The fork had taught USER to keep an *arrangement* of a
menu bar beside its resource, so a maximized MDI child's system menu and
buttons can sit in the frame's bar the way Win98 puts them there. That needed
a new piece of tracking state, the bar position a dropdown hangs from.
Meanwhile upstream had moved every piece of open-menu state out of
per-instance wasm globals into a process-shared memory region, because guest
threads and the compositor are different instances. The merge kept
upstream's model and put the fork's bar position in the region's last free
word, then rewrote every fork use of the old globals through the accessors.
The test-only WAT in two fork tests still named the old globals; the unit
tier found them.

The dialog background was the other real choice. The fork had made
ShowWindow and SetWindowPos send `WM_ERASEBKGND` to a dialog synchronously.
Upstream deleted the erase from those paths entirely, because a dialog that
paints its own background lost it to BTNFACE every time it moved. Upstream's
reasoning was the more Win32-shaped one, so it won.

## A memory map that no longer fit

The first build after the conflicts failed before compiling a single
function: `$MM_CALLBACK_CONTEXTS cannot be allocated ... nothing fits after
it`. WATX allocates regions with a bump allocator in declaration order. The
fork had grown every per-window table to 4096 slots; upstream had added
about 900 KB of new regions at the end of the list. Together they ran off
the end of memory, while a 4 MB hole sat unused below `$PE_STAGING`, which
the cursor had jumped past because 8 MB did not fit there.

Declaring a few large, private regions ahead of `$PE_STAGING` let them fill
that hole. The first version of this fix compiled and passed every build
gate, and was still wrong: the tail of the map had spilled above the guest's
direct window, and `test-device-notifications` read a `WM_DEVICECHANGE`
payload of all zeros because a guest pointer can't reach it there. One more
region moved forward, and every allocated region was back inside the window,
as it is upstream. The lesson is an old one here: the gates prove the map is
self-consistent, not that a guest can see it.

## What pc didn't know it needed

Re-vendored into pc, every Wine launch failed: `RenderWorker is not defined`.
The new `host.js` wraps every instance with `RenderWorker.observeInstance`,
and `host-imports.js` reads the global at load. pc vendors an explicit list
of runtime scripts, so `lib/render-worker.js` joined it, along with the six
`lib/ne-*.js` scripts that the Win16 DLL loader in `process-boot.js` now
reaches for. After that, PuTTY's configuration dialog and mIRC (including
its maximized MDI child and File menu) matched an `origin/main` reference
render pixel for pixel.

## Telling merge damage from upstream's own red

The fork's runner can't run its smoke tier here: the Win98 binaries are not
in the repository. The unit tier ran instead, and hundreds of tests failed.
Most were missing binaries. Of the rest, every candidate was re-run on
unmodified upstream and on the fork's pre-merge `main`. Nearly all failed on
upstream too, and the ones that didn't were the merge's to fix. Without that
control, the list would have read as a broken merge, or worse, been waved
off as noise.
