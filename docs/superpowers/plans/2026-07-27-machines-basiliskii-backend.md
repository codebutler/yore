# Basilisk II Machines backend — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a Basilisk II (68k Mac II / Quadra, System 7.5) backend for the Machines app, running Infinite Mac's Wasm build off the main thread next to Mini vMac.

**Architecture:** Vendor `BasiliskII.{mjs,wasm}` + Quadra ROM from the Infinite Mac / `mihaip/macemu` lineage. Extend `js/wasm-worker/` with a Basilisk-flavored protocol + worker/host (Infinite Mac `InputBufferAddresses` + richer `disks.*`) that still uses a whole-disk SharedArrayBuffer for live `saveDisk`. Thin `basiliskii` Machines backend adapter + one gallery profile. HD image delivered as a disc package (40 MB — not inlined next to the engine).

**Tech Stack:** Vanilla ES modules, Web Workers, SharedArrayBuffer + Atomics, emscripten (Docker recipe from Infinite Mac for rebuilds), `bun test` for leaf logic, Playwright for boot screenshots.

**Design:** `docs/superpowers/specs/2026-07-27-machines-basiliskii-backend-design.md`

## Global Constraints

- **No remote runtime fetches** for the engine/ROM. HD may come from our own CORP disc-package host via `ensureDisc` / image-store — never `infinitemac.org` / archive.org at runtime (no ACAO under COEP).
- **Cross-origin isolation required** (already on) for SAB.
- **Shadow DOM:** canvas via `mountGuestScreen`; pointer-lock via `canvas.getRootNode().pointerLockElement`.
- **Never `git add -A`.** Stage explicit paths. Conventional commits (`feat(machines):`, `feat(wasm-worker):`).
- **Four CI gates before PR merge:** `bun run lint && bun run format:check && bun run typecheck && bun test`.
- **Do not import Infinite Mac's React host / chunked-disk SW.** Reimplement thin `workerApi` only.
- **Do not change Mini vMac's `protocol.ts` layout** — Basilisk gets parallel files.
- **Upstream pins (fill in during A1):**
  - Engine source: `mihaip/macemu` @ `<sha>` on `infinite-mac-kanjitalk755`
  - Prebuilt import (spike shortcut): `mihaip/infinite-mac` @ `<sha>` → `src/emulator/worker/emscripten/BasiliskII.{js,wasm}`
  - ROM/disk provenance: Infinite Mac `src/Data/Quadra-650.rom` + `Images/System 7.5 HD.dsk` (or 7.0 for spike)

---

## Milestone A — Engine + throwaway host boots to Finder (the gate)

If A3 can't show a Finder desktop, STOP before Machines integration.

### Task A1: Vendor the engine + ROM + document rebuild

**Files:**
- Create: `vendor/basiliskii/build.sh`
- Create: `vendor/basiliskii/SOURCE.md`
- Create (committed build output): `vendor/basiliskii/BasiliskII.mjs`, `vendor/basiliskii/BasiliskII.wasm`, `vendor/basiliskii/Quadra-650.rom`

- [ ] **Step 1: Import a known-good Wasm build for the spike**

Copy Infinite Mac's committed emscripten output at a pinned commit:

```bash
# pin both repos; record SHAs in SOURCE.md
INFINITE_MAC_SHA=<sha>
ROM/engine from:
  src/emulator/worker/emscripten/BasiliskII.js
  src/emulator/worker/emscripten/BasiliskII.wasm
  src/Data/Quadra-650.rom
```

Normalize glue to ES6 module form if needed (`MODULARIZE` / `EXPORT_ES6` /
`EXPORT_NAME=emulator` / `ENVIRONMENT=worker`) — match what Mini vMac's
`minivmac.mjs` looks like so `basilisk-worker.ts` can `import(engineUrl)`.
If Infinite Mac's committed `BasiliskII.js` is already that shape, rename to
`.mjs` and fix any absolute wasm path to be relative.

- [ ] **Step 2: Write `build.sh` (Docker rebuild path)**

Mirror Infinite Mac's recipe so we are not forever stuck on a copied binary:

