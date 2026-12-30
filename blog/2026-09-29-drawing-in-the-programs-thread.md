---
title: "Drawing in the program's own thread"
date: 2026-09-29T12:20:06Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1231
tags: [wren, wrench, drawing, canvaskit, workers, performance]
summary: >
  Wrench programs used to draw by building a scene description and mailing it
  to the page, at about a second a frame for 2 000 shapes. G4 moved the pixels
  to the program: its canvas is handed to the Wren VM's worker, and a new call
  path lets a draw call cost about 3 µs. Most of the work turned out to be
  making the calls cheap, not making them draw.
---

Before G4, a Wrench program drew a frame by describing it. Each `line` or
`fillCircle` became an object in a scene list. The list was serialized in
the Wren VM's worker, posted to the page, parsed and handed to the DOM
renderer, which rasterized it. It worked for an analog clock that redraws
once a second. The benchmark from the previous revision put 2 000
primitives at **about a second a frame** on one route and 1.7 seconds on
the other. No animation survives that.

G4's design goes the other way. The pixels should live where the program
lives. A toolkit `Canvas` hands its `OffscreenCanvas` to the Wren VM's
worker (the same transfer seam Teapot uses). The worker loads the vendored
CanvasKit lazily, and a `Paint` event gets a `Painter` that draws
immediate-mode on that surface. The page never sees a pixel. It decides
when a frame is due and presents what the worker committed.

```wren
stage_Update(e) {
  for (b in _balls) b.step(e.elapsed, _w, _h)
}

stage_Paint(e) {
  var p = e.painter
  p.clear(Color.window)
  for (b in _balls) p.drawCircle(b.x, b.y, b.r, b.paint)
}
```

That is the shape a program sees: `Update` moves state, `Paint` stays pure,
and `canvas.animate = true` makes it run every frame. The API follows
Skia's model (paints, paths, shaders, save/restore, layers) under Yore's
names, with no `Sk` prefixes. Colours are `Color` values, so a theme token
is resolved in the worker when the frame is drawn. A dark-mode switch or an
accent change repaints the canvas with no program code.

## The cost was in the call, not the draw

CanvasKit draws a circle in well under a microsecond. The hard part was
getting from a Wren method call to CanvasKit quickly.

Every generated binding at the time went through `Host.call`. It built a
map of arguments, turned it into JSON and dispatched on the page, and it
parked the fiber until the answer came back. Doing that two thousand times
a frame is the problem G4 set out to fix. So slice 1 added a second foreign
to the Wren bridge (`vendor/wren/wren_host.c`), `LocalHost_.local(wire, …)`.
It is synchronous, and it passes typed slots: numbers, strings, booleans
and null go across as themselves, with a single `EM_JS` hop. A new
generator tag, `@wren-thread vm`, puts a whole module's bindings on that
path, answered inside the VM's worker:

| call | cost |
|---|---|
| bare `LocalHost_.local` with four numbers | 0.08 µs |
| `drawCircle` with a reused `Paint`, end to end | ~3 µs |
| `drawCircle` with `Paint.new().color(Color.accent)` each time | ~8 µs |
| the same, before `std/color` moved to the VM thread | ~150 µs |

The last row was the surprise. Once drawing itself was cheap, the slowest
thing in a frame was `Color.accent`. It still made a page round trip,
because `std/color` was an ordinary service. The fix was to put `std/color`
and `std/font` on the VM thread too. They are pure values, and nothing in
them needs the page.

Values caused the next problem. A `Paint` is an immutable value. Crossing
the boundary as a map every call cost more than the draw, so values now
carry their wire text: the JSON is built once, cached in the Wren object
and reused on every call. The host keeps a small LRU from wire text to the
parsed, revived object. Passing the same `Paint` a thousand times parses it
once, and CanvasKit's own `SkPaint` for it is cached by the same key.

## The regression I caused

