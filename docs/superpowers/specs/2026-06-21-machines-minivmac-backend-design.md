# Machines: Mini vMac backend (68k Macintosh) — design

**Status:** Approved design, ready for implementation plan.
**Date:** 2026-06-21
**Depends on:** the Machines app + backend abstraction shipped in PR #255
(`docs/superpowers/specs/2026-06-21-machines-vm-app-design.md`).

## Goal

Add a second Machines backend: **Mini vMac**, a 68k Macintosh emulator, so the
gallery offers classic Mac OS (System 6.0.8 on a Macintosh Plus) alongside the
v86 x86 systems. This is the first of the planned Mac backends; the
infinitemac/macemu family (Basilisk II, SheepShaver, …) is a separate later
spec that builds on the integration path proven here.

The work is **purely additive** — it implements the existing `Backend`
interface and registers itself. The manager shell, per-VM window, gallery, and
persistence store are untouched.

## Non-goals

- No second Mac engine (Basilisk II / SheepShaver / DingusPPC) — later spec.
- No VM settings/customization, no multi-floppy swapping, no CD-ROM mounting,
  no printer/serial/AppleTalk — defaults only, matching the v86 backend's
  posture (YAGNI).
- No remote/streamed disk images (see "Why everything is vendored").
- More than one disk in the gallery — start with one, add later.

## Why everything is vendored (the CORS finding)

