---
paths:
  - "vendor/linux-wasm/**"
  - ".github/workflows/linux-wasm-toolchain.yml"
---

# linux-wasm — rebuild discipline (issue #129)

Rebuilding the vendored artifacts is cheap **only if you use the cache and
scope the rebuild**. Full spec: `vendor/linux-wasm/SOURCE.md`.

- **PREFER A LOCAL kernel/userspace build when the toolchain install tree is
  already present.** A local build does NOT rebuild LLVM — it reuses the
  installed toolchain, so it's fast (kernel: ~5 min clean, ~10–15 s incremental;
  userspace: ~10 min) and needs no `gh`/CI. Check first:
  `[ -x "$LW_WORK/ws/install/llvm/bin/clang" ]` (point `LW_WORK` at the install
  tree). `ensure_llvm` short-circuits when that clang exists (build.sh:193), so
  `LW_WORK=<dir> build.sh kernel` / `build.sh userspace` just works — no cache
  fetch, no credentials. This is the **default** whenever the toolchain is on
  disk; the CI escape hatch below is the fallback for when it ISN'T (a fresh
  cloud session with nothing installed). The per-machine `LW_WORK` path lives in
  agent memory, not here.
- **Never compile the patched LLVM from source in an agent session — period.**
  `build.sh` auto-restores the toolchain (~2 min) from the
  `linux-wasm-toolchain` release asset (`llvm-<sha12>-linux-x64.tar.zst`) when
  `gh` is authed or `GITHUB_TOKEN` is set. On a cache miss it **errors out
  instead of falling back** — the from-source build requires an explicit
  `LW_LLVM_FROM_SOURCE=1`, reserved for humans on credentialed machines who
  know why they need it. "No credentials" is never a reason to build from
  source; it's the trigger for the CI escape hatch below.
- **Token-less session with NO local toolchain installed (a fresh cloud/web
  session): the CI escape hatch is the sanctioned rebuild path.** (If the
  toolchain IS installed locally, use the local build above instead — it's
  faster and needs no CI.) Don't opt into the source build and don't wait one
  out. Push a `vendor/linux-wasm/.rebuild-request`
  file on your `claude/**` branch: `.github/workflows/linux-wasm-kernel.yml`
  restores the cached toolchain, builds the kernel (~15 min), and commits
  `vmlinux.wasm` back to the branch (request-file options in the workflow
  header). Then pull and continue. Full walkthrough: `docs/linux.md`
  § "Rebuilding a kernel from a token-less session".
  - The pattern is **session-extensible**: the git proxy accepts
    `.github/workflows/**`, so a session can push a NEW path-filtered
    build-and-commit-back workflow for a new artifact kind (precedent:
    `linux-wasm-cbcpp.yml`, #139 Gate 0.1). Don't conclude an artifact is
    unbuildable just because no workflow exists yet.
  - The GitHub MCP can NOT dispatch workflows from a session — the
    `actions_run_trigger` tool exists but the integration token 403s
    (verified live 2026-06-11). Push-triggered workflows are the only
    session-side trigger.
- **Scope the rebuild to the layer you touched:**
  - kernel patches / `pc.config` → `build.sh kernel`
  - musl / BusyBox patches → `build.sh userspace` (~10 min warm — installs
    kernel *headers* only, never compiles vmlinux)
  - `pc-init` / inittab → `build.sh initramfs` (seconds, no compiler)
- **If you move the `LLVM_REF` pin**, the cache key self-invalidates:
  re-dispatch `.github/workflows/linux-wasm-toolchain.yml` (manual,
  `contents: write`; the run takes ~2.5h on a hosted runner) to repopulate,
  and update the provenance tables (`SOURCE.md` + `docs/linux.md`).
- **The toolchain cache is the install tree only — the LLVM *source* is a
  separate asset** (`llvm-src-<sha12>.tar.zst`, same release, same `LLVM_REF`
  key). `build.sh cxx` / `llvm-src` restore it automatically and the cache
  self-populates on a miss in CI (`LW_UPLOAD_LLVM_SRC=1`) — don't add ad-hoc
  LLVM clones to workflows.
- **Patch-loop semantics are deliberate — don't "simplify" them.** The kernel
  patches apply all-or-nothing (they overlap in `hvc_wasm.c`; per-patch
  reverse-check misapplies on a patched tree). The musl patches use per-patch
  reverse-check (disjoint files). Keep new patches consistent with their set.
- **NEVER hand-write a kernel patch's hunk header / context — generate it with
  `git diff` and verify with `git apply --check`.** `build.sh` applies patches
  with `git apply`, which is **strict** (zero fuzz, exact context — unlike GNU
  `patch --fuzz`, which tolerates offset/context drift). Hand-counting `@@`
  line numbers wastes a ~15-min CI rebuild per guess. The proper loop, runnable
  locally in a cloud session (the kernel mirror is reachable; only the *LLVM
  toolchain* needs the cache):
  ```sh
  cd $(mktemp -d) && git init -q && git remote add origin \
    https://github.com/joelseverin/linux.git
  git fetch --depth 1 --no-tags origin <KERNEL_REF>   # from build.sh
  git checkout -q FETCH_HEAD
  for p in <repo>/vendor/linux-wasm/patches/000[1-N]-*.patch; do git apply "$p"; done
  git add -A && git commit -qm base                   # freeze the patched tree
  $EDITOR arch/wasm/kernel/<file>.c                   # make the change
  git diff -- arch/wasm/kernel/<file>.c > <repo>/vendor/linux-wasm/patches/000<N+1>-*.patch
  ```
  Then re-apply the new patch on the committed base with `git apply --check` to
  confirm it lands and the delta is *only* your change before triggering CI.
- **Never hand-edit `vmlinux.wasm` / `initramfs.cpio.gz`** — the editable
  sources are `patches/`, `pc.config`, `pc-init`. Rebuild, don't patch bytes.
- New expensive, pinned build outputs (e.g. #139's libc++ sysroot or cross
  `clang.wasm`) join the **same** `linux-wasm-toolchain` rolling-release
  pattern — don't invent a second cache mechanism.
