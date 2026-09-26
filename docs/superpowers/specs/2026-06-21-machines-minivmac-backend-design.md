# Machines: worker-based emulator harness + Mini vMac backend — design

**Status:** Approved design, ready for implementation plan.
**Date:** 2026-06-21
**Depends on:** the Machines app + backend abstraction shipped in PR #255
(`docs/superpowers/specs/2026-06-21-machines-vm-app-design.md`).

## Goal

Add a second Machines backend — **Mini vMac** (68k Macintosh, System 6.0.8 on a
Macintosh Plus) — and, in doing so, establish a **reusable off-main-thread
emulator runtime** (`sdk/lib/emulator/internal/`). The emulator wasm runs in a Web Worker;
a SharedArrayBuffer carries the framebuffer and input to/from the main thread,
which only blits pixels to the canvas and forwards mouse/keyboard. The desktop
UI stays responsive no matter what the guest is doing.

Mini vMac is the **first consumer** of this harness; its concrete needs shape
the abstraction (no generic framework designed against zero consumers). The
harness is built so the existing engines (DOOM, ScummVM, TIC-80, v86) can
migrate onto it later.

## Why a worker, not the main thread (the architecture decision)

pc's current emulators (DOOM/ScummVM/TIC-80) run emscripten SDL2 **on the main
thread**. That is fine for a game you focus on, but a Mac VM idling in a window
alongside Mail/Chat/etc. competes with the whole desktop for the main thread,
and a busy guest janks the UI. Eric's direction: emulators should be
off-main-thread as a platform property, starting here.

Two further forces point the same way:

1. **The only buildable Mini vMac wasm is worker-shaped.** The `mihaip/minivmac`
   fork's emscripten target (`-api esc`, `src/OSGLUESC.c`) never touches the DOM.
   It drives everything through a global `workerApi` object — video via
   `workerApi.blit()`, disk I/O via `workerApi.disks.{open,read,write,size,close}`,
   input via `workerApi.acquireInputLock()` + reads, audio via
   `workerApi.enqueueAudio()` — and reads its ROM/disk paths from a `/prefs`
   MEMFS file. Upstream Mini vMac (Gryphel) has **no** emscripten target at all.
   So adopting the worker model isn't extra work imposed on a standalone engine;
   it *is* the engine's native shape.
2. **Synchronous blocking I/O is correct in a worker.** emscripten on the main
   thread can't cleanly block on synchronous disk reads (needs Asyncify, slow);
   a worker blocks on a SAB futex (`Atomics.wait`). Mini vMac's esc glue expects
   synchronous disk reads — the worker satisfies that naturally.

What we deliberately do NOT copy from infinitemac: their disks stream as async
network chunks (the main reason their host is so elaborate). We vendor **one
whole small disk** held in worker memory, so disk reads are plain synchronous
array slices — a much smaller host than theirs.

## Non-goals

- **Not** migrating DOOM/ScummVM/TIC-80/v86 onto the harness — separate
  follow-up epic (different mechanisms: v86 is plain-JS-in-worker; the SDL2 trio
  needs Asyncify/proxying). This spec only builds the harness + Mini vMac.
- No second Mac engine (Basilisk II / SheepShaver / DingusPPC) — later spec.
- No VM settings, no multi-floppy swapping, no CD-ROM, no printer/serial — one
  disk, defaults only (matches the v86 backend's posture, YAGNI).
- No remote/streamed disk images (see "Everything is vendored").
- More than one disk in the gallery — start with one.

## Everything is vendored (the CORS finding)

v86 streams OS images from `i.copy.sh` only because that host sends
`Access-Control-Allow-Origin: *` — required under pc's COEP `require-corp`
(which we keep for SharedArrayBuffer). No equivalent CORS-enabled host exists
for Mac assets. Probed with the production Origin
(`https://codebutler.github.io`):

| Host | Result |
|---|---|
| `infinitemac.org` (ROM/worker) | 200, **no ACAO** |
| `cdn.infinitemac.org` (raw R2) | 200, **no ACAO** |
| `ia*.us.archive.org` (download) | 200 + ranges, **no ACAO** (HEAD/GET/ranged) |
| `gryphel.com` | 403 |

So the engine, ROM, and disk are all **vendored in-repo** — which also matches
pc's zero-remote-fetch philosophy. Mac Plus assets are tiny (ROM ~128 KB, an
800K floppy ~0.78 MB).

## Architecture

