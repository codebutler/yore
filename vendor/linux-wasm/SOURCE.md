# vendor/linux-wasm

A real Linux kernel compiled to WebAssembly (architecture port, not emulation),
plus a BusyBox/musl userspace, for pc's **Linux** app (ticket #74, V2 — see
`docs/linux.md`). pc loads two artifacts produced by `build.sh`:

| File | What |
|---|---|
| `vmlinux.wasm` | the kernel (Linux 7.0 wasm arch port) |
| `initramfs.cpio.gz` | BusyBox + musl userspace + `pc-init` |

## Provenance

| Component | Upstream | Version / ref |
|---|---|---|
| Build harness | https://github.com/joelseverin/linux-wasm | `master` (pin a SHA in `build.sh` `LW_REF` when building) |
| Kernel | https://github.com/joelseverin/linux | branch `wasm-7.0` |
| LLVM (patched: GNU-ld linker scripts in `wasm-ld`) | https://github.com/joelseverin/llvm | branch `wasm-18.1.2` |
| musl | https://git.musl-libc.org/git/musl | `v1.2.5` |
| BusyBox | https://git.busybox.net/busybox | `1_36_1` |

Upstream is dual-author work (Joel Severin's port rebased on 7.0, with parts
from Tom Bell's https://github.com/tombl/linux). GPL-2.0; `LICENSE` is the
kernel's COPYING.

## What pc adds (in `patches/` + `pc.config` + `pc-init`)

The design (`docs/linux.md` §9) mounts pc's VFS into Linux over **9P**. The
kernel reuses its in-tree `v9fs` client; we add only the transport:

- **`patches/0001-9p-trans_cb.patch`** — `net/9p/trans_cb.c`, a `p9_trans_module`
  named `cb` whose `.request()` calls one Wasm host import,
  `wasm_driver_9p_request(tc, tc_size, rc, rc_cap)` (plus its `Kconfig`/`Makefile`
  wiring, `CONFIG_NET_9P_CB`). The blocking + the real 9P work happen on the JS
  side — exactly like the in-tree console driver `drivers/tty/hvc/hvc_wasm.c`
  (`wasm_driver_hvc_get`). The JS half lives in `js/linux/ninep/`:
  `host-call.js` (the import → `ring.clientRequest`), `transport.js` + `ring.js`
  (the SAB ring + 9P-server worker loop), `server.js` (9P2000.L ↔ `vfs.*`).
- **`pc.config`** — enables `CONFIG_NET` / `NET_9P` / `NET_9P_CB` / `9P_FS`.
- **`pc-init`** — the initramfs `/init`, which `mount -t 9p -o trans=cb,…`s pc's
  VFS at `/mnt/pc` before dropping into the shell.

We track upstream `master`/`wasm-7.0` and carry these as a thin patch rather
than a hard fork; upstreaming `trans_cb` is plausible (their roadmap lists
driver support).

## Rebuilding

```sh
# Prereqs (NOT in the default cloud container — like vendor/doom, vendor/wren):
apt-get install -y git clang lld cmake ninja-build flex bison bc cpio gzip xz-utils python3
vendor/linux-wasm/build.sh        # long first build — compiles patched LLVM 18, then kernel+userspace
```

`build.sh` clones upstream, applies our patch, appends `pc.config`, installs
`pc-init`, builds, and copies the artifacts here. Override `LW_VARIANT`
(`wasm32_nommu` default, or `wasm64_nommu`), `LW_REF`, or `LW_WORK` via env.

> **Status:** the 9P transport, config, and init are authored against
> `wasm-7.0` and the JS↔kernel contract is unit-tested headless end-to-end
> (`js/linux/ninep/*.test.js`). Compile-verification of the kernel patch +
> regeneration of the committed `vmlinux.wasm`/`initramfs.cpio.gz` is done by
> `build.sh` once the patched-LLVM toolchain is built (the heavy step). Pin
> `LW_REF` and commit the artifacts after a successful build.

Do not hand-edit `vmlinux.wasm` / `initramfs.cpio.gz` — re-run `build.sh`. The
editable sources are `patches/`, `pc.config`, and `pc-init`.
