# Amp MilkDrop Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a fourth Amp visualizer mode, MilkDrop. It runs projectM (wasm, WebGL2, in a worker) with the Cream of the Crop presets and Winamp's preset keys, and goes full screen on double-click. It works on the DOM renderer, `?renderer=skia`, and the native desktop.

**Architecture:** projectM is vendored, built from source with emscripten, into an ES module. A platform worker host binds it to a WebGL2 context from `openWorkerWebGL`, which serves both the browser and the native host. A public `sdk/lib/milkdrop.ts` session, shaped like `sdk/lib/tuxracer.ts`, drives that worker. Amp owns the policy, kept in pure, tested modules: preset order, keys, click arbitration and persistence. Amp also owns the UI wiring. Two generic platform fixes land first:
- a real browser WebGL2 from `openWorkerWebGL`;
- the native WebGL2 entry points projectM calls.

**Tech Stack:** TypeScript (no build step), emscripten 6 (`/opt/homebrew/bin/emcc`), CMake, projectM v4.1.8 (C++), bun test, agent-browser, native GPU tests (`YORE_SKIA_GPU_TESTS=1`).

**Spec:** `docs/superpowers/specs/2026-10-25-amp-milkdrop-design.md`

## Global Constraints

- Vendored and built from source; never npm, never a CDN. Pin projectM to tag `v4.1.8` by commit SHA in `vendor/projectm/build.sh`.
- Any projectM source change goes in a `codebutler/projectm` fork. Never contact upstream projectM or Koel.
- Presets ship as ONE packed file under `vendor/projectm/`, fetched only on first use of MilkDrop. Not a disc package.
- Engine and presets are never fetched unless the mode is MilkDrop.
- All projectM work runs in a worker. It is display-paced: draw on `onCanvasWorkerFrameDue` and commit after each frame. Publish frames with `workerFramePublisher` for Skia.
- Works on DOM, `?renderer=skia`, and the native desktop. Where WebGL2 is missing, refuse loudly with a visible message, never a black panel.
- Nothing below `apps/amp/` knows about Amp. Nothing in the vendor fork or shared code branches on an app.
- Debug flag `localStorage["yore.amp.milkdropDebug"]="1"` gives `[amp-milkdrop]` lines (load times, preset changes, commits, GL errors). The worker side logs through the same flag passed in its boot message.
- Auto-advance about every 15 s (`AUTO_ADVANCE_MS = 15000`) with a soft transition, shuffled.
- Keys: Space = next (soft), H = next (hard), Backspace = previous (history), R = shuffle toggle, Scroll Lock = lock toggle, L = Choose Preset….
- LGPL-2.1: ship projectM's `COPYING` and a source pointer in `vendor/projectm/`. Add the preset pack's `LICENSE.md` notice and the credit "Curated by Jason Fletcher (ISOSCELES)".
- Run only targeted tests locally, plus `bun run lint && bun run format:check && bun run typecheck`. Never `git add -A`.

## Review Focus

1. **A preset that fails to load** (projectM rejects it, or its shader fails to compile) must skip to the next preset and record the failure. It must never leave a black or frozen panel. Pinned in Task 6 (`next skips failed`) and Task 5 (`preset-failed` message).
2. **A tiny or zero-sized panel**: the Viz window collapsed or squashed, or the mobile layout. The session clamps the backing store to at least 1×1 with no GL error. Pinned in Task 5 (`clampBacking`).
3. **Leaving MilkDrop or quitting Amp while the engine or pack is still loading** must leave no orphan worker and no late error dialog. Pinned in Task 5 (`dispose during boot`) and Task 7.
4. **GPU context loss** must rebuild projectM and reload the current preset. Pinned in Task 5 (`context restored reloads preset`).
5. **No audio yet, paused or stopped** (`readWaveData()` returns null or a still signal): feed silence (128s) and keep animating. **A stored preset name missing from the pack** (the pack changed): start from a shuffled pick. Pinned in Task 6 (`restore unknown name`) and Task 7.

---

### Task 1: Real WebGL2 from `openWorkerWebGL` on every host

