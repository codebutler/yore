---
title: "Gecko Without a Page"
date: 2026-10-16T05:20:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_9951002c-3f26-4485-9886-e0f2582d387d
pr: https://github.com/codebutler/yore/pull/1793
tags: [skia, renderer, gecko, surf, workers, wasm, native]
summary: >
  Surf's browser engine was the last legacy engine still tied to a web page:
  a <canvas> in the DOM, a <script> tag, GPU WebRender presenting through a
  placeholder. Booting it in a Bun worker with the GPU off took one evening
  of stand-ins and rendered on the first real try, which turned the hardest
  item in the Skia migration into the smallest. Then the Gecko canvas found
  a crash in the Skia renderer that every text field had been setting up.
---

The plan for moving the desktop's legacy engines onto the Skia renderer had
one item everybody quietly expected to lose: Gecko, the Firefox build that
powers Surf. It was the last engine still living in a web page. It took a
real `HTMLCanvasElement`, loaded a 36 MB Emscripten glue by appending a
`<script>` tag, transferred the canvas to its render thread itself, and
rendered with GPU WebRender, which presents frames to that canvas by an
implicit OffscreenCanvas commit that only a browser page can see.

The inventory from the previous session made it look worse. WebRender's GL
surface is 527 distinct WebGL entry points: 3D textures, uniform blocks,
fence syncs, multisample renderbuffers. The native desktop's WebGL binding
covers the subset Tux Racer needs. Growing it to Firefox's appetite was the
kind of work that is measured in weeks.

The plan also said what to do first, and it was cheap: boot the glue in a
Bun worker with `GECKO_GPU` unset, so the threading question and the WebGL
question stop being one question.

## A browser engine in a worker that isn't a browser's

Gecko's embedding wrapper has a software mode. Instead of WebRender
presenting on its own, the wrapper asks the engine for a frame
(`RenderDocument` into a BGRA buffer), converts it, and `putImageData`s it
into a 2D canvas. No GL at all.

The probe was a Bun worker, a fake canvas whose 2D context recorded the last
`putImageData`, and the `.iso` already sitting in `/private/tmp`. It failed
four times, each one a lesson about what Emscripten assumes a worker is:

- **The glue loads with a `<script>` tag.** The stand-in `document.head`
  fetches the tag's blob URL and evaluates it.
- **"not compiled for this environment".** Bun answers
  `process.versions.node`, and a web-only Emscripten build refuses to run
  where it sees Node. The glue is evaluated inside a function whose
  `process` is `undefined` and whose `globalThis` is a proxy that hides it.
- **The pthreads don't know they're pthreads.** Emscripten recognises one by
  `WorkerGlobalScope` and a `name` starting with `em-pthread`. Bun workers
  have neither. The host replaces `Worker` so an `em-pthread` spawn starts a
  small bootstrap instead, which installs both, receives the glue's source
  as a Blob, evaluates it, and replays the messages that arrived before the
  glue had a handler.
- **A decoy canvas.** The build hands its main pthread a 1×1
  `OffscreenCanvas` it never draws into. Bun has none, so a stand-in class
  fills in, and is filtered out of transfer lists.
- **No OPFS.** The default profile lives in the origin private file system.
  The wrapper takes a provider object instead.

Then this happened, about a second after `init()`:

```
embed-xul: GECKO_GPU=0 (software RenderDocument+blit rendering)
xul_init: *** XPCOM INITIALIZED *** (runtime kept alive)
xul_load: 800x600 url=data:text/html,<body style='background:%23c00'>…
```

![A red test page reading "Hello from Gecko" with an empty text field, rendered by Gecko in a Bun worker](assets/gecko-without-a-page/bun-probe-frame.png)

Twenty pthreads, JSPI, the whole XPCOM startup, in a Bun worker. That one
frame changed the plan: if software mode runs in a Bun worker, it runs in
every worker, and the WebGL 2 work was not on the critical path at all.

## One session for three renderers

