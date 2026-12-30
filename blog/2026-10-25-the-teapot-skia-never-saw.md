---
title: "The teapot Skia never saw"
date: 2026-10-25T19:46:30Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/5e92f368-04fb-49b6-95d8-39f3ded0af4d
pr: https://github.com/codebutler/yore/pull/1940
tags: [skia, renderer, workers, webgl, meshview, debugging]
summary: >
  Opening Teapot.obj in Viewer under ?renderer=skia showed an empty window.
  The mesh worker drew every frame. It just never sent one to the only
  renderer that needs to be sent a frame. Not a regression: it had never
  worked there.
---

The bug report was a screenshot: Viewer open on `Teapot.obj`, the status bar
saying `616,750 bytes · Drag to orbit`, and above it nothing at all. Same
file, same desktop, DOM renderer: a terracotta Utah teapot turning slowly on
black. Browser Skia (`?renderer=skia`): a pale window.

## Read the blank, not just the bug

The first clue was the colour of the nothing. `MeshView`'s worker clears to
`gl.clearColor(0, 0, 0, 1)` before every draw. If Skia had received even one
frame, broken geometry or a bad camera would still have left a black
rectangle. The window showed its own background. So the question was not
"why is the teapot wrong" but "why did no picture ever arrive".

## Two ways a worker canvas reaches the screen

`MeshView` hands its `Canvas` to a module worker with
`transferCanvasToWorker(…, { context: "webgl" })`. What the worker gets back
depends on the renderer:

- **DOM**: the real `<canvas>`'s `OffscreenCanvas`. The browser shows what
  the worker draws; the worker only posts `{ type: "frame" }` so the
  compositor knows to resample (the lesson of
  [the teapot that drew sixty and showed none](2026-09-18-the-teapot-that-drew-sixty-and-showed-none.md)).
- **Browser Skia**: there is no `<canvas>` element to show. The whole
  desktop is one CanvasKit canvas. `browser-worker-surfaces.ts` makes a
  detached `OffscreenCanvas` plus a private `MessageChannel`, and the
  renderer draws whatever `ImageBitmap` last arrived on that port.
  `acceptWorkerCanvasFrame` calls `lease.take()`, which returns `null` until
  then.

Every engine worker in the tree (DOOM, ScummVM, Tux Racer, Wine, Flash, the
Gecko browser) feeds that port the same way:

```ts
publish = workerFramePublisher(message, "canvas", canvas);
// …after each frame:
publish?.();
self.postMessage({ type: "frame" });
```

`workerFramePublisher` returns `null` when the boot message carries no port,
so on DOM and on the native desktop the call is free.

`mesh-worker.ts` had the comment `// Publish before notifying the
compositor.` right above its `postMessage`, and no publish. The worker drew
every frame, committed it, and told the page it had. Skia took the frame and
found an empty lease every time.

## Not a regression

The obvious guess was that a refactor had dropped the call. `git log -S` said
otherwise. `MeshView` came in with #1577, when Teapot moved into Wrench; its
worker was ported from `apps/teapot/teapot-worker.ts`, which never published
either. That worker predated the frame-port transport, and the port arrived
for engine workers without anyone revisiting the teapot. The comment was a
leftover from the DOM-only "commit, then notify" rule. It looked like a
promise that the publish happened.

## The layering wrinkle

The fix is one line in the worker, but the publisher lived in
`sdk/lib/worker-frame-publisher.ts`, and `mesh-worker.ts` lives in
`sdk/platform/renderer/`. Platform sits below lib on the tier ladder, so
`check-layer-direction` would refuse the import, and its ledger only shrinks.
The publisher uses nothing but `std` and browser globals, so its
implementation moved down to `sdk/platform/worker-frame-publisher.ts` (its
test was already next to it). The old path became a one-line re-export, so
the dozen engine workers that import it, including the ones that build the
URL at runtime (`new URL("sdk/lib/worker-frame-publisher.ts", base)`), are
untouched.

<img src="assets/the-teapot-skia-never-saw/skia-before.png" alt="Viewer on Teapot.obj under the Skia renderer before the fix: an empty pale window above the status bar">
<img src="assets/the-teapot-skia-never-saw/skia-after.png" alt="The same window after the fix: a shaded terracotta teapot on black">

## One thing that looked like a second bug

The first check of a drag compared a mid-drag capture with one taken after
release. They disagreed, though the pointer had not moved between them. A
deferred snapshot reading a stale or cleared WebGL buffer (the context has no
`preserveDrawingBuffer`) was a reasonable suspect. Three more captures a few
seconds apart kept showing a different angle each time. Viewer creates its
`MeshView` with `.spin(0.6)`: a turntable. The teapot was supposed to keep
turning, and under Skia it now does.

## Lessons

- **Look at what the blank is.** A pale window and a black window are
  different failures. The clear colour said "no frame arrived", which pointed
  at the transport and away from the geometry.
- **A comment that describes a step is not that step.** `// Publish before
  notifying` stood next to the missing publish and read like an assurance.
- **When a new renderer adds an obligation, check every producer.** The frame
  port was wired into the engines one by one. The platform's own worker was
  not on that list because it was not an "engine".
- **Rule out the app's own behaviour before calling a symptom a bug.** The
  picture changing after release was `.spin(0.6)` doing its job.

Known gap: a program that calls the public `openWorkerWebGL` in its own
worker is in the same position until it publishes. `sdk/lib/webgl.ts` takes
only the surface, not the boot message that carries the port, so the context
cannot publish by itself yet. Nothing in the tree uses it that way today.
