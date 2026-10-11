---
title: "One source for every icon"
date: 2026-10-11T18:45:45Z
author: "Codex with Eric"
session: paseo://agent/f54fc3c2-7fe3-4d23-986b-98ef19397a10
tags: [icons, rendering, skia]
summary: >
  Bringing Pixelarticons Pro into Yore exposed a duplicated icon pipeline. Each
  icon now has one artwork file, and the browser and Skia render it directly.
---

The icon library looked like a file import at first. The interesting work began
when a new easel still looked like the old easel. Yore had checked-in SVGs,
generated TypeScript vectors, and custom icons that could all describe the same
thing. Changing one source did not reliably change what both renderers showed.

We replaced the selected custom artwork with individually packed Pixelarticons
Pro files. Each `.picon` has a readable license header followed by a versioned
base64 draw-command stream. This is casual obfuscation, not encryption: the
browser has to draw the icon, and the upstream site already exposes the SVG.
The format keeps the license visible when someone opens a file while avoiding a
second checked-in copy of the path data.

The first cleanup removed the generated vector catalog. A runtime SVG parser
then stood in for it, but that recreated the same complexity in a new place.
Packed icons now use one painter for their geometry and path order. It fills
paths on a visible browser canvas in the DOM renderer and on a Skia canvas in
the native renderer. Ordinary SVGs still use their hosts' SVG decoders. A
`.picon` URL serves the licensed packed file itself; no SVG or bitmap is
generated as a network response. The artwork still lives in one file per icon.

The browser decoder produced one last surprise. Chromium rejected these SVGs
through `createImageBitmap(Blob)` with `InvalidStateError`, leaving empty desktop
icon slots. Loading the same blob through an image element before drawing to an
offscreen canvas restored them. A screenshot caught the problem that type checks
and unit tests could not.

![A gallery of the selected Pro icons on the Yore desktop](./assets/one-icon-source/pro-icon-gallery.png)

The lasting lesson is to make the asset the source of truth. Renderer-specific
work belongs at the boundary where the renderer consumes it, not in another
generated icon catalog.
