# Basilisk II Machines backend — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a Basilisk II (68k Mac II / Quadra, System 7.5) backend for the Machines app, running Infinite Mac's Wasm build off the main thread next to Mini vMac.

**Architecture:** Vendor `BasiliskII.{mjs,wasm}` + Quadra ROM from the Infinite Mac / `mihaip/macemu` lineage. Extend `js/wasm-worker/` with a Basilisk-flavored protocol + worker/host (Infinite Mac `InputBufferAddresses` + richer `disks.*`) that uses a whole-disk SharedArrayBuffer and CBHD dirty-block `saveDisk`. Thin `basiliskii` Machines backend adapter + one gallery profile. System 7.5 HD (40 MB) delivered as a disc package via `ensureDisc`.

**Tech Stack:** Vanilla ES modules, Web Workers, SharedArrayBuffer + Atomics, emscripten (Docker recipe from Infinite Mac for rebuilds), `bun test` for leaf logic, Playwright for boot screenshots.

**Design:** `docs/superpowers/specs/2026-07-27-machines-basiliskii-backend-design.md`

## Global Constraints

- **No remote runtime fetches** for the engine/ROM. HD comes from our CORP disc-package host via `ensureDisc` — never `infinitemac.org` / archive.org at runtime (no ACAO under COEP).
- **Cross-origin isolation required** (already on) for SAB.
- **Shadow DOM:** canvas via `mountGuestScreen`; pointer-lock via `canvas.getRootNode().pointerLockElement`.
- **Never `git add -A`.** Stage explicit paths. Conventional commits (`feat(machines):`, `feat(wasm-worker):`).
- **Four CI gates before PR merge:** `bun run lint && bun run format:check && bun run typecheck && bun test`.
- **Do not import Infinite Mac's React host / chunked-disk SW.** Reimplement thin `workerApi` only.
- **Do not change Mini vMac's `protocol.ts` layout** — Basilisk gets parallel files.
- **Upstream pins (record in Task 1 `SOURCE.md`):**
  - Engine source: `mihaip/macemu` @ `<sha>` on `infinite-mac-kanjitalk755`
  - Prebuilt import: `mihaip/infinite-mac` @ `<sha>` → `src/emulator/worker/emscripten/BasiliskII.{js,wasm}`
  - ROM: Infinite Mac `src/Data/Quadra-650.rom`
  - Disk: Infinite Mac `Images/System 7.5 HD.dsk` (40 MB) → disc package `mac-system75`

---

## Task 1: Vendor the engine + ROM + document rebuild

**Files:**
- Create: `vendor/basiliskii/build.sh`
- Create: `vendor/basiliskii/SOURCE.md`
- Create (committed): `vendor/basiliskii/BasiliskII.mjs`, `vendor/basiliskii/BasiliskII.wasm`, `vendor/basiliskii/Quadra-650.rom`

- [ ] **Step 1: Import Infinite Mac's committed Wasm build at a pinned SHA**

```bash
# From mihaip/infinite-mac @ PIN:
src/emulator/worker/emscripten/BasiliskII.js
src/emulator/worker/emscripten/BasiliskII.wasm
src/Data/Quadra-650.rom
```

Normalize glue to ES6 module form matching Mini vMac's `minivmac.mjs`
(`MODULARIZE` / `EXPORT_ES6` / `EXPORT_NAME=emulator` / `ENVIRONMENT=worker`)
so the worker can `import(engineUrl)`. Fix any absolute wasm path to relative.
Record both repo SHAs in `SOURCE.md`.

- [ ] **Step 2: Write `build.sh` (Docker rebuild path)**

```bash
# vendor/basiliskii/build.sh
# 1. clone mihaip/macemu @ PIN (infinite-mac-kanjitalk755)
# 2. docker build / run Infinite Mac's emsdk image
# 3. cd BasiliskII/src/Unix && ./_embootstrap.sh && ./_emconfigure.sh && make -j$(nproc)
# 4. copy BasiliskII.{js,wasm} → vendor/basiliskii/, normalize to .mjs
```

A full rebuild is not required to land the vendored binary; the script and
`SOURCE.md` must document how to regenerate it.

- [ ] **Step 3: Write `SOURCE.md`**

Document: upstream pins, how the binary was obtained, ROM checksum/size,
redistribution posture (same as Mini vMac / Infinite Mac), prefs notes, and
the `workerApi` methods the C++ JS glue calls (`video_js.cpp`, `disk_js.cpp`,
`input_js.cpp`, `audio_js.cpp`, `ether_js.cpp`, `clip_js.cpp`).

- [ ] **Step 4: Commit**

```bash
git add vendor/basiliskii/build.sh vendor/basiliskii/SOURCE.md \
  vendor/basiliskii/BasiliskII.mjs vendor/basiliskii/BasiliskII.wasm \
  vendor/basiliskii/Quadra-650.rom
git commit -m "feat(machines): vendor Basilisk II wasm + Quadra ROM"
```

---

## Task 2: Disc package for System 7.5 HD

**Files:**
- Modify: `js/packages/registry.ts` (+ any CORP publish notes per
  `.claude/rules/disc-packages.md`)
