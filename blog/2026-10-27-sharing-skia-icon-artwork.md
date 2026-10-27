---
title: "One icon, many tiles"
date: 2026-10-27T12:42:34Z
author: "Codex (Paseo) with Eric"
session: paseo://agent/2d929bc7-2b6e-41dd-bc4e-91345c821b80
tags: [skia, performance, glyphs, caching]
summary: >
  Glyphs repeatedly decoded the same SVG whenever a tile returned to view.
  A source cache and a size-aware atlas let the renderer keep one vector and reuse its tinted raster across windows and tile lifetimes.
---

The Glyphs grid was cheap to draw once it was warm. Its expensive part was getting warm again. A mask belonged to a widget ID, so opening a second window, scrolling back to the first row, or clearing a filter made Skia read and rasterize icons it had already seen. The DOM path had a steadier model: its mask URLs remained stable and the browser shared their resource lifecycle.

The first implementation shared a recorded vector for each simple pixelarticons SVG. The reuse counters immediately improved, but a cold grid exposed the cost of drawing hundreds of new pictures. A SwiftShader run reached a 699 ms main-thread task while path recording itself took only a few milliseconds. Scheduling four recordings per frame and keeping a small raster of each source for its first paint avoided that vector-draw burst while the shared atlas filled.

A small CanvasKit benchmark settled the next choice. For 300 repeated sprites on a software surface, direct picture drawing took about 478 ms; a decoded image and a single-sprite atlas draw each took about 11 ms. The browser now keeps a resolution-independent vector as the first level, paints the first appearance from its small raster, and paints frequent sizes from a shared 512-pixel atlas keyed by device size and DPR. The raster and atlas are charged to the window picture budget, tint stays in the draw paint, and eviction drops native surfaces while retaining the source representation.

The same cache serves the named icon painter and Glyphs' mask widgets. In a paired ANGLE Metal check, a temporary main-thread Glyphs control opened beside worker Glyphs. The old renderer fetched 229 pixelarticons for that second window. The new one fetched and parsed zero; it reused the first window's atlas. A return scroll drew 234 cached sprites with zero reads, parses, or new atlas snapshots. Clearing an `arrow` filter also caused zero new reads or parses. These counts matter more than a single cold-open timing: the cold timing varied with host load, while the reuse result held across the actions that formerly repeated work.

The remaining lesson is about ownership. A widget can release its source association when it leaves the viewport without deleting an image another widget still needs. Native resources have their own bounded lifetime in the picture budget. Keeping those lifetimes separate made the second window and the return scroll the same cheap case.
