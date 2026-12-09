# QEMU (wasm) engine — provenance (#428-C)

The Machines app's `qemu` backend (`js/apps/machines/backends/qemu.js`) runs a
patched **ktock/qemu-wasm** build — QEMU 8.2.0 with the fork's WebAssembly TCG
backend — compiled with emscripten to an ES6-module factory
(`qemu-system-x86_64.{js,wasm,worker.js}`).

**The artifacts are committed here** (doom/scummvm-style): the engine
(`qemu-system-x86_64.{js,wasm,worker.js}`, ~12 MB wasm), the BIOS roms
(`bios-256k.bin`, `vgabios-stdvga.bin`, `kvmvapic.bin`, `linuxboot_dma.bin`),
and the busybox guest (`bzImage` + `rootfs.bin`). The backend loads them
lazily by URL on first boot — nothing is fetched until a qemu profile starts.
**Never hand-edit them** — `build.sh` rebuilds everything in Docker and
refreshes the files in place. (Building behind a TLS-intercepting egress
proxy — cloud sandboxes, corporate CI: point `QEMU_BUILD_PROXY_CA` at the
proxy's CA bundle, e.g. `/root/.ccr/ca-bundle.crt`, so every in-image fetch
trusts it; unset = no-op.)

- Downstream fork: <https://github.com/codebutler/qemu-wasm> (GPLv2, forked from
  <https://github.com/ktock/qemu-wasm> at `0ef7b4e2814b231705d8371dd7997f5b72e70baf`)