v86 streams OS images from `i.copy.sh`, which works **only** because that host
sends `Access-Control-Allow-Origin: *` — required because pc runs under COEP
`require-corp` (for the Terminal's `SharedArrayBuffer`), and under
`require-corp` every cross-origin subresource must carry ACAO or CORP.

For Mac assets there is **no** equivalent CORS-enabled public host. Probed with
the production Origin (`https://codebutler.github.io`):

| Host | Result |
|---|---|
| `infinitemac.org` (ROM/worker) | 200, **no ACAO** (ROM is `multipart/mixed`) |
| `cdn.infinitemac.org` (raw R2) | 200, **no ACAO** |
| `ia*.us.archive.org` (download) | 200 + range support, **no ACAO** (HEAD/GET/ranged) |
| `gryphel.com` (Mini vMac author) | 403 |

COEP is page-global (can't be relaxed per-fetch), so remote streaming is off
the table. The engine, ROM, and disk are therefore all **vendored in-repo** —
which also matches pc's "fully self-contained, zero remote fetches" philosophy.
Mac Plus assets are small (ROM ~128 KB, an 800K floppy ~0.78 MB), so the repo
cost is negligible; CLAUDE.md already accepts binaries in history.

## Architecture

Additive files only:

```
js/apps/machines/backends/
  minivmac.js            Backend impl (catalog + boot → VmHandle)
  minivmac-catalog.js    pure-data profiles (1 to start)
  minivmac-catalog.test.js
  registry.js            +1 lazy loader entry, +"minivmac" in GALLERY_BACKEND_IDS
  registry.test.js       expect the minivmac id
vendor/minivmac/
  build.sh               emsdk build recipe (Gryphel source → glue+wasm)
  minivmac.js            built emscripten glue (classic script)
  minivmac.wasm          built engine
  vMac-Plus.rom          Macintosh Plus ROM (~128 KB)
  System-6.0.8.dsk       bootable 800K floppy (~0.78 MB)
  README.md              provenance + how to rebuild
```

`index.js`, `manager.js`, `vm-window.js`, `store.js` are **not modified** —
they only call `catalog()` + `boot()` and use the returned `VmHandle`. The
gallery enumerates `GALLERY_BACKEND_IDS`, so Mac tiles appear automatically.

### Backend interface (already defined, unchanged)

```js
/** @typedef Backend
 *  id, label, exclusive, catalog() => Profile[],
 *  boot(container, profile, savedState?) => Promise<VmHandle>
 */
/** @typedef VmHandle { pause, resume, reset, saveState()→Promise<Blob>, destroy()→Promise<void> } */
```

`minivmac.js`:
- `id: "minivmac"`, `label: "Mini vMac (68k Mac)"`, **`exclusive: true`**.
- `catalog()` returns `MINIVMAC_PROFILES`.
- `boot()` integrates the emscripten engine (below).

### Catalog profile (one to start)

```js
{
  id: "sys608",
  name: "Mac OS — System 6.0.8",
  description: "Macintosh Plus · 512×342 1-bit",
  icon: "px-computer",            // existing glyph; see "Icon" below
  config: {
    rom:  "vendor/minivmac/vMac-Plus.rom",
    disk: "vendor/minivmac/System-6.0.8.dsk",
  },
}
```

`config` stays backend-private (the manager never reads it), consistent with
v86 where `config` is the v86-native options blob.

## Engine integration (follows `.claude/rules/sdl-emscripten.md`)

Mini vMac is an emscripten-**classic** SDL engine, so it differs from v86
(plain JS, non-exclusive) in every way the rules file describes:

- **Exclusive slot.** `acquireSlot("minivmac", "Mini vMac")` synchronously at
  the top of `boot()` (before any await). Mutually exclusive with DOOM,
  ScummVM, TIC-80, and other Mac VMs (shared emscripten globals). A busy slot
  throws `EngineBusyError`; the manager/app surfaces a "power off X first"
  dialog. `releaseSlot("minivmac")` on teardown and on any boot that bails.
- **Shadow-DOM canvas.** After the glue `<script>` loads and before `callMain`,
  call `adaptShadowCanvas(canvas)` so emscripten's `specialHTMLTargets`
  lookups (sizing, focus) pierce the shadow root; register the bare element id
  too. Grep the built glue for stray `getElementById`/`querySelector` and shim
  if needed.
- **Boot pattern.** `noInitialRun: true`; in `preRun`, write the ROM and disk
  into MEMFS via `FS.createDataFile` (fetched from the vendored paths, or from
  `savedState` for the disk — see Persistence); then `Module.callMain([...])`
  with the args Mini vMac expects to find its ROM + disk.
- **Mouse.** The Mac uses an **absolute** pointer, so the v86 pointer-lock hack
  is unnecessary — Mini vMac maps the host cursor to the Mac cursor directly.
  We only need `installCanvasRefocus(canvas, { isLive })` so keyboard input
  returns to the canvas after chrome clicks.
- **Teardown checklist** in `destroy()`: pause main loop → final disk flush (if
  persisting) → close the SDL audio context (`m.SDL2?.audioContext`) →
  clone-replace the canvas (drops canvas listeners) → remove the `<script>` →
  `dropEngineEventListeners()` (drops the leaked window/document SDL listeners
  while we still own the globals) → set `window.ABORT = true` /
  `window.calledRun = false` (guarded by `window.Module === m`) → delete
  `window.Module` → `releaseSlot("minivmac")`.

All global mutations are guarded by `window.Module === m` so a different
emscripten app that has since taken the globals is never trampled.

## Persistence (parity with v86)

Mini vMac writes guest changes into its MEMFS disk file. The `VmHandle`
snapshot contract maps cleanly:

- `saveState()` reads the current disk-file bytes out of MEMFS and returns them
  as a `Blob`. (`store.js` already persists that Blob to IndexedDB on close.)
- On boot, if `savedState` is present, preload **it** into MEMFS as the disk
  instead of the pristine vendored `.dsk`. So a Mac VM remembers its desktop
  across reloads, exactly like a v86 VM remembers its saved state.

No changes to `store.js` — it round-trips an opaque `Blob`.

## Per-VM window (fixed size)

The Macintosh Plus screen is a hard **512×342, 1-bit**. So the VM window is
fixed-size (DOOM-style: no external-resize coupling to SDL). It renders at an
integer scale (target 2× ≈ 1024×684) and is letterboxed by the existing
`.vm-screen-host` / `.machines-v86-screen`-style CSS (the host's
`overflow:hidden` + the canvas `max-*` rules already handle fit). `vm-window.js`
needs no change for the fixed case; if its `fitWindowToGuest` mis-handles the
tiny fixed canvas, the backend reports a target size — but the expectation is
the existing path works.

## Sound

Mac Plus audio via SDL, on by default. The audio context is closed in
`destroy()` per the teardown checklist so timers/audio don't leak.

## Icon

Reuse an existing glyph (`px-computer` — `pixelarticons/computer.svg` — reads
as a classic boxy computer). If a more Mac-specific glyph is wanted, add one to
`img/icons/pc/` and register a `px-*` class per `.claude/rules/icons.md`
(+ rebuild the icon manifest). Not a blocker; `px-computer` ships v1.

## Testing

- **bun:** `minivmac-catalog.test.js` (pure data — ids unique, paths present,
  shape valid), and update `registry.test.js` to expect the `minivmac` id in
  `GALLERY_BACKEND_IDS` and resolve via `getBackend`.
- **Visual (Playwright, headless `--no-sandbox`):** launch the app, open the
  gallery, pick the System 6.0.8 tile, boot, and screenshot the booted Mac
  desktop. Confirms the engine loads, the canvas adapts in-shadow, and the
  window sizes correctly. Before/after screenshots committed under
  `.screenshots/<branch>/` with sidecars (CLAUDE.md).
- **Gates:** lint / format:check / typecheck / bun test all green before PR.

## Risks / open implementation questions (for the plan to resolve)

1. **Build setup.** Standing up an emsdk build of Mini vMac (Gryphel source).
   Mini vMac has its own `setup`/`bld` build system; the plan must pin a
   version, capture exact flags, and produce a reproducible `build.sh`. This is
   the largest unknown and the first thing to de-risk (build a booting wasm in
   isolation before wiring the backend).
2. **Glue shape.** Mini vMac's emscripten output may not match the
   DOOM/ScummVM glue conventions (exported runtime methods, `callMain`, MEMFS
   layout, how it locates ROM/disk). The plan verifies `FS`/`callMain` are
   exported and the engine reads ROM+disk from the expected MEMFS paths.
3. **ROM provenance.** Document the Mac Plus ROM source in
   `vendor/minivmac/README.md`; same redistribution posture as infinitemac.
4. **Disk acquisition.** Obtain a clean bootable System 6.0.8 800K image and
   record its provenance in the README.
```
