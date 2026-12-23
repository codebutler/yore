# Expensive work runs in a Worker — never on the main thread

The desktop's illusion dies the moment the main thread stalls: window drags
stutter, the wallpaper freezes, audio glitches. Any work that can block for
more than ~50ms in one go MUST run off the main thread. This bit us with
Butler's MacinTalk engine (synchronous wasm synthesis froze the desktop for
seconds per reply — fixed in the same PR that shipped it, #417) and it is the
entire point of the off-thread emulator epics (#280).

## What counts as expensive

- wasm compute: synthesis, emulation, encoding/decoding, inference
- Parsing/transforming large buffers (multi-MB text, images, archives)
- Crypto beyond a single small operation
- Anything with a loop whose iteration count scales with user data

`await` does NOT help — an async function that then spins the CPU (or calls a
synchronous wasm export) still blocks the main thread. Only a Worker actually
moves the compute.

## The pattern (reference: `sdk/system/speech/internal/voices/macintalk{,-worker}.ts`)

Split into a **thin async client** (main thread) + a **module worker** that
owns the heavy state:

- Worker: `new Worker(new URL("./x-worker.js", import.meta.url), { type: "module" })`.
  The worker does its own `import`s and same-origin `fetch`es, owns the wasm
  instance / big buffers, and holds all mutable engine state.
- Protocol: request `{ id, ...args }` → response `{ id, result }` or
  `{ id, error: string }`. The client keeps a `Map<id, {resolve,reject}>`.
- **Transfer, don't copy**: post large results as transferables
  (`postMessage({ id, pcm: buf }, [buf])`).
- **Death handling**: on `worker.onerror`, reject everything in flight,
  `terminate()`, null the handle so the next request respawns a fresh worker.
- Lazy: spawn on first use (an engine the user never picks costs nothing).
- checkJs: type the worker's global as
  `const scope = /** @type {any} */ (self);` (tsc types `self` as `Window`).

## A CLASSIC worker may not contain a runtime `import`

A worker spawned without `{ type: "module" }` is parsed as a classic script,
and the browser rejects a runtime `import … from` in one: "Cannot use import
statement outside a module". `tsc` accepts the file and `bun test` never loads
it as a classic script, so nothing but the browser notices. #971 introduced
exactly this in three engines at once — BoxedWine (since removed), Executor and
Machines' v86 — and all three were dead on production for two weeks.

- `import type` is fine: the transpiler erases it.
- A worker that must stay classic (it `importScripts()` a vendored glue) loads
  its ESM platform adapter with a dynamic `import(new URL(…, self.location.href))`
  and holds messages until it resolves (`scummvm-worker.ts`).
- A BLOB worker has no usable base URL, so even that fails: the page must pass
  the adapter's ABSOLUTE URL in the first message (`v86-worker.ts`).
- If the engine loads with `import()` and never `importScripts()`, just spawn a
  module worker (`executor-window.ts`).
- `shell/classic-workers.test.ts` scans every classic worker source, including
  ones passed by constant and ones re-spawned from a Blob. Keep it green.

## Existing off-thread homes (reuse, don't reinvent)

- `sdk/system/speech/internal/voices/macintalk-worker.ts` — wasm speech synthesis.
- `sdk/lib/emulator/internal/` — the Machines emulator harness (worker + SAB frames).
- TIC-80 (`apps/tic80/`) — prebuilt engine in a Worker with
  OffscreenCanvas + AudioContext bridges.
- DOOM/ScummVM — emscripten `PROXY_TO_PTHREAD` (the engine's own thread);
  see `.claude/rules/sdl-emscripten.md` § off-thread.
- `sdk/system/files/internal/chunk-worker.ts` — VFS version chunking (FastCDC +
  SHA-256 + deflate-raw) for the content-addressed version store.
- `sdk/platform/renderer/skia-layout-worker.ts` (client `skia-layout-thread.ts`,
  main side `threaded-scene-layout.ts`) — browser Skia's scene layout for an
  expensive window (≥ 1,500 widgets, or a ≥ 33 ms flush): a replica scene fed
  by the same patch batches, answering with changed `LaidOutNode`s. Pooled
  (≤ 2). `localStorage["yore.skia.layoutThread"]` = `auto`/`always`/`off`;
  `yore.skia.layoutThreadDebug` → `yoreSkiaLayout.dump()`. `yore.skia.layoutVerify`
  (native `YORE_SKIA_LAYOUT_VERIFY=1`) checks every layout flush, on the page
  and in the worker, against a full layout of the same inputs
  (`skia-layout-verify.ts`, `yoreSkiaLayoutVerify.dump()`): run it after any
  change to what a flush skips. A worker whose
  module graph has a top-level `await` (Yoga) drops messages posted before it
  settles: it must post a ready message first, and the client must queue.

- `canvasPainterWorker(canvas, url)` (`sdk/gui/canvas-surface.ts`; the
  worker side is `sdk/gui/drawing-worker.ts`) — a TypeScript
  app's drawing: its Update/Paint and `Painter` run in its own module worker
  on CanvasKit, paced by the canvas (Clock's face is the reference). Reach for
  this before hand-rolling a canvas worker.

- The desktop's **picture worker** (`sdk/platform/drawing/picture-worker.ts`,
  page side `sdk/gui/internal/picture-thread.ts`) — ONE painter worker for the
  whole page that draws every retained picture (`PictureCommand[]`: a
  Shape's figure or line) whose canvas has no program thread of
  its own (design time in Wrench, a main-thread VM). `CanvasPainting.picture`
  uses it automatically; it starts on the first such canvas and ends 30 s
  after the last one goes. Never start a worker per small surface for this.
  It also draws a picture whose program's thread draws nothing (a packaged
  app's Wren worker). A host with no painter workers whose renderer replays
  whole pictures itself (the macOS app) provides
  `sdk/platform/drawing/picture-replay.ts` instead (`providePictureThread`):
  the picture goes straight to the renderer, with no worker at all.

**A picture-only surface is drawn in software.** Each WebGL context is a
real GPU resource and Chrome keeps only so many alive: past the cap it
silently loses the OLDEST, and that surface draws "successfully" forever
without showing a pixel (a designer with four Lines lost its first; the run
window did too). `CanvasPainting` attaches a canvas that only shows a
retained picture with `{ software: true }` (`DrawingSurfaceOptions`), and
the thread makes a CanvasKit raster surface for it. Animated Paint surfaces
keep WebGL.

## A worker that draws into a canvas must COMMIT, and be paced by the display

A worker's draws into a transferred canvas are invisible to the main thread.
Under the html-in-canvas compositor nothing resamples the window host unless
it is told, so an uncommitted worker canvas shows stale pixels (measured on
Teapot: 60 frames/s drawn, 0.2 shown). A transferred `Canvas`
(`transferCanvasToWorker`, `sdk/gui/canvas-surface.ts`) carries the
Wayland-shaped pair:

- `commitCanvasWorkerFrame(canvas)` — the commit. The worker posts a message
  after each draw; the app forwards it. The renderer invalidates the host.
- `onCanvasWorkerFrameDue(canvas, fn)` — the frame callback. Fires once per display
  frame that follows a commit; forward it to the worker as its cue to draw.
  The worker runs NO `requestAnimationFrame` of its own: a worker on its own
  clock commits twice in some display frames and never in others (13-window
  desktop: 60 commits/s, 43 shown; with callbacks 60/60).

Painter canvases negotiate a `DrawingTarget`: DOM keeps the transferred
OffscreenCanvas fast path; browser Skia leases the thread an OffscreenCanvas
(its `workerSurfaces` declare `painterSurfaces`), so the worker draws there and
publishes each flushed frame as an `ImageBitmap`, like an engine worker; a
host whose leases a thread's CanvasKit cannot draw on (native pixel buffers)
receives complete `PictureCommand` frames, replayed on its own surfaces during
presentation. The replay runs on the renderer's thread, so it is the slow
path: Amp's waveform trail replayed there held the browser desktop at 12 fps
(#1959). Both the app painter worker and Wren use these transports. A command
stream always says `displayPaced: true`: its commit invalidates the renderer
and its next frame callback follows presentation. It must never start an
independent worker clock.

Both apply only when the drawing target or transfer token says `displayPaced: true` (a
compositing renderer shows the surface). When it is `false` the browser
presents the worker's frames itself: the worker keeps its own
`requestAnimationFrame`, posts no commits, and stays immune to a stalled main
thread — which is the reason the work is in a worker at all. Forward
`transfer.displayPaced` to the worker in its init message.
An app worker's targets are placeholders made before main has answered, so
they take the same value from `UiEnvironmentServices.selfPacedCanvases` (sent
with main's `viewport` message). A placeholder that promised callbacks nobody
sends froze every animated canvas after two frames in browsers without
html-in-canvas.

Callbacks follow **presentation**. A window is presented when the desktop
draws it or a live consumer shows it (a taskbar preview, via
`mirrorWindowOnCanvas(canvas, windowSystem(win).frameId(), …)`). A minimized window nobody previews gets
no callback, so its worker parks: zero draws, zero host paints, zero desktop
composites. The withheld callback is owed and delivered when the window is
presented again, so restore needs no app code. Do not add a pause-on-minimize
to an app; the missing callback already is the pause.

Not presented also covers a window on another virtual desktop and one that is
**occluded**: completely behind windows the compositor can prove
opaque. Opacity is derived and conservative (`hostOpaque` in
`sdk/platform/compositor.ts`; geometry in `renderer/occlusion.ts`): full
composite alpha, an opaque solid background, square corners, and no descendant
canvas, because every canvas is drawn with its own alpha (see below). A canvas that truly presents only opaque pixels (a WebGL context made
with `alpha: false`, an emulator framebuffer) says so with `Canvas.opaque()`.
It is a promise: a false claim freezes windows that are still visible. Inactive windows composite at 0.92, so in practice only the active
window occludes. A surface shown only in a taskbar thumbnail gets callbacks on
every other display frame.

The Skia desktop does the same with output damage (`docs/skia-output-damage.md`):
a frame recomposites and presents only what changed, and a root wholly under
opaque windows is not presented, so its worker's frame callback waits. A new
root kind, effect or host overlay must report its bounds or damage full.
`localStorage["yore.skia.outputDamage"]="0"` (native `YORE_SKIA_OUTPUT_DAMAGE=0`)
forces full frames, `yore.skia.opaqueRegions="0"` turns occlusion off,
`yore.skia.outputDamageDebug="1"` tints each frame's damage, and
`yore.skia.outputDamageVerify="1"` compares every clipped frame with a full
compose (`yoreOutputDamage.frames()`). A worker that stops drawing under a
window is occlusion, not a stall: check `frames()` `occlusion` (with a debug
flag on) before diagnosing it.

### How the compositor draws a canvas inside a window (and its known gap)

Chrome 153's `drawElementImage` cannot draw a descendant `<canvas>` at its CSS
box. It paints the bitmap at one bitmap pixel per device pixel, from the origin
of the canvas's paint layer, clipped to the box. Only a canvas whose backing is
exactly box × dpr and that sits at its layer origin comes out right. So
`paintDescendantCanvases` hides every descendant canvas of a hosted window from
the window's DOM snapshot with an inline `mask-image`. The compositor sets that
mask on the canvases it enumerates and removes it when they leave the window or
the host goes away. The mask keeps layout, hit-testing, computed opacity and
worker transfer intact. The compositor then draws each bitmap itself, source-over
in DOM order. The blit is snapped to device pixels, carries the product of the
canvas's and its ancestors' computed opacity, and respects visibility and
`image-rendering`.

**Known limitation:** the blits land on top of the whole snapshot, so DOM that
CSS stacks *above* a canvas is covered wherever that canvas has non-transparent
pixels (a Slide background-layer stroke paints over background objects and card
text). DOM *below* a canvas is always kept.

The blit also does not apply ancestor transforms, filters, masks, clip-paths or
rounded clips (overflow clips are applied). Opacity is applied per canvas rather
than to the flattened group, so a canvas overlapping other content inside a
translucent ancestor blends slightly differently.

`docs/repros/html-canvas-descendant-geometry.html` shows every row at
`40,20 200x120` once Chromium draws descendant canvases correctly. At that
point, delete the mask and the blit outright and let the snapshot own painter
order. `docs/repros/html-canvas-interleaved.html` compares the alternatives.

Never fix a stale worker canvas with a compositor-side pump — that is the
idle every-frame repaint loop PR #978 removed. `sdk/platform/renderer/mesh-worker.ts` is the
reference (used by Wrench’s Teapot example).

**Push-driven engines commit only.** An emulator or guest draws when its guest
flushes and cannot be paced, so it sends commits and ignores frame callbacks.
Our own worker posts an explicit message AFTER the pixels are uploaded, never
when the work is merely queued. A
vendored engine that owns its context cannot be asked to, so
`watchCanvasCommits` (`sdk/platform/worker-canvas-commits.ts`) wraps the
context's pixel-producing calls and reports one commit per turn (ScummVM, the
berrry-wine shell, TIC-80, DOSBox, framed Executor). Measured stale under the
compositor before this: ScummVM 13 frames drawn and 0 shown, Wine Notepad 26
and 1, TIC-80 13 and 1. An engine that redraws every frame regardless of
change (ScummVM, TIC-80) commits 60 times a second; telling a redraw from a
change needs a per-frame pixel readback that costs more than it saves, so that
is left alone on purpose. **A new worker-canvas engine is stale under the
compositor until it commits — measure drawn versus shown before shipping it.**
Gate the reporting on `transfer.displayPaced` so nothing is posted when the
browser presents the canvas itself.

A self-paced worker (compositor off) is not paused by missing callbacks. Pause
it from `Window.isSuspended()` (`onSuspendedChange`), the toolkit's version of xdg-toplevel `suspended`.

## When main-thread is acceptable

- One-off work under ~50ms (hashing a small string, parsing a small JSON).
- DOM/layout work (can't leave the main thread anyway) — but batch it.
- Legacy engines already shipped main-thread (SAM/eSpeak/DECtalk renders are
  short); migrate opportunistically when touched, don't add new ones.