**Files:**
- Modify: `sdk/lib/webgl.ts`, `sdk/platform/webgl-worker.ts`, `sdk/platform/browser-webgl-worker.ts`, `sdk/platform/native/webgl/worker-webgl.ts`
- Test: `sdk/platform/browser-webgl-worker.test.ts` (new), `sdk/platform/native/webgl/worker-canvas.test.ts` (extend if it covers `openNativeWorkerWebGL`, else a new `worker-webgl.test.ts`)

**Interfaces:**
- Produces: `openWorkerWebGL(surface: WorkerSurface, attributes?: WebGLContextAttributes, options?: { readonly version?: 1 | 2 }): Promise<WorkerWebGL | null>`. The same third parameter is threaded through `openPlatformWorkerWebGL` → `openBrowserWorkerWebGL` and `NativeWorkerWebGLModule.openNativeWorkerWebGL`. When `version: 2`, the result's `gl` is a WebGL2 context and `version === 2`, or the result is `null`. Leaving `version` out keeps today's behavior exactly (Teapot, Tux Racer).

- [ ] **Step 1: Write the failing tests.** `browser-webgl-worker.test.ts` installs a fake `globalThis.OffscreenCanvas` class *before* a dynamic import of the module. The fake records the `getContext` kind and returns a stub with `isContextLost()`.
  - `version 2 asks for webgl2`: asserts the recorded kind `=== "webgl2"` and `view.version === 2`.
  - `default stays webgl`: asserts the kind is `"webgl"` and `view.version` is `1` or `undefined`.
  - `webgl2 unavailable is null`: the fake returns `null` for `"webgl2"`, and the result is `null`.
  - Native: `version 2 on a v1 surface is null` calls `openNativeWorkerWebGL({…, version: 1}, {}, { version: 2 })` and expects `null` before any FFI is touched. Check the version first, ahead of `openDrawingBuffer`.
- [ ] **Step 2: Run them and see them fail.** `bun test sdk/platform/browser-webgl-worker.test.ts sdk/platform/native/webgl/` should FAIL: the third argument is ignored.
- [ ] **Step 3: Implement.** The browser calls `getContext(version === 2 ? "webgl2" : "webgl", attributes)` and returns `version` on the view. Native returns `null` when `options.version === 2 && surface.version !== 2`. Update the JSDoc on `openWorkerWebGL` and add a ```ts example opening WebGL2.
- [ ] **Step 4: Run the tests again.** Same command; they should PASS. Also run `bun test sdk/platform/native/webgl/ sdk/platform/renderer/skia-worker-canvas.test.ts` and confirm no regressions.
- [ ] **Step 5: Commit.** `fix(webgl): openWorkerWebGL opens a real WebGL2 context when asked`

### Task 2: Vendor and build projectM

**Files:**
- Create: `vendor/projectm/build.sh`, `vendor/projectm/shim.c`, `vendor/projectm/SOURCE.md`, `vendor/projectm/COPYING` (projectM's LGPL-2.1 text), and the build outputs `vendor/projectm/projectm.mjs` + `vendor/projectm/projectm.wasm`.
- Modify: `.claude/rules/vendoring.md` only if it keeps a per-vendor list; otherwise leave it.

**Interfaces:**
- Produces: `createProjectM(moduleArg?: object): Promise<ProjectMModule>`, the ES6 default export of `projectm.mjs`. The module exports, all called with the GL context current:

| C function | Behavior |
|---|---|
| `int pm_create(int width, int height)` | 0 = ok, nonzero = failure |
| `void pm_destroy(void)` | |
| `void pm_resize(int width, int height)` | |
| `int pm_load_preset(const char* utf8, int smooth)` | 0 = ok, nonzero = rejected |
| `void pm_pcm_u8_mono(const uint8_t* samples, int count)` | wraps `projectm_pcm_add_uint8(…, PROJECTM_MONO)` |
| `void pm_render(void)` | |
| `void pm_set_soft_cut(double seconds)` | |
| `void pm_set_texture_path(const char* path)` | |

  Also exported: `_malloc`, `_free`, and the runtime methods `GL`, `HEAPU8`, `stringToUTF8`, `lengthBytesUTF8`, `FS`. `pm_create` turns off projectM's own switching, so Amp drives every change: a very long preset duration, hard cuts disabled.

- [ ] **Step 1: Write `build.sh`.** It clones `https://github.com/projectM-visualizer/projectm` at the pinned SHA for `v4.1.8` into `$TMPDIR`. Allow `PROJECTM_SRC=<checkout>` for local iteration, as `vendor/wren/build.sh` does. It configures with `emcmake cmake` (projectM's emscripten options, static lib, no tests, no SDL), then links `shim.c` with:

  ```
  -O3 -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createProjectM -sENVIRONMENT=worker
  -sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2 -sALLOW_MEMORY_GROWTH -sFILESYSTEM=1
  -sEXPORTED_FUNCTIONS=_pm_create,_pm_destroy,_pm_resize,_pm_load_preset,_pm_pcm_u8_mono,_pm_render,_pm_set_soft_cut,_pm_set_texture_path,_malloc,_free
  -sEXPORTED_RUNTIME_METHODS=GL,HEAPU8,stringToUTF8,lengthBytesUTF8,FS
  ```

  No pthreads: the build needs no SharedArrayBuffer. Use `EM_CACHE=/private/tmp/emcache`, as in `.claude/rules/wren.md`. Koel's `src/koel_projectm.cpp` is a reference only.
