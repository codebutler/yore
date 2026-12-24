# Native WebGL worker canvases

Teapot is a Wrench example using the public TypeScript `MeshView` control.
The control uses the same renderer code on the native desktop and in the browser.
Its render worker receives whatever surface the renderer gives it — an
`OffscreenCanvas` in a browser, a native GPU surface descriptor on the native
desktop — and binds WebGL to it through one shared module,
[`sdk/platform/webgl-worker.ts`](../sdk/platform/webgl-worker.ts). The shaders,
tessellation, matrices, draw calls, motion policy, toolkit view and the
display-paced commit/frame-callback protocol are shared; only the realization
under the context differs.

The native path is Bun worker → Bun FFI → a WebGL 1 implementation in
TypeScript ([`webgl1.ts`](../sdk/platform/native/webgl/webgl1.ts)) → ANGLE's
OpenGL ES 2 in WebGL-compatibility mode → Metal. Neither Node FFI nor a Node
runtime is involved, and no application-specific code lives below the app.

## Try it

```sh
# Once: build the pinned ANGLE (sources and binaries stay in the external cache).
bun scripts/native/build-angle-dependencies.mjs \
  --cache "$HOME/Library/Caches/Yore Native/angle" --fetch --build

# The normal launcher finds the verified default cache and compiles the
# WebGL bridge into the native library.
bun run native:desktop --app wrench
```

