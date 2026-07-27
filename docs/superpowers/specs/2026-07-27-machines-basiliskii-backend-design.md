# Machines: Basilisk II backend (via Infinite Mac) — design

**Status:** Proposed — awaiting approval before implementation.
**Date:** 2026-07-27
**Depends on:** Machines app + backend abstraction (PR #255); Mini vMac +
`js/wasm-worker/` harness (PR #278).
**Upstream:** [mihaip/macemu](https://github.com/mihaip/macemu)
(`infinite-mac-kanjitalk755` branch) + host patterns from
[mihaip/infinite-mac](https://github.com/mihaip/infinite-mac). Native lineage is
[kanjitalk755/macemu](https://github.com/kanjitalk755/macemu); there is no
Emscripten target there — the Wasm port lives in Mihai's fork.

## Goal

Add a **Basilisk II** backend to Machines: a color 68k Mac II / Quadra-class
machine running System 7.x (and later Mac OS 8.0–8.1), sitting next to the
existing Mini vMac (Mac Plus / System 6) tile. Emulation stays off the main
thread. Borrow the Infinite Mac engine build and `workerApi` contract; do **not**
import Infinite Mac's React UI, chunked-disk service worker, ExtFS library, or
Ethernet stack in v1.

## Why Basilisk II (and why Infinite Mac)

| Engine | Era | What it gives us |
|---|---|---|
| Mini vMac (ships today) | Mac Plus, System 6 | 512×342 1-bit, tiny assets |
| **Basilisk II (this)** | Mac II / Quadra, System 7–8.1 | Color, larger screen, real HD |
| SheepShaver (later) | PowerPC, Mac OS 8–9 | Same macemu tree, separate backend |
| DingusPPC / PearPC (later) | New World / OS X | Different engines entirely |

kanjitalk755/macemu is the maintained native fork. Infinite Mac's
`mihaip/macemu` rebase (`infinite-mac-kanjitalk755`) adds the JS glue under
`BasiliskII/src/Unix/JS/` (`video_js.cpp`, `disk_js.cpp`, `input_js.cpp`,
`audio_js.cpp`, …) that talks to a global `workerApi` via `EM_ASM` — the same
shape Mini vMac's `OSGLUESC.c` uses, which is why `js/wasm-worker/` exists.

## Non-goals (v1)

- **SheepShaver** — sibling engine, separate follow-up (same vendor tree later).
- **Infinite Mac's chunked on-demand disks** — their HD images stream as
  content-addressed 256K chunks through a service worker. We will not build
  that. One whole disk, held in worker memory (same posture as Mini vMac).
- **ExtFS / Shared folder**, **Ethernet / AppleTalk**, **CD-ROM hot-insert**,
  **clipboard bridge**, **JIT** — all exist in the Infinite Mac host; out of
  scope for v1.
- **Multiple gallery profiles** — one System 7.x tile to start.
- **RAM snapshot** — disk persistence only (`saveDisk`), like Mini vMac /
  TinyEMU. `saveState()` returns an empty `Blob`.
- **Migrating Mini vMac onto Basilisk's richer SAB layout** — leave Mini vMac's
  protocol alone; Basilisk gets its own layout constants.

## Assets (everything vendored or disc-packaged)

No CORS+CORP Mac-asset host exists under our COEP `require-corp` (proved during
the Mini vMac work). Runtime fetches from `infinitemac.org` / archive.org are
not an option.

| Asset | Size | Plan |
|---|---|---|
| `BasiliskII.js` + `BasiliskII.wasm` | ~1.7 MB wasm + ~156 KB glue | Vendor under `vendor/basiliskii/`. Prefer copying Infinite Mac's committed emscripten output at a pinned SHA for the spike; `build.sh` documents the Docker rebuild (`mihaip/macemu` `_embootstrap.sh` → `_emconfigure.sh` → `make`). |
| `Quadra-650.rom` | 1 MB | Vendor (from Infinite Mac `src/Data/`, same redistribution posture as Mini vMac's ROM). |
| System 7.x HD (`.dsk`) | **40 MB** (System 7.0 / 7.1 / 7.5) | **Disc package** via `ensureDisc` / image-store — too large to treat like Mini vMac's 1.5 MB floppy. Engine+ROM stay in `vendor/`; the HD is content. Fallback if disc-packaging is painful for the spike: vendor System 7.0 HD temporarily and move it out before merge. |
| Prefs template | ~1 KB | Generate at boot (see below); seed from Infinite Mac's `BasiliskIIPrefs.txt`. |

Recommended v1 profile: **System 7.5** on a Quadra 650 ROM, 640×480, 16–32 MB
RAM. System 7.0 is the smaller/safer spike disk if 7.5 misbehaves.

## Architecture

```
js/wasm-worker/                         EXTEND (not replace)
  protocol.ts                           Mini vMac SAB layout (unchanged)
  basilisk-protocol.ts                  NEW — Infinite Mac InputBufferAddresses
  emulator-worker.ts                    Mini vMac workerApi (unchanged)
  basilisk-worker.ts                    NEW — Basilisk workerApi + prefs boot
  worker-host.ts                        Mini vMac host (unchanged)
  basilisk-host.ts                      NEW — or startEngine({ flavor:"basilisk" })
  keymap.ts / audio-bridge.ts           REUSE (ADB keycodes + PCM bridge)

js/apps/machines/backends/
  basiliskii.ts                         Backend adapter
  basiliskii-catalog.ts                 One profile
  basiliskii-catalog.test.ts
  registry.ts                           +loader, gallery id, label

vendor/basiliskii/
  build.sh                              Pin + Docker/emsdk rebuild recipe
  BasiliskII.mjs / BasiliskII.wasm      Built (or imported) engine
  Quadra-650.rom
  SOURCE.md                             Provenance, pins, prefs notes
```

Machines manager / gallery / store are **unchanged** — they call `catalog()` +
`boot()` and use the `VmHandle`. The new tile appears once registered.

### Why not reuse Mini vMac's SAB layout as-is?

Infinite Mac's `InputBufferAddresses` (from
`src/emulator/common/common.ts`) is a **different index map** than Mini vMac's
`OSGLUESC.c` layout that `js/wasm-worker/protocol.ts` encodes today:

| Concern | Mini vMac (`protocol.ts`) | Basilisk (Infinite Mac) |
|---|---|---|
| mouse button | index 1 | index 4 |
| mouse x/y | 3 / 4 | 2 / 3 |
| extras | speed only | mouse deltas, button2, pause, ethernet IRQ, audio-running, modifiers |
| disk API | `open/read/write/size/close/consumeDiskName` | same **plus** `isMediaPresent` / `isFixedDisk` / `eject` |
| boot | MEMFS `/prefs` (`rom`/`disk`/`screen`) | `--config prefs` + Basilisk prefs language (`rom`, `disk`, `ramsize`, `screen win/W/H`, `ether js`, …) |
| screen | fixed 512×342 | default 640×480, mode-switchable |

Sharing one SAB layout would require either changing the Mini vMac engine or
lying to Basilisk. **Separate protocol + worker**, shared audio/keymap and the
same host patterns (disk SAB for live `saveDisk`, rAF blit, input lock).

### `workerApi` surface Basilisk needs (v1)

Derived from `BasiliskII/src/Unix/JS/*.cpp` + Infinite Mac's worker — implement
only what the engine calls at boot/idle:

- **Video:** `didOpenVideo(w,h)`, `blit(ptr,len)` — engine already expands to
  RGBA in `browser_framebuffer`; `len===0` is a no-change ping.
- **Input:** `acquireInputLock` / `releaseInputLock` / `getInputValue` +
  Infinite Mac `InputBufferAddresses` (absolute mouse).
- **Disks:** `open/size/read/write/close`, `isMediaPresent`→true,
  `isFixedDisk`→true, `eject` no-op, `consumeDiskImagePath`→undefined.
- **Audio (optional v1):** `didOpenAudio` / `enqueueAudio` → existing
  `audio-bridge.ts`. Ship muted if audio adds risk.
- **Idle:** `sleep(ms)` via `Atomics.wait` (already in Mini vMac worker).
- **Stubs returning safe defaults** for anything the engine probes but we don't
  wire (clipboard, ethernet send/recv, file uploads) — match Infinite Mac's
  "feature absent" behavior so boot doesn't trap.

Do **not** pull in Infinite Mac's `EmulatorWorkerApi` class wholesale — it is
tied to chunked files, React config, and their service worker. Reimplement the
thin `workerApi` object against our whole-disk SAB model (Apache-2.0 ideas,
our code).

### Prefs (generated at boot)

Basilisk reads a prefs file via `--config prefs`. Generate something like:

```
rom /rom
disk /disk0
screen win/640/480
ramsize 16777216
extfs /Shared/
ether js
bootdrive 0
bootdriver 0
frameskip 0
fpu true
nocdrom true
nosound false
nogui true
jit false
idlewait true
keyboardtype 5
```

`extfs` can point at an empty MEMFS `/Shared` (no host bridge). `ether js`
stays in the prefs so the engine's JS ether module loads; without a host
ethernet implementation packets go nowhere (acceptable for v1 — same "best
effort / no net" posture as other backends). Flip `nocdrom true` until CD
support lands.

### Persistence

- Disk bytes live in a **SharedArrayBuffer** (host snapshots without a worker
  round-trip — the emulator loop parks the worker in `Atomics.wait`, same
  Mini vMac lesson).
- `saveDisk()` → for v1, either (a) full image `Blob` like Mini vMac, or
  (b) **CBHD dirty blocks** tracked on `disks.write` (preferred before merge
  if the HD is ≥40 MB, so autosave doesn't rewrite 40 MB to IDB every 30s).
  Apply `diskOverlay` onto the pristine base at boot via
  `disk-overlay.ts`'s `applyOverlay`.
- `saveState()` → empty `Blob` (no RAM snapshot). Must not throw (TinyEMU
  lesson — throwing skips `destroy()` and leaks the worker).

### Display / window

Default 640×480 color. Canvas sized to the `didOpenVideo` report; letterboxed
by existing `mountGuestScreen()`. Integer scale (2× → 1280×960) is a nice
default; window remains user-resizable around the letterboxed screen (no
special vm-window changes required). If the guest mode-switches, the worker
reposts `{type:"video",w,h}` and the host resizes the canvas.

### `exclusive`

`exclusive: true` — acquire `emscripten-slot` for "one classic-Mac wasm VM at
a time" UX parity with Mini vMac. The engine is ES6-modularized in a worker
(so page-global emscripten collisions don't apply), but the slot still encodes
the product rule. Revisit if we want Mini vMac + Basilisk side by side later.

## Catalog profile (one)

```ts
{
  id: "sys75",
  name: "Mac OS — System 7.5",
  description: "Quadra 650 · 640×480 · Basilisk II",
  icon: "px-computer",
  config: {
    rom: "vendor/basiliskii/Quadra-650.rom",
    // Resolved via ensureDisc / image-store; not a raw vendor path.
    diskPackage: "mac-system75", // exact id TBD in packages/registry.js
    ramsize: 16 * 1024 * 1024,
    screen: [640, 480],
  },
}
```

`config` stays backend-private.

## Registration

```ts
// registry.ts
LOADERS.basiliskii = () => import("./basiliskii.ts").then((m) => m.basiliskiiBackend);
GALLERY_BACKEND_IDS = [..., "basiliskii"]; // after minivmac
BACKEND_LABELS.basiliskii = "Basilisk II (68k Mac)";
```

Add the adapter to `tsconfig.drivers.json` `files` (DOM-typed, like Mini vMac).

## Testing

- **bun:** `basilisk-protocol` constants + lock helpers; catalog shape;
  registry expects `basiliskii`; prefs generator unit test.
- **Playwright:** boot System 7.5 to Finder, screenshot; confirm worker +
  framebuffer + absolute mouse. Use `dev-server.py` (COOP/COEP → SAB).
- **Gates:** lint / format:check / typecheck / bun test.

## Risks (de-risk in this order)

1. **Engine boot spike (highest).** Can the pinned Infinite Mac
   `BasiliskII.wasm` reach a Finder desktop under a *minimal* throwaway
   `workerApi` host with whole-disk SAB + generated prefs? If not, stop and
   reassess before Machines integration.
2. **`workerApi` fidelity.** Missing stubs (ether, clipboard, extfs probes)
   can hang boot — instrument and match Infinite Mac's no-op behavior.
3. **HD delivery.** 40 MB needs a disc-package or temporary vendor path;
   decide in Milestone A once the spike disk is chosen.
4. **Disk persistence size.** Full-image `saveDisk` at 40 MB will hurt;
   CBHD dirty tracking should land before calling the feature done.
5. **Audio** — optional; ship muted if needed.
6. **ROM/disk provenance** — document in `SOURCE.md`; same community
   redistribution posture as Mini vMac / Infinite Mac.

## Follow-ups (explicitly not this PR)

- SheepShaver backend (reuse most of this harness; New World / OS 8–9 disks).
- Ethernet → vnet bridge (Basilisk `ether js` already has a JS shim).
- ExtFS ↔ `/Home/...` (Executor already speaks Basilisk sidecars — useful later).
- CD-ROM insert via Machines' existing `insertCd` seam.
- Extra profiles (System 7.0, 7.1, Mac OS 8.1).
- Chunked/streaming disks if we ever want Infinite-HD-scale libraries.
