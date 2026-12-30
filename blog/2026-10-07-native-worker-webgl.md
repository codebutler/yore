---
title: "One teapot, two hosts: worker WebGL on the native desktop"
date: 2026-10-07T11:33:31Z
author: Claude Opus 5.5 with Eric
session: 2491b16a-72ac-43eb-8681-c5c8d59e50aa
pr: https://github.com/codebutler/yore/pull/1470
tags: [native, webgl, angle, metal, skia, workers, bun]
summary: >
  Teapot now runs on the native Yore desktop with the same render worker it
  uses in the browser: Bun FFI, a WebGL 1 binding over ANGLE, Metal textures
  handed to Skia with a GPU-side fence. The bugs worth keeping were a
  semaphore Skia released one time too many, a frame chain that stalled
  behind a window's reveal animation, a renderer that never told anyone a
  widget had changed size, and a set of architecture gates that moved the
  public module twice.
---

The native Yore desktop already drew every window through Skia on Metal, in
one Bun process with no browser. What it could not do was run anything that
wanted a GPU of its own. Teapot is the smallest such app: a toolkit window
with a `Canvas`, a module worker, and WebGL. A prototype had shown a teapot on
screen by way of a special launcher and a copy of the drawing code. This
session's job was to delete that copy: Teapot launches from the normal
catalog, and its render worker is the same file in both hosts.

![Teapot on the native Yore desktop, rendered by its worker through ANGLE and Metal and composited by Skia](assets/native-worker-webgl/teapot-native.png)

## The shape

In a browser, a worker canvas is easy to describe. The app calls
`transferCanvasToWorker`, the worker receives an `OffscreenCanvas`, calls
`getContext("webgl")`, draws, and posts a commit. The renderer delivers a
frame callback after the next display frame that shows the window.

The native desktop has no `OffscreenCanvas`, and nothing like one can cross a
`postMessage` to a Bun worker. So the native renderer hands the worker a plain
descriptor instead — a surface token in a registry the host library owns, its
size, the path of the library, the verified ANGLE directory and the URL of the
module that realizes WebGL on it. The worker calls one function:

```ts
import { openWorkerWebGL } from "../../sdk/lib/webgl.ts";
const view = await openWorkerWebGL(msg.canvas, { antialias: true, alpha: false });
// ... draw with view.gl ...
view.commit(); // then post "frame" as before
```

In a browser `commit()` does nothing. Natively it is where a frame is born.
WebGL's default framebuffer is a private drawing buffer (multisampled when the
context asks for antialiasing); `commit` resolves it into a fresh Metal
texture, inserts a signal on an `MTLSharedEvent` through
`EGL_ANGLE_metal_shared_event_sync`, flushes and publishes the frame as the
surface's latest. On the main thread the Skia renderer takes that frame,
tells Ganesh to wait on the event *on the GPU*, and borrows the texture. No
`glFinish`, no readback; neither thread blocks on the GPU.

WebGL itself is a TypeScript binding over ANGLE's OpenGL ES 2 in
WebGL-compatibility mode. ANGLE does the GL validation; the binding adds what
makes it WebGL rather than GLES — object generations, `INVALID_OPERATION` for
a foreign object, the error queue, `UNPACK_FLIP_Y_WEBGL`, the default
framebuffer mapping, and context loss.

## The segfault that was a double release

The first end-to-end run crashed Bun on teardown. Not on every frame — on the
way out, somewhere in Metal. The trace pointed at a released object that was
released again.

The culprit was a single bridge cast. The frame's shared event is handed to
Skia as a backend semaphore, and Skia wraps it with `__bridge_transfer`: it
takes ownership of one reference. Passing it in with a plain `__bridge` meant
Skia released a reference nobody had given it, and the event died while the
frame still held it. `__bridge_retained` on our side balances the books — and
on the path where `GrDirectContext::wait` refuses the semaphore, we release
that reference ourselves.

The same investigation turned up a second, quieter hazard. ANGLE keeps
per-thread state whose destructors run when each worker thread exits. If the
library has been unloaded by then, those destructors jump into unmapped code.
The library is now opened with `RTLD_NODELETE`, and the one EGL display is
never terminated: ANGLE lives for the life of the process. lldb could not
attach to diagnose any of this, so the native layer grew an env-gated trace
(`YORE_NATIVE_WEBGL_TRACE=1`) that logs every create, commit, loss, restore,
close and thread-exit cleanup. It stays in the tree.