```bash
# vendor/basiliskii/build.sh (sketch)
# 1. clone mihaip/macemu @ PIN (infinite-mac-kanjitalk755)
# 2. docker build / run their emsdk image (or scripts/docker-shell.sh pattern)
# 3. cd BasiliskII/src/Unix && ./_embootstrap.sh && ./_emconfigure.sh && make -j$(nproc)
# 4. copy BasiliskII.{js,wasm} → vendor/basiliskii/, normalize to .mjs
```

Running a full rebuild is **not** required to pass A1 if the imported binary
boots; the script must exist and `SOURCE.md` must say how to regenerate.

- [ ] **Step 3: Write `SOURCE.md`**

Document: upstream pins, how the spike binary was obtained, ROM checksum/size,
redistribution posture (same as Mini vMac / Infinite Mac), prefs notes, and
the `workerApi` methods the C++ JS glue calls (from `video_js.cpp` /
`disk_js.cpp` / `input_js.cpp` / `audio_js.cpp` / `ether_js.cpp` /
`clip_js.cpp`).

- [ ] **Step 4: Commit**

```bash
git add vendor/basiliskii/build.sh vendor/basiliskii/SOURCE.md \
  vendor/basiliskii/BasiliskII.mjs vendor/basiliskii/BasiliskII.wasm \
  vendor/basiliskii/Quadra-650.rom
git commit -m "feat(machines): vendor Basilisk II wasm + Quadra ROM"
```

### Task A2: Obtain a System 7 boot disk for the spike

**Files:**
- Spike only: scratch path under `/tmp` or `vendor/basiliskii/_spike/` (gitignored)
- Later (Milestone C): disc package registration — not yet

- [ ] **Step 1: Fetch System 7.0 HD (40 MB) for local spike**

From Infinite Mac `Images/System 7.0 HD.dsk` (smaller/safer than 7.5 if boot
is flaky; same 40 MB size as 7.5). Keep it **out of git** for the spike.

- [ ] **Step 2: Record sha256 + size in `SOURCE.md`**

The production delivery path (disc package id, URL, sha256) is Milestone C.
Spike may use a file:// or local server path.

### Task A3: Throwaway host proves Finder boot

**Files:**
- Create (temporary, can live under `vendor/basiliskii/spike/` and stay
  gitignored, or a short-lived `scripts/basiliskii-spike.html` deleted after B):
  minimal worker + page that implements `workerApi` and blits to a canvas.

- [ ] **Step 1: Minimal `workerApi`**

Implement against Infinite Mac's `InputBufferAddresses` indices:
`blit`, `didOpenVideo`, `disks.{open,size,read,write,close,isMediaPresent,isFixedDisk,eject}`,
`acquireInputLock` / `releaseInputLock` / `getInputValue`, `sleep`.
Stub ether/clipboard safely.

- [ ] **Step 2: Prefs + MEMFS**

Write prefs (see design) into MEMFS as `prefs`, ROM as `/rom`, disk as
`/disk0`. `Module` arguments: `["--config", "prefs"]`. Do **not** await the
factory — main loop never returns (Mini vMac lesson).

- [ ] **Step 3: Boot under `dev-server.py` (COOP/COEP)**

Expected: canvas shows Mac boot → desktop/Finder within ~30s on SwiftShader
headless or headed xvfb. Screenshot proof. If it hangs, log every `workerApi`
call and compare to Infinite Mac.

- [ ] **Step 4: Checkpoint notes in `SOURCE.md`** (what stubs were required,
  final prefs, any glue path fixes). Do not integrate into Machines yet.

**Gate:** Finder screenshot exists. Only then start Milestone B.

---

## Milestone B — Basilisk flavor of `js/wasm-worker/`

### Task B1: `basilisk-protocol.ts` (+ tests)

**Files:**
- Create: `js/wasm-worker/basilisk-protocol.ts`
- Create: `js/wasm-worker/basilisk-protocol.test.ts`

- [ ] **Step 1: Port Infinite Mac `InputBufferAddresses` as frozen constants**

Apache-2.0 provenance comment at top (same as `keymap.ts`). Include
`CONTROL_I32_LEN` large enough for index 19 (`pausedAddr`). Export
`framebufferByteLength(maxW, maxH)` (reuse or re-export). Lock helpers can
mirror `protocol.ts` (`acquireLock` / `releaseLock`) or share a tiny util.