- Update: `vendor/basiliskii/SOURCE.md` with package id, sha256, size

- [ ] **Step 1: Take Infinite Mac `Images/System 7.5 HD.dsk` (40 MB)**

Record sha256. If 7.5 fails to boot cleanly under our host, use System 7.0 HD
(same size) and name the gallery profile accordingly — still one profile.

- [ ] **Step 2: Publish as disc package `mac-system75`** on the CORP host;
  register in `packages/registry.ts` with sha256 and volume metadata so
  `ensureDisc("mac-system75")` mounts the `.dsk` for the backend to read via
  VFS/`readBlob`.

- [ ] **Step 3: Commit** `feat(machines): disc package for System 7.5 HD`

---

## Task 3: `basilisk-protocol.ts` (+ tests)

**Files:**
- Create: `js/wasm-worker/basilisk-protocol.ts`
- Create: `js/wasm-worker/basilisk-protocol.test.ts`

- [ ] **Step 1: Port Infinite Mac `InputBufferAddresses` as frozen constants**

Apache-2.0 provenance comment at top (same as `keymap.ts`). Include
`CONTROL_I32_LEN` large enough for index 19 (`pausedAddr`). Export
`framebufferByteLength(maxW, maxH)`. Lock helpers mirror `protocol.ts`
(`acquireLock` / `releaseLock`) or share a tiny util — do not change Mini
vMac's `protocol.ts`.

- [ ] **Step 2: bun tests for indices + lock round-trip**

- [ ] **Step 3: Commit** `feat(wasm-worker): Basilisk II SAB protocol layout`

---

## Task 4: Prefs helper (+ tests)

**Files:**
- Create: `js/wasm-worker/basilisk-prefs.ts` (or under
  `js/apps/machines/backends/` if you prefer it backend-private)
- Create: matching `*.test.ts`

- [ ] **Step 1: `buildBasiliskPrefs({ rom, disk, screen, ramsize }) → string`**

Emit the prefs block from the design (`rom`, `disk`, `screen win/W/H`,
`ramsize`, `extfs /Shared/`, `ether js`, `nocdrom true`, `nogui true`,
`jit false`, `idlewait true`, …). Pure function, bun-tested.

- [ ] **Step 2: Commit** `feat(wasm-worker): Basilisk II prefs builder`

---

## Task 5: `basilisk-worker.ts`

**Files:**
- Create: `js/wasm-worker/basilisk-worker.ts`

- [ ] **Step 1: Module worker patterned on `emulator-worker.ts`**

- Import `basilisk-protocol` indices; expose `InputBufferAddresses` with the
  `Addr` suffix names `input_js.cpp` expects.
- Disk API: `open/size/read/write/close`, `isMediaPresent`→true,
  `isFixedDisk`→true, `eject` no-op, `consumeDiskImagePath`→undefined.
- On `disks.write`, record dirty block indices (4 KiB cells) for CBHD.
- Boot message carries `engineUrl`, `romBytes`, `diskSAB`, `framebufferSAB`,
  `controlSAB`, prefs fields (`ramsize`, `screen`), optional `audioPort`.
- `FS.createDataFile` rom + disk0 + prefs; `FS.mkdir("/Shared")`;
  `arguments: ["--config", "prefs"]`.
