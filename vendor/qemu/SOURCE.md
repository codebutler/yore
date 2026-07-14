# QEMU (wasm) engine — provenance (#428-C)

The Machines app's `qemu` backend (`js/apps/machines/backends/qemu.js`) runs a
patched **ktock/qemu-wasm** build — QEMU 8.2.0 with the fork's WebAssembly TCG
backend — compiled with emscripten to an ES6-module factory
(`qemu-system-x86_64.{js,wasm,worker.js}`).

**No binaries are committed.** The engine (~12 MB wasm) + BIOS roms + the
busybox guest image ship on the `qemu-x86_64` **disc package** (channel row in
`js/packages/registry.js`, published by
`.github/workflows/qemu-engine-disc.yml`; see
`.claude/rules/disc-packages.md`). This directory holds only the build
pipeline: `build.sh` → `dist/`, then
`bun scripts/build-qemu-x86_64-disc.mjs --assets vendor/qemu/dist` makes the
`.iso`.

- Upstream fork: <https://github.com/ktock/qemu-wasm> (GPLv2, like the other
  vendored engines — DOOM, ScummVM)
- Pinned commit: `0ef7b4e2814b231705d8371dd7997f5b72e70baf` (set in `build.sh`)
- Toolchain: emscripten 3.1.50 via `buildenv.Dockerfile` (upstream's image +
  two fetch fixes — zlib moved to `fossils/`, pcre2 built from a pinned git
  clone instead of the meson wrap's GitHub release tarball)
- Configure: ktock's documented flags (`--without-default-features
  --enable-system --with-coroutine=fiber --enable-virtfs`,
  `-sPROXY_TO_PTHREAD -sASYNCIFY -sEXPORT_ES6`) **minus** the xterm-pty JS
  library (serial-pty console is replaced by the graphical display below),
  **plus** `ccall` in `EXPORTED_RUNTIME_METHODS` and `-g0`.

## Why these patches (`wasm-display.patch`)

Applied to the fork source before building:

- **`ui/wasm.c` (new)** — a `-display wasm` backend, the piece qemu-wasm
  doesn't have (its demos are `-nographic` serial-only). A
  `DisplayChangeListener` mirrors the guest framebuffer into a shadow buffer
  and exports pollable getters (`qemu_wasm_display_{fb,width,height,seq}`);
  input flows the other way through a lock-free ring
  (`qemu_wasm_input(type,a,b)`) drained on the display-refresh tick (QEMU main
  loop, BQL held) into `qemu_input_*` — keyboard as QKeyCode values (resolved
  from names via `qemu_wasm_qcode`, since the numeric enum is qapi-generated
  per build), PS/2-style relative mouse, wheel, plus control commands
  (pause/resume/reset/save). The JS side (the embedder) is
  `js/apps/machines/backends/qemu-worker.js`. Same shape as
  ericmigi/pebble-qemu-wasm's canvas path, generalized to variable-resolution
  VGA.
- **Save-state = synchronous `qemu_savevm_state`** (also in `ui/wasm.c`, via a
  small `static → extern` change in `migration/savevm.{c,h}`): the HMP
  `savevm` sequence writing a standard migration stream to MEMFS
  `/state.bin`. The thread-based `migrate file:` path **wedges on this wasm
  build** — RAM transfers fully, then the migration pthread never finishes
  completion (the fork only ever demonstrates *incoming* migration
  in-browser). Restore is stock `-incoming file:/state.bin` on a fresh boot.
- **`qapi/ui.json`** — the `wasm` member on `DisplayType` (what makes
  `-display wasm` parse).
- **`ui/meson.build`** — compiles `ui/wasm.c` when `cpu == 'wasm32'`
  (`targetos` is `bogus` under emscripten — configure's OS probe doesn't know
  it — so the guard keys on the cpu).

Plus one **post-build codemod** (`patch-es6-glue.mjs`, doom-precedented): the
3.1.50 EXPORT_ES6 glue computes `new URL("….wasm", import.meta.url)` at
factory-evaluation time, which throws on a `blob:` base — and the engine is
always loaded from Blob URLs (disc-package reads), including inside the
pthread workers. Wrapped in try/catch → bare filename.

## Runtime shape (what the backend relies on)

- ES6 default-export factory; `PROXY_TO_PTHREAD` runs `main()` on a nested
  worker pthread. `mainScriptUrlOrBlob` MUST be a blob object-URL **string**
  (the pthread stub `import()`s it directly; a Blob stringifies to
  `"[object Blob]"`).
- Boot assets are written into MEMFS `/pack/` in `preRun` (kernel, rootfs,
  BIOS roms; `-L /pack/`).
- Teardown = terminate the embedding worker: the pthread workers are its
  children, and every boot imports a fresh module instance — so no
  emscripten-slot exclusivity, several instances can coexist.

## Guest image (`guest/`)

busybox 1.36.1 + Linux v6.1 (`linux_x86_config` = the fork's example config +
VGA-console input: `INPUT_KEYBOARD`/`KEYBOARD_ATKBD`/`SERIO_LIBPS2`, PS/2
mouse, and virtio-9p for the future `/mnt/pc` VFS mount), with an inittab
spawning shells on tty1 (VGA) and ttyS0. Built entirely in Docker
(`guest/Dockerfile`), output `bzImage` + `rootfs.bin` (4 MB ext2).

## Rebuild / republish

```sh
vendor/qemu/build.sh                                  # → vendor/qemu/dist/
bun scripts/build-qemu-x86_64-disc.mjs --assets vendor/qemu/dist qemu-x86_64.iso
```

Publishing goes through the **qemu-engine-disc** workflow (workflow_dispatch),
which builds everything from scratch and uploads the content-addressed `.iso`
+ `latest.json` channel pointer to `pc-packages` — the same channel model as
guest-tools (no repo-pinned sha; the xorriso image isn't byte-reproducible and
the engine build is a Docker pipeline).

Follow-ups tracked on #428: virtio-9p `/mnt/pc` mount (kernel already has 9p),
qemu-ga over virtio-serial (#436 parity), vnet NIC bridging, aarch64/riscv64
targets.