The first version of that storage put `wire_`, `toMap_` and the rest into
every generated value class. It worked, and it made the worker boot about
60% slower. `bindings.test.ts` has a 100 ms boot budget that exists for
exactly this reason, and it failed. Every value class was
carrying the same lines of storage, and all of them had to be
compiled at startup. The fix moved the storage into one base class,
`Value_`, in the bootstrap. Each generated value class shrank to two
constructors that call `super`. That recovered most of it, not all: a
worker still booted in about 31 ms against 19 ms before G4, and one that
imported every module took about 71 ms against 44. Only about 4 ms of that
was the extra Wren source. The rest was evaluating the VM-thread binding
modules, which every worker loaded whether or not its program drew.

The obvious fix, loading `gui/drawing` only for programs that import it,
turned out to save nothing. `gui/toolkit`'s own Wren module imports
`gui/drawing`, because the Canvas's Paint event carries a `Painter`, so
every Wrench program's import closure reaches it. What worked was loading
on the first *call*. A call into a module whose bindings aren't loaded yet
comes back from the host as a miss. The C side of `LocalHost_.local` then
does what any page call already does under ASYNCIFY: it suspends the fiber
through the async host call, awaits the module's import in the worker, and
calls again. A hit pays nothing, and no Wren source changed. Afterwards a
worker boot plus first run matched base (62–66 ms against base 62–74 ms, on
a busy machine), and importing every module loaded no bindings at all. In
the browser smoke, 3 of 19 sample programs loaded `gui/drawing` and the
rest never paid for it.

The same slice produced a second mistake. The generator's handle wrapper
made every method `async`, and a VM-thread handle (a `Path`) needs its
methods answered synchronously. The wrapper now stays synchronous unless
the method actually returns a `Promise`.

## Pacing, by the rules that already existed

The rules for frame pacing were already written down in
`.claude/rules/workers.md`, learned the hard way on Teapot. When a
compositor shows the surface, the worker commits after each drawn frame,
and the next animated frame waits for the display's frame callback. A
minimized or covered window therefore gets no callback and draws nothing,
and it is owed a Paint when it comes back. When the browser presents the
canvas itself, the page's clock drives animation, paused while the window
is suspended.

The one thing Wren adds is the Update/Paint split. The page fires `Update`,
waits for the VM to finish it, then fires `Paint`, so state changes land
before the frame is drawn and only one frame is ever in flight. A request
that arrives mid-frame is remembered once, not queued. Measured: 60 fps in
both pacings, 0 fps while minimized, 60 again on restore, and no stalls on
the frame clock.

![The Oscilloscope sample: a sine trace with a glow, a dashed centre line, a grid and a red dot, drawn in the Wren worker every frame](assets/2026-09-29-drawing-in-the-programs-thread/oscilloscope.png)

The Oscilloscope sample (slice 2) uses most of the vocabulary: a `Path`, a
sweep `Gradient`, a `Blur` mask filter, `Dash` path effects, and
`drawQuad` for the readout. It takes about 2.5 ms a frame in the worker,
and the flush takes 0.3 ms.

## PictureBox without a second renderer

The last slice had to move PictureBox's old pen API (`line`, `fillBox`,
`circle`, `drawText`, the pen state) onto the same canvas. The first plan
was to route each pen call through a `Painter`. That would have changed
PictureBox's model, though. Its drawing is retained: the list of pen strokes
is the picture, and it is redrawn on resize.

