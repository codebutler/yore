# Off-main-thread emulator migration plan (issue #280)

Migrate the four existing emulators — **v86**, **DOOM**, **ScummVM**,
**TIC-80** — off the main thread. #278 landed `js/wasm-worker/` with Mini vMac
as its first consumer. This document breaks the epic into per-engine PRs with a
feasibility call on each, grounded in what the current harness actually is and
how each engine is vendored.

> Status: **planning only** — no engine code written yet. Open for review.

## What the #278 harness actually is (and isn't)

`js/wasm-worker/` is **not** a generic emscripten-SDL2 worker shim. It is a
harness purpose-built around a **custom Mini vMac emscripten build** that calls
a global `workerApi` for every host service (video blit, disk I/O, input poll,
audio). Concretely:

- `emulator-worker.js` installs `self.workerApi = { InputBufferAddresses,
  getInputValue, blit, disks, didOpenVideo, enqueueAudio, sleep, … }` and then
  does `const { default: emulator } = await import(engineUrl); emulator(module)`.
  The engine glue is expected to *call back into* `workerApi`. That only works
  because Mini vMac was compiled with a patched `OSGLUESC.c` that reads
  `InputBufferAddresses.*Addr` and calls `workerApi.blit/...`.
- `protocol.js` SAB layout is Mac-specific: `keyCode` holds an **MKC_** Mac key
  code, `blit` framebuffer is `CLUT_BWTo32bit` output, `reset()` writes
  `0x91` (MKC_Reset). `worker-host.js` `toMacKeyCode()` maps `KeyboardEvent.code`
  → Mac key codes.
- The single disk lives in a SAB so `readDisk()` can snapshot **without** a
  worker round-trip — necessary because the engine main loop parks the worker in
  `Atomics.wait` and it never services `postMessage` after boot.

**Implication:** "migrate engine X onto `js/wasm-worker/`" does **not** mean
"call `startEngine()` as-is." Mini vMac and the other four engines reach the DOM
by four *different* mechanisms. The harness's reusable parts are the *pattern*
(SAB framebuffer + control + audio port, rAF blit loop on the host, input lock),
not the literal `workerApi`/`protocol.js` contract, which is Mac-shaped. Part of
this epic is **generalizing the harness** so a second, differently-shaped engine
can share it — see "Harness generalization" below.

## How each engine is vendored (this drives feasibility)

| Engine   | Tech                | Vendored as | We control the build? |
|----------|---------------------|-------------|------------------------|
| v86      | plain JS + wasm     | prebuilt `libv86.js` + `v86.wasm` from upstream `latest` release | **No** (prebuilt artifact) |
| DOOM     | emscripten SDL2     | built via upstream `./scripts/build.sh` (`vendor/doom/build.sh` clones + runs it) | Partial (upstream build, our patches) |
| ScummVM  | emscripten SDL2     | `vendor/scummvm/build.sh` | Partial |
| TIC-80   | emscripten SDL2     | prebuilt official browser build (~2023) | **No** (see sdl-emscripten.md) |

The build story is the single biggest cost driver: an engine we don't compile
can only be moved off-thread by whatever worker mode upstream already ships.

## Per-engine plan

### 1. v86 — **recommended first** (separate mechanism from the harness)

**Premise check (done — corrects the issue text).** Grepping the vendored
`vendor/v86/libv86.js`: the only `new Worker` uses are an internal **zstd
decompression** worker and a **network** worker — *not* a CPU/emulator-core
worker. The `OffscreenCanvas` references are internal scaling buffers, not a
transferred render target. So the prebuilt `latest`-release artifact exposes
**no public "run the emulator in a worker" option** on the `V86` constructor.
Off-main-thread v86 is therefore not a flag flip; it means **we** create a
worker that loads `libv86.js` and constructs `V86` inside it, transferring an
`OffscreenCanvas` from the main-thread `<canvas>` for the renderer. This is
still lighter than the SDL recompiles (no toolchain), but more than "the issue
says it's supported." It does **not** use the `js/wasm-worker/`
`workerApi`/`protocol.js` contract at all — it's v86's own plumbing inside a
worker we own. The deliverable:

- Run the whole `V86` instance inside a worker we own (load `libv86.js`
  there), and either transfer an `OffscreenCanvas` for the renderer or post
  framebuffer rows back. v86's `screen_container` adapter assumes DOM text +
  canvas nodes, so the worker needs a renderer that targets OffscreenCanvas —
  confirm v86's canvas renderer accepts an OffscreenCanvas before committing,
  or render to an ImageData SAB like the SDL harness.
- Keep the existing `backend-types.js` `VmHandle` surface
  (`pause/resume/reset/saveState/destroy`) — `js/apps/machines/backends/v86.js`
  stays the seam; only its internals change.
- **`saveState` is the open question.** Today it `await emulator.save_state()`.
  In worker mode that's an async worker round-trip. v86's worker is event-driven
  (not parked in `Atomics.wait` like the SDL engines), so a `postMessage`
  request/response *should* work — unlike Mini vMac, v86 can answer messages
  after boot. Verify this early; if it can't, fall back to a SAB snapshot like
  Mini vMac's disk.
- **Pointer lock** (the shadow-DOM `lock_mouse()` workaround in `v86.js`) must be
  re-validated against worker mode — pointer lock is a main-thread/DOM concern,
  so it likely stays on the host side around the transferred canvas.

Feasibility: **high**. No recompile. Risk concentrated in save-state + pointer
lock across the worker boundary. Good proof that "off-main-thread" helps desktop
responsiveness before paying the SDL recompile cost.