```
sdk/lib/emulator/internal/                    NEW — reusable off-main-thread runtime
  worker-host.js     main thread: spawn worker, alloc SABs, blit framebuffer
                     → canvas, forward input, lifecycle/teardown, returns a handle
  emulator-worker.js worker: importScripts(engine glue), provide the workerApi
                     the esc wasm calls, write /prefs into MEMFS, run callMain
  protocol.js        shared SAB layout + opcodes (imported by both; leaf module)
  audio-bridge.js    worklet glue for workerApi.enqueueAudio (main-thread audio)

apps/machines/backends/
  minivmac.js            Backend impl — thin adapter over worker-host
  minivmac-catalog.js    pure-data profiles (1 to start)
  minivmac-catalog.test.js
  registry.js            +1 lazy loader entry, +"minivmac" in GALLERY_BACKEND_IDS
  registry.test.js       expect the minivmac id

vendor/minivmac/
  build.sh           clone mihaip/minivmac @ pinned SHA, build the Plus esc
                     target (setup tool → emscripten_setup.sh → make)
  minivmac.js        built emscripten glue (classic worker script)
  minivmac.wasm      built engine
  vMac-Plus.rom      Macintosh Plus ROM (~128 KB)
  System-6.0.8.dsk   bootable 800K floppy (~0.78 MB)
  README.md          provenance (ROM + disk source) + how to rebuild
```

`index.js`, `manager.js`, `vm-window.js`, `store.js` in the Machines app are
**unchanged** — they call `catalog()` + `boot()` and use the returned
`VmHandle`. The Mac tile appears in the gallery automatically once registered.

### The worker harness (`sdk/lib/emulator/internal/`)

This is the centerpiece and the reusable payoff. Responsibilities split across
the SAB boundary:

**Main thread (`worker-host.js`)** — `startEngine({ engineUrl, canvas, prefs, disks, onExit })`:
- Allocate two SharedArrayBuffers: a **framebuffer SAB** (sized to the engine's
  max screen) and a **control SAB** (input ring-buffer + locks + status words,
  `Int32Array` for `Atomics`).
- Spawn `emulator-worker.js` (module worker), post it the SABs + engine URL +
  prefs + disk bytes (transferred/copied in).
- On `requestAnimationFrame`, when the worker has flagged a new frame, read the
  framebuffer SAB → `putImageData` (or a WebGL blit) onto the canvas. Mac Plus
  is 1-bit 512×342 → expand to RGBA in the blit.
- Forward pointer + key events: translate to the esc glue's encoding and push
  into the input ring (write word + `Atomics.notify`).
- Return a handle: `{ pause(), resume(), reset(), readDisk(i)→Uint8Array,
  destroy() }`.

**Worker thread (`emulator-worker.js`)**:
- `importScripts(engineUrl)` (the classic emscripten glue).
- Define the global `workerApi` the esc wasm calls — exact surface dictated by
  `OSGLUESC.c`:
  - `blit(x, y)` → copy the engine's screen buffer into the framebuffer SAB,
    set the new-frame flag.
  - `disks.open(name)→id`, `disks.read(id, bufPtr, start, count)`,
    `disks.write(...)`, `disks.size(id)`, `disks.close(id)` → back disks with
    in-worker `Uint8Array`s (the vendored or restored image bytes).
  - `acquireInputLock()` / `releaseInputLock()` + the input-value reads
    (mouse button/x/y, key code/state, speed) → drain the control SAB ring.
  - `enqueueAudio(ptr, len)` / `didOpenAudio(...)` → post PCM to the main-thread
    audio bridge.
  - `didOpenVideo(w, h)` → record screen dims for the blit.
  - `consumeDiskName()` → pending-insert queue (we pre-insert the boot disk).
- Write `/prefs` into MEMFS (`rom <path>`, `disk <path>`, `screen win/512/342`),
  `FS.createDataFile` the ROM + disk bytes, then `Module.callMain([])`.
- The esc main loop blocks on `Atomics.wait` for input; the host wakes it.

`protocol.js` holds the SAB byte layout + ring opcodes as shared constants so
host and worker can't drift. Keep it dependency-light (leaf module, bun-testable
in isolation — e.g. ring-buffer push/drain round-trips).

The harness API is engine-agnostic on purpose: `engineUrl` + `prefs` + `disks`
in, a framebuffer-blitting handle out. Mini vMac is the only caller now;
DOOM/etc. migrating later is the follow-up epic.

### Mini vMac backend (`minivmac.js`)

Thin adapter implementing the existing `Backend` contract:
- `id: "minivmac"`, `label: "Mini vMac (68k Mac)"`, **`exclusive: true`**.
- `catalog()` → `MINIVMAC_PROFILES`.
- `boot(container, profile, savedState)`:
  - Create the canvas in `container`.
  - Fetch the vendored ROM + (savedState ?? vendored disk) as bytes.
  - `startEngine({ engineUrl: "vendor/minivmac/minivmac.js", canvas,
    prefs: { rom, disk, screen: [512,342] }, disks: [diskBytes] })`.
  - Return a `VmHandle`: `pause/resume/reset` delegate to the harness handle;
    `saveState()` → `handle.readDisk(0)` wrapped in a `Blob`; `destroy()` →
    `handle.destroy()` + remove canvas.