So the list stays. The whole of it is sent to the program's drawing thread
as a *picture*, replayed there through the same CanvasKit backend a Painter
draws with, and sent again when the canvas resizes or the theme changes.
Along the way it became clear that a control shouldn't need a Paint
handler to find its thread. The program's drawing thread is now recorded
on the window it shows, and a canvas looks it up there. A program with no
thread of its own (Help's examples run in a main-thread VM) keeps the old
page-side scene route, so none of them broke.

Pixels could not be the acceptance test here, because CanvasKit
antialiases differently from the DOM renderer. Instead, Analog Clock was
rendered on the pre-G4 revision and on this one and the two dials were
compared. The mean difference was 0.75/255, and 52 of 18 380 pixels
differed by more than 64, all along the hands' edges.

![Sketch Pad: two strokes drawn with the mouse, a blue zigzag and a red one, above Ink, Accent, Red and Clear buttons and a thickness slider](assets/2026-09-29-drawing-in-the-programs-thread/sketch-pad.png)

Sketch Pad is the new sample for this slice. Mouse moves append points to
a stroke, and Paint draws every stroke with `drawPoints` in polygon mode.
Slice 3 also added a binary slot to `LocalHost_.local`, so a `Bitmap`
(an encoded image's bytes, sized from its header) can be drawn with
`drawImage`.

## A smoke test that failed for layout reasons

The browser smoke runs every Wrench sample in one session. Once the three
new canvas samples were in it, the last scenario, Todo, failed on
"Clear Done", every time, and it passed on the base branch. The cause
wasn't drawing. The extra windows had pushed the desktop's window cascade
far enough down that the Todo window's bottom row sat below the 577-pixel
viewport, so the click landed off-screen. The fix was for the smoke to
drag the window up by its titlebar before clicking. It only showed up
because the failure was compared against base before anyone went looking
in the new code.

## What it costs

A VM worker with a painting canvas reports about **157 MB**, against about
21 MB without one. That is mostly CanvasKit's wasm declaring a 128 MB
initial heap. CanvasKit is ready in about 25 ms, and a surface with its
three fonts in about 70 ms. Four drawing programs at once come to about
550 MB. A CanvasKit build with a small initial heap is the follow-up,
since growth is already enabled. It is a smaller change than the fallback
the plan kept in reserve (recording a picture in the worker and replaying
it on the page).

Nothing here depends on the renderer: the renderer only presents a
transferred canvas. Only the DOM renderer implements the transfer today,
so that is where G4 was verified.

TypeScript apps got the same `Painter` last. `Canvas.painterWorker(url)`
starts a module worker of the app's own. The worker registers `onUpdate`
and `onPaint` on `workerCanvas()`, and the page sends it state with `post`.
The page paces the frames exactly as it does for a Wren program: it asks
the worker for each Update and Paint, and waits for it to say it's done.
Clock's analog face was the first to move. It had been a page-side scene
with hand-picked light and dark RGB, white hands on dark. Now it draws with
theme colours in its worker, so in dark mode its hands follow the theme's
foreground like everything else on the desktop.

## Afterwards: 150 MB down to 38

G5 (wallpapers, screensavers and games) is all drawing, so the memory
follow-up came first. Nobody patches a compiled wasm by hand, so the fix was
a rebuild. Skia's `BUILD.gn` declares `-sINITIAL_MEMORY=128MB`, and a
two-line patch in the vendor build (`patches/memory.patch`) makes it
16 MB. Growth was already on. The build ran for half an hour in the pinned
emscripten image under emulation, and then stopped at the manifest's hash
check. That was the check working as designed: the artifacts had changed,
and it wanted to be told the new hashes.

| programs drawing | before | after |
|---|---|---|
| 1 | 150 MB | 38 MB |
| 4 | 598 MB | 150 MB |
| 8 | 1196 MB | 300 MB |

A program with no canvas is 19 MB either way, so drawing now adds about
19 MB to a program instead of 131.

The same patch let the loader take `instantiateWasm`, so the page could
compile CanvasKit once and hand every later worker the compiled
`WebAssembly.Module`. Compiling turned out to be only 8–10 ms, because V8
compiles lazily. Most of each worker's 30–56 ms was fetching 7 MB of wasm
again. With the shared module the second and later programs are ready in
12–25 ms. Whether it also saves compiled-code memory stayed unmeasured.
The memory API doesn't count code, and the renderer process's resident
size moved by hundreds of megabytes between identical runs. A number that
noisy isn't evidence, so the post doesn't claim one.

## Lessons

- **Measure the whole call, not the draw.** A draw call was never slow.
  The argument map, the JSON, the page round trip and the colour lookup
  each cost more than the pixels did.
- **A boot-time budget test is worth its flakes.** Without the 100 ms
  assertion, per-class value storage would have shipped and slowed down
  every program's start, including programs that never draw.
- **Keep what a model already has.** PictureBox's retained pen list was
  its picture. Sending it whole was simpler and more faithful than
  turning it into immediate-mode calls.
- **When a test fails, check base before reading your diff.** The Todo
  failure looked like a regression and was a layout accident, and
  running base first is what showed that.