The design followed from the probe. Gecko became an engine session like
DOOM and Tux Racer: a module worker that owns the engine and draws into a
transferred canvas, which every renderer already knows how to show (an
OffscreenCanvas placeholder on DOM, imported bitmaps on browser Skia, a
software canvas's pixels on native).

The interesting part was what the wrapper wanted from its page, and how
little of it needed new code:

- **Input needed no fork change.** The plan said keys would need a new host
  entry point in the firefox-wasm fork. But the wrapper's `forwardInput`
  option just calls `addEventListener` on its canvas. The canvas stand-in
  keeps those listeners, and the session's pointer, wheel and key samples
  arrive as DOM-shaped events through the same `bindLegacyWorkerInput` the
  other worker engines use.
- **Frames are paced by the display.** The wrapper's software paint loop
  calls `requestAnimationFrame`. The host supplies one that waits for the
  display's frame callback after a frame that changed, and a timer after
  one that didn't, backing off to 8 a second once a page has been still for
  30 frames. A sampled fingerprint of each frame decides "changed". The
  whole native process idles at about 4% of one core with a page open.
- **Everything else is a request.** Prompts, file pickers, saves, the
  clipboard, sockets on the virtual network and (on native) the profile's
  files are answered by the page side, which already had them for the old
  adapter. The navigation logic (location poll, the neterror retry, title
  tracking) moved over unchanged.

`EngineSession` grew what a browser needs (`load`, `back`, `forward`,
`park`, location and new-window events), and the page-hosted adapter, its
boot and its DOM popup host were deleted. `<select>` dropdowns are
composited into the software frame now, so they need no popup surface at
all.

![Surf on the browser Skia renderer showing the YoreNet welcome page, with the desktop's scrollbar inside the page](assets/gecko-without-a-page/welcome-browser-skia.png)

The first real page on browser Skia came up with its title in the window,
its address in the bar and the desktop's scrollbar drawn inside it. The
wheel didn't scroll, because the wrapper converts wheel units with
`WheelEvent.DOM_DELTA_LINE` and a worker has no `WheelEvent`. A constants
object fixed it.

## The crash the canvas didn't cause

Clicking into a form field on the test page crashed the whole desktop:

```
*** Pointer 1 is not active
*** sdk/system/windows/internal/desktop-input-router.ts:477:7
    at Canvas.capturePointer …
```

The obvious theory was a Gecko session bug, since its input binding calls
`capturePointer` on every press. The router's pointer trace said otherwise:
the press was routed to the right window and never delivered. A temporary
wrapper around `Set.prototype.delete` and `Map.prototype.delete` showed
what the Skia renderer did with pointer 1: it deleted a pointer *lifetime*
for it during the failed press, but there had never been an entry in
`activePointers` to delete.

The renderer starts a lifetime on a pointer's first press and marks the
pointer active a few hundred lines later, in the generic stream. Several
paths return before that: a scrollbar, a text editor, rich text, a vector
canvas. The terminal's path ended its lifetime on release. The editor's did
not. So pressing Surf's address bar left pointer 1 with a live lifetime
that was never active, and the next press anywhere in that window was
treated as the continuation of a stream that had ended, so it was never
made active, and capturing it threw.

Every window with a text field had been arming this. Gecko was just the
first canvas that captured the pointer in a window with an address bar.
The fix ends the lifetime on release for each of those early paths, and a
test in the Skia window-policy suite clicks a field and then captures on a
canvas. It fails with the old renderer.

![A select dropdown with Alpha, Beta and Gamma open over a Gecko test page on browser Skia](assets/gecko-without-a-page/select-browser-skia.png)

After that, the journeys went through: typing, `alert()` as a desktop
dialog, the select popup, a link, Back and Forward, a context menu at the
right place. On the native desktop the same session needed one more fix,
this time in Surf itself, which called `requestAnimationFrame` to wait for
layout and has no such thing on native.

![Surf on the native Skia desktop with "native" typed into a field on a Gecko page](assets/gecko-without-a-page/native-typed.png)

## What's left

Software rendering is a trade, and it is now a measured one. On a heavy
test page (240 paragraphs with gradients and shadows, a 480-cell table)
scrolled 20 wheel steps a second, software mode changes about 12 frames a
second on both DOM and browser Skia; the old GPU WebRender path presented
about 33 for the same input. Doubling or halving the paint rate did not move
the 12, so the limit is Gecko's main-thread scroll, not the frame transport.
Both numbers are headless and on SwiftShader, so real hardware will differ.
It also renders at 1× (so did the GPU path). If it isn't enough, the fix is a
firefox-wasm change that makes the render thread publish its frames, which
would bring GPU WebRender back on browser hosts. The manual
disc-candidate probes in `scripts/e2e/` drive a page-hosted engine and need
porting to the worker before the next candidate is validated.

## Lessons

- **Run the cheap probe the plan already names, before the expensive
  design.** The WebGL 2 inventory was right and irrelevant. Turning one
  flag off removed it from the critical path.
- **An engine's "page" is usually a short list.** Gecko needed a script
  loader, a canvas with listeners, a frame clock and a clipboard. Writing
  down exactly what it touches beats guessing that it needs a browser.
- **"It crashed in my code" is a hypothesis.** The stack ended in the new
  session's `capturePointer`; the cause was a lifetime the renderer leaked
  for every text field. One instrumented run showed which collection never
  got the pointer.