`exclusive: true` still uses `emscripten-slot` semantics for the *Machines*
app's own "one Mac VM at a time" guard (and mutual exclusion vs. the existing
main-thread engines, which share `window`-level emscripten globals until they
migrate). Note: because the engine now lives in a Worker, the *page-global*
emscripten-globals collision that `emscripten-slot` originally guarded does not
apply to two workers — but we keep the slot for the app-level single-instance
UX. (If we later want multiple concurrent worker VMs, the slot guard relaxes;
out of scope here.)

### Catalog profile (one to start)

```js
{
  id: "sys608",
  name: "Mac OS — System 6.0.8",
  description: "Macintosh Plus · 512×342 1-bit",
  icon: "px-computer",
  config: {
    rom:  "vendor/minivmac/vMac-Plus.rom",
    disk: "vendor/minivmac/System-6.0.8.dsk",
  },
}
```

`config` stays backend-private (the manager never reads it), as with v86.

## Persistence (parity with v86)

Disk writes land in the worker's in-memory disk `Uint8Array`. `saveState()` →
`handle.readDisk(0)` copies those bytes across the worker boundary into a
`Blob`; `store.js` persists it to IndexedDB on close (unchanged). On the next
boot, `savedState` (if present) is fed in as the disk image instead of the
pristine vendored `.dsk`. The Mac VM remembers its desktop across reloads, like
a v86 VM remembers its state.

## Per-VM window (fixed size)

Mac Plus is a hard 512×342, 1-bit screen. The VM window is fixed-size (no
external-resize coupling), rendered at integer scale (target 2× ≈ 1024×684) and
letterboxed by the existing `.vm-screen-host` CSS (`overflow:hidden` + canvas
`max-*`). `vm-window.js` needs no change for the fixed case.

## Audio

Mac Plus audio: the worker's `enqueueAudio` posts PCM to a main-thread
`AudioWorklet` (`audio-bridge.js`), using the shared `sdk/system/audio.js`
`ensureAudio`/`getAudioCtx` plumbing. Torn down with the VM. Acceptable to ship
v1 muted and wire audio second if it adds risk — flagged in the plan.

## Icon

`px-computer` (`pixelarticons/computer.svg`, a boxy classic computer) ships v1.
A more Mac-specific glyph can be added to `img/icons/yore/` later per
`.claude/rules/icons.md` (+ manifest rebuild). Not a blocker.

## Testing

- **bun (pure leaf modules):** `protocol.js` ring-buffer push/drain + SAB-layout
  round-trips; `minivmac-catalog.test.js` (ids unique, paths present, shape);
  update `registry.test.js` to expect the `minivmac` id. The worker/host DOM
  paths are Playwright-verified, not bun (they need SAB + Worker + canvas).
- **Visual (Playwright, headless `--no-sandbox`, cross-origin-isolated so SAB
  works):** launch the app, open the gallery, pick System 6.0.8, boot, and
  screenshot the booted Mac desktop. Confirms: worker spawns, framebuffer blits,
  the Mac reaches the Finder, the window sizes correctly. Before/after
  screenshots committed under `.screenshots/<branch>/` with sidecars.
- **Gates:** lint / format:check / typecheck / bun test all green before PR.

## Risks / de-risk order (the plan front-loads these)

1. **Build spike (highest risk, do first).** Can we build the `mihaip/minivmac`
   Plus esc target with emsdk to a `minivmac.js`/`.wasm`? The fork's
   `emscripten_setup.sh` + `make` is the recipe, but it may carry
   infinitemac-specific build assumptions. **Milestone 1 = the esc wasm boots
   the vendored ROM+disk to the Finder under a *minimal throwaway host*** (a
   standalone HTML page implementing just enough `workerApi`), proving the wasm
   + the protocol before any pc integration.
2. **`workerApi` protocol fidelity.** The host must match `OSGLUESC.c` exactly
   (SAB layout, disk sector semantics, input encoding, audio format). Derive it
   by reading `OSGLUESC.c` and, where useful, porting infinitemac's worker host
   (Apache-2.0) — but reimplemented against our single-whole-disk model, not
   their chunked streaming.
3. **Atomics/blocking.** The esc main loop blocks on `Atomics.wait` in the
   worker; verify the host's input-notify wakes it and that teardown doesn't
   deadlock a blocked worker (terminate the Worker, don't await it).
4. **ROM + disk provenance.** Document both sources in
   `vendor/minivmac/README.md`; same redistribution posture as infinitemac.
5. **Audio** is the most self-contained risk — can ship muted first.
```
