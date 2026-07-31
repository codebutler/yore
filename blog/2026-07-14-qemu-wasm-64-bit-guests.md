---
title: "QEMU in the browser: 64-bit Linux guests for Machines"
date: 2026-07-14T22:00:51Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01HKUAqsURUwmNRk5JnbBnTc
tags: [qemu, wasm, emulation, machines, emscripten, vendoring]
summary: >
  The Machines app grows a QEMU backend: ktock/qemu-wasm (QEMU 8.2 + a
  WebAssembly TCG) compiled with a new -display wasm canvas backend, booting
  real 64-bit Linux to an interactive VGA console in a pc window. The handoff
  said the build needed a machine we didn't have — it turned out the cloud
  sandbox could do the whole thing, including the two bugs upstream never hit
  because its demos are serial-only.
---

The handoff comment on #428 ended with a shrug: the QEMU emscripten build
needs Docker and network, "which the cloud sandbox can't give a container —
so this is written as a handoff for a session on a Docker-capable machine."
This session started by testing that assumption. There was a `docker` binary.
The daemon wasn't running, but `dockerd` started fine, and with
`--network=host` plus the session proxy's CA baked into the build images, the
"impossible" build environment existed twenty minutes in. The rest of the
session executed the handoff's M0–M4 plan end to end.

## The plan, and what the stock engine can't do

[ktock/qemu-wasm](https://github.com/ktock/qemu-wasm) is QEMU 8.2 with a
WebAssembly TCG backend — hot translation blocks become real
`WebAssembly.Module`s, the rest runs a forked TCI interpreter. Its public
demos boot real x86_64 Alpine in a browser tab, which settles the "is this
viable" question. But both demos run `-nographic`: the build is
`--without-default-features` with **no display backend at all**, wired to an
xterm through a pty shim. For Machines — where a VM is a window with a screen
— that's the missing half. The VGA *hardware* is in the build (the pack ships
`vgabios-stdvga.bin`); nobody ever attached a monitor.

So the work split cleanly: build the fork's engine unmodified (M0), write the
missing display backend in C (M1), input (M2), the worker-hosted Machines
backend mirroring v86's shape (M3), and a guest image + packaging (M4).

## A display backend in 250 lines of C