- [ ] **Step 2: Run the build.** `EM_CACHE=/private/tmp/emcache bash vendor/projectm/build.sh` should write both outputs. Record their sizes in `SOURCE.md`, along with the upstream URL, SHA, emcc version, the flags above, the LGPL note, and "rebuild, never hand-edit".
- [ ] **Step 3: Check the exports.** `grep -c "_pm_render\|GL" vendor/projectm/projectm.mjs` should be nonzero, and `node -e` (or `bun -e`) importing the `.mjs` should not throw at parse time.
- [ ] **Step 4: Commit.** `feat(projectm): vendor projectM 4.1.8 as a WebGL2 wasm module` (stage the six files by path).

### Task 3: Native WebGL2 covers what projectM calls

**Files:**
- Create: `scripts/gl-calls.mjs` (pure: `glContextCalls(glueSource: string): string[]`, the sorted unique `GLctx.<name>(` method names in an emscripten glue), `scripts/gl-calls.test.mjs`
- Create: `sdk/platform/native/webgl/projectm-coverage.test.ts`, a gate
- Modify: `sdk/platform/native/webgl/webgl1.ts` (the `GLES` symbol table plus `NativeWebGL2RenderingContext`), `sdk/platform/native/webgl/webgl1.test.ts`

**Interfaces:**
- Consumes: `vendor/projectm/projectm.mjs` (Task 2).
- Produces: `NativeWebGL2RenderingContext` implements every method `glContextCalls(projectm.mjs)` lists.

