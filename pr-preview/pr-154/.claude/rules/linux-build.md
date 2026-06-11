---
paths:
  - "vendor/linux-wasm/**"
  - ".github/workflows/linux-wasm-toolchain.yml"
---

# linux-wasm — rebuild discipline (issue #129)

Rebuilding the vendored artifacts is cheap **only if you use the cache and
scope the rebuild**. Full spec: `vendor/linux-wasm/SOURCE.md`.

- **Never compile the patched LLVM from scratch without trying the cache.**
  `build.sh` auto-restores it (~2 min) from the `linux-wasm-toolchain` release
  asset (`llvm-<sha12>-linux-x64.tar.zst`) when `gh` is authed or
  `GITHUB_TOKEN` is set. Only a cache miss should fall back to the ~2h source
  build — if you find yourself in one, check the credentials before accepting
  the wait.
- **Scope the rebuild to the layer you touched:**
  - kernel patches / `pc.config` → `build.sh kernel`
  - musl / BusyBox patches → `build.sh userspace` (~10 min warm — installs
    kernel *headers* only, never compiles vmlinux)
  - `pc-init` / inittab → `build.sh initramfs` (seconds, no compiler)
- **If you move the `LLVM_REF` pin**, the cache key self-invalidates:
  re-dispatch `.github/workflows/linux-wasm-toolchain.yml` (manual,
  `contents: write`; the run takes ~2.5h on a hosted runner) to repopulate,
  and update the provenance tables (`SOURCE.md` + `docs/linux.md`).
- **Patch-loop semantics are deliberate — don't "simplify" them.** The kernel
  patches apply all-or-nothing (they overlap in `hvc_wasm.c`; per-patch
  reverse-check misapplies on a patched tree). The musl patches use per-patch
  reverse-check (disjoint files). Keep new patches consistent with their set.
- **Never hand-edit `vmlinux.wasm` / `initramfs.cpio.gz`** — the editable
  sources are `patches/`, `pc.config`, `pc-init`. Rebuild, don't patch bytes.
- New expensive, pinned build outputs (e.g. #139's libc++ sysroot or cross
  `clang.wasm`) join the **same** `linux-wasm-toolchain` rolling-release
  pattern — don't invent a second cache mechanism.
