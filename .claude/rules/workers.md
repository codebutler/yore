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

## The pattern (reference: `js/tts/voices/macintalk{,-worker}.js`)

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

## Existing off-thread homes (reuse, don't reinvent)

- `js/tts/voices/macintalk-worker.js` — wasm speech synthesis.
- `js/wasm-worker/` — the Machines emulator harness (worker + SAB frames).
- TIC-80 (`js/apps/tic80/`) — prebuilt engine in a Worker with
  OffscreenCanvas + AudioContext bridges.
- DOOM/ScummVM — emscripten `PROXY_TO_PTHREAD` (the engine's own thread);
  see `.claude/rules/sdl-emscripten.md` § off-thread.
- `js/apps/wine/rootless-paint-worker.ts` — BoxedWine rootless guest surfaces
  (`transferControlToOffscreen` + BGRA→RGBA + `putImageData`; #859).

## When main-thread is acceptable

- One-off work under ~50ms (hashing a small string, parsing a small JSON).
- DOM/layout work (can't leave the main thread anyway) — but batch it.
- Legacy engines already shipped main-thread (SAM/eSpeak/DECtalk renders are
  short); migrate opportunistically when touched, don't add new ones.