- [ ] **Step 2: bun tests for indices + lock round-trip**

- [ ] **Step 3: Commit** `feat(wasm-worker): Basilisk II SAB protocol layout`

### Task B2: `basilisk-worker.ts`

**Files:**
- Create: `js/wasm-worker/basilisk-worker.ts`

- [ ] **Step 1: Module worker patterned on `emulator-worker.ts`**

Differences from Mini vMac worker:
- Import `basilisk-protocol` indices (with `Addr` suffix names the engine
  expects — verify against `input_js.cpp`).
- Disk API includes `isMediaPresent` / `isFixedDisk` / `eject`.
- Boot: generate prefs string; `FS.createDataFile` rom + disk0 + prefs;
  `arguments: ["--config", "prefs"]`.
- Optional: dirty-block set on `disks.write` for CBHD (wire in B4 / C).
- Safe stubs for ether/clipboard if the glue calls them at startup.

- [ ] **Step 2: Commit** `feat(wasm-worker): Basilisk II emulator worker`

### Task B3: `basilisk-host.ts` (main thread)

**Files:**
- Create: `js/wasm-worker/basilisk-host.ts`

- [ ] **Step 1: `startBasiliskEngine({ engineUrl, canvas, romBytes, diskBytes, ramsize?, screen?, onDiskActivity })`**

Clone the structure of `worker-host.ts`:
- Alloc control SAB + framebuffer SAB (default max 1024×768×4 to allow mode
  switches without realloc — or realloc on `video` message if easier).
- Disk SAB from `diskBytes`.
- Spawn `basilisk-worker.ts`, post init, rAF blit, absolute mouse + keymap
  (`keymap.ts` ADB table), pause/resume/reset/destroy/readDisk.
- Reuse `audio-bridge.ts` if enabling sound; else omit `audioPort`.

- [ ] **Step 2: Manual smoke** — point a tiny harness at `startBasiliskEngine`
  with the spike disk; confirm Finder. (Or jump to Machines adapter in C1 and
  smoke there.)

- [ ] **Step 3: Commit** `feat(wasm-worker): Basilisk II main-thread host`

### Task B4: Dirty-block tracking for large HD (do before merge)

**Files:**
- Modify: `js/wasm-worker/basilisk-worker.ts`, `basilisk-host.ts`
- Possibly reuse: `js/apps/machines/disk-overlay.ts` (`packDiskOverlay` /
  `applyOverlay`)

- [ ] **Step 1: On `disks.write`, record dirty block indices** (4 KiB or 64 KiB
  cells — pick one, document it; not v86's 256-byte unit).

- [ ] **Step 2: `readDiskOverlay()` path for the host** — pack CBHD; host
  `saveDisk` returns that Blob. Boot accepts `diskOverlay` and applies onto
  pristine base before filling the disk SAB.

- [ ] **Step 3: bun test** for pack/apply round-trip with a fake dirty set.

- [ ] **Step 4: Commit** `feat(wasm-worker): CBHD dirty tracking for Basilisk disks`

If this balloons, ship Milestone C with full-image `saveDisk` **behind a
known limitation**, then land B4 before calling the PR ready — 40 MB
autosaves are not acceptable long-term.

---

## Milestone C — Machines backend + disc package + gallery

### Task C1: Disc package for System 7.5 HD

**Files:**
- Modify: `js/packages/registry.ts` (and any CORP publish workflow notes)
- Create: package metadata / sha256 as required by `.claude/rules/disc-packages.md`

- [ ] **Step 1: Choose image** — System 7.5 HD (40 MB) preferred for the
  gallery name; System 7.0 acceptable if 7.5 fails desktop rebuild.

- [ ] **Step 2: Publish as disc package** (`mac-system75` or similar) on the
  CORP host; register in `packages/registry.ts` with sha256.

- [ ] **Step 3: Document fetch/install in `vendor/basiliskii/SOURCE.md`**
  (engine stays vendored; HD is `ensureDisc`).

**Escape hatch:** if disc-package plumbing blocks the spike-to-PR path, vendor
`System-7.0.HD.dsk` under `vendor/basiliskii/` temporarily (40 MB; repo already
carries larger QEMU blobs) and open a follow-up to move it to a package.
Call that out in the PR body.

### Task C2: Catalog + backend adapter

**Files:**
- Create: `js/apps/machines/backends/basiliskii-catalog.ts`
- Create: `js/apps/machines/backends/basiliskii-catalog.test.ts`
- Create: `js/apps/machines/backends/basiliskii.ts`
- Modify: `tsconfig.drivers.json` (add `basiliskii.ts` to `files`)

- [ ] **Step 1: Catalog** — one profile `sys75` per design (`rom`,
  `diskPackage` / `disk`, `ramsize`, `screen`).

- [ ] **Step 2: `basiliskiiBackend`**

```ts
{
  id: "basiliskii",
  label: "Basilisk II (68k Mac)",
  exclusive: true,
  catalog: () => BASILISKII_PROFILES,
  async boot(container, profile, savedState, onProgress, diskOverlay) {
    acquireSlot("basiliskii", "Basilisk II");
    // ensureDisc / bytes for HD, rom from vendor
    // apply diskOverlay onto base if present
    // startBasiliskEngine(...)
    // VmHandle: pause/resume/reset, saveState→empty Blob,
    //   saveDisk→overlay or full image, destroy→releaseSlot
  },
}
```

Mirror Mini vMac's structure (`mountGuestScreen`, activity LED on disk,
legacy snapshot-as-disk migration optional).