- Pinned commit: `3719ea9069066b7a93faa8c3c8bd2d36cfb7acd0` (set in `build-engine.sh`)
- Fork JIT improvements (pc #2556, ported from trynix's wasm32 TCG patches plus
  downstream hardening):
  - `ctpop` operand fix (`args[0], args[1]`) and 32-bit `mulu2`/`muls2` upper-bit
    masking;
  - batched compilation (up to 64 blocks per WebAssembly module with per-block
    helper import tables relinked at assembly time, 128-execution warm-up / 768
    hot-wait);
  - guest registers in wasm locals (with Asyncify unwind spill/reload in
    `wasmContext`);
  - tail-call chaining (`return_call_indirect`, cached `TranslationBlock.wasm_jmp_fidx`
    slots, guarded in-batch direct `return_call`, entry-mode parameter, and
    runtime `WebAssembly.validate` fallback for browsers without tail calls);
  - inline 64-bit `mulu2`/`muls2`;
  - per-vCPU 4096-entry direct-mapped `goto_ptr` lookup cache scoped to
    `TARGET_X86_64` (so `aarch64` and `riscv64` build and run cleanly with zero
    x86 register dependencies), plus epoch invalidation in `tb_jmp_cache_inval_tb`
    for self-modifying code;
  - bounded `wasmTable` slot recycling via a per-worker free list on batch
    eviction and `wasm32_tb_flush()` (using unsigned `>>>` heap shifts for
    `TOTAL_MEMORY=2300MB` safety), plus `qemu_wasm_jit_stat` /
    `qemu_wasm_jit_configure` diagnostic exports.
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
  per build), an **absolute pointer** (`WASM_INPUT_MOUSE_ABS` →
  `qemu_input_queue_abs`, a/b normalized 0..0x7fff) alongside the PS/2-style
  relative path (`WASM_INPUT_MOUSE_REL`), wheel, and control commands
  (pause/resume/reset/save). The x86 GUI profiles boot with
  `-usb -device usb-tablet` and drive the absolute path (`config.absPointer`)
  so the guest cursor tracks the host 1:1 with no pointer-lock capture (the
  relative PS/2 mouse never moved GUI guests like Win2K reliably); the `-M virt`
  arch profiles keep the relative path. The JS side (the embedder) is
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
- **`net/wasm.c` (new)** — a `-netdev wasm` backend bridging the guest NIC to
  the embedding JS worker through two lock-free rings in wasm memory (same
  thread-safety contract as the display's input ring). TX (guest→JS): the
  netdev's `.receive` copies frames into a ring the embedder polls
  (`qemu_wasm_net_tx_{head,tail,slot,len,set_tail}`); RX (JS→guest): the
  embedder writes at `qemu_wasm_net_rx_slot()` + `qemu_wasm_net_rx_push(len)`,
  drained into `qemu_send_packet` by a 4 ms main-loop timer. Full rings drop
  frames (congested-NIC semantics; TCP retransmits). One instance per VM.
  pc bridges the rings onto its js/vnet virtual LAN
  (`js/apps/machines/backends/qemu{-worker,}.js` + `v86-net-bridge.js`).
  Select with `-netdev wasm,id=n0 -device virtio-net-pci,netdev=n0`.
- **`qapi/net.json` / `net/clients.h` / `net/net.c`** — the `wasm` member on
  `NetClientDriver`, the empty `NetdevWasmOptions` struct + union branch, and
  the `net_init_wasm` declaration/dispatch entry.
- **`chardev/char-wasm.c` (new)** — a `-chardev wasm,slot=N` backend: per-slot
  lock-free byte rings (4 slots × 32 KB each way) with the same JS-thread
  contract. OUT: `chr_write` → ring → the embedder polls
  `qemu_wasm_chr_out_{head,tail,buf,set_tail}`; IN: the embedder writes via
  `qemu_wasm_chr_in_{buf,set_head}`, drained into `qemu_chr_be_write` by a
  10 ms main-loop timer under frontend flow control — on **`QEMU_CLOCK_REALTIME`**,
  deliberately: a virtual-clock timer stops whenever the VM stops (`qmp_stop`,
  io-error pause, guest wedge), which killed the always-attached monitor in
  exactly the situations it exists to debug (found root-causing the Win2K
  freeze). The `net/wasm.c` rx timer is REALTIME for the same reason. pc binds
  slot 0 to a
  `virtserialport,name=org.qemu.guest_agent.0` — the stock qemu-guest-agent
  in the guest image talks to `js/guest-agent/qga.js` for clean Power Off
  (#436). Registration hunks: `qapi/char.json` (enum member + `ChardevWasm`
  struct/wrapper/union branch), `chardev/char.c` (the `slot` option),
  `chardev/meson.build`.
- **Clipboard peer in `ui/wasm.c`** — a `QemuClipboardPeer` (like
  `ui/vnc-clipboard.c`) bridging pc's browser clipboard to the qemu clipboard
  hub, so the STOCK `qemu-vdagent` chardev (`ui/vdagent.c`, the guest-side
  spice-vdagent transport) shares clipboard with the browser. Guest→browser:
  the peer's notifier pulls new clipboard text and stages it in
  `qemu_wasm_clip_out_{buf,len,seq}`; browser→guest: the embedder stages text
  in `qemu_wasm_clip_in_buf()` + enqueues `WASM_CTL_CLIP_SET`, which
  `qemu_clipboard_set_data`s it as the peer's clipboard on the main loop.
  `qemu_wasm_clip_owns()` is a verification export (peer owns the hub). The
  `qemu-vdagent` chardev needs `CONFIG_SPICE_PROTOCOL` → `--enable-spice-protocol`
  + the header-only `libspice-protocol-dev` baked into `$TARGET` by
  `buildenv.Dockerfile`. Text-only, both directions. NB: the guest→browser
  direction needs a guest running spice-vdagent under a display server (a GUI
  guest); the busybox text guest can't exercise it, so pc's e2e covers only
  the browser→hub half.
- **`util/main-loop.c` — bounded main-loop poll (freeze mitigation).** Under
  emscripten's futex/pipe emulation an EventNotifier wakeup can be lost in the
  check-then-sleep race, leaving `os_host_main_loop_wait`'s `ppoll` parked
  forever (`timeout < 0` = infinite) — the Machines "guest freeze": main loop +
  vCPU parked at 0% CPU, heap healthy, every pc-side bridge idle and balanced
  (diagnosed against Win2K with per-thread CPU sampling, CDP worker probes, a
  proxied-FS syscall trace, and CTL-ring drain probes; reproduced 4×,
  non-deterministic onset). The patch clamps the blocking poll to ≤100 ms on
  `__EMSCRIPTEN__`, degrading a lost wakeup to a ≤100 ms hiccup. ~10 wakeups/s
  of overhead — unmeasurable next to TCG. The proper upstream fix would be in
  the emscripten futex/pipe layer or a fork bump; the fork itself documents a
  sibling wedge of this class (the `migrate file:` completion hang above).
- **`hw/virtio/virtio-vsock-wasm.c` (new, #644)** — an in-QEMU **virtio-vsock**
  device bridging the guest's AF_VSOCK to the embedding JS worker, for the pc
  desktop-control (`/Ctl`) bridge at parity with the wasm Linux guest's vsock.
  Mainline only ships vsock as `vhost-vsock` (host-kernel datapath) /
  `vhost-user-vsock` (external process) — neither exists in the browser
  sandbox — so this is a fresh, self-contained virtio-vsock device model whose
  datapath runs in QEMU and is bridged out through **two lock-free rings**
  carrying RAW vsock packets (44-byte `virtio_vsock_hdr` + payload), the exact
  `net/wasm.c` shape. It is a DUMB PIPE: the STREAM protocol
  (handshake/credit/RW/shutdown) lives on the host in JS
  (`js/apps/machines/backends/vsock-mux.ts`), mirroring how the wasm Linux
  guest's host-side `VsockVirtioDevice` runs it. Exports:
  `qemu_wasm_vsock_ring_slots`, `qemu_wasm_vsock_tx_{slot,len,head,set_tail}`
  (guest→JS), `qemu_wasm_vsock_rx_{full,slot,push}` (JS→guest). The device is a
  standard `VirtIODevice` (rx/tx/event vqs, `guest_cid` config space,
  `VIRTIO_ID_VSOCK`) plus a modern-only PCI proxy `virtio-vsock-wasm-pci`.
  Select with `-device virtio-vsock-wasm-pci,guest-cid=3`. **Its meson wiring
  is appended by `build-engine.sh` (not a patch hunk)** — a context hunk for
  `hw/virtio/meson.build` can't be authored reliably from outside a checkout,
  and one bad hunk would make `git apply` reject the whole patch; the script
  adds `specific_ss.add(when: 'CONFIG_VIRTIO_PCI', if_true:
  files('virtio-vsock-wasm.c'))` under a `cpu == 'wasm32'` guard, idempotently.
- **`audio/wasm.c` (new, #727)** — a `-audiodev wasm` backend, the audio
  counterpart of `net/wasm.c` / `char-wasm.c`: it copies the guest's mixed PCM
  (fixed to s16 stereo 48 kHz via the audiodev's `out.*` opts) into ONE
  lock-free out ring, paced to real time like `noaudio`. The embedder
  (qemu-worker) drains it and the host plays it on the shared AudioContext. An
  AC97 card feeds it (`-device AC97,audiodev=snd`); the PC speaker is also
  routed in via `-machine pcspk-audiodev=snd` (DOS beeps / console bell, no
  guest sound driver needed). **This lives in a SEPARATE patch,
  `wasm-audio.patch`** (kept apart from the hand-authored display patch so it
  can be regenerated freely), applied by `build-engine.sh` after
  `wasm-display.patch`, plus an `audio/meson.build` append (same rationale as
  the vsock meson append). The patch touches **four** files, and the last two
  are the non-obvious part: a new `-audiodev` driver needs a case in BOTH
  `dev->driver` switches — `audio_create_pdos()` in `audio/audio.c` and
  `audio_get_pdo_<dir>()` in `audio/audio_template.h` — or the generic option
  structs are never allocated and the first `audio_get_pdo_out()` deref
  `abort()`s at parse time (before the driver's `.init` even runs). It also
  adds the `wasm` enum entry + union branch to `qapi/audio.json` so the CLI
  accepts `driver=wasm`.
- **`qapi/ui.json`** — the `wasm` member on `DisplayType` (what makes
  `-display wasm` parse).
- **`ui/meson.build` / `net/meson.build`** — compile `ui/wasm.c` when
  `cpu == 'wasm32'` (`targetos` is `bogus` under emscripten — configure's OS
  probe doesn't know it — so the guard keys on the cpu); `net/wasm.c` is added
  unconditionally (the tree only builds for wasm here).

Plus one **post-build codemod** (`patch-es6-glue.mjs`, doom-precedented): the
3.1.50 EXPORT_ES6 glue computes `new URL("….wasm", import.meta.url)` at
factory-evaluation time, which throws when the module is imported from a
`blob:` URL. The vendored engine now loads from real same-origin URLs so the
path is normally moot, but the guard keeps any future blob-loading embedder
(tests, a packaged variant) from crashing every pthread worker. Wrapped in
try/catch → bare filename.

## Runtime shape (what the backend relies on)

- ES6 default-export factory; `PROXY_TO_PTHREAD` runs `main()` on a nested
  worker pthread. `mainScriptUrlOrBlob` MUST be a URL **string** (the pthread
  stub `import()`s it directly; a Blob stringifies to `"[object Blob]"`).
- Boot assets are written into MEMFS `/pack/` in `preRun` (kernel, rootfs,
  BIOS roms; `-L /pack/`).
- Teardown = terminate the embedding worker: the pthread workers are its
  children, and every boot imports a fresh module instance — so no
  emscripten-slot exclusivity, several instances can coexist.

## Guest image (`guest/`)

busybox 1.36.1 + Linux v6.1 (`linux_x86_config` = the fork's example config +
VGA-console input: `INPUT_KEYBOARD`/`KEYBOARD_ATKBD`/`SERIO_LIBPS2`, PS/2
mouse, `CONFIG_NET_9P`/`9P_FS` for the 9P mount, and **`CONFIG_IPV6=y`** so
guests SLAAC under the vnet ULA `fdcb:0:0:2::/64` from bridge Router
Advertisements — no DHCPv6; pc#744 dual-stack), with an inittab spawning
shells on tty1 (VGA) and ttyS0, and an rcS that: DHCPs eth0 when a NIC is
present (IPv4) and brings the link up so the kernel can SLAAC (IPv6);
**auto-mounts Yore's VFS at `/mnt/yore`** over 9P `trans=tcp` to the vnet
gateway `:564` export once the network is up (#428 Phase 4 — the standard 9P
transport, since QEMU's virtio-9p reads a host fsdev that wasm has no async
pc-VFS mapping for; best-effort, backgrounded); and starts the **stock Ubuntu
qemu-guest-agent** (binary + its shared-lib closure copied from the
`qemu-guest-agent` package — the exact artifact a package-manager install
gives) on the `org.qemu.guest_agent.0` virtio-serial port. Built entirely in
Docker (`guest/Dockerfile`), output `bzImage` + `rootfs.bin` (20 MB ext2; grew
from 4 MB for qemu-ga's glibc/glib closure, then again for pcctl).

**vsock `/Ctl` (#644):** the config enables `CONFIG_VSOCKETS` +
`CONFIG_VIRTIO_VSOCKETS` (built-in), and the rootfs ships a small static
**`pcctl`** (`guest/pcctl.c`) — the guest-side `/Ctl` client over AF_VSOCK
(`pcctl open calc` / `notify` / `clipget` / `clipset`), reaching the host's
vsock listener on `VMADDR_CID_HOST:1024` independent of the NIC/TCP path, at
parity with the wasm Linux guest's pcctl.

**LIVE.** The host wiring (`js/apps/machines/backends/qemu{,-worker,-mux}.ts`)
runs behind a per-profile `config.ctlVsock` flag, **on for the native x86_64
profile** (`qemu-catalog.ts`): the committed engine carries the
virtio-vsock-wasm device and the committed guest has the vsock kernel + pcctl,
so `-device virtio-vsock-wasm-pci,guest-cid=3` constructs and the guest can
reach the host's `/Ctl` listener over AF_VSOCK. The transport-neutral protocol
core (`vsock-mux.ts`) is unit-tested (`vsock-mux.test.ts`) independent of the
engine. (The `ctlVsock` flag stays available so a future guest without vsock —
e.g. a derived classic-x86 profile — can leave it off.)

## Rebuild

```sh
vendor/qemu/build.sh   # Docker; refreshes the committed artifacts in place
```

Needs Docker + network (toolchain image, QEMU emmake, guest kernel build —
~30–60 min total). Commit the refreshed files like any other vendored
artifact. `build.sh` delegates the engine build to `build-engine.sh` (the
parameterized configure/make shared with the disc targets below) and then
builds the x86 guest. `DOCKER_BUILD_FLAGS` env is passed to every
`docker build` (e.g. `--network=host` in sandboxes whose dockerd runs
without iptables).

## aarch64 / riscv64 targets (#640) — vendored alongside x86_64

The same fork + patches also build `qemu-system-aarch64` and
`qemu-system-riscv64` (`build-engine.sh <out> <arch>...` — one configure
covers multiple targets). These engines and their busybox `-M virt` guests
(`guest-virt/` — mainline v6.1 with a virtio-gpu framebuffer console, virtio
keyboard/mouse/blk/net/9p; `virt-guest.config` is the fragment applied over
the arch defconfig) are **committed here like x86_64, NOT disc-packaged**: the
engine wasm loads lazily by URL on first boot of a profile, so committing all
three arches costs repo/clone size only, not base page load (~50 MB of extra
wasm+guest, fine to vendor — the disc-package apparatus this originally shipped
with was removed as unwarranted complexity for a size that doesn't hit the base
load; see `.claude/rules/vendoring.md`). Guest files are **per-arch**
(`Image-aarch64.gz`/`rootfs-aarch64.bin`, `Image-riscv64`/`rootfs-riscv64.bin`)
because all three arches share this flat dir and a bare `rootfs.bin`/`Image`
would collide with x86's. Firmware per arch: aarch64 needs none (virt
direct-boots `-kernel`, QEMU gunzips `Image.gz` itself); riscv64 carries
`opensbi-riscv64-generic-fw_dynamic.bin` from the fork's `pc-bios/` (resolved
via `-L /pack/`). The virt guests have no qemu-guest-agent: the x86 guest
copies Ubuntu's x86_64 binary + ldd closure out of the build container, which
can't produce arm64/riscv64 binaries.

Follow-ups tracked on #428: virtio-9p `/mnt/yore` mount (kernel already has 9p)
— the virt guests reach Yore's VFS over 9P `trans=tcp` like the x86 guest.