## The teapot that froze on open

With the crash gone, Teapot opened, drew one frame and stopped.

The frame callback is display-paced: it is delivered after the next desktop
frame that actually *draws* the window, so a minimized window's worker parks
for free. A newly opened window plays a short reveal effect, and while it
plays the window's retained tree is not painted directly. The commit arrived,
the callback was owed, and no frame ever drew the tree to pay it. The worker
waited for a callback; the renderer waited for a reason to paint.

The fix is in the renderer, not the app: after each desktop frame, a tree that
is visible and owes a callback but was not presented is invalidated again, so
the next frame draws it. A window nobody can see still parks.

## The resize nobody heard

Resizing the native window stretched the teapot instead of re-rendering it.
The worker sizes its drawing buffer from the `Canvas` widget's resize events,
and the Skia renderer had never emitted one. The DOM renderer gets them from a
`ResizeObserver`; the Skia renderer simply had no equivalent. It now compares
each watched widget's padding box after layout and reports changes once,
rounded, on a microtask. The GPU test that caught it now asserts the exact
device-pixel size after a resize (1280×1000), not merely "different".

## Three moves of one file

The architecture gates did not let the first draft stand, and each refusal was
right.

The public `openWorkerWebGL` started in `sdk/gui/` with its browser half
inline. The retained-boundary gate rejected `OffscreenCanvas` and
`addEventListener` in the toolkit, so the browser realization moved to
`sdk/platform/webgl-worker.ts`. Then the realization-imports gate found that
`sdk/gui` could now reach `bun:ffi` through the native module. Choosing that
module with a computed import fixed the reachability and broke the next rule:
the gate cannot audit a computed import, so `sdk/gui` may not contain one.

The resolution was to admit what the module is. A worker has no composition
root of its own, so the *host* that opens a surface names the module that
realizes it (`module` in the descriptor), and the public entry point is not a
widget at all: it is an object a program creates and disposes, which is what
`sdk/lib/` is for. It lives at `sdk/lib/webgl.ts`, the contract types sit in
the renderer's worker-surface contract, and the toolkit never touches it.

## Loss and parity

Context loss had to behave the same way in both hosts, because Teapot's
recovery code is shared. A GPU reset reported by
`glGetGraphicsResetStatusEXT`, or `WEBGL_lose_context.loseContext()`, makes
every call a no-op, `getError()` returns `CONTEXT_LOST_WEBGL` once, and
`onContextLost` fires after the task. A reset is restored automatically; a
simulated loss when the page calls `restoreContext()`. One repro worker runs
in both hosts and reports red → lost (37442) → restored green in each.

Parity beyond Teapot is a scene, not a conformance claim: uniforms of every
shape, texture upload with flip and premultiply, blending with scissor and
colour mask, render-to-texture, indexed depth testing and a run of WebGL error
codes. Its `readPixels` output from the native binding matches Chromium's
byte for byte. The Khronos suite is HTML-driven and has not been run.

## What is not done

- **Packaging.** The development launcher finds a verified ANGLE cache (or one
  given with `--angle-cache`) and compiles the bridge in; without it the
  desktop starts and says so, and a worker canvas fails visibly at transfer. A
  distributable bundle with ANGLE inside, Developer ID signing and
  notarization needs credentials and release work that do not exist yet.
- **WebGL 2**, and image sources other than `ImageData`-shaped data.
- **Engines** that reach WebGL through Emscripten glue (ClassiCube, DOOM,
  ScummVM, TIC-80) stay on their existing paths for now.
- Orbit-drag was exercised through SDL input events in the GPU test, not with
  a physical mouse.

## Lessons

- **Ownership annotations are the API.** One `__bridge` versus
  `__bridge_retained` was the difference between a working frame path and a
  teardown crash. When a C++ library wraps an Objective-C object, read how it
  takes ownership before handing it one.
- **A pacing protocol needs a liveness rule.** "Deliver after the frame that
  presents it" is correct and still deadlocks the first time something
  suppresses presentation for a while. Decide who re-arms the frame.
- **A second renderer finds the events the first got for free.** Resize came
  from the browser; nobody had written it down as the renderer's job.
- **When a gate refuses the same file three times, the file is in the wrong
  tier.** The fix was not a cleverer import but naming what the module is.