Does **not** touch `js/wasm-worker/`. Tracked here for completeness; mechanically
it's a `backends/v86.js` rewrite.

### 2. DOOM — SDL2, we control the build (next after v86)

DOOM is built from upstream via `vendor/doom/build.sh`, so we *can* add
emscripten flags. Two routes:

- **`-sPROXY_TO_PTHREAD` + `OffscreenCanvas`** — emscripten runs `main()` on a
  pthread and proxies GL/DOM to the main thread. SDL2's video/input "just works"
  because the proxy forwards it. This is the cleanest fit for an SDL2 engine and
  is the route to evaluate first. Cost: recompile + verify input/audio still
  route correctly through the proxy; the shadow-DOM `specialHTMLTargets` /
  `getElementById` shims (sdl-emscripten.md) need a worker-context re-think.
- **Asyncify + manual `workerApi`** — heavier; only if PROXY_TO_PTHREAD can't be
  made to behave. This is closer to the Mini vMac model but requires patching
  the engine's SDL glue to call our `workerApi`, which DOOM's upstream does not
  do.

Note DOOM currently *no-ops* `emscripten_set_resize_callback_on_thread`
(`js/apps/doom/engine.js`) to keep its window fixed — that interacts with the
proxy path and must be re-checked.

Feasibility: **medium**. The recompile is the work; PROXY_TO_PTHREAD is a
well-trodden emscripten path. Likely the template for ScummVM.

### 3. ScummVM — SDL2, we control the build, but heaviest

Same PROXY_TO_PTHREAD approach as DOOM, but ScummVM is the most DOM-coupled of
the trio: it reads `window.innerWidth/Height` as "desktop resolution", has its
own `getElementById("canvas")` EM_JS helpers (the `installCanvasIdShim`
workaround), an external-sizing resize path, and a launcher that resizes
dynamically. Each of those assumes a main-thread DOM and must be re-proven under
the proxy (where DOM access is forwarded, not direct).

Strategy: land DOOM's PROXY_TO_PTHREAD pattern first, then port it here and burn
down ScummVM's DOM-coupling list one item at a time, verifying display +
resize + launcher + save games.

Feasibility: **medium-low**. Highest verification surface. Do last of the trio.

### 4. TIC-80 — blocked on the build

TIC-80 is a **prebuilt official browser artifact** (~2023 emscripten) we do not
compile, and sdl-emscripten.md already documents that this old glue mishandles
even simple main-thread resizes at `dpr>1`. Moving it off-thread would require
either (a) compiling TIC-80 ourselves with PROXY_TO_PTHREAD (new build pipeline,
not currently in the repo), or (b) hoping the prebuilt artifact has a worker
mode (it does not, in the vendored build).

Recommendation: **defer / out of scope for the first wave.** Revisit only after
the DOOM/ScummVM build pattern exists and could be pointed at a from-source
TIC-80 build. Track as the tail of the epic, not a near-term PR.

## Harness generalization (cross-cutting, needed before the SDL trio)

The SDL trio, if done via PROXY_TO_PTHREAD, mostly bypass `workerApi` (emscripten
proxies the DOM itself). But if any engine needs the manual `workerApi` route,
`protocol.js`/`emulator-worker.js` must shed their Mac-specific assumptions:

- `keyCode` is currently an MKC_ Mac code; generalize to forward
  `KeyboardEvent.code` (or a per-engine keymap, as `keymap.js` is for Mini vMac).
- `reset()` writing `0x91` is Mac-specific; make reset an engine-supplied hook.
- framebuffer format assumes RGBA-from-1bpp; fine for RGBA engines, document it.

Decide per-engine whether PROXY_TO_PTHREAD (no `workerApi`) or the manual route
(needs the above) is used **before** generalizing, so we don't abstract
speculatively.

## Documentation deliverable (acceptance criterion)

Add a **worker-model sibling section** to `.claude/rules/sdl-emscripten.md`
documenting the harness contract: the two-SAB layout (control + framebuffer),
the input lock protocol, the audio MessagePort bridge, the
"main-loop-parks-the-worker → snapshot via SAB, not postMessage" rule, the
`engineUrl` resolution gotcha (resolve from the *module* URL, not the document —
see `minivmac.js`), and teardown. This can land independently of any engine
migration and should probably be the **first PR** so the contract is written
down before more consumers arrive.

## Suggested PR sequence

1. **Docs:** worker-model section in `.claude/rules/sdl-emscripten.md` (no
   engine runtime; unblocks reviewers and future consumers).
2. **v86:** worker + OffscreenCanvas in `backends/v86.js` (no recompile; proves
   the responsiveness win). Verify save-state + pointer lock across the boundary.
3. **DOOM:** PROXY_TO_PTHREAD recompile; establish the SDL-trio pattern.
4. **ScummVM:** port the DOOM pattern; burn down DOM-coupling.
5. **TIC-80:** deferred — needs a from-source build first.

## Verification notes (apply to every PR)

- Playwright headless **cannot screenshot a 2D canvas** — verify pixels via
  `canvas.getContext('2d').getImageData(...)` / for v86 read the framebuffer, as
  #278 captured. P2P-free, so these run in the sandbox; full visual confirmation
  is on the PR preview deploy.
- The whole point is desktop responsiveness: include a check that dragging a
  window stays smooth while the guest is busy (e.g. main-thread long-task
  sampling), not just "the guest still boots."
- Each engine keeps its `VmHandle` / app surface identical so nothing
  downstream (Machines manager, app windows) changes.