Choose **Examples → Teapot**, open it, and press **Start**.
Drag the pot to orbit; resize the window. `--angle-cache <dir>` selects another
verified cache (it must verify, or the launch stops); `--no-angle` launches
without native WebGL. When the default cache is absent the desktop starts and
says so: a worker WebGL canvas then fails visibly at transfer ("This renderer
cannot give a worker a canvas surface"), it is never silently faked.

## How a frame gets to the screen

1. **Transfer.** `MeshView` calls `transferCanvasToWorker`. The
   Skia renderer's `transfer-to-worker` asks the host's `workerSurfaces`
   provider ([`worker-surfaces.ts`](../sdk/platform/native/webgl/worker-surfaces.ts))
   to open a surface in the native registry and returns a display-paced
   transfer token. `postCanvasToWorker` attaches the plain, structured-cloned
   `NativeWorkerSurface` descriptor in place of an OffscreenCanvas.
2. **Context.** The worker's `openWorkerWebGL(surface)` sees the descriptor,
   dynamically imports the native implementation, and binds one ANGLE context
   to the surface ([`drawing-buffer.ts`](../sdk/platform/native/webgl/drawing-buffer.ts),
   [`webgl.rs`](../sdk/platform/native/yore-native/src/webgl.rs)). WebGL's default
   framebuffer is a private drawing buffer (4× multisample when antialiased,
   depth/stencil per the context attributes).
3. **Commit.** After drawing, the worker calls `view.commit()` *before* posting
   its `"frame"` message. Natively that resolves the drawing buffer into a fresh
   Metal texture, inserts a `MTLSharedEvent` signal on ANGLE's queue
   (`EGL_ANGLE_metal_shared_event_sync`), flushes — no `glFinish` — and makes
   the frame the surface's latest, replacing any unconsumed one. In a browser
   `commit()` does nothing; the browser presents at the end of the task.
4. **Present.** The page's `commitCanvasWorkerFrame` reaches the renderer's
   `worker-frame-committed`, which takes the latest frame
   ([`webgl_image.rs`](../sdk/platform/native/yore-native/src/skia/webgl_image.rs)): Skia's
   context *waits on the shared event on the GPU* (`GrDirectContext::wait`),
   then borrows the texture. Neither thread waits for the GPU, and nothing is
   read back to the CPU.
5. **Frame callback.** The callback is delivered after the next desktop frame
   that actually draws the window (or a live taskbar preview of it). A
   minimized window nobody previews never gets one, so its worker parks; the
   owed callback is delivered when it is shown again.

## Lifetimes and failure

- The Metal texture and event stay alive until Skia releases the borrowed
  texture, which Ganesh does only after its GPU work using it completes.
- A context lives on the worker thread that made it. A worker that exits
  without disposing (disposing `MeshView` terminates it) destroys its contexts on
  its own thread from a thread-exit destructor. Unmounting the canvas closes the
  surface; a context still bound to it fails its next commit.
- ANGLE stays loaded for the life of the process (`RTLD_NODELETE`, one display
  never terminated): its per-thread state has destructors that run when each
  worker thread exits, after the last context may be gone.
- **Context loss** follows WebGL. A GPU reset (`glGetGraphicsResetStatusEXT`) or
  `WEBGL_lose_context.loseContext()` reports `onContextLost` after the task;
  every call is then a no-op, `getError()` returns `CONTEXT_LOST_WEBGL` once.
  A reset is restored automatically; a simulated loss on `restoreContext()`.
  `onContextRestored` gets a fresh context with no objects. Teapot rebuilds its
  program and buffers there — in both hosts.
- Budgets: 16 surfaces, 8 contexts, 16 retained frames, 8192² and 16 Mpx per
  drawing buffer. Exceeding one is an error, not a silent drop.
- `YORE_NATIVE_WEBGL_TRACE=1` logs every context create/commit/loss/restore/
  close and thread-exit cleanup as `[native-webgl]` lines.

## WebGL coverage

[`webgl1.ts`](../sdk/platform/native/webgl/webgl1.ts) implements the WebGL 1
`WebGLRenderingContext` interface over GLES; ANGLE's WebGL-compatibility mode
does the GL-level validation, the binding adds the WebGL object model (context
generations, deletion, `INVALID_OPERATION` for foreign objects), the error
queue, lost-context semantics, the default-framebuffer mapping, typed
`getParameter` results, `UNPACK_FLIP_Y_WEBGL` / `UNPACK_PREMULTIPLY_ALPHA_WEBGL`
and the extensions it lists from `getSupportedExtensions()`.

A context made with `version: 2` (over an ES 3.0 ANGLE context) is
WebGL2's core subset plus the entry points guests have needed, and no more —
a guest that calls anything else fails by name:

- **Core:** vertex array objects, GLSL ES 3.00, `RASTERIZER_DISCARD`, the ES
  3.0 limits through `getParameter`, read/draw framebuffers, the WebGL2
  buffer targets, pixel-store parameters and pixel unpack buffer offsets.
- **WebRender (Gecko):** `texStorage2D`, `vertexAttribDivisor`,
  `vertexAttribIPointer`, `drawArraysInstanced`, `drawElementsInstanced`,
  `blitFramebuffer`, `invalidateFramebuffer`.
- **projectM (Amp's MilkDrop):** `createSampler` / `deleteSampler` /
  `isSampler` / `bindSampler` / `samplerParameteri`, `drawBuffers` (WebGL's
  `BACK` names the drawing buffer's `COLOR_ATTACHMENT0`), `texImage3D`
  (views, heap offsets and unpack-buffer offsets, sized by
  `UNPACK_IMAGE_HEIGHT` / `UNPACK_SKIP_IMAGES`), `uniformMatrix3x4fv`,
  `getActiveUniformBlockName` and `getProgramParameter(ACTIVE_UNIFORM_BLOCKS)`,
  plus WebGL2's `(srcData, srcOffset, length)` overloads of `bufferData`,
  `bufferSubData`, `uniform*v`, `uniformMatrix*fv` (where `transpose` may be
  true), `texImage2D` and `compressedTexImage2D` — the shapes in which
  Emscripten passes a range of the wasm heap.
  [`projectm-coverage.test.ts`](../sdk/platform/native/webgl/projectm-coverage.test.ts)
  reads `vendor/projectm/projectm.mjs` with
  [`gl-calls.ts`](../sdk/platform/native/webgl/gl-calls.ts) and fails, by
  name, when the glue can call a context method this context lacks.

Not covered, by design or yet:

- The rest of **WebGL 2** (queries, transform feedback, uniform buffers,
  `texSubImage3D`, `readBuffer`, …) and extensions beyond the supported list.
- `TexImageSource` uploads other than `ImageData`-shaped `{width, height, data}`
  (no `ImageBitmap`/`HTMLImageElement` exists in a native worker); they throw.
- Conformance: the Khronos suite is HTML-driven and has not been run. Parity is
  established by [`webgl-parity-worker.ts`](repros/webgl-parity-worker.ts) —
  uniforms (arrays, ints, bools), texture upload with flip/premultiply,
  blending/scissor/colour mask, render-to-texture FBOs, indexed depth testing
  and WebGL error codes — whose exact readPixels output matches Chromium's.
- Engines/emulators that reach WebGL through Emscripten glue (ClassiCube,
  DOOM, ScummVM, TIC-80) were out of scope and remain on their existing paths.

## On Linux

An app's worker that draws with WebGL (`openWorkerWebGL`, `sdk/lib/webgl.ts`) gets it
as on the Mac: the same worker code, the same registry and drawing buffer
(`webgl.rs`), over another backend (`webgl/card.rs` beside `webgl/metal.rs`).

**ANGLE** is built by `scripts/native/linux/build-angle.sh` in the build container,
at the commit macOS uses, with one more source (`vendor/angle/linux.json`: libdrm,
for its headers) and the container's own clang. It is two files, 4.8 MB, in
`/usr/lib/yore/angle`. An app loads them when it first asks for WebGL
(`sdk/platform/native/linux/webgl-surfaces.ts`); nothing else does.

**Below it: the system's OpenGL ES, through the system's EGL**, and not Vulkan:
Yore's Skia draws with the same driver, so where the desktop has a card, so has this.
ANGLE asks for no window (`EGL_PLATFORM_SURFACELESS_MESA`). Every context has a
native one of its own (`EGL_ANGLE_context_virtualization`): ANGLE's own way, one for
all, is for one thread, and here each worker is one.

**A frame** is a buffer of the card's memory (a DMA-BUF) that both sides open. ANGLE's
display and the app's are two, so an EGL image of one is none of the other:

1. The worker allocates the buffer with GBM on the device the app draws with, in a
   format both take, and ANGLE opens it as a texture.
2. `yw_commit` resolves the drawing buffer into it and makes a fence
   (`EGL_ANDROID_native_fence_sync`); without that extension it flushes, and the
   kernel's own order of the buffer's users holds.
3. The app opens it as it opens a web page's, and waits for the fence on the card
   (`yw_surface_picture`). The buffer is drawn in again once the app lets go of it.

Where no buffer can be shared (no card, or two different ones), the frame is read
back and uploaded: the same picture, slower.

**That is off by default**, because it has not been seen on a real card yet: every
frame is copied unless `YORE_WEBGL_CARD=1` is in the app's environment.

**Which way a canvas gets.** `MeshView` asks for `webgl-or-software`, and draws by
itself on the processor, as it does in a packaged Mac app, which carries no ANGLE.
With `YORE_WEBGL_CARD=1` it gets WebGL from a graphics card,
though not where Mesa's software renderer (llvmpipe) would draw in its place. An app
that asks for `webgl` or `webgl2` gets it from a card or from llvmpipe. Where ANGLE
does not start, it is told "This computer's graphics driver has no WebGL.", and the
reason is in the app's log (`[webgl]`).

**Measured** in a container without a card, so with llvmpipe and copied frames: two
canvases of 360×360 in one window, one WebGL 2 and one WebGL 1, each a shaded ring of
9,216 triangles with four samples: 13 to 31 frames a second each, 17 to 48 ms a frame,
2.5 of 4 processors, on a computer that was busy with other work. ANGLE is 1.3 MB of
the package. **Not run yet:** the shared buffer, which needs a card.

## Packaging

The launcher builds and verifies everything from pinned inputs on the
developer's machine; no binary is committed and nothing downloads at runtime.
A distributable app bundle — including ANGLE's dylibs and notices, Developer ID
signing and notarization — remains the epic's release milestone; it needs the
release packaging work and Apple credentials that do not exist yet.