- Do **not** await the emulator factory — main loop never returns.
- `sleep(ms)` via `Atomics.wait`; `blit` / `didOpenVideo` as Mini vMac.
- Safe stubs for ether/clipboard if the glue calls them at startup (match
  Infinite Mac's absent-feature behavior so boot does not trap).
- Disk-activity `postMessage` throttle (same as Mini vMac worker).

- [ ] **Step 2: Commit** `feat(wasm-worker): Basilisk II emulator worker`

---

## Task 6: `basilisk-host.ts` (main thread)

**Files:**
- Create: `js/wasm-worker/basilisk-host.ts`

- [ ] **Step 1: `startBasiliskEngine({ engineUrl, canvas, romBytes, diskBytes, ramsize?, screen?, onDiskActivity })`**

Structure mirrors `worker-host.ts`:
- Control SAB + framebuffer SAB (allocate for at least 1024×768×4 so mode
  switches do not require realloc; resize canvas on `{type:"video"}`).
- Disk SAB from `diskBytes` (host reads live bytes for full-image fallback;
  overlay path uses dirty-block messages / shared dirty bitmap — see Task 7).
- Spawn `basilisk-worker.ts`, post init, rAF blit, absolute mouse +
  `keymap.ts` ADB table, pause/resume/reset/destroy/readDisk.
- Wire `audio-bridge.ts` if sound is straightforward; otherwise omit
  `audioPort` and set `nosound true` in prefs.

- [ ] **Step 2: Commit** `feat(wasm-worker): Basilisk II main-thread host`

---

## Task 7: CBHD dirty-block persistence

**Files:**
- Modify: `js/wasm-worker/basilisk-worker.ts`, `basilisk-host.ts`
- Reuse: `js/apps/machines/disk-overlay.ts` (`packDiskOverlay` /
  `applyOverlay` / `unpackDiskOverlay`)
- Create: `js/wasm-worker/basilisk-disk.test.ts` (or extend disk-overlay tests)

- [ ] **Step 1: Track dirty 4 KiB blocks on `disks.write`** in the worker;
  document block size in `SOURCE.md`.

- [ ] **Step 2: Host `saveDisk()` returns a CBHD `Blob`** packed from dirty
  blocks. Boot path applies `diskOverlay` onto the pristine base image with
  `applyOverlay` before filling the disk SAB.

- [ ] **Step 3: bun test** pack/apply round-trip with a synthetic dirty set.

- [ ] **Step 4: Commit** `feat(wasm-worker): CBHD dirty tracking for Basilisk disks`

Full-image `saveDisk` is not acceptable for the 40 MB HD (autosave would
rewrite tens of MB to IDB every 30s).

---

## Task 8: Catalog + backend adapter

**Files:**
- Create: `js/apps/machines/backends/basiliskii-catalog.ts`
- Create: `js/apps/machines/backends/basiliskii-catalog.test.ts`
- Create: `js/apps/machines/backends/basiliskii.ts`
- Modify: `tsconfig.drivers.json` (add `basiliskii.ts` to `files`)

- [ ] **Step 1: Catalog — one profile**

```ts
{
  id: "sys75",
  name: "Mac OS — System 7.5",
  description: "Quadra 650 · 640×480 · Basilisk II",
  icon: "px-computer",
  config: {
    rom: "vendor/basiliskii/Quadra-650.rom",
    diskPackage: "mac-system75",
    ramsize: 16 * 1024 * 1024,
    screen: [640, 480],
  },
}
```

- [ ] **Step 2: `basiliskiiBackend`**

```ts
{
  id: "basiliskii",
  label: "Basilisk II (68k Mac)",
  exclusive: true,
  catalog: () => BASILISKII_PROFILES,
  async boot(container, profile, savedState, onProgress, diskOverlay) {
    acquireSlot("basiliskii", "Basilisk II");
    // ensureDisc(diskPackage) → readBlob HD bytes
    // fetch vendored ROM
    // apply diskOverlay onto base if present
    // startBasiliskEngine(...)
    // VmHandle: pause/resume/reset;
    //   saveState → empty Blob (must not throw);
    //   saveDisk → CBHD Blob;
    //   destroy → releaseSlot + tear down screen
  },
}
```

Mirror Mini vMac structure: `mountGuestScreen`, HDD activity LED via
`createActivityEmitter`, devices `[{ kind: "hdd", id: "root" }]`.

- [ ] **Step 3: Commit** `feat(machines): Basilisk II backend adapter`

---

## Task 9: Registry + help

**Files:**
- Modify: `js/apps/machines/backends/registry.ts`
- Modify: `js/apps/machines/backends/registry.test.ts`
- Modify: `js/apps/machines/help.md`

- [ ] **Step 1:** Add lazy loader, `GALLERY_BACKEND_IDS` entry (after
  `minivmac`), `BACKEND_LABELS.basiliskii = "Basilisk II (68k Mac)"`.
- [ ] **Step 2:** Update registry test expectations.
- [ ] **Step 3:** Help blurb — System 7.5 via Basilisk II; disk persists; no
  net/CD in v1.
- [ ] **Step 4: Commit** `feat(machines): register Basilisk II in gallery`

---

## Task 10: Playwright verification + screenshots

- [ ] **Step 1:** `python3 dev-server.py <port>`; Chromium with
  `--no-sandbox --use-angle=swiftshader --enable-unsafe-swiftshader`;
  navigate `?user=…`.
- [ ] **Step 2:** Open Machines → System 7.5 → wait until Finder (or stable
  menu bar) is visible; screenshot to scratchpad.
- [ ] **Step 3:** Upload via `scripts/screenshot-upload.sh`; labelled Markdown
  links in the PR body (not `![](...)`); `SendUserFile` in-session.

---

## Task 11: CI gates + blog + PR

- [ ] **Step 1:** `bun run lint && bun run format:check && bun run typecheck && bun test`
- [ ] **Step 2:** Session blog post under `blog/` on this branch (invoke
  `session-blog-post` skill; per `.claude/rules/blog-posts.md`).
- [ ] **Step 3:** PR title
  `feat(machines): Basilisk II backend (System 7 via Infinite Mac)` — summary,
  non-goals, screenshot links, disc-package id + sha, upstream pins,
  follow-ups (SheepShaver, ether, ExtFS, CD).

---

## Done when

- Gallery shows a System 7.5 tile under Basilisk II
- Boot reaches Finder through the Machines app
- Disk writes persist across power cycles via CBHD (`saveDisk`)
- Engine + ROM vendored with rebuild recipe; HD installed via `mac-system75`
- Lint / format / typecheck / tests green; blog post + screenshots in the PR

## Out of scope

SheepShaver, Ethernet/vnet, ExtFS, CD-ROM, clipboard, JIT, chunked Infinite HD,
multiple OS profiles, RAM snapshots — follow-ups, not this PR.