- [ ] **Step 3: Commit** `feat(machines): Basilisk II backend adapter`

### Task C3: Registry wiring

**Files:**
- Modify: `js/apps/machines/backends/registry.ts`
- Modify: `js/apps/machines/backends/registry.test.ts`
- Modify: `js/apps/machines/help.md` (one short paragraph)

- [ ] **Step 1:** Add loader, `GALLERY_BACKEND_IDS` entry (after `minivmac`),
  `BACKEND_LABELS`.
- [ ] **Step 2:** Update registry test expectations.
- [ ] **Step 3:** Help blurb — System 7 via Basilisk II; disk persists; no net/CD yet.
- [ ] **Step 4: Commit** `feat(machines): register Basilisk II in gallery`

### Task C4: Playwright boot screenshot

- [ ] **Step 1:** Headless Chromium with
  `--no-sandbox --use-angle=swiftshader --enable-unsafe-swiftshader`,
  `dev-server.py`, `?user=…`.
- [ ] **Step 2:** Open Machines → System 7.5 → wait for Finder-ish pixels
  (or a stable title bar), screenshot to scratchpad, upload via
  `scripts/screenshot-upload.sh`, link in PR body (labelled Markdown link,
  not `![](...)`).
- [ ] **Step 3:** Also `SendUserFile` the PNG in-session.

---

## Milestone D — Polish + PR

### Task D1: CI gates

- [ ] `bun run lint`
- [ ] `bun run format:check` (or `bun run format`)
- [ ] `bun run typecheck`
- [ ] `bun test`

### Task D2: Session blog post

- [ ] Invoke `session-blog-post` skill — one post under `blog/` in **this**
  branch before opening/updating the PR (per `.claude/rules/blog-posts.md`).

### Task D3: PR

- [ ] Title: `feat(machines): Basilisk II backend (System 7 via Infinite Mac)`
- [ ] Body: summary, non-goals, screenshot links, disc-package notes, pin SHAs,
  follow-ups (SheepShaver, ether, ExtFS, CD).

---

## Milestone map (what "done" means)

| Milestone | Done when |
|---|---|
| A | Throwaway host shows System 7 Finder with vendored Wasm+ROM |
| B | `startBasiliskEngine` works; CBHD path decided/implemented |
| C | Gallery tile boots through Machines; disc package or approved vendor HD |
| D | Gates green, blog post, PR with screenshots |

## Out of scope reminders

SheepShaver, Ethernet/vnet, ExtFS, CD-ROM, clipboard, JIT, chunked Infinite HD,
multiple OS profiles, RAM snapshots — track as follow-ups, do not sneak into v1.
