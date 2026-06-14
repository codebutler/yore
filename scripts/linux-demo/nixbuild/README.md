# Nix in-guest (wasm32-linux-musl) — #139 Phase B

Building **Nix 2.34.7** to run inside the linux-wasm guest and **build packages
from source** in-guest. As of 2026-06-14 this works end-to-end: `nix build` of a
trivial derivation evaluates, instantiates the `.drv`, forks+execs the builder,
captures its output, and registers the result in `/nix/store` — verified by
reading back the built file's content.

## Verified result

```
~ # /mnt/pc/Home/nix build --impure --no-link --print-out-paths --expr \
    'derivation { name = "hi"; system = "wasm32-linux"; builder = "/bin/sh";
     args = [ "-c" "echo built-in-guest > $out" ]; }'
building '/nix/store/8gh0k8kfwb952d1hvxkrfxrz36lq5r23-hi.drv'...
/nix/store/98msb9bhrhjgd5wf3hjzz45ffb4300ds-hi
~ # cat /nix/store/*-hi
built-in-guest
```

## How it's built

One command, given the linux-wasm toolchain + the dep sysroot:

```sh
# 1. dep sysroot (once) — see ../nixdeps/
LW_INSTALL=/path/to/linux-wasm/install ../nixdeps/build-sysroot.sh
# 2. nix.wasm against it
LW_INSTALL=/path/to/linux-wasm/install SYSROOT=/path/to/nixdeps/out/sysroot \
  ./build-nix-wasm.sh
# 3. ship
cp out/nix.wasm ../../../vendor/linux-wasm/nix.wasm
```

`build-nix-wasm.sh` clones Nix `2.34.7`, applies `patches/nix-2.34.7-wasm32-port.patch`,
generates the cross toolchain wrappers + meson cross-file + pkg-config files inline
(no hardcoded paths), then:

Nix's C++ is cross-compiled to `wasm32-unknown-unknown` (musl, `-fwasm-exceptions`)
with **stock clang-21** (not the patched kernel LLVM) against the linux-wasm musl
sysroot + a set of cross-built deps (sqlite, sodium, bz2, lzma, z, brotli, archive,
crypto/ssl, blake3, editline, boost_url, curl, git2). meson's `-r` prelink can't emit
wasm TLS relocations, so all `.o` are linked directly into one executable (the
generated `wcxx` wrapper + a `find`-built object list). Built `-O2`
(`-Doptimization=2 -Ddebug=false`, then `ninja -k0` — the meson `-r` link steps fail
as expected; only the `.o` objects are needed); `llvm-strip-21` then takes the
linked output to **~16 MB** (an `-O0 -g` build is ~25 MB stripped / 320 MB raw).
The smaller `-O2` binary also loads faster in-guest (less to stream over 9P).

The link pulls in two fail-soft stub libs from this dir: `git2-stubs.c`
(`builtins.fetchGit`, never used by a local build) and `misc-stubs.c`
(libunwind backtrace + liblzma's multithreaded-xz API, which our
`--without-pthreads` liblzma omits).

## Patches

`patches/nix-2.34.7-wasm32-port.patch` — the complete source port (11 files):

- **serialise.cc / file-system.cc** — drop boost.coroutine / boost.iostreams+filesystem
  (eager-buffer + plain-read rewrites; boost mmap/coroutines don't fit wasm).
- **local-gc.cc / gc.cc** — `boost::regex` → `std::regex`.
- **binary-cache-store.hh** — `constexpr std::string` member → `inline` (libc++-18 limit).
- **http-binary-cache-store.cc** — `uint64 → size_t` narrowing cast.
- **file-descriptor.cc** — `#define SYS_close_range 436` (musl headers lack it).
- **processes.cc** — **the key runtime fix**: the wasm/NOMMU kernel can't copy-fork
  (each task gets its own memory base + function table, so a non-`CLONE_VM` child's
  stored function pointers resolve wrong → signature-mismatch trap). `startProcess`
  is forced onto the `clone(childEntry, …)` path with `CLONE_VM | CLONE_VFORK | SIGCHLD`
  (vfork: shares the parent's address space + table, suspends the parent until the
  child execs). This is the only spawn mode the model supports.
- **meson.build ×3** — static-only build, drop the boost deps removed above.

Also required (not Nix source): musl
`vendor/linux-wasm/patches/musl/0007-fork-clone-exact-syscall-arity.patch`
(pads `fork()`'s `clone` to the kernel's 5-arg arity) and the kernel
`CONFIG_UNIX98_PTYS` + devpts mount (Nix opens a PTY for builder output).

## Guest nix.conf

```
experimental-features = nix-command flakes
build-users-group =
sandbox = false
filter-syscalls = false      # wasm has no seccomp
system = wasm32-linux
```
Do **not** set `store = /nix` — that makes Nix a chroot store rooted at `/nix`, so the
physical store doubles to `/nix/nix/store` and builds fail to "produce output path".
The default local store uses `/nix/store` directly.

## Known limitations / next

- **`$(…)` command substitution now works in busybox** (`vendor/linux-wasm/patches/busybox/0002-wasm-hush-cmdsub-clone.patch`)
  — hush's command-sub spawn used `vfork()` (which wasm can't do); it's routed through the
  same `clone(CLONE_VM|CLONE_VFORK)` path used for pipes. Remaining gap: `setup_heredoc`'s
  double-`vfork` (only for heredocs larger than the pipe buffer).
- **Productionize**: `nix.wasm` is wired into the pc Linux app (the kernel-service
  guest-tools 9P export → `/opt/bin/nix`). The build is now reproducible from
  `build-nix-wasm.sh` (above); turning that into a CI job (like `cbcpp.wasm`)
  needs the linux-wasm cross toolchain cached — that toolchain build is the
  remaining piece. Layer 3 (a minimal wasm32 stdenv reusing clang.wasm + busybox)
  is the path to building *real* packages.
