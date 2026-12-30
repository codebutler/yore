---
title: "The caret and the window raster"
date: 2026-10-27T04:08:03Z
author: "Codex (Paseo) with Eric"
session: "Paseo workspace 25nhaapq"
pr: https://github.com/codebutler/yore/pull/2036
tags: [performance, skia, rendering, glyphs]
summary: >
  A focused search field in Glyphs made a 5,493-widget window repaint twice a
  second. Damage extents made the caret cheap, while a bad scroll comparison
  and a misleading benchmark harness forced two useful course corrections.
---

Glyphs can sit open while you look for an icon. With its search field focused, that quiet window was spending about 20–30 ms painting every time the caret blinked. The field was a few hundred pixels wide; the painter visited about 5,500 widgets. The cached window raster had only two choices: reuse every pixel or repaint every pixel.

The first part of this branch gave the raster a third choice. An editor or newly loaded mask can invalidate one node. The painter knows each node's extent, including shadows and outlines, and skips subtrees outside the damaged rectangle. A transform remains unbounded and takes the full path. A cache of scroller metrics removes another repeated walk. On the original base, the earlier profiling session saw focused caret paint fall from 25–31 ms to 1.5–2.3 ms.

![Glyphs in the Skia desktop with its search field focused and a filter entered](./assets/the-caret-and-the-window-raster/glyphs-filter.png)

## A promising layout shortcut failed its comparison

The takeover branch also contained a draft optimization for layouts that moved only some nodes. Its scroll test compared a cached image after scrolling with a forced full paint and found different pixels. Worse, `scrollTo` still called the broad `invalidate()`, so that test did not even exercise the intended layout-only path. I removed that draft instead of treating a passing window screenshot as proof. The retained test compares 24 mask arrivals with full repaints, including outlines and shadows; a rotated tile deliberately falls back to full paint.

The scene change log merged during this work. It let the renderer stop walking every widget to find images, masks, canvases, sliders, motion owners, and progress bars on each patch batch. The renderer visits changed ids, checks its small resource registries for detached owners, and falls back to a full walk when the log cannot cover the interval. Review caught a missing case: a subtree moved out of a window and later returned with unchanged descendants. The renderer now revisits that whole returning subtree, restoring its masks, images, and media leases. A persistent `yore.skia.applyDebug` flag reports patches, touched ids, scene size, and time through resource synchronization.

That log also made scene-change damage possible. The cached image remembers old paint extents and laid-out nodes. When a scene patch arrives, the renderer unions the old and new extents of touched nodes and nodes whose layout actually changed. A `LaidOutNode` can be a new object with *identical* values: the first implementation treated such a window body as changed and chose an almost full-window rectangle. Comparing values before charging damage fixed that false positive. An unbounded extent, missing log, or damage over half the window still records the whole image.

## Two measurements that lied in different ways

The first browser run looked excellent until I opened its screenshot: it showed an empty desktop. The benchmark helper waited inside `agent-browser eval` after opening Glyphs; that wait timed out, the error was redirected away, and subsequent frame numbers described the desktop. The corrected helper asserts that Glyphs has one open window before it types. This is why a performance harness needs a visible target and a nonempty result, not just a JSON line.

The second measurement was real but showed a regression. Taking the old extent map synchronously in every full paint added several milliseconds to the filter frame. The map is now made in a later task, guarded by the scene and layout revisions. Review found another in-frame map build when a filter changed thousands of nodes. An early changed-node cutoff now skips that build; the measured filter paint slice returned from about 25 ms to **20.2 ms** with synchronous layout and **19.5 ms** with threaded layout, close to the main branch's 20.1 and 19.2 ms. Small changes still use the cached extent index. The pixel tests cover text, mask arrival, fractional display scales, and scrolling within one channel value of a full paint.

Review also found that clearing damage *after* painting erased requests made during paint. An editor can discover a larger document extent as it draws and request another frame for its scrollbar. Damage is now cleared before painting, leaving new requests for the next frame. Tests exercise this on both full and partial recordings, a growing editor, and a caret repaint.

On current main, with headless Chromium on an Apple M1 Pro using ANGLE Metal at device scale 1, late repaint frames after typing `a` in Glyphs cost about **19–24 ms**. On this branch they cost **0.6–1.2 ms**. The filter batch's update slice moved from **15.2 to 13.5 ms** with synchronous layout, and **19.2 to 18.1 ms** with threaded layout, in representative runs. The longest keystroke task remains about **325–340 ms** on both revisions. The remaining pause is elsewhere in the epic; this work removes the recurring repaint cost while Glyphs stays focused.

The practical lessons were unusually concrete: compare partial pixels with a full paint, make benchmark scripts fail when their app never opened, and keep an index build out of the frame it was meant to accelerate. A caret is small. The work required teaching the raster to remember that.