- [ ] **Step 1: Write the failing tests.**
  - `gl-calls.test.mjs`: `glContextCalls("GLctx.bindSampler(a);GLctx.bindSampler(b);GLctx['x'];GLctx.drawArrays(0)")` deep-equals `["bindSampler","drawArrays"]`.
  - `projectm-coverage.test.ts`: reads the glue, takes `glContextCalls`, and expects `missing` (names with no function anywhere on `NativeWebGL2RenderingContext.prototype`'s chain) to equal `[]`. Export the class, or a `nativeWebGL2Prototype()` accessor, for this test only if it is not already reachable.
- [ ] **Step 2: Run them.** `bun test scripts/gl-calls.test.mjs sdk/platform/native/webgl/projectm-coverage.test.ts` should leave the coverage test FAILING and listing the missing methods. Expect at least the sampler family; read the real list.
- [ ] **Step 3: Implement each missing method** on `NativeWebGL2RenderingContext` over the ES 3.0 C entry points. Add each C symbol to `GLES` with its FFI types. Follow the existing ones: WebGL IDL argument conversion, wrapper objects via `NativeWebGLObject` subclasses for new object kinds (`WebGLSampler`, …), and errors through the context's error queue. Give each method a `webgl1.test.ts` case against the fake GLES table, asserting the C call and arguments it makes.
- [ ] **Step 4: Run the tests again.** `bun test scripts/gl-calls.test.mjs sdk/platform/native/webgl/` should PASS, coverage test included.
- [ ] **Step 5: Commit.** `feat(native-webgl): WebGL2 entry points projectM needs` (append to `docs/native-webgl.md` which WebGL2 methods are now covered).

### Task 4: Preset pack format and builder

**Files:**
- Create: `sdk/lib/milkdrop/preset-pack.ts` (pure leaf, headless), `sdk/lib/milkdrop/preset-pack.test.ts`
- Create: `vendor/projectm/build-presets.mjs`, plus its outputs `vendor/projectm/cream-of-the-crop.pack` and `vendor/projectm/PRESETS-LICENSE.md` (a verbatim copy of the pack's LICENSE.md, with the curator credit)

**Interfaces:**
- Produces:
  ```ts
  export interface PackEntry { readonly path: string; readonly kind: "preset" | "texture"; readonly bytes: Uint8Array }
  export interface PresetPack {
    readonly presets: readonly { readonly name: string; readonly folder: string }[];
    presetText(index: number): string;
    readonly textures: readonly { readonly path: string; readonly bytes: Uint8Array }[];
  }
  export function encodePresetPack(entries: readonly PackEntry[]): Uint8Array; // uncompressed
  export function decodePresetPack(bytes: Uint8Array): PresetPack;          // uncompressed
  ```
  The layout is ASCII magic `YMDP`, then a `u32le` version (1), then a `u32le` index byte length, then the UTF-8 JSON index `[{ path, kind, offset, length }]`, then the payload. `name` is the file name without `.milk`. `folder` is its directory within the pack. Presets are sorted by `path`. The file on disk is that buffer gzip-compressed. The worker decompresses it with `DecompressionStream("gzip")`.

- [ ] **Step 1: Write the failing tests.**
  - `round trip`: two presets and one texture → `decodePresetPack(encodePresetPack(e))` gives the right names and folders, `presetText(1)`, and the texture bytes.
  - `bad magic throws "not a preset pack"`.
  - `unknown version throws`.
  - `index past end throws`.
- [ ] **Step 2: Run them.** `bun test sdk/lib/milkdrop/preset-pack.test.ts` should FAIL.
- [ ] **Step 3: Implement** `preset-pack.ts`. It imports nothing.
- [ ] **Step 4: Run them again.** They should PASS.
- [ ] **Step 5: Write `build-presets.mjs`.** It shallow-clones `projectM-visualizer/presets-cream-of-the-crop` at a pinned SHA into a fresh `$TMPDIR` directory, collects every `*.milk`, encodes, gzips (level 9), and writes the `.pack`. It prints the count, raw size and packed size. Textures: if the presets reference textures and `projectM-visualizer/presets-milkdrop-texture-pack` at a pinned SHA packs to 10 MB or less, include it as `kind: "texture"`. Otherwise leave it out and say so in `SOURCE.md`, with the count of presets that reference a missing texture.
- [ ] **Step 6: Run the builder.** `bun vendor/projectm/build-presets.mjs` should print `9795 presets` (or the pinned commit's real count). Record that count and the sizes in `SOURCE.md`.
- [ ] **Step 7: Commit.** `feat(projectm): Cream of the Crop preset pack`

### Task 5: Worker host and the `sdk/lib/milkdrop.ts` session

**Files:**
- Create: `sdk/platform/vendors/projectm-worker-host.ts` (binds the module to a surface)
- Create: `sdk/lib/milkdrop/internal/milkdrop-worker.ts` (worker entry; the protocol only)
- Create: `sdk/lib/milkdrop/protocol.ts` (pure: message types, `freshSampleCount`, `clampBacking`), `sdk/lib/milkdrop/protocol.test.ts`
- Create: `sdk/lib/milkdrop.ts` (page client), `sdk/lib/milkdrop.test.ts` (with a fake Worker)

**Interfaces:**
- Consumes: Task 1 `openWorkerWebGL(…, { version: 2 })`, Task 2 `createProjectM`, Task 4 `decodePresetPack`.
- Produces (page):
  ```ts
  export interface MilkdropPreset { readonly name: string; readonly folder: string }
  export class MilkdropUnavailableError extends Error {}   // no WebGL2 / engine failed to start
  export interface MilkdropSession {
    readonly presets: readonly MilkdropPreset[];
    load(index: number, transition: "soft" | "hard"): void;
    pushAudio(wave: Uint8Array | null, dtSeconds: number): void; // null → silence
    resize(cssWidth: number, cssHeight: number): void;
    onPresetLoaded(fn: (index: number) => void): void;
    onPresetFailed(fn: (index: number, reason: string) => void): void;
    onError(fn: (error: Error) => void): void;                   // fatal, after start
    dispose(): Promise<void>;
  }
  export function startMilkdrop(canvas: Canvas, options: { readonly signal: AbortSignal; readonly debug?: boolean }): Promise<MilkdropSession>;
  ```
  - `protocol.ts`:
    - `freshSampleCount(dtSeconds, sampleRate, windowLength): number` returns `round(sampleRate·dt)`, clamped to `[0, windowLength]`.
    - `clampBacking(css, scale): { width, height }` multiplies by `scale`, rounds, and floors at 1.
  - Worker messages:
    - In: `boot` (canvas binding, `packUrl`, `moduleUrl`, `displayPaced`, `debug`), `frame` (`pcm: Uint8Array`, transferred), `load` (`index`, `smooth`), `resize`, `quit`.
    - Out: `ready` (`presets`), `frame`, `preset-loaded`, `preset-failed`, `fatal`, `log`.

- [ ] **Step 1: Write the failing protocol tests.**
  - `freshSampleCount(1/60, 48000, 2048) === 800`
  - `freshSampleCount(1, 48000, 2048) === 2048`
  - `freshSampleCount(-1, 48000, 2048) === 0`
  - `clampBacking({width:0,height:0}, 2)` gives `{1,1}`; `clampBacking({width:150.4,height:60}, 2)` gives `{301,120}`
- [ ] **Step 2: Write the failing session tests** in `milkdrop.test.ts`, with a fake `Worker` global and a stub Canvas transfer.
  - `dispose during boot`: `dispose()` before `ready` posts `quit`, rejects the start promise with an `AbortError`, and calls no listener afterwards.
  - `fatal before ready rejects with MilkdropUnavailableError` carrying the worker's text.
  - `pushAudio trims to fresh samples`: posts a `frame` whose pcm length equals `freshSampleCount`.
  - `pushAudio(null)` posts 128s.
  - `context restored reloads preset`: a worker `preset-loaded` 3, then `log`, then a restored-context `preset-loaded` 3, and the listener sees 3 twice. This pins that the worker re-sends the load after restore.
- [ ] **Step 3: Run them.** `bun test sdk/lib/milkdrop/protocol.test.ts sdk/lib/milkdrop.test.ts` should FAIL.
- [ ] **Step 4: Implement `protocol.ts` and `milkdrop.ts`.** Follow `sdk/lib/tuxracer.ts`: `transferCanvasToWorker(canvas, w, h, { context: "webgl2" })`, `postCanvasToWorker`, `commitCanvasWorkerFrame` on each worker `frame`, and `onCanvasWorkerFrameDue` posting the queued pcm as a `frame` message. Resolve module and pack URLs from `import.meta.url`: `../../vendor/projectm/projectm.mjs` and `…/cream-of-the-crop.pack`. A start that times out (60 s) rejects with `MilkdropUnavailableError`.
- [ ] **Step 5: Implement the worker host.** `installProjectMWorkerHost(surface, opts)`:
  - Open the view with `openPlatformWorkerWebGL(surface, { alpha: false, antialias: false }, { version: 2 })`. If it gives `null`, throw `"MilkDrop needs WebGL2"`.
  - For a native surface, wrap it in `NativeWorkerWebGLCanvas`, as `tuxracer-worker-host.ts` does.
  - `createProjectM()`, then `GL.registerContext(view.gl, { majorVersion: 2, minorVersion: 0 })` and `GL.makeContextCurrent(handle)`, then `pm_create`.
  - Write textures into `FS` under `/textures` and call `pm_set_texture_path("/textures")`.
  - Each frame: copy the pcm into the heap, then `pm_pcm_u8_mono`, `pm_render`, `view.commit()`, and the frame publisher.
  - A load that returns nonzero → post `preset-failed`.
  - On `onContextLost`, stop rendering. On `onContextRestored`, re-register the context, `pm_create` again, re-load the current preset, and re-post `preset-loaded`.

  The worker entry fetches and decompresses the pack (logging timings when debug is on) and posts `ready` with the presets. With `displayPaced`, it draws only on `frame`; otherwise it runs its own `requestAnimationFrame`, as `.claude/rules/workers.md` describes.
- [ ] **Step 6: Run the tests again.** Same command; they should PASS. Also run `bun run typecheck`, which covers the public-import and layer gates.
- [ ] **Step 7: Commit.** `feat(lib): MilkDrop session over a projectM worker`

### Task 6: Amp preset policy, keys and click arbiter (pure)

**Files:**
- Create: `apps/amp/milkdrop-playlist.ts`, `apps/amp/milkdrop-playlist.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const AUTO_ADVANCE_MS = 15000;
  export const DOUBLE_CLICK_MS = 300;
  export interface PresetPlaylist {
    readonly current: number | null;
    readonly shuffle: boolean;
    readonly locked: boolean;
    next(): number;                 // shuffled order or index order; skips failed
    previous(): number | null;      // history back; null at its start
    choose(index: number): number;
    markFailed(index: number): void;
    setShuffle(on: boolean): void;
    setLocked(on: boolean): void;
    tick(nowMs: number): number | null;  // index to load when AUTO_ADVANCE_MS elapsed since the last change and not locked
    noteChanged(nowMs: number): void;
  }
  export function createPresetPlaylist(o: { count: number; names: readonly string[]; shuffle: boolean; locked: boolean; startName: string | null; random: () => number }): PresetPlaylist;
  export type MilkdropKeyAction = "next" | "hard" | "previous" | "shuffle" | "lock" | "choose";
  export function milkdropKeyAction(key: string): MilkdropKeyAction | null; // " ", "h"/"H", "Backspace", "r"/"R", "ScrollLock", "l"/"L"
  export function createClickArbiter(o: { delayMs: number; onSingle: () => void; setTimer: (fn: () => void, ms: number) => () => void }): { press(clickCount: number): void; dispose(): void };
  ```

- [ ] **Step 1: Write the failing tests** (seeded `random`, injected timer).
  - `shuffle visits every preset once per cycle`
  - `index order when shuffle off`
  - `previous walks history`
  - `previous at start is null`
  - `next skips failed`
  - `tick advances after 15000`
  - `tick returns null while locked`
  - `restore known name starts there`
  - `restore unknown name picks from shuffle`
  - key table, every key in the list above
  - `single click fires after 300ms`
  - `double click cancels the pending single`
- [ ] **Step 2: Run them.** `bun test apps/amp/milkdrop-playlist.test.ts` should FAIL.
- [ ] **Step 3: Implement.** Pure, with no imports beyond types.
- [ ] **Step 4: Run them again.** They should PASS.
- [ ] **Step 5: Commit.** `feat(amp): MilkDrop preset playlist, keys and click arbiter`

### Task 7: Amp wiring — the mode, menu, Choose Preset, label, persistence

**Files:**
- Modify: `apps/amp/store.ts` (`VizMode` gains `"milkdrop"`; persisted prefs `yore-amp-milkdrop-shuffle` default `true`, `yore-amp-milkdrop-locked` default `false`, `yore-amp-milkdrop-preset` storing the preset NAME, default none)
- Modify: `apps/amp/amp-window.ts` (viz host, cycle, loop, keys, menu)
- Modify: `apps/amp/index.ts` (route the Viz window's keys to the driver, dispose on quit)
- Modify: `apps/amp/help.md`
- Test: `apps/amp/amp-window.test.ts` (extend)

**Interfaces:**
- Consumes: Task 5 `startMilkdrop`, `MilkdropSession`, `MilkdropUnavailableError`; Task 6 everything.
- Produces: driver additions `milkdropKey(key: string): boolean` (true = consumed) and `openPresetChooser(): void`.

- [ ] **Step 1: Write the failing driver tests** in `amp-window.test.ts`, extending its existing harness. Stub `startMilkdrop` through an injectable `startSession` option on the driver.
  - `cycle reaches milkdrop then wave`
  - `milkdrop starts the session once`
  - `pause keeps feeding silence in milkdrop` (pauseViz does not cancel the tick while the mode is milkdrop, and pushAudio gets `null`)
  - `leaving milkdrop disposes the session`
  - `unavailable shows the message`: a rejected start puts the panel's Text `"MilkDrop is unavailable: <reason>"`, and falls back to no canvas, not black
  - `stored preset restored by name`
- [ ] **Step 2: Run them.** `bun test apps/amp/amp-window.test.ts` should FAIL.
- [ ] **Step 3: Implement the panel.** In `attachViz`, the host holds two siblings: the painter Canvas (today's) and a GL Canvas, without `pixelated()`. Only the current mode's canvas is visible. Above both sits an absolutely positioned name label: a `Text` in the technical font with `accent(0.9)`, shown 2500 ms after each `preset-loaded`. A status `Text` also sits there for loading ("Loading MilkDrop…") and for unavailable.
  - The session starts on the first entry into milkdrop and is disposed when the mode leaves it, the window closes, or on `onQuit`.
  - Use `onResize` on the GL canvas and filter it with `e.id === canvas.id`, as gui-apps.md warns. Call `session.resize` from it.
- [ ] **Step 4: Implement the loop.**
  - In milkdrop mode, `vizDraw` calls `session.pushAudio(readWaveData(), dt)`, where `dt` comes from the scheduler frame timestamps, and then `playlist.tick(now)`. A non-null tick → `session.load(i, "soft")`.
  - `pauseViz`/`stopViz` keep the tick running in milkdrop, with `null` audio, so it animates on silence.
  - `preset-failed` → `playlist.markFailed(i)` and load `next()`.
  - `preset-loaded` → `noteChanged`, persist the name, show the label.
- [ ] **Step 5: Implement keys and menu.**
  - `index.ts` adds `vizWin.onKey(e => { if (driver.milkdropKey(e.key)) e.consume(); })`. Only milkdrop mode consumes.
  - The Viz panel's right-click in milkdrop mode opens a `Menu` with:
    - Next Preset (`Space`)
    - Previous Preset (`Backspace`)
    - Hard Cut (`H`)
    - separator
    - Shuffle Presets (check, `R`)
    - Lock Preset (check, `Scroll Lock`)
    - separator
    - Choose Preset… (`L`)

    Use `.shortcutHint(...)`. In other modes it keeps the backend menu. The marquee's right-click always opens the backend menu.
  - Choose Preset… opens `openQuickOpen({ anchor: host.rect(), items: presets.map((p, i) => ({ id: String(i), label: p.name, detail: p.folder })), placeholder: "Find a preset", onPick })`, with `environmentOf(host)`. Picking a preset → `playlist.choose(i)`, then load it soft.
- [ ] **Step 6: Write the help.** Add `help.md` a "MilkDrop" section covering the mode, the auto-advance, the key table, the menu and double-click full screen. It credits projectM (LGPL-2.1) and the preset curator.
- [ ] **Step 7: Run the tests again.** `bun test apps/amp/` should PASS. Also run `bun run lint && bun run format:check && bun run typecheck`.
- [ ] **Step 8: Commit.** `feat(amp): MilkDrop visualizer mode`

### Task 8: Full screen on double-click

**Files:**
- Modify: `apps/amp/amp-window.ts`
- Test: `apps/amp/amp-window.test.ts`

**Interfaces:**
- Consumes: Task 6 `createClickArbiter`, `DOUBLE_CLICK_MS`; `Overlay` from `sdk/gui/toolkit.ts`; `sdk/system/keyboard.ts` (the broker push).

- [ ] **Step 1: Write the failing tests.**
  - `single click in milkdrop cycles after the delay`
  - `double click opens the overlay and does not cycle`
  - `Escape closes the overlay and the canvas returns to the panel`
  - `keys work while full screen`: Space while the overlay is open calls `load(next, "soft")`
  - `other modes keep the instant click`
- [ ] **Step 2: Run them.** `bun test apps/amp/amp-window.test.ts` should FAIL.
- [ ] **Step 3: Implement.** In milkdrop mode, route the canvas's `onClick` through the arbiter (`press(sample.clickCount)`). `onDoubleClick` opens full screen using MediaControls' presentation pattern (`sdk/gui/internal/widgets/media-controls.ts`):
  - put a placeholder Box where the GL canvas was;
  - open `new Overlay({ dismissOnEscape: true }).background(rgbColor(0,0,0))` with a stage Box;
  - move the live GL canvas into the stage, filling it, and resize the session to the stage;
  - push a keyboard-broker handler that routes `milkdropKey`.

  On close (Escape, double-click on the stage, Amp quitting, or the mode changing): put the canvas back at the placeholder, resize, and pop the handler. Single clicks in the overlay do nothing.

  If moving a transferred canvas does not keep presenting on one renderer, measure it first (frames drawn against shown). Then fix it generically in that renderer's widget re-parenting, or start a second session on an Overlay canvas and load the current preset there. Record which one you chose in the commit body.
- [ ] **Step 4: Run them again.** `bun test apps/amp/amp-window.test.ts` should PASS.
- [ ] **Step 5: Commit.** `feat(amp): MilkDrop full screen on double-click`

### Task 9: Native GPU test, real-browser verification, blog, PR

**Files:**
- Create: `scripts/native/milkdrop-gpu.test.ts` and its worker fixture `scripts/native/fixtures/milkdrop-gpu-worker.ts`
- Modify: `package.json` (add the GPU test to the `test` file list next to `scripts/native/webgl-parity-gpu.test.ts`)
- Create: `blog/2026-10-25-<slug>.md` (via the `session-blog-post` skill)

- [ ] **Step 1: Write the GPU test.** Base it on `scripts/native/webgl-parity-gpu.test.ts`, gated the same way. It opens `surfaces.open(64, 64, "webgl2")` and runs a fixture worker that calls `installProjectMWorkerHost`. The worker loads one fixed preset, chosen by name and recorded in the test, then renders 60 frames of a 440 Hz synthetic sine converted to u8, `readPixels`, and posts the lit-pixel count and `getError()`. Assert lit pixels > 0 and `getError() === 0`.
- [ ] **Step 2: Run it** on this Mac: `YORE_SKIA_GPU_TESTS=1 YORE_SKIA_FFI_LIBRARY=… YORE_ANGLE_CACHE=… bun test scripts/native/milkdrop-gpu.test.ts` should PASS. Then launch `bun run native:desktop`, open Amp, play a MIDI, switch to MilkDrop, and screenshot it.
- [ ] **Step 3: Verify in agent-browser.** Use a worktree-scoped session, `?user=Eric&saver=0&welcome=0`, and the SwiftShader flags if there's no GPU. Play `/Home/Music` MIDI and an MP3, then work through the checklist, screenshotting each:
  - wave → circle → bars → milkdrop
  - a live preset painting
  - the name label
  - Space / H / Backspace / R / L / Scroll Lock
  - the right-click rows, and Choose Preset… filtering "dancer"
  - double-click full screen, and Escape back
  - pause keeps animating
  - quit and relaunch restores the preset

  Repeat under `?renderer=skia`.
  - **Measure:** run `yoreFrameClock.dump()` with `yore.canvas.clockDebug=1` while dragging another window. There should be no main-thread long task attributable to Amp. Compare drawn against shown frames using the `[amp-milkdrop]` commit count.
  - **Reference:** take before/after shots of the wave, circle and bars modes against `origin/main` in a second worktree on a second port; they should be unchanged.
  - **Network:** opening Amp in wave mode fetches no `projectm.*` and no `.pack` (DevTools network list).
- [ ] **Step 4: Run the full gates.** `bun run lint && bun run format:check && bun run typecheck` should be clean. Run only the targeted `bun test` paths from Tasks 1–8.
- [ ] **Step 5: Write the blog post and open the PR.** Write the post with the `session-blog-post` skill. Open the PR with `gh pr create --attach` and the screenshots. Commit the post by path on this branch.
