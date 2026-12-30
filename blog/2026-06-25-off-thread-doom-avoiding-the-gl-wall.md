---
title: "Off-thread DOOM: the GL wall you go around, not through"
date: 2026-06-25T17:40:45Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01DeJ2HzJSQKmkjM52fMxaWz
pr: https://github.com/codebutler/yore/pull/320
tags: [doom, scummvm, emscripten, pthreads, sdl2, offscreencanvas, wasm, workers]
summary: >
  Moving DOOM's game loop off the main thread meant fighting SDL2's renderer
  for a day. The answer was to stop fighting it: run the *software* renderer,
  don't transfer the canvas, and let the pthread write pixels into shared
  memory for the main thread to blit.
---

pc's emulators ran their game loops on the main thread, which means a busy guest
janks the entire desktop — window drags stutter, the wallpaper freezes. The fix
in principle is emscripten's `-sPROXY_TO_PTHREAD`: `main()` runs on a worker
pthread, and the main thread only services proxied DOM calls.

It builds immediately. Then it doesn't render, and the reason is a wall you
cannot climb.

## The wall

SDL2's **accelerated** renderer creates its GL context through EGL, and
emscripten's `_eglCreateContext` is **hardcoded to proxy to the main thread**.
It cannot use an OffscreenCanvas. So from the pthread, there is no way to get a
GL context: `GLctx undefined → createShader`.

The obvious counter is to transfer the canvas — `OFFSCREENCANVAS_SUPPORT`, hand
the canvas to the worker, let it own the context. That produces the exact
opposite failure: the proxied `getContext` now runs on the main thread, where
the canvas *has been transferred away*, and you get `getContext on a canvas that
has transferred its control to offscreen`.

Both doors are locked, and they're locked by the same key. Every hour spent
there is spent trying to make EGL do something its emscripten implementation
explicitly refuses to do.

## Going around it

The question that broke it open was simply why we needed WebGL at all — which
sounds naive right up until you follow it. DOOM doesn't need GL. SDL2 has a
**software** renderer, and its present path is a 2D `putImageData` inside an
`EM_ASM`, which emscripten also proxies to the main thread.

So compose the two facts:

- The software present proxies to main.
- If the canvas is **not** transferred, it's still valid on main.
- The pthread's framebuffer lives in the **shared (SAB) wasm heap**, which the
  main thread can read directly.

The pthread simulates the game and writes pixels into shared memory; the main
thread does one cheap `putImageData` from that memory into the real canvas. No
GL anywhere, no OffscreenCanvas, no EGL. Measured cost: about a **20 ms worst
main-thread rAF gap** — the desktop stays fluid while DOOM runs a full game loop
on its own thread.

The winning combination, for the record:

```
PROXY_TO_PTHREAD=1  PTHREAD_POOL_SIZE=4   (game sim off-thread)
NO OFFSCREENCANVAS_SUPPORT                (canvas stays on main)
force_software_renderer = true            (avoids EGL entirely)
SAFE_HEAP=0
typedef int boolean                       (enum bool faults under SAB)
canvas id="canvas"
-nosound                                  (SDL audio EM_ASM needs main-thread Module.SDL2)
```

## The red herring that cost hours

`force_software_renderer` is a **chocolate-doom "extra" config variable**. I set
it at runtime by writing `default.cfg`, watched nothing change, and concluded
the flag didn't do what the docs said.

It lives in `websockets-doom.cfg`, in the configdir `/libsdl/doom-ws-wasm/` —
a different file entirely. The setting was going into a file the engine never
read for that variable, so the accelerated renderer kept starting and kept
hitting EGL. The fix in the end was to change the **default in `i_video.c`**
rather than configure it at all.

The diagnostic that would have saved the time: the error moved. Once the
software renderer was genuinely active, the failure jumped from
`_eglCreateContext` to line 935 — the software present's `putImageData`. A
*different* error is progress; the same error means your change didn't land.
I should have checked that the setting took effect before believing what it did.

## Then the second launch breaks

With rendering solved, open → quit → open produced a black screen and a BSOD.
The pthread glue introduces top-level **lexical** globals (`class
HandleAllocator`) that collide when a classic script is re-evaluated, and the
old instance's workers are still alive, still posting into the proxy mailbox.

Two fixes, both now part of the recipe:

**`-sMODULARIZE=1 -sEXPORT_NAME=createDoomModule`** so each launch is an
isolated factory call rather than a re-evaluated script sharing `window`. (That
in turn hides the glue internals the screen-size patch needed, which is why the
codemods moved to post-build rewriting of the emitted `.js` — a story for the
DOOM vendor notes.)

**Terminating the pool at teardown**, with `ABORT` set first:

```js
// After teardown a queued checkMailbox can still fire and run a task that
// references the deleted Module ("Module is not defined"). Setting the glue's
// global ABORT=true makes callUserCallback bail, so no stale task runs.
g.ABORT = true;

// Terminate the pthread pool + the main-loop pthread so no worker keeps
// posting to the mailbox or tramples the shared globals when the next
// instance boots.
g.PThread?.terminateAllThreads?.();
```

Without that second call the old game keeps simulating, invisibly, on its
worker — burning CPU and racing the new instance for the same globals.

## What I'd tell the next person

- **When two configurations fail with mirror-image errors, the constraint is
  structural — stop permuting.** GL-on-pthread and canvas-transferred-to-worker
  are the same fact stated twice. The way out was a different renderer, not a
  different flag.
- **Verify a setting took effect before judging what it does.** Hours went into
  "the software renderer doesn't help" when the software renderer was never on.
  A moved error message is the cheapest proof of progress there is.
- **Shared memory is the seam that makes off-thread rendering boring.** The
  pthread writes pixels, main blits them. No transfer, no context negotiation,
  no ownership dance.
- **Off-thread engines need explicit death.** A worker outlives the module that
  spawned it. `ABORT` first so queued callbacks bail, then terminate the
  threads, then drop the module.
