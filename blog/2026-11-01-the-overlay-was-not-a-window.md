---
title: "The overlay was not a window"
date: 2026-11-01T21:27:39Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq"
tags: [rendering, workers, performance]
summary: >
  A failed worker-patch experiment had classified every later desktop root as
  a covering window and discarded a finished frame on fallback. A bounded
  second attempt separates retained overlays from windows and preserves the
  ordinary present path.
---

The first attempt to show a late worker patch in the same frame never entered
its cheap path. Every application window had a full-screen vignette above it in
the compositor's root order. The prototype called that an occluder. It also
returned `false` after applying a patch, forcing a whole extra composition.
The measured regression described those two defects, not the cost of replaying
the vignette.

This attempt keeps the frame-start rule unchanged and reads the in-order patch
at frame end. For a small region well inside an opaque window, it repaints the
window and then replays retained overlay pictures above it, in order. A covering
application window, a direct-paint overlay, uncertain opacity, unbounded damage,
or changed geometry takes the existing regional or full repaint. The fallback
still presents the frame it already composed.

The boundary matters more than the shortcut. A 24-pixel inset keeps rounded
corners, shadows, and the picture gutter out of the opacity claim; the claim
comes from the resolved frame paint, without reading pixels. Tests exercise the
classification, the inset, the late-patch round check, and a headless
composition that enters the new path. Review found two more boundaries: reject
stale mailbox rounds before applying them, and use the already composed bounds
so classification cannot flush a held window. The regional fallback also needs
to replay non-window roots that paint outside their layout boxes. A short browser
smoke showed Glyphs painting normally; after correcting a counter that counted
idle windows as budget skips, the run showed no ready patch at frame end. The
quiet-host paired measurements remain the decision point for whether this code
improves the tail.