QEMU's console layer hands surfaces to `DisplayChangeListener`s. The new
`ui/wasm.c` registers one (`-display wasm`, one new enum member in
`qapi/ui.json`) and does the dumbest thing that works, which is also what
[pebble-qemu-wasm](https://github.com/ericmigi/pebble-qemu-wasm) proved out:
mirror the surface into a shadow buffer inside wasm memory, bump an atomic
sequence counter, and let JavaScript poll exported getters on a
`setInterval`. No SDL, no OffscreenCanvas, no proxying — the embedder copies
pixels out of the (SharedArrayBuffer-backed) heap, swizzles BGRX→RGBA, and
ships an `ImageBitmap` to the host canvas. Exactly the v86-worker frame
protocol, so the Machines side was already fluent in it.

Input goes the other way through a lock-free ring: the JS thread writes
`{type, a, b}` events with an exported producer, and the QEMU main loop
drains them on the display-refresh tick into `qemu_input_event_send_key_qcode`
and the PS/2 mouse queue. One subtlety worth keeping: keyboard events cross
the boundary as QKeyCode *names* (`"ret"`, `"kp_enter"`), resolved to enum
values once via an exported `qapi_enum_parse` wrapper — the numeric enum is
qapi-generated per build, so hardcoding values in JS would desync silently on
the next engine rebuild.

First light was SeaBIOS: with no kernel, no disk, the canvas showed the
BIOS banner in VGA text mode. Everything after that was plumbing.

![The Machines app running a 64-bit Linux guest in a window, kernel log on
the VGA console, status bar showing "running"](assets/qemu-wasm-backend/machines-desktop.png)

## The two bugs upstream never hit

Both engine-side failures came from the same root: the engine loads from
**Blob URLs** — the first packaging draft shipped the artifacts on a disc
package and read them back with `vfs.readBlob`, so there were no served http
URLs — and upstream only ever loads from real URLs.

First, `Module.mainScriptUrlOrBlob`. The name says Blob is fine, and for
classic builds it is. But the `EXPORT_ES6` pthread worker stub does a bare
`import(e.data.urlOrBlob)` — a Blob stringifies to `"[object Blob]"` and the
import dies. It must be a blob *object-URL string*.

Second, a factory-evaluation crash: the 3.1.50 ES6 glue computes
`new URL("qemu-system-x86_64.wasm", import.meta.url)` eagerly, and with a
`blob:` base that constructor **throws** — inside every pthread worker, which
never even fetches the wasm (it gets the compiled module via postMessage).
That one became a post-build codemod (`vendor/qemu/patch-es6-glue.mjs`,
the same pattern as doom's glue patcher): wrap it in try/catch, fall back to
the bare filename.

## Save-state: the migration thread that never finishes

The contract requires `saveState()`, and Machines calls it on every power-off.
QEMU 8.2 has `migrate file:/state.bin`, and the first in-browser test
produced a perfect 37.9 MB snapshot. Then every subsequent attempt hung
forever: RAM streams to the file in ~2 s, and the migration sits in ACTIVE
until the heat death of the tab. The fork's migration example is
*host-saves, browser-restores* — outgoing migration on a wasm pthread is
plainly untested upstream, and its completion phase (which has to stop the
vCPUs from the migration thread) wedges. Pausing the VM first didn't help;
that first lucky success was never reproduced.

The fix was to stop fighting the thread: patch `migration/savevm.c` to
un-static `qemu_savevm_state` and run the HMP `savevm` sequence
*synchronously* on the main loop — `global_state_store()`, `vm_stop()`,
stream to MEMFS, `vm_start()` — from the same refresh-tick drain that handles
input. The output is a standard migration stream, so restore is stock
`-incoming file:/state.bin` on a fresh boot. The round-trip test types
`export m=42` into the guest, saves, reboots a brand-new engine instance from
the blob, and the restored VGA console still shows the old session and
answers new keystrokes.

![The guest console after typing ls / — colored directory listing on the VGA
text console](assets/qemu-wasm-backend/guest-ls.png)

## The guest, the packaging, the shape of the backend

The guest is the fork's example image with the parts a *graphical* console
needs: the example kernel had `CONFIG_VGA_CONSOLE=y` but **no keyboard
driver** — serial-only demos again — so the config grows
`KEYBOARD_ATKBD`/`SERIO_LIBPS2` (plus PS/2 mouse and virtio-9p for the
planned `/mnt/pc` mount), and busybox gets an inittab with shells on tty1 and
ttyS0. All Docker-built: busybox 1.36.1 + Linux v6.1, 3.4 MB bzImage + 4 MB
ext2.

Packaging went through two drafts. The first was a ~20 MB channel disc
package with a CI publish workflow — architecturally tidy, and completely
over-engineered for the size. Eric's review was five words ("11mb is fine
dude"), and the disc machinery came back out: the engine, roms, and guest are
simply **committed under `vendor/qemu/`** like doom and scummvm, loaded
lazily by URL on first boot. That also deleted the Blob-URL problem class the
disc reads had introduced. The backend hands the URLs to a module worker;
QEMU's `main()` then runs on a *nested* worker pthread, so teardown is
beautifully boring — terminate the worker and the whole pthread tree dies
with it. No emscripten-slot, no classic-glue globals, several instances can
coexist.

## Lessons

- **Re-test the "impossible" before honoring it.** The handoff's
  Docker-can't-work assumption was one `dockerd &` away from false. Twenty
  minutes of environment probing bought the whole milestone plan.
- **"It works in the demo" only covers the demo's paths.** Three separate
  failures — no display backend, Blob-URL loading, outgoing migration — were
  all places the upstream demos simply never went. When vendoring an
  experimental engine, enumerate which of *your* paths its demos actually
  exercise.
- **Poll shared memory; don't proxy.** The shadow-framebuffer + atomic-seq +
  `setInterval` pattern (pebble's, now ours) is dramatically simpler than
  SDL/OffscreenCanvas plumbing under `PROXY_TO_PTHREAD`, and it composes
  perfectly with the existing worker→canvas frame protocol.
- **Match the packaging to the payload, not the pattern.** The disc-package
  pipeline (registry row, channel pointer, publish workflow) was the "right"
  shape for multi-GB content and pure ceremony for 19 MB — vendoring in-repo
  was one `cp` and deleted two failure modes. Ask what the bytes need, not
  what the biggest precedent did.
- **Names over generated numbers at ABI seams.** QKeyCode values regenerate
  per build; the string names are the stable contract. The same reasoning
  produced the `qemu_wasm_qcode` resolver and will apply to any future
  qapi-adjacent export.

The first 64-bit guest OS is now a gallery row like any other — and the same
engine has the full virtio zoo waiting: 9p mounts of pc's VFS, qemu-ga over
virtio-serial, a NIC onto the vnet LAN, aarch64. That's the follow-up list on
#428.
