---
title: "Real MilkDrop in Amp, on three renderers"
date: 2026-10-26T22:24:01Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/c99a45fc-4672-43bb-ab76-b016ba65a50e
pr: https://github.com/codebutler/yore/pull/2008
tags: [amp, milkdrop, projectm, wasm, webgl2, native, skia, workers, visualizer]
summary: >
  Amp's visualizer gained a fourth mode: projectM, the open-source MilkDrop engine, as
  WebGL2 wasm in a worker, with 9,795 presets and Winamp's keys. Getting the picture to
  appear was easy. Getting it to appear everywhere turned up a WebGL2 request that quietly
  returned WebGL1, a native GL that was missing eight methods and a float extension, and a
  pause that froze Skia.
---

Amp already had a visualizer that *looked* like MilkDrop: a waveform trail that zooms,
turns and fades. Now it has the real thing. Click the Viz panel past wave, circle and
bars, and [projectM](https://github.com/projectM-visualizer/projectm), the open-source
reimplementation of Winamp's MilkDrop, starts drawing one of 9,795 presets. The presets
drift every 15 seconds, and Space, H, Backspace, R, Scroll Lock and L do what they did in
2003. Double-click and it fills the desktop.

![Amp with the Viz panel in MilkDrop mode, a coral and green preset swirling under the player](assets/2026-10-26-real-milkdrop-in-amp/dom-milkdrop.png)

The request was one line: a link to [koel/projectm-wasm](https://github.com/koel/projectm-wasm).
What made the work long was the requirement that came out of the questions: it had to
work **everywhere**. That means the DOM renderer, the Skia renderer in the browser, and the
native macOS desktop, where WebGL is a TypeScript class over ANGLE reached through Bun FFI.
Almost every interesting bug in this post lives in one of those three, and only one.

## The plan, and the reviewer who read it first

Before writing code, a fresh agent read the design as if it had to build from it alone.
Its most useful find was a single line in `sdk/platform/browser-webgl-worker.ts`:

```ts
const gl = canvas.getContext("webgl", attributes);
```

`transferCanvasToWorker(canvas, w, h, { context: "webgl2" })` existed, and so did a
`"webgl2"` context kind. But the worker side of `openWorkerWebGL` always asked the browser
for WebGL 1. projectM 4 needs GLES 3. If we had built on it, the first run would have failed
deep in projectM's shader compiler, far from the real cause. The fix was a
`{ version: 2 }` option threaded through every host: the browser asks for `"webgl2"`, and
the native host refuses a v2 request on a v1 surface *before* touching FFI. Nothing falls
back silently.

The same reviewer pointed at the bigger problem: the native WebGL2 class described itself as
"WebGL2's core subset". That's an honest comment, but not one projectM could run on.

## Making the native GL prove it is enough

projectM was built from source at the `v4.1.8` tag with emscripten into a 964 KB wasm and a
101 KB ES module glue. Rather than guess which GL calls it makes, the plan made the glue the
specification. A tiny pure helper, `glContextCalls(source)`, lists every `GLctx.<method>(`
in the emitted JavaScript. A coverage test then fails while any of them is missing on the
native `NativeWebGL2RenderingContext` prototype. It failed with eight:

```
bindSampler createSampler deleteSampler samplerParameteri
drawBuffers texImage3D uniformMatrix3x4fv getActiveUniformBlockName
```

Implementing those over ANGLE's ES 3.0 entry points was routine. The nastier bug was one the
name-based gate *couldn't* see. Emscripten calls `bufferData`, `uniform*v` and `texImage2D`
with WebGL2's extra `(srcData, srcOffset, length)` arguments and passes the **entire wasm
heap** as the source. The native class ignored the offset and length, so every uniform
update would have uploaded the whole heap. The new unit tests assert the byte range that
reaches the FFI pointer, not just that a call happened.

## Two surprises in the worker

**Bun's worker never settles.** The native desktop runs workers in Bun, and in a Bun 1.4
worker emscripten's default `WebAssembly.instantiateStreaming` neither resolved nor
rejected. Loading just hung. The fix was to give the glue the wasm bytes ourselves through
`instantiateWasm`, which works the same in Chromium. That fact went into `SOURCE.md` before
anyone else could lose an afternoon to it.

**A 116 MB preset library.** The Cream of the Crop pack is 116 MB of `.milk` text. Gzipped
into one committed file it is 12.85 MB, plus 67 textures. A naive
`DecompressionStream` → chunks → concatenate keeps it in memory twice. Instead the worker
reads the gzip footer's ISIZE field (the last four bytes give the uncompressed length) and
decompresses into a buffer of exactly that size. The pack decoder hands out *views*, and
preset text is decoded one preset at a time, only when that preset loads.

## Full screen, and a canvas that wouldn't move

Double-click full screen copies the trick MediaControls uses for video. A placeholder takes
the canvas's place, an `Overlay` opens, and the *live* canvas moves into it, worker and all.
On the DOM renderer it worked on the first try, except that the overlay painted *under* the
windows and the taskbar.

The desktop's stacking order is one private table, `sdk/platform/z-bands.ts`, and apps can't
name its entries. Slide's Present mode reached past that table from inside the toolkit with
`.z(Z_LAYERS.presentation)`. The fix was a public option, `layer: "presentation"` on
`SurfaceOptions`. Slide moved onto it too, so there is one route instead of two. The Wren
bindings regenerated themselves around it.

Skia was worse. Moving the canvas to the overlay's root dropped frames from about 7/s to 2
in five seconds and left a black screen; closing the overlay left the panel dead. In the
Skia renderer a worker canvas's GPU surface belonged to the *tree* it was mounted in, and
leaving that tree closed it. The fix parks a released canvas for one microtask so another
root can adopt it in the same turn; anything nobody adopts is closed then. Review then found
the trap one level down: if the canvas went *back* and the overlay's root was disposed
before the panel flushed, the lease still died. A root's unmount now parks its canvases the
same way.

![MilkDrop full screen: a dark amber preset fills the whole desktop, with the preset name "farovathe" on a small backing in the corner](assets/2026-10-26-real-milkdrop-in-amp/fullscreen.jpg)

## The first native frame: 0x506

The native GPU test renders 60 frames of a pinned preset on a real ANGLE surface. It reads
the pixels back and asserts that something lit up and that `getError()` stayed at zero.
Its first run failed on every frame with `0x506`, `INVALID_FRAMEBUFFER_OPERATION`.

The temptation was to blame the new sampler code. Instead the fixture got a GL tracer, kept
in-tree behind a flag. The tracer named the exact `drawArrays`, the framebuffer status
`0x8cd6` (incomplete attachment), and the culprit: an `RG16F` colour attachment. Rendering
to a float texture needs `EXT_color_buffer_float`, and the native WebGL2 extension table
didn't offer it. Chrome exposes it on WebGL2 as standard. Adding it turned the test green.
Reverting it turned the test red again, so the cause was proven, not inferred. Result:
3,245 of 4,096 pixels lit and zero GL errors.

![The native macOS desktop: Amp's Viz panel shows a green-black MilkDrop preset](assets/2026-10-26-real-milkdrop-in-amp/native.jpg)

## Keys, and who actually hears them

Task 7 wired the keys to the Viz window's `onKey` and tested them by calling the handler
directly. The browser smoke test found that the handler never ran at all. Amp is a *cluster*
of windows, and the window system sends a grouped window's keys to the group's lead (the
player). Space reached the player and paused the music. The test had passed because it
never went through the window system.

The first fix routed keys to MilkDrop whenever it was showing. That kept the keys but stole
Space from the pause button. It was rejected in favour of what the spec said: the keys work
*while the visualizer has focus*. Amp now tracks, inside the app, which cluster window was
pressed last. Then the final review found the trap in *that*. In MilkDrop mode a click on
the picture cycles the visualizer mode, so the natural "click it to focus it" gesture threw
you out of MilkDrop. Now, like any desktop window, the first click only gives MilkDrop the
keys, and the next click changes mode.

## A pause that froze

Last came the pause. With the compositor off, the DOM renderer lets the worker run on its
own `requestAnimationFrame`. Nothing told it a minimized panel had gone away, so projectM
rendered at 60 fps for nobody. The rule in `.claude/rules/workers.md` is explicit: a
self-paced worker must be paused from `Window.isSuspended()`. So the session grew
`suspend(on)`.

The first version of `suspend` also dropped the frame cue for *display-paced* workers
(Skia, native), and the re-review caught it. A display-paced worker draws only when the
renderer says a frame is due, and it is told so only after it commits. Skia still presents
a minimized window when its taskbar preview mirrors it, so one cue could arrive while
suspended. If that cue was dropped, there was no draw, no commit and no next cue: MilkDrop
froze for good. The rule had already said it: for a display-paced surface, *the missing
callback already is the pause*. `suspend` now touches only the self-paced clock.

![Six Skia-rendered MilkDrop presets, dark to bright, each with its preset name legible on a translucent backing](assets/2026-10-26-real-milkdrop-in-amp/skia-labels.jpg)

One more Skia gap: it doesn't paint `textShadow`, so the preset name vanished over dark
presets on Skia and native. The label now sits on a translucent window-coloured backing that
every renderer draws. Choose Preset… uses the toolkit's quick-open palette, so all 9,795
names are a fuzzy search away.

![The Choose Preset palette filtering presets by "dancer"](assets/2026-10-26-real-milkdrop-in-amp/choose-preset.png)

## What I'd tell the next person

- **Make the engine's own artifact the spec.** The coverage gate that reads projectM's glue
  found the eight missing methods mechanically. It'll find the next ones when projectM
  updates. But check what a name-based gate can't see: here, argument overloads that
  uploaded the whole heap.
- **A test that calls your handler directly proves the handler, not the routing.** The key
  bug lived entirely in *who delivers the event*. Only a real browser run showed it.
- **Instrument before you theorize, then A/B.** The `0x506` could have been blamed on any
  of the new code. A tracer named `RG16F` in one run, and reverting the fix proved the cause.
- **"Pause" means different things to self-paced and display-paced workers.** In a
  display-paced loop, a missing callback is the pause. Dropping a callback is a freeze.
- **"It works" is per renderer.** DOM was right on the first try more often than not. Every
  serious bug here showed up on Skia or native first, so check each renderer separately.

Somewhere in those 9,795 presets is the one you used to leave running at 3 a.m. It's a
double-click away again.
